import React, { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api } from '../api.js';
import Modal from '../components/Modal.jsx';
import Pill from '../components/Pill.jsx';
import WorkOrderPartsEditor, { partsTotal, partFromApi, partToApi } from '../components/WorkOrderPartsEditor.jsx';
import VendorPoPanel from '../components/VendorPoPanel.jsx';
import AssigneeSelect, { assigneeValue, assigneePayload, assigneeName } from '../components/AssigneeSelect.jsx';
import ServiceSelect, { QuickServiceModal } from '../components/QuickServiceModal.jsx';
import { useAuth } from '../auth.jsx';
import { useI18n, pickLang } from '../i18n.jsx';

export default function WorkOrdersList() {
  const { t, lang } = useI18n();
  const { isAdmin } = useAuth();
  const navigate = useNavigate();
  const [list, setList] = useState([]);
  const [status, setStatus] = useState('');
  const [mechanics, setMechanics] = useState([]);
  const [services, setServices] = useState([]);
  const [creatingService, setCreatingService] = useState(null); // { idx, name, … } mientras se crea un servicio nuevo desde la orden
  const [products, setProducts] = useState([]);
  const [suppliers, setSuppliers] = useState([]);
  const [editing, setEditing] = useState(null);
  const [woMechanicId, setWoMechanicId] = useState('');
  const [woStatus, setWoStatus] = useState('pendiente');
  const [woServices, setWoServices] = useState([]);
  const [woNotes, setWoNotes] = useState('');
  const [woDiagnosis, setWoDiagnosis] = useState('');
  const [woResolution, setWoResolution] = useState('');
  const [woParts, setWoParts] = useState([]);
  const [error, setError] = useState('');

  function load() { api.get('/work-orders', { status }).then(setList).catch(console.error); }
  useEffect(() => { load(); }, [status]);
  useEffect(() => {
    api.get('/mechanics', { active: 'true' }).then(setMechanics);
    api.get('/suppliers').then(setSuppliers).catch(() => {});
    api.get('/services', { active: 'true' }).then(setServices);
    api.get('/products', { active: 'true' }).then(setProducts).catch(() => {});
  }, []);

  function openEdit(wo) {
    setEditing(wo);
    setWoMechanicId(assigneeValue(wo));
    setWoStatus(wo.status);
    setWoServices(wo.services.map((s) => ({ ...s, hours: s.hours ?? 0, hourlyRate: s.hourly_rate ?? 0, flatPrice: s.flat_price ?? 0, pricingType: s.pricing_type })));
    setWoNotes(wo.notes || '');
    setWoDiagnosis(wo.diagnosis || '');
    setWoResolution(wo.resolution || '');
    setWoParts((wo.parts || []).map(partFromApi));
    setError('');
  }

  function updateWoService(idx, field, value) {
    const copy = [...woServices];
    copy[idx] = { ...copy[idx], [field]: value };
    setWoServices(copy);
  }
  // Servicio creado desde la orden: se suma al catálogo cargado y queda puesto en la línea.
  function applyCreatedService(idx, svc) {
    setServices((list) => [...list.filter((x) => x.id !== svc.id), svc].sort((a, b) => String(a.name).localeCompare(String(b.name))));
    setWoServices((rows) => rows.map((r, i) => (i !== idx ? r : {
      ...r, service_id: svc.id, description: pickLang(svc.name, svc.name_en, lang),
      pricingType: svc.pricing_type, hourlyRate: svc.hourly_rate, flatPrice: svc.flat_price,
    })));
    setCreatingService(null);
  }
  function pickService(idx, serviceId) {
    const svc = services.find((s) => String(s.id) === String(serviceId));
    const copy = [...woServices];
    copy[idx] = {
      ...copy[idx], service_id: serviceId, description: svc ? pickLang(svc.name, svc.name_en, lang) : copy[idx].description,
      pricingType: svc ? svc.pricing_type : copy[idx].pricingType,
      hourlyRate: svc ? svc.hourly_rate : copy[idx].hourlyRate,
      flatPrice: svc ? svc.flat_price : copy[idx].flatPrice,
    };
    setWoServices(copy);
  }
  function addRow() { setWoServices([...woServices, { description: '', pricingType: 'hora', hours: 1, hourlyRate: 0, flatPrice: 0 }]); }
  function removeRow(idx) { setWoServices(woServices.filter((_, i) => i !== idx)); }

  async function saveServiceToCatalog(idx) {
    const row = woServices[idx];
    if (!row.description) return;
    try {
      const created = await api.post('/services', {
        name: row.description, pricingType: row.pricingType,
        hourlyRate: row.hourlyRate || 0, flatPrice: row.flatPrice || 0, active: true,
      });
      const refreshed = await api.get('/services', { active: 'true' });
      setServices(refreshed);
      const copy = [...woServices];
      copy[idx] = { ...copy[idx], service_id: created.id, serviceId: created.id };
      setWoServices(copy);
    } catch (err) { setError(err.message); }
  }

  async function saveEdit(e) {
    e.preventDefault();
    const payload = {
      ...assigneePayload(woMechanicId), status: woStatus,
      notes: woNotes || null, diagnosis: woDiagnosis || null, resolution: woResolution || null,
      services: woServices.filter((s) => s.description).map((s) => ({
        serviceId: s.service_id || s.serviceId || null, description: s.description, pricingType: s.pricingType,
        hours: parseFloat(s.hours) || 0, hourlyRate: parseFloat(s.hourlyRate) || 0, flatPrice: parseFloat(s.flatPrice) || 0,
      })),
      parts: woParts.filter((p) => p.description).map(partToApi),
    };
    try { await api.put(`/work-orders/${editing.id}`, payload); setEditing(null); load(); }
    catch (err) { setError(err.message); }
  }

  async function invoiceWorkOrder(wo) {
    if (!window.confirm(`${t('¿Generar una factura a partir de la orden de trabajo')} ${wo.number}?`)) return;
    try {
      const invoice = await api.post('/invoices/from-work-orders', { workOrderIds: [wo.id] });
      navigate(`/facturas/${invoice.id}`);
    } catch (err) { alert(err.message); }
  }

  const total = partsTotal(woParts) + woServices.reduce((sum, s) => sum + (s.pricingType === 'servicio_completo' ? (parseFloat(s.flatPrice) || 0) : (parseFloat(s.hours) || 0) * (parseFloat(s.hourlyRate) || 0)), 0);

  async function voidWo(wo) {
    if (!window.confirm(`${t('¿Anular la orden de trabajo')} ${wo.number}? ${t('Queda en el historial como anulada.')}`)) return;
    try { await api.put(`/work-orders/${wo.id}`, { status: 'cancelado' }); } catch (err) { if (!err.pendingApproval) window.alert(err.message); }
    load();
  }
  async function deleteWo(wo) {
    if (!window.confirm(`${t('¿Eliminar la orden de trabajo')} ${wo.number}?\n\n${t('Esto no se puede deshacer.')}`)) return;
    try { await api.del(`/work-orders/${wo.id}`); } catch (err) { if (!err.pendingApproval) window.alert(err.message); }
    load();
  }

  return (
    <>
      <div className="topbar">
        <div><h1>{t('Órdenes de Trabajo')}</h1><div className="sub">{t('Servicios asignados a mecánicos por vehículo')}</div></div>
      </div>
      <div className="content">
        <div className="toolbar">
          <select style={{ width: 200 }} value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">{t('Todos los estados')}</option>
            <option value="pendiente">{t('Pendiente')}</option>
            <option value="en_proceso">{t('En proceso')}</option>
            <option value="completado">{t('Completado')}</option>
            <option value="facturado">{t('Facturado')}</option>
            <option value="cancelado">{t('Anulada')}</option>
          </select>
        </div>
        <div className="card">
          {list.length === 0 ? <div className="empty-state">{t('No hay órdenes de trabajo todavía. Se crean desde la ficha del vehículo.')}</div> : (
            <table>
              <thead><tr><th>{t('Número')}</th><th>{t('Vehículo')}</th><th>{t('Asignado a')}</th><th>{t('Total')}</th><th>{t('Estado')}</th><th>{t('Fecha')}</th><th></th><th></th></tr></thead>
              <tbody>
                {list.map((wo) => (
                  <tr key={wo.id}>
                    <td className="mono">{wo.number}</td>
                    <td><Link to={`/vehiculos/${wo.vehicle_id}`}>{wo.vin}</Link> <span className="muted">{wo.make} {wo.model}</span></td>
                    <td>{assigneeName(wo, t)}</td>
                    <td><strong>${Number(wo.total).toLocaleString()}</strong></td>
                    <td><Pill value={wo.status} /></td>
                    <td className="muted">{wo.created_at}</td>
                    <td>
                      <div className="row-actions">
                        <button className="btn-row-action edit" onClick={() => openEdit(wo)}>{t('Editar')}</button>
                        {wo.invoice_id ? (
                          <Link className="btn-row-action" to={`/facturas/${wo.invoice_id}`}>{t('Ver factura')}</Link>
                        ) : (
                          wo.status === 'completado' && <button className="btn-row-action" onClick={() => invoiceWorkOrder(wo)}>{t('Facturar')}</button>
                        )}
                        {!wo.invoice_id && wo.status !== 'cancelado' && <button className="btn-row-action admin-only" style={{ color: 'var(--amber)' }} onClick={() => voidWo(wo)}>{t('Anular')}</button>}
                        {!wo.invoice_id && <button className="btn-row-action delete" onClick={() => deleteWo(wo)}>{t('Eliminar')}</button>}
                      </div>
                    </td>
                    <td><Link to={`/ordenes-trabajo/${wo.id}/documento`}>{t('Documento')}</Link></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>

      {editing && (
        <Modal title={`${t('Orden de trabajo')} ${editing.number}`} onClose={() => setEditing(null)} xwide>
          <form onSubmit={saveEdit}>
            {error && <div className="error-banner">{error}</div>}
            <div className="grid grid-2">
              <div className="field"><label>{t('Asignado a (mecánico o proveedor)')}</label>
                <AssigneeSelect value={woMechanicId} onChange={setWoMechanicId} mechanics={mechanics} suppliers={suppliers} />
              </div>
              <div className="field"><label>{t('Estado')}</label>
                <select value={woStatus} onChange={(e) => setWoStatus(e.target.value)}>
                  <option value="pendiente">{t('Pendiente')}</option>
                  <option value="en_proceso">{t('En proceso')}</option>
                  <option value="completado">{t('Completado')}</option>
                  <option value="facturado">{t('Facturado')}</option>
                  {(isAdmin || woStatus === 'cancelado') && <option value="cancelado">{t('Anulada')}</option>}
                </select>
              </div>
            </div>
            <table className="line-items-table">
              <thead><tr><th>{t('Servicio')}</th><th>{t('Descripción')}</th><th style={{ width: 120 }}>{t('Tipo')}</th><th style={{ width: 80 }}>{t('Horas')}</th><th style={{ width: 100 }}>{t('$/hora')}</th><th style={{ width: 110 }}>{t('$ fijo')}</th><th style={{ width: 90 }}>{t('Total')}</th><th></th></tr></thead>
              <tbody>
                {woServices.map((s, idx) => {
                  const rowTotal = s.pricingType === 'servicio_completo' ? (parseFloat(s.flatPrice) || 0) : (parseFloat(s.hours) || 0) * (parseFloat(s.hourlyRate) || 0);
                  return (
                    <tr key={idx}>
                      <td>
                        <ServiceSelect services={services} value={s.service_id || s.serviceId || ''} onChange={(v) => pickService(idx, v)}
                          onCreateNew={() => setCreatingService({ idx, name: s.description || '', pricingType: s.pricingType, hourlyRate: s.hourlyRate, flatPrice: s.flatPrice })} />
                      </td>
                      <td>
                        <input value={s.description} onChange={(e) => updateWoService(idx, 'description', e.target.value)} />
                        {!(s.service_id || s.serviceId) && s.description && (
                          <button type="button" className="link-btn" style={{ fontSize: 11 }} onClick={() => saveServiceToCatalog(idx)}>{t('Guardar en catálogo')}</button>
                        )}
                      </td>
                      <td>
                        <select value={s.pricingType} onChange={(e) => updateWoService(idx, 'pricingType', e.target.value)}>
                          <option value="hora">{t('Por hora')}</option>
                          <option value="servicio_completo">{t('Servicio completo')}</option>
                        </select>
                      </td>
                      <td><input type="number" step="0.25" disabled={s.pricingType !== 'hora'} value={s.hours} onChange={(e) => updateWoService(idx, 'hours', e.target.value)} /></td>
                      <td><input type="number" step="0.01" disabled={s.pricingType !== 'hora'} value={s.hourlyRate} onChange={(e) => updateWoService(idx, 'hourlyRate', e.target.value)} /></td>
                      <td><input type="number" step="0.01" disabled={s.pricingType !== 'servicio_completo'} value={s.flatPrice} onChange={(e) => updateWoService(idx, 'flatPrice', e.target.value)} /></td>
                      <td className="text-right">${rowTotal.toLocaleString()}</td>
                      <td><button type="button" className="link-btn" onClick={() => removeRow(idx)}>✕</button></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            <button type="button" className="btn btn-sm" style={{ marginTop: 8 }} onClick={addRow}>{t('+ Agregar servicio')}</button>
            {creatingService && (
              <QuickServiceModal initial={creatingService} onClose={() => setCreatingService(null)}
                onCreated={(svc) => applyCreatedService(creatingService.idx, svc)} />
            )}
            <div className="text-right" style={{ marginTop: 10, fontWeight: 700 }}>{t('Total')}: ${total.toLocaleString()}</div>

            <div className="field" style={{ marginTop: 16 }}><label>{t('Problema reportado / Síntomas')}</label><textarea rows={2} value={woNotes} onChange={(e) => setWoNotes(e.target.value)} /></div>
            <div className="field"><label>{t('Diagnóstico')}</label><textarea rows={2} value={woDiagnosis} onChange={(e) => setWoDiagnosis(e.target.value)} /></div>
            <div className="field"><label>{t('Solución / Reparación realizada')}</label><textarea rows={2} value={woResolution} onChange={(e) => setWoResolution(e.target.value)} /></div>

            <label style={{ fontSize: 12, fontWeight: 600, color: 'var(--steel)' }}>{t('Partes y productos')}</label>
            <WorkOrderPartsEditor parts={woParts} setParts={setWoParts} products={products} defaultAction={String(woMechanicId).startsWith('s:') ? 'proveedor' : 'reemplazada'} supplierId={assigneePayload(woMechanicId).supplierId || ''} />

            <VendorPoPanel wo={editing} assignedToSupplier={String(woMechanicId).startsWith('s:')} onChanged={(w, o = {}) => { if (o.reload) openEdit(w); else setEditing({ ...editing, purchase_orders: w.purchase_orders, total: w.total }); load(); }} />

            <div className="modal-footer">
              <button type="button" className="btn" onClick={() => setEditing(null)}>{t('Cancelar')}</button>
              <button type="submit" className="btn btn-primary">{t('Guardar')}</button>
            </div>
          </form>
        </Modal>
      )}
    </>
  );
}
