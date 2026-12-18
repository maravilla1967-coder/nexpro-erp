import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api.js';
import Pill from './Pill.jsx';
import { useI18n } from '../i18n.jsx';

const money = (n) => `$${Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

// Orden de compra al proveedor (taller externo) que hace el trabajo de esta orden de trabajo.
// Se genera sola al guardar una orden asignada a un proveedor; desde aquí se ve el costo
// (pedido / facturado / pagado) y se puede actualizar mientras siga en borrador.
export default function VendorPoPanel({ wo, assignedToSupplier, onChanged }) {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  if (!wo) {
    return assignedToSupplier ? (
      <div className="vendor-po-box muted">🧾 {t('Al crear la orden se genera la orden de compra al proveedor (borrador) ligada al VIN y a los seriales.')}</div>
    ) : null;
  }
  const pos = wo.purchase_orders || [];
  if (!assignedToSupplier && pos.length === 0) return null;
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
          <span className="muted" style={{ fontSize: 12 }}>{t('Guarda primero los cambios del proveedor y los servicios.')}</span>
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
      {err && <div className="error-banner" style={{ marginTop: 6 }}>{err}</div>}
    </div>
  );
}
