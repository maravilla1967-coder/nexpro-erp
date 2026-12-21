import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api.js';
import Pill from './Pill.jsx';
import SearchPicker from './SearchPicker.jsx';
import { useI18n } from '../i18n.jsx';

const money = (n) => `$${Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

// Orden de compra al proveedor (taller externo) que hace el trabajo de esta orden de trabajo.
// Se genera sola al guardar una orden asignada a un proveedor; desde aquí se ve el costo
// (pedido / facturado / pagado) y se puede actualizar mientras siga en borrador.
// onChanged(wo, { reload }) — reload=true cuando se trajeron líneas: el formulario debe recargarse.
export default function VendorPoPanel({ wo, assignedToSupplier, onChanged }) {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [linking, setLinking] = useState(false);
  const [options, setOptions] = useState(null);
  const [pick, setPick] = useState('');
  const [importItems, setImportItems] = useState(true);
  const [msg, setMsg] = useState('');
  if (!wo) {
    return assignedToSupplier ? (
      <div className="vendor-po-box muted">🧾 {t('Al crear la orden se genera la orden de compra al proveedor (borrador) ligada al VIN y a los seriales.')}</div>
    ) : null;
  }
  const pos = wo.purchase_orders || [];
  async function openLink(e) {
    e.preventDefault(); e.stopPropagation();
    setLinking(true); setErr(''); setMsg('');
    if (!options) {
      try { setOptions(await api.get(`/work-orders/${wo.id}/linkable-purchase-orders`)); } catch (ex) { setErr(ex.message); }
    }
  }
  async function link(e) {
    e.preventDefault(); e.stopPropagation();
    if (!pick) return;
    setBusy(true); setErr('');
    try {
      const chosen = (options || []).find((o) => String(o.id) === String(pick));
      const move = !!(chosen && chosen.work_order_id);
      if (move && !window.confirm(`${t('La OC')} ${chosen.number} ${t('está vinculada a la orden de trabajo')} ${chosen.other_wo_number}. ${t('¿Moverla a esta orden de trabajo?')}`)) { setBusy(false); return; }
      const r = await api.post(`/work-orders/${wo.id}/link-purchase-order`, { purchaseOrderId: Number(pick), importItems, move });
      setLinking(false); setPick(''); setOptions(null);
      setMsg(importItems ? `${t('Orden de compra vinculada.')} ${r.imported} ${t('línea(s) agregadas a la orden de trabajo, a costo: ajusta el precio de venta.')}` : t('Orden de compra vinculada.'));
      onChanged && onChanged(r.workOrder, { reload: importItems && r.imported > 0 });
    } catch (ex) { setErr(ex.message); } finally { setBusy(false); }
  }
  async function bringLines(e, p) {
    e.preventDefault(); e.stopPropagation();
    setBusy(true); setErr(''); setMsg('');
    try {
      const r = await api.post(`/work-orders/${wo.id}/link-purchase-order`, { purchaseOrderId: p.id, importItems: true });
      setMsg(`${r.imported} ${t('línea(s) agregadas a la orden de trabajo, a costo: ajusta el precio de venta.')}`);
      onChanged && onChanged(r.workOrder, { reload: r.imported > 0 });
    } catch (ex) { setErr(ex.message); } finally { setBusy(false); }
  }
  async function unlink(e, p) {
    e.preventDefault(); e.stopPropagation();
    if (!window.confirm(`${t('¿Desvincular la orden de compra')} ${p.number}? ${t('Las líneas que ya se trajeron se quedan en la orden de trabajo.')}`)) return;
    try { const r = await api.post(`/work-orders/${wo.id}/unlink-purchase-order`, { purchaseOrderId: p.id }); onChanged && onChanged(r.workOrder, {}); } catch (ex) { setErr(ex.message); }
  }
  if (!assignedToSupplier && pos.length === 0) return null;
  const linkBox = linking ? (
    <div style={{ marginTop: 8, display: 'grid', gap: 6 }}>
      {options === null ? <span className="muted">{t('Cargando…')}</span> : (
        <SearchPicker value={pick} onChange={setPick} placeholder={t('Busca por número de OC, proveedor, VIN o artículo…')}
          options={options.map((o) => ({ value: o.id, label: `OC ${o.number} · ${o.supplier_name || ''} · ${money(o.total)} · ${t(o.status)}${o.work_order_id ? ` · → ${o.other_wo_number}` : ''}${o.is_warranty ? ` · ${t('garantía')}` : ''}`,
            group: o.work_order_id ? `${t('Vinculada a otra OT')} (${o.other_wo_number})` : o.rank === 2 ? t('Del mismo vehículo') : o.rank === 1 ? t('Del mismo proveedor') : t('Otras'),
            hint: `${o.vehicle_vin || ''} ${o.items_text || ''}` }))} />
      )}
      <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 13 }}>
        <input type="checkbox" checked={importItems} onChange={(e) => setImportItems(e.target.checked)} style={{ width: 'auto' }} />
        {t('Traer sus líneas a esta orden de trabajo (partes con sus seriales y servicios / mano de obra)')}
      </label>
      <div style={{ display: 'flex', gap: 8 }}>
        <button type="button" className="btn btn-sm btn-primary" disabled={!pick || busy} onClick={link}>{t('Vincular')}</button>
        <button type="button" className="btn btn-sm" onClick={(e) => { e.preventDefault(); setLinking(false); }}>{t('Cancelar')}</button>
      </div>
      {importItems && <span className="muted" style={{ fontSize: 12 }}>{t('Guarda antes los cambios que tengas en el formulario: al traer las líneas la orden se recarga.')}</span>}
    </div>
  ) : null;
  const po = pos[pos.length - 1];
  const cost = pos.reduce((s, p) => s + Number(p.total || 0), 0);
  async function sync(e) {
    e.preventDefault(); e.stopPropagation();
    setBusy(true); setErr('');
    try { const r = await api.post(`/work-orders/${wo.id}/purchase-order`, {}); onChanged && onChanged(r.workOrder); }
    catch (ex) { setErr(ex.message); } finally { setBusy(false); }
  }
  return (
    <div className="vendor-po-box">
      <div style={{ fontWeight: 600, marginBottom: 6 }}>🧾 {t('Orden de compra al proveedor')}</div>
      {pos.length === 0 ? (
        <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
          <span className="muted">{t('Todavía no hay orden de compra para este trabajo.')}</span>
          <button type="button" className="btn btn-sm" disabled={busy} onClick={sync}>{t('Generar orden de compra')}</button>
          <button type="button" className="btn btn-sm" disabled={busy} onClick={openLink}>🔗 {t('Vincular orden de compra existente')}</button>
        </div>
      ) : (
        <>
          {pos.map((p) => (
            <div key={p.id} style={{ display: 'flex', gap: 16, flexWrap: 'wrap', alignItems: 'center', fontSize: 14 }}>
              <Link to={`/compras?ver=${p.id}`}><strong>OC {p.number}</strong></Link>
              <Pill value={p.status} />
              <span className="muted">{p.supplier_name}</span>
              <span>{t('Pedido')}: <strong>{money(p.total)}</strong></span>
              <span>{t('Facturado')}: {money(p.billed)}</span>
              <span>{t('Pagado')}: {money(p.paid)}</span>
              {p.new_lines > 0 && <button type="button" className="btn btn-sm btn-primary" disabled={busy} onClick={(e) => bringLines(e, p)}>⬇ {t('Traer')} {p.new_lines} {t('línea(s) de la OC')}</button>}
              <button type="button" className="link-btn" onClick={(e) => unlink(e, p)}>{t('Desvincular')}</button>
            </div>
          ))}
          <div style={{ marginTop: 6, fontSize: 14 }}>
            {t('Costo del proveedor')}: <strong>{money(cost)}</strong> · {t('Total de la orden de trabajo')}: <strong>{money(wo.total)}</strong> · {t('Margen')}: <strong style={{ color: wo.total - cost < 0 ? '#b91c1c' : '#15803d' }}>{money(wo.total - cost)}</strong>
          </div>
          {po && !po.in_sync && (
            <div style={{ marginTop: 6, display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
              {po.editable ? (
                <>
                  <span style={{ color: '#9a3412', fontSize: 13 }}>{t('La orden de trabajo cambió y la orden de compra no.')}</span>
                  <button type="button" className="btn btn-sm" disabled={busy} onClick={sync}>{t('Actualizar orden de compra')}</button>
                </>
              ) : (
                <span style={{ color: '#9a3412', fontSize: 13 }}>{t('La orden de trabajo cambió; la orden de compra ya fue enviada, recibida o facturada: ajústala en Órdenes de compra.')}</span>
              )}
            </div>
          )}
        </>
      )}
      {pos.length > 0 && !linking && <button type="button" className="link-btn" style={{ marginTop: 6 }} onClick={openLink}>🔗 {t('Vincular otra orden de compra')}</button>}
      {linkBox}
      {msg && <div style={{ marginTop: 6, color: '#15803d', fontSize: 13 }}>{msg}</div>}
      {err && <div className="error-banner" style={{ marginTop: 6 }}>{err}</div>}
    </div>
  );
}
