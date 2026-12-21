import React, { useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { api } from '../api.js';
import Modal from '../components/Modal.jsx';
import Pill from '../components/Pill.jsx';
import LineItemsEditor from '../components/LineItemsEditor.jsx';
import PoServiceLineForm from '../components/PoServiceLineForm.jsx';
import ReceiptBillAction from '../components/ReceiptBillAction.jsx';
import ReceiveModal from '../components/ReceiveModal.jsx';
import { useI18n } from '../i18n.jsx';
import ListExportBar, { useListExport, SelectAllBox, RowBox } from '../components/ListExport.jsx';
const poDate = (r) => r.order_date || r.created_at;
const poNumber = (r) => r.number;
const PO_COLUMNS = [
  { label: 'Número', value: (r) => r.number, mono: true },
  { label: 'Fecha', value: (r) => (r.order_date || r.created_at || '').slice(0, 10) },
  { label: 'Proveedor', value: (r) => r.supplier_name },
  { label: 'Descripción', value: (r) => r.items_summary },
  { label: 'Estado', value: (r) => r.status },
  { label: 'Total', value: (r) => r.total, type: 'money' },
];

function todayStr() { return new Date().toISOString().slice(0, 10); }

export default function PurchaseOrdersList() {
  const { t } = useI18n();
  const [list, setList] = useState([]);
  const [q, setQ] = useState('');
  const [statusF, setStatusF] = useState('');
  const [supplierF, setSupplierF] = useState('');
  // Buscador: cada palabra debe aparecer en algún dato de la orden (número, proveedor, productos,
  // SKU, seriales, comentarios, facturas del proveedor, recepciones, monto o fecha).
  const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const words = norm(q).split(/\s+/).filter(Boolean);
  const filtered = list.filter((po) => {
    if (statusF === '__garantia') { if (!po.is_warranty) return false; } else if (statusF && po.status !== statusF) return false;
    if (supplierF && String(po.supplier_id) !== supplierF) return false;
    if (!words.length) return true;
    const hay = norm([po.number, po.supplier_name, po.items_summary, po.search_products, po.search_serials, po.search_bills, po.search_receipts,
      po.notes, po.short_note, po.status, po.warranty_number, po.warranty_claim_number, po.vehicle_vin, po.work_order_number, po.is_warranty ? 'garantia warranty' : '', po.order_date, po.created_at, po.total, Number(po.total || 0).toFixed(2)].join(' '));
    return words.every((w) => hay.includes(w.replace(/[$,]/g, '')));
  });
  const ex = useListExport({ rows: filtered, getDate: poDate, getNumber: poNumber });
  const [suppliers, setSuppliers] = useState([]);
  const [products, setProducts] = useState([]);
  const [modalOpen, setModalOpen] = useState(false);
  const [editingPo, setEditingPo] = useState(null); // null = nueva orden; si no, se está editando esta orden existente
  const [viewing, setViewing] = useState(null);
  const navigate = useNavigate();
  // Acta de recepción para lo recibido sin documento (órdenes de antes del ERP).
  const [histForm, setHistForm] = useState(null); // { receiptDate, addStock }
  async function doHistorical() {
    try {
      const r = await api.post(`/purchase-orders/${viewing.id}/historical-receipt`, histForm);
      setHistForm(null); load();
      navigate(`/compras/${viewing.id}/recepcion?gr=${r.receipt.id}`);
    } catch (e) { setViewErr(e.message); }
  }
  const [supplierId, setSupplierId] = useState('');
  const [orderDate, setOrderDate] = useState(todayStr());
  const [items, setItems] = useState([{ productId: '', description: '', quantity: 1, unitPrice: 0 }]);
  const [notes, setNotes] = useState('');
  const [poTerms, setPoTerms] = useState('');
  // Orden por garantía: reclamo enlazado ('' ninguno, 'nuevo' crear, o id) y vehículo (VIN).
  const [warrantyId, setWarrantyId] = useState('');
  const [poVehicleId, setPoVehicleId] = useState('');
  const [claims, setClaims] = useState([]);
  const [vehicles, setVehicles] = useState([]);
  const [services, setServices] = useState([]);
  const [params, setParams] = useSearchParams();
  const [error, setError] = useState('');
  const [uploadingDocs, setUploadingDocs] = useState(false);

  function load() { api.get('/purchase-orders').then(setList).catch(console.error); }
  useEffect(() => {
    load();
    api.get('/suppliers').then(setSuppliers);
    api.get('/products').then(setProducts);
    api.get('/warranties?kind=reclamo').then(setClaims).catch(() => {});
    api.get('/vehicles').then(setVehicles).catch(() => {});
    api.get('/services').then(setServices).catch(() => {});
  }, []);
  // Abrir una orden desde otro módulo (p. ej. desde el reclamo de garantía): /compras?ver=ID
  useEffect(() => {
    const ver = params.get('ver');
    if (ver) { openView(ver).catch(() => {}); setParams({}, { replace: true }); }
  }, [params]);

  function openNew() {
    setEditingPo(null);
    setSupplierId(''); setOrderDate(todayStr()); setNotes(''); setPoTerms(''); setWarrantyId(''); setPoVehicleId('');
    setItems([{ productId: '', description: '', quantity: 1, unitPrice: 0 }]);
    setError(''); setModalOpen(true);
  }

  async function openEdit(po) {
    const full = await api.get(`/purchase-orders/${po.id}`);
    setEditingPo(full);
    setSupplierId(full.supplier_id);
    setOrderDate(full.order_date || todayStr());
    setNotes(full.notes || '');
    setPoTerms(full.is_warranty ? 'garantia' : full.payment_terms_days == null ? '' : String(full.payment_terms_days));
    setWarrantyId(full.warranty_id ? String(full.warranty_id) : '');
    setPoVehicleId(full.vehicle_id ? String(full.vehicle_id) : '');
    setItems(
      full.items.length > 0
        ? full.items.map((it) => ({ productId: it.product_id || '', serviceId: it.service_id || '', vendorPartNumber: it.vendor_part_number || '', description: it.description, quantity: it.quantity, unitPrice: it.unit_cost }))
        : [{ productId: '', description: '', quantity: 1, unitPrice: 0 }]
    );
    setError(''); setModalOpen(true);
  }

  async function uploadPoDocs(fileList) {
    if (!editingPo || !fileList || fileList.length === 0) return;
    const fd = new FormData();
    Array.from(fileList).forEach((file) => fd.append('files', file));
    setUploadingDocs(true);
    try {
      const updated = await api.postForm(`/purchase-orders/${editingPo.id}/attachments`, fd);
      setEditingPo(updated);
    } catch (err) {
      setError(err.message);
    } finally {
      setUploadingDocs(false);
    }
  }

  async function deletePoDoc(attachmentId) {
    if (!editingPo || !window.confirm(t('¿Eliminar este archivo adjunto?'))) return;
    await api.del(`/purchase-orders/${editingPo.id}/attachments/${attachmentId}`);
    const updated = await api.get(`/purchase-orders/${editingPo.id}`);
    setEditingPo(updated);
  }

  const linesLocked = !!(editingPo && ['recibida', 'parcial', 'cerrada'].includes(editingPo.status));
  async function save(e) {
    e.preventDefault();
    const payload = {
      supplierId, orderDate, notes, paymentTermsDays: poTerms,
      ...(poTerms === 'garantia' ? { warrantyId, vehicleId: poVehicleId } : {}),
      items: linesLocked ? undefined : items.filter((i) => i.description).map((i) => ({ productId: i.productId || null, serviceId: i.serviceId || null, vendorPartNumber: i.vendorPartNumber || null, description: i.description, quantity: parseFloat(i.quantity) || 0, unitCost: parseFloat(i.unitPrice) || 0 })),
    };
    try {
      if (editingPo) {
        await api.put(`/purchase-orders/${editingPo.id}`, payload);
      } else {
        await api.post('/purchase-orders', payload);
      }
      setModalOpen(false); setEditingPo(null); load();
      if (poTerms === 'garantia') api.get('/warranties?kind=reclamo').then(setClaims).catch(() => {});
    } catch (err) { setError(err.message); }
  }

  const [receiving, setReceiving] = useState(null);
  async function openReceive(po) { setReceiving(await api.get(`/purchase-orders/${po.id}`)); }
  async function markStatus(po, status) {
    try {
      await api.put(`/purchase-orders/${po.id}`, { status });
    } catch (err) { if (!err.pendingApproval) window.alert(err.message); }
    load();
    if (viewing && viewing.id === po.id) openView(po.id);
  }
  async function voidPo(po) {
    if (!window.confirm(`${t('¿Anular la orden de compra')} ${po.number}? ${t('Queda en el historial como anulada y ya no se puede recibir.')}`)) return;
    markStatus(po, 'cancelado');
  }
  async function deletePo(po) {
    if (!window.confirm(`${t('¿Eliminar la orden de compra')} ${po.number}?\n\n${t('Esto no se puede deshacer.')}`)) return;
    try { await api.del(`/purchase-orders/${po.id}`); if (viewing && viewing.id === po.id) setViewing(null); }
    catch (err) { if (!err.pendingApproval) window.alert(err.message); }
    load();
  }
  async function openView(id) {
    const po = await api.get(`/purchase-orders/${id}`);
    setViewing(po); setShortForm(null); setViewErr('');
  }
  const [shortForm, setShortForm] = useState(null);
  const [viewErr, setViewErr] = useState('');
  const fmt$ = (v) => '$' + (Number(v) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  async function doCloseShort() {
    try { await api.post(`/purchase-orders/${viewing.id}/close-short`, { note: shortForm }); await openView(viewing.id); load(); }
    catch (err) { setViewErr(err.message); }
  }
  async function doReopenShort() {
    try { await api.post(`/purchase-orders/${viewing.id}/reopen-short`, {}); await openView(viewing.id); load(); }
    catch (err) { setViewErr(err.message); }
  }

  return (
    <>
      <div className="topbar">
        <div><h1>{t('Órdenes de Compra')}</h1><div className="sub">{t('Compras a proveedores')}</div></div>
        <button className="btn btn-primary" onClick={openNew}>{t('+ Nueva orden de compra')}</button>
      </div>
      <div className="content">
        <div className="toolbar" style={{ flexWrap: 'wrap' }}>
          <input className="search-input" style={{ flex: '1 1 340px' }} autoFocus value={q} onChange={(e) => setQ(e.target.value)}
            placeholder={t('🔎 Buscar por número, proveedor, producto, SKU, serial, comentario, factura, monto…')} />
          <select style={{ width: 220 }} value={supplierF} onChange={(e) => setSupplierF(e.target.value)}>
            <option value="">{t('Todos los proveedores')}</option>
            {suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
          <select style={{ width: 170 }} value={statusF} onChange={(e) => setStatusF(e.target.value)}>
            <option value="">{t('Todos los estados')}</option>
            {['borrador', 'enviada', 'parcial', 'recibida', 'cerrada', 'cancelado'].map((s) => <option key={s} value={s}>{t(s)}</option>)}
            <option value="__garantia">🛡️ {t('Por garantía')}</option>
          </select>
          {(q || statusF || supplierF) && <button className="btn btn-sm" onClick={() => { setQ(''); setStatusF(''); setSupplierF(''); }}>{t('Limpiar')}</button>}
          {(q || statusF || supplierF) && <span className="muted" style={{ fontSize: 13 }}>{filtered.length} {t('de')} {list.length}</span>}
        </div>
        <div className="card">
          {list.length === 0 ? <div className="empty-state">{t('No hay órdenes de compra todavía.')}</div> : filtered.length === 0 ? <div className="empty-state">{t('Ninguna orden coincide con la búsqueda.')}</div> : (
            <><ListExportBar ex={ex} title={t('Órdenes de Compra')} filename="ordenes-de-compra" columns={PO_COLUMNS} />
            <table>
              <thead><tr><th><SelectAllBox ex={ex} /></th><th>{t('Número')}</th><th>{t('Proveedor')}</th><th>{t('Estado')}</th><th>{t('Fecha')}</th><th style={{ textAlign: 'right' }}>{t('Total')}</th><th></th></tr></thead>
              <tbody>
                {ex.visible.map((po) => (
                  <tr key={po.id}>
                    <td><RowBox ex={ex} row={po} /></td>
                    <td className="mono clickable" onClick={() => openView(po.id)}>{po.number}
                      {po.work_order_number ? <div className="muted" style={{ fontSize: 11 }} title={po.vehicle_vin ? `VIN ${po.vehicle_vin}` : ''}>🔧 {po.work_order_number}{po.vehicle_vin ? ` · …${po.vehicle_vin.slice(-6)}` : ''}</div> : null}
                      {po.is_warranty ? <div className="warranty-tag" title={po.vehicle_vin ? `VIN ${po.vehicle_vin}` : ''}>🛡️ {po.warranty_number || t('Garantía')}</div> : null}
                    </td>
                    <td>{po.supplier_name}</td>
                    <td><Pill value={po.status} /></td>
                    <td className="muted">{po.order_date || po.created_at}</td>
                    <td style={{ textAlign: 'right' }}>${Number(po.total || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</td>
                    <td style={{ display: 'flex', gap: 10 }}>
                      <Link className="link-btn" to={`/compras/${po.id}/documento`}>{t('Imprimir')}</Link>
                      {['parcial', 'recibida', 'cerrada'].includes(po.status) && <Link className="link-btn" to={`/compras/${po.id}/recepcion`}>{t('Recepción')}</Link>}
                      <Link className="link-btn" to={`/garantias?nuevo=registro&oc=${po.id}`}>{t('Garantía')}</Link>
                      {po.status !== 'cancelado' && <button className="link-btn" onClick={() => openEdit(po)}>{t('Editar')}</button>}
                      {po.status === 'borrador' && <button className="link-btn" onClick={() => markStatus(po, 'enviada')}>{t('Marcar enviada')}</button>}
                      {!['recibida', 'cancelado', 'cerrada'].includes(po.status) && <button className="link-btn" onClick={() => openReceive(po)}>{po.status === 'parcial' ? t('Recibir resto') : t('Recibir')}</button>}
                      {['borrador', 'enviada'].includes(po.status) && <button className="link-btn admin-only" style={{ color: 'var(--amber)' }} onClick={() => voidPo(po)}>{t('Anular')}</button>}
                      {po.status === 'cancelado' && <button className="link-btn admin-only" onClick={() => markStatus(po, 'borrador')}>{t('Reactivar')}</button>}
                      {['borrador', 'enviada', 'cancelado'].includes(po.status) && <button className="link-btn admin-only" style={{ color: 'var(--red)' }} onClick={() => deletePo(po)}>{t('Eliminar')}</button>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table></>
          )}
        </div>
      </div>

      {modalOpen && (
        <Modal title={editingPo ? `${t('Editar orden de compra')} ${editingPo.number}` : t('Nueva orden de compra')} onClose={() => { setModalOpen(false); setEditingPo(null); }} wide>
          <form onSubmit={save}>
            {error && <div className="error-banner">{error}</div>}
            <div className="grid grid-2">
              <div className="field"><label>{t('Proveedor *')}</label>
                <select required disabled={!!editingPo && ((editingPo.receipts || []).length > 0 || (editingPo.bills || []).length > 0)} value={supplierId} onChange={(e) => setSupplierId(e.target.value)}>
                  <option value="">{t('— Seleccionar —')}</option>
                  {suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                </select>
              </div>
              <div className="field"><label>{t('Fecha de la orden')}</label>
                <input type="date" value={orderDate} onChange={(e) => setOrderDate(e.target.value)} />
              </div>
              <div className="field"><label>{t('Condiciones de pago')}</label>
                {(() => {
                  const sup = suppliers.find((s) => String(s.id) === String(supplierId));
                  const st = sup ? sup.payment_terms_days : null;
                  const lbl = (d) => (d == null ? t('sin definir (30 días)') : Number(d) === 0 ? t('Contado / prepago') : `${t('Crédito')} ${d} ${t('días')}`);
                  return (
                    <select value={poTerms} onChange={(e) => setPoTerms(e.target.value)}>
                      <option value="">{t('Las del proveedor')}: {lbl(st)}</option>
                      <option value="0">{t('Contado / prepago')}</option>
                      {[15, 30, 45, 60, 90].map((d) => <option key={d} value={String(d)}>{t('Crédito')} {d} {t('días')}</option>)}
                      <option value="garantia">🛡️ {t('Por garantía (la cubre el fabricante / vendedor)')}</option>
                    </select>
                  );
                })()}
                <div className="hint">{poTerms === 'garantia' ? t('Orden por garantía: no genera cuenta por pagar al recibir y queda amarrada al reclamo de garantía y al VIN del equipo.') : t('Se usan al recibir la mercancía para crear la cuenta por pagar. Cámbialas en el proveedor para todas sus órdenes.')}</div>
              </div>
            </div>
            {poTerms === 'garantia' && (() => {
              const vin = (id) => { const v = vehicles.find((x) => String(x.id) === String(id)); return v ? v.vin : ''; };
              const selVin = vin(poVehicleId);
              const sorted = [...claims].sort((a, b) => (selVin && (b.vin === selVin || String(b.vehicle_id) === String(poVehicleId)) ? 1 : 0) - (selVin && (a.vin === selVin || String(a.vehicle_id) === String(poVehicleId)) ? 1 : 0));
              const chosen = claims.find((c) => String(c.id) === String(warrantyId));
              return (
                <div className="warranty-box">
                  <div style={{ fontWeight: 600, marginBottom: 8 }}>🛡️ {t('Garantía')}</div>
                  <div className="grid grid-2">
                    <div className="field"><label>{t('Vehículo / equipo (VIN)')}</label>
                      <select value={poVehicleId} onChange={(e) => setPoVehicleId(e.target.value)}>
                        <option value="">{t('— Seleccionar VIN —')}</option>
                        {vehicles.map((v) => <option key={v.id} value={v.id}>{v.vin} · {[v.make, v.model, v.year].filter(Boolean).join(' ')}{v.customer_name ? ` · ${v.customer_name}` : ''}</option>)}
                      </select>
                    </div>
                    <div className="field"><label>{t('Reclamo de garantía')}</label>
                      <select value={warrantyId} onChange={(e) => {
                        const id = e.target.value; setWarrantyId(id);
                        const c = claims.find((x) => String(x.id) === id);
                        if (c && c.vehicle_id && !poVehicleId) setPoVehicleId(String(c.vehicle_id));
                      }}>
                        <option value="">{t('— Enlazar después —')}</option>
                        <option value="nuevo">➕ {t('Crear reclamo nuevo con los datos de esta orden')}</option>
                        {sorted.map((c) => <option key={c.id} value={c.id}>{c.number} · {c.vin || c.vehicle_vin || t('sin VIN')}{c.item_description ? ` · ${c.item_description.slice(0, 40)}` : ''} · {t(c.status)}</option>)}
                      </select>
                    </div>
                  </div>
                  {chosen && poVehicleId && chosen.vehicle_id && String(chosen.vehicle_id) !== String(poVehicleId) && (
                    <div className="error-banner" style={{ background: '#fff7ed', color: '#9a3412', marginTop: 4 }}>{t('Ojo: el reclamo es de otro VIN')} ({chosen.vin || chosen.vehicle_vin}).</div>
                  )}
                  {warrantyId === 'nuevo' && <div className="muted" style={{ fontSize: 12 }}>{t('Al guardar se crea el reclamo (NX-WC) con el proveedor, el VIN, los items y los comentarios de esta orden. Luego completas la falla y el número de reclamo del fabricante en Garantías.')}</div>}
                </div>
              );
            })()}
            {linesLocked ? (
              <>
                <table>
                  <thead><tr><th>{t('Descripción')}</th><th className="text-right">{t('Pedido')}</th><th className="text-right">{t('Recibido')}</th><th className="text-right">{t('Costo unit.')}</th><th className="text-right">{t('Subtotal')}</th></tr></thead>
                  <tbody>{editingPo.items.map((it) => (
                    <tr key={it.id}>
                      <td>{it.vendor_part_number ? <div className="mono" style={{ fontSize: 12 }}>{it.vendor_part_number}</div> : null}{it.service_id ? <span className="pill" style={{ fontSize: 10, marginRight: 6 }}>{t('Servicio')}</span> : null}{it.description}</td>
                      <td className="text-right">{it.quantity}</td>
                      <td className="text-right">{it.received_qty || 0}</td>
                      <td className="text-right" style={{ whiteSpace: 'nowrap' }}>{fmt$(it.unit_cost)}</td>
                      <td className="text-right" style={{ whiteSpace: 'nowrap' }}>{fmt$(Number(it.quantity) * Number(it.unit_cost))}</td>
                    </tr>
                  ))}</tbody>
                  <tfoot>
                    <tr>
                      <td colSpan={4} className="text-right"><strong>{t('Total')}</strong></td>
                      <td className="text-right" style={{ whiteSpace: 'nowrap' }}><strong>{fmt$(editingPo.items.reduce((sum, it) => sum + Number(it.quantity) * Number(it.unit_cost), 0))}</strong></td>
                    </tr>
                  </tfoot>
                </table>
                <div className="muted" style={{ fontSize: 13, marginTop: 6 }}>🔒 {t('Las líneas no se pueden cambiar porque ya hay mercancía recibida (ya entró al inventario). Sí puedes cambiar la fecha, los comentarios y los adjuntos.')}</div>
                <PoServiceLineForm poId={editingPo.id} services={services} bills={editingPo.bills || []} onAdded={(po) => { setEditingPo(po); load(); }} />
              </>
            ) : (
              <>
                <LineItemsEditor items={items} setItems={setItems} products={products} services={services} priceLabel="Costo unit." priceSourceField="purchase_cost" showPartNumber />
                {editingPo && <div className="muted" style={{ fontSize: 13, marginTop: 6 }}>{t('Puedes ajustar cantidades y líneas mientras la orden no esté marcada como recibida.')}</div>}
              </>
            )}

            <div className="field" style={{ marginTop: 16 }}>
              <label>{t('Comentarios e instrucciones para el proveedor')}</label>
              <textarea rows={6} style={{ resize: 'vertical', minHeight: 120 }} value={notes} onChange={(e) => setNotes(e.target.value)}
                placeholder={t('Ej.: condiciones de entrega, especificaciones del equipo, datos de facturación, contacto en sitio…')} />
              <div className="muted" style={{ fontSize: 12, marginTop: 4 }}>{t('Aparece en la orden de compra impresa.')} · {notes.length.toLocaleString()} {t('caracteres')}</div>
            </div>

            <label style={{ fontSize: 12, fontWeight: 600, color: 'var(--steel)', marginTop: 16, display: 'block' }}>{t('Archivos adjuntos')}</label>
            {editingPo ? (
              <div className="file-list">
                {(editingPo.attachments || []).map((a) => (
                  <div className="file-list-item" key={a.id}>
                    <a href={a.file_url} target="_blank" rel="noreferrer">{a.original_name || a.file_url.split('/').pop()}</a>
                    <button type="button" className="link-btn admin-only" onClick={() => deletePoDoc(a.id)}>✕</button>
                  </div>
                ))}
                <label className="btn btn-sm" style={{ marginTop: 6, display: 'inline-block', cursor: 'pointer' }}>
                  {uploadingDocs ? t('Subiendo…') : t('+ Adjuntar archivo')}
                  <input type="file" multiple hidden disabled={uploadingDocs} onChange={(e) => { uploadPoDocs(e.target.files); e.target.value = ''; }} />
                </label>
              </div>
            ) : (
              <div className="muted" style={{ fontSize: 13, marginTop: 6 }}>{t('Guarda la orden primero para poder adjuntar archivos (cotización del proveedor, etc.).')}</div>
            )}

            <div className="modal-footer">
              <button type="button" className="btn" onClick={() => { setModalOpen(false); setEditingPo(null); }}>{t('Cancelar')}</button>
              <button type="submit" className="btn btn-primary">{editingPo ? t('Guardar cambios') : t('Guardar')}</button>
            </div>
          </form>
        </Modal>
      )}

      {receiving && <ReceiveModal po={receiving} onClose={() => setReceiving(null)} onDone={(updated) => {
        const poId = receiving.id; setReceiving(null); load();
        // Al recibir se abre el acta de recepción de lo que acaba de llegar (ordenado vs. recibido).
        const last = updated && updated.receipts && updated.receipts[updated.receipts.length - 1];
        if (last) navigate(`/compras/${poId}/recepcion?gr=${last.id}`);
      }} />}

      {viewing && (
        <Modal title={`${t('Orden de compra')} ${viewing.number}`} onClose={() => setViewing(null)} wide>
          <div style={{ marginBottom: 10 }}>
            <Link className="btn btn-sm" to={`/compras/${viewing.id}/documento`}>{t('🖨️ Imprimir / Guardar PDF')}</Link>{' '}
            {((viewing.receipts || []).length > 0 || ['parcial', 'recibida', 'cerrada'].includes(viewing.status)) && <><Link className="btn btn-sm" to={`/compras/${viewing.id}/recepcion`}>{t('📋 Acta de recepción (ordenado vs. recibido)')}</Link>{' '}</>}
            <Link className="btn btn-sm" to={`/garantias?nuevo=registro&oc=${viewing.id}`}>{t('🛡️ Registrar garantía')}</Link>{' '}
            <Link className="btn btn-sm" to={`/cuentas-por-pagar?nuevo=1&oc=${viewing.id}`}>{t('🧾 Registrar factura del proveedor')}</Link>{' '}
            {!['recibida', 'cancelado', 'cerrada'].includes(viewing.status) && <button className="btn btn-sm btn-primary" onClick={() => { setReceiving(viewing); setViewing(null); }}>{t('📦 Recibir mercancía')}</button>}
          </div>
          <p><strong>{t('Proveedor:')}</strong> {viewing.supplier_id && suppliers.find((s) => s.id === viewing.supplier_id)?.name}</p>
          <p><strong>{t('Estado:')}</strong> <Pill value={viewing.status} /></p>
          <p><strong>{t('Fecha de la orden:')}</strong> {viewing.order_date || '—'}</p>
          {!viewing.is_warranty && (viewing.work_order || viewing.vehicle) ? (
            <div className="vendor-po-box" style={{ fontSize: 14 }}>
              {viewing.work_order ? <div>🔧 {t('Orden de trabajo:')} <Link to={`/ordenes-trabajo/${viewing.work_order.id}/documento`}><strong>{viewing.work_order.number}</strong></Link> <Pill value={viewing.work_order.status} /></div> : null}
              {viewing.vehicle ? <div>VIN: <Link className="mono" to={`/vehiculos/${viewing.vehicle.id}`}>{viewing.vehicle.vin}</Link><span className="muted"> · {[viewing.vehicle.make, viewing.vehicle.model, viewing.vehicle.year].filter(Boolean).join(' ')}{viewing.vehicle.customer_name ? ` · ${viewing.vehicle.customer_name}` : ''}</span></div> : null}
            </div>
          ) : null}
          {viewing.is_warranty ? (
            <div className="warranty-box">
              <div style={{ fontWeight: 600 }}>🛡️ {t('Orden por garantía')} <span className="muted" style={{ fontWeight: 400, fontSize: 12 }}>· {t('la cubre el fabricante / vendedor; no genera cuenta por pagar')}</span></div>
              <div style={{ marginTop: 6, display: 'flex', gap: 18, flexWrap: 'wrap', fontSize: 14 }}>
                <div>{t('Reclamo:')} {viewing.warranty
                  ? <><Link to={`/garantias?ver=${viewing.warranty.id}`}><strong>{viewing.warranty.number}</strong></Link> <Pill value={viewing.warranty.status} />{viewing.warranty.manufacturer_claim_number ? <span className="muted"> · {t('No. del fabricante')} {viewing.warranty.manufacturer_claim_number}</span> : null}</>
                  : <span className="muted">{t('sin enlazar')} — <button className="link-btn" onClick={() => { const po = viewing; setViewing(null); openEdit(po); }}>{t('enlazar')}</button></span>}</div>
                <div>VIN: {viewing.vehicle ? <Link className="mono" to={`/vehiculos/${viewing.vehicle.id}`}>{viewing.vehicle.vin}</Link> : (viewing.warranty && viewing.warranty.vin) ? <span className="mono">{viewing.warranty.vin}</span> : <span className="muted">—</span>}
                  {viewing.vehicle ? <span className="muted"> · {[viewing.vehicle.make, viewing.vehicle.model, viewing.vehicle.year].filter(Boolean).join(' ')}{viewing.vehicle.customer_name ? ` · ${viewing.vehicle.customer_name}` : ''}</span> : null}</div>
              </div>
            </div>
          ) : null}
          {viewing.summary && (
            <div className="chain-summary">
              {[['Pedido', viewing.summary.ordered], ['Recibido', viewing.summary.received], ['Pendiente', viewing.summary.pending], ['Faltante cerrado', viewing.summary.short], ['Facturado (por pagar)', viewing.summary.billed], ['Pagado', viewing.summary.paid]].map(([k, v]) => (
                <div key={k} className={`chain-box ${k === 'Faltante cerrado' && v > 0 ? 'warn' : ''}`}><span>{t(k)}</span><strong>{fmt$(v)}</strong></div>
              ))}
            </div>
          )}
          {viewing.summary && viewing.summary.unbilled > 0.004 && (
            <div className="error-banner" style={{ background: '#fff7ed', color: '#9a3412' }}>
              {t('Recibido sin factura del proveedor:')} <strong>{fmt$(viewing.summary.unbilled)}</strong>. <Link to={`/cuentas-por-pagar?nuevo=1&oc=${viewing.id}`}>{t('Registrar la factura')}</Link>
            </div>
          )}
          <table>
            <thead><tr><th>{t('Descripción')}</th><th className="text-right">{t('Pedido')}</th><th className="text-right">{t('Recibido')}</th><th className="text-right">{t('Pendiente')}</th><th className="text-right">{t('Faltante')}</th><th className="text-right">{t('Costo unit.')}</th><th className="text-right">{t('Subtotal')}</th></tr></thead>
            <tbody>
              {viewing.items.map((it) => {
                const pend = Math.max(0, it.quantity - (it.received_qty || 0) - (it.short_qty || 0));
                return (
                  <tr key={it.id}>
                    <td>{it.vendor_part_number ? <div className="mono" style={{ fontSize: 12 }}>{it.vendor_part_number}</div> : null}{it.service_id ? <span className="pill" style={{ fontSize: 10, marginRight: 6 }}>{t('Servicio')}</span> : null}{it.description}</td><td className="text-right">{it.quantity}</td>
                    <td className="text-right">{it.received_qty || 0}</td>
                    <td className={`text-right ${pend > 0 ? '' : 'muted'}`}>{pend > 0 ? <strong>{pend}</strong> : '—'}</td>
                    <td className="text-right" style={{ color: it.short_qty > 0 ? 'var(--red)' : undefined }}>{it.short_qty > 0 ? it.short_qty : '—'}</td>
                    <td className="text-right">{fmt$(it.unit_cost)}</td><td className="text-right">{fmt$(it.quantity * it.unit_cost)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {viewing.short_note && <div style={{ fontSize: 13, marginTop: 8, whiteSpace: 'pre-wrap' }}><strong style={{ color: 'var(--red)' }}>{t('Faltante:')}</strong> {viewing.short_note}</div>}
          {viewing.summary && viewing.summary.pending > 0 && ['parcial', 'enviada', 'borrador'].includes(viewing.status) && viewing.receipts.length > 0 && (
            shortForm === null
              ? <button className="btn btn-sm" style={{ marginTop: 8 }} onClick={() => setShortForm('')}>{t('Cerrar faltante (lo pendiente ya no llegará)')}</button>
              : <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
                  <input autoFocus placeholder={t('Motivo del faltante *')} value={shortForm} onChange={(e) => setShortForm(e.target.value)} />
                  <button className="btn btn-sm btn-primary" onClick={doCloseShort}>{t('Cerrar faltante')}</button>
                  <button className="btn btn-sm" onClick={() => setShortForm(null)}>{t('Cancelar')}</button>
                </div>
          )}
          {viewing.status === 'cerrada' && <button className="btn btn-sm" style={{ marginTop: 8 }} onClick={doReopenShort}>{t('Reabrir faltante (sí va a llegar)')}</button>}
          {viewErr && <div className="error-banner" style={{ marginTop: 8 }}>{viewErr}</div>}

          {viewing.summary && viewing.summary.undocumented_qty > 0 && (
            <div className="warranty-box" style={{ background: '#fff7ed', borderColor: '#fed7aa' }}>
              <div style={{ fontWeight: 600 }}>📋 {t('Esta orden figura recibida pero no tiene documento de recepción')}</div>
              <div className="muted" style={{ fontSize: 13, marginTop: 2 }}>{t('Genera el acta para dejar el registro de lo recibido, con sus seriales. Las órdenes de antes del ERP ya tienen su inventario cargado, por eso por omisión no se vuelve a sumar.')}</div>
              {histForm === null
                ? <button className="btn btn-sm btn-primary" style={{ marginTop: 8 }} onClick={() => setHistForm({ receiptDate: viewing.order_date || '', addStock: false })}>{t('Generar acta de recepción')}</button>
                : <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', marginTop: 8 }}>
                    <label style={{ fontSize: 13 }}>{t('Fecha de recepción')} <input type="date" value={histForm.receiptDate} onChange={(e) => setHistForm({ ...histForm, receiptDate: e.target.value })} /></label>
                    <label style={{ fontSize: 13, display: 'flex', gap: 6, alignItems: 'center' }}><input type="checkbox" checked={histForm.addStock} onChange={(e) => setHistForm({ ...histForm, addStock: e.target.checked })} /> {t('Sumar estas cantidades al inventario (solo si NO están cargadas)')}</label>
                    <button className="btn btn-sm btn-primary" onClick={doHistorical}>{t('Generar')}</button>
                    <button className="btn btn-sm" onClick={() => setHistForm(null)}>{t('Cancelar')}</button>
                  </div>}
            </div>
          )}
          {viewing.receipts && viewing.receipts.length > 0 && (
            <>
              <p style={{ marginTop: 14, marginBottom: 4 }}><strong>{t('Recepciones (entradas a inventario):')}</strong></p>
              <table>
                <thead><tr><th>{t('Recepción')}</th><th>{t('Fecha')}</th><th>{t('Qué llegó')}</th><th>{t('Cuenta por pagar')}</th></tr></thead>
                <tbody>
                  {viewing.receipts.map((r) => (
                    <tr key={r.id}>
                      <td className="mono"><Link to={`/compras/${viewing.id}/recepcion?gr=${r.id}`}>{r.number}</Link></td>
                      <td className="muted">{r.receipt_date}{r.created_by_name ? ` · ${r.created_by_name}` : ''}</td>
                      <td style={{ fontSize: 13 }}>{r.is_service ? <span className="pill" style={{ fontSize: 10, marginRight: 6 }}>{t('Servicio')}</span> : null}{r.items.map((i) => `${i.quantity} × ${i.description}${(i.serials || []).length ? ` [S/N ${i.serials.map((s) => s.serial).join(', ')}]` : ''}`).join('; ')}{r.notes ? <div className="muted">{r.notes}</div> : null}</td>
                      <td style={{ fontSize: 13 }}>{r.bill ? <><Link to={`/cuentas-por-pagar?ver=${r.bill.id}`}>{r.bill.bill_number || `#${r.bill.id}`}</Link> · {fmt$(r.bill.amount)} <Pill value={r.bill.status} />{r.bill_covers ? <div className="muted" style={{ fontSize: 11 }}>{t('factura de toda la orden')}</div> : null}</> : <ReceiptBillAction po={viewing} receipt={r} onDone={(po) => { setViewing(po); load(); }} />}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          )}
          {viewing.bills && viewing.bills.length > 0 && (
            <>
              <p style={{ marginTop: 14, marginBottom: 4 }}><strong>{t('Cuentas por pagar de esta orden:')}</strong></p>
              <table>
                <thead><tr><th>{t('Factura')}</th><th>{t('Vence')}</th><th className="text-right">{t('Monto')}</th><th className="text-right">{t('Pagado')}</th><th className="text-right">{t('Saldo')}</th><th>{t('Estado')}</th></tr></thead>
                <tbody>
                  {viewing.bills.map((b) => (
                    <tr key={b.id}>
                      <td><Link to={`/cuentas-por-pagar?ver=${b.id}`}>{b.bill_number || `#${b.id}`}</Link></td>
                      <td className="muted">{b.due_date || '—'}</td>
                      <td className="text-right">{fmt$(b.amount)}</td><td className="text-right muted">{fmt$(b.paid)}</td><td className="text-right"><strong>{fmt$(b.balance)}</strong></td>
                      <td><Pill value={b.status} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          )}
          {viewing.attachments && viewing.attachments.length > 0 && (
            <>
              <p style={{ marginTop: 14, marginBottom: 4 }}><strong>{t('Archivos adjuntos:')}</strong></p>
              <div className="file-list">
                {viewing.attachments.map((a) => (
                  <div className="file-list-item" key={a.id}>
                    <a href={a.file_url} target="_blank" rel="noreferrer">{a.original_name || a.file_url.split('/').pop()}</a>
                  </div>
                ))}
              </div>
            </>
          )}
        </Modal>
      )}
    </>
  );
}
