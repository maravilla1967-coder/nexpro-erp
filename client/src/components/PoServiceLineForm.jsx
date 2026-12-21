import React, { useState } from 'react';
import { api } from '../api.js';
import { useI18n } from '../i18n.jsx';

// Agregar un servicio / mano de obra a una orden de compra ya recibida (ej. los $225 de mano de obra
// del taller, o el montaje que viene discriminado en la factura de un Versalift o un Load King).
// No entra al inventario: queda como recibido y suma al costo de la orden.
export default function PoServiceLineForm({ poId, services = [], bills = [], onAdded }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [serviceId, setServiceId] = useState('');
  const [description, setDescription] = useState('');
  const [quantity, setQuantity] = useState(1);
  const [unitCost, setUnitCost] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const liveBills = bills.filter((b) => b.status !== 'anulada');
  const [billMode, setBillMode] = useState(liveBills.length ? 'existente' : 'ninguna');
  const [billId, setBillId] = useState(liveBills.length ? String(liveBills[liveBills.length - 1].id) : '');
  const [billNumber, setBillNumber] = useState('');
  const [billDate, setBillDate] = useState(new Date().toISOString().slice(0, 10));
  function pickService(id) {
    setServiceId(id);
    const s = services.find((x) => String(x.id) === String(id));
    if (s && !description) setDescription(s.name);
  }
  async function save(e) {
    e.preventDefault(); e.stopPropagation();
    setBusy(true); setErr('');
    try {
      const po = await api.post(`/purchase-orders/${poId}/service-lines`, { lines: [{ serviceId: serviceId || null, description, quantity: Number(quantity) || 1, unitCost: Number(unitCost) || 0 }],
        bill: { mode: billMode, billId, billNumber, billDate } });
      setOpen(false); setServiceId(''); setDescription(''); setQuantity(1); setUnitCost('');
      onAdded && onAdded(po);
    } catch (ex) { setErr(ex.message); } finally { setBusy(false); }
  }
  if (!open) return <button type="button" className="btn btn-sm" style={{ marginTop: 8 }} onClick={() => setOpen(true)}>＋ {t('Agregar servicio / mano de obra')}</button>;
  return (
    <div className="vendor-po-box">
      <div style={{ fontWeight: 600, marginBottom: 6 }}>{t('Servicio / mano de obra del proveedor')}</div>
      <div style={{ display: 'grid', gridTemplateColumns: '1.2fr 2fr 80px 120px', gap: 8 }}>
        <select value={serviceId} onChange={(e) => pickService(e.target.value)}>
          <option value="">{t('— Servicio del catálogo (opcional) —')}</option>
          {services.filter((s) => s.active !== 0).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
        <input value={description} placeholder={t('Ej. Mano de obra instalación')} onChange={(e) => setDescription(e.target.value)} />
        <input type="number" step="0.01" value={quantity} onChange={(e) => setQuantity(e.target.value)} />
        <input type="number" step="0.01" value={unitCost} placeholder={t('Costo')} onChange={(e) => setUnitCost(e.target.value)} />
      </div>
      <div className="muted" style={{ fontSize: 12, marginTop: 4 }}>{t('No entra al inventario; queda recibido y suma al costo de la orden.')}</div>
      <div style={{ marginTop: 8, display: 'grid', gap: 4, fontSize: 13 }}>
        <strong>{t('¿Cómo lo factura el proveedor?')}</strong>
        {liveBills.length > 0 && (
          <label style={{ display: 'flex', gap: 6, alignItems: 'center' }}><input type="radio" style={{ width: 'auto' }} checked={billMode === 'existente'} onChange={() => setBillMode('existente')} />{t('Viene en la factura')}
            <select value={billId} onChange={(e) => setBillId(e.target.value)} disabled={billMode !== 'existente'} style={{ width: 'auto' }}>
              {liveBills.map((b) => <option key={b.id} value={b.id}>{b.bill_number || `#${b.id}`} · ${Number(b.amount).toFixed(2)}</option>)}
            </select>
            <span className="muted">{t('(se suma al monto)')}</span></label>
        )}
        <label style={{ display: 'flex', gap: 6, alignItems: 'center' }}><input type="radio" style={{ width: 'auto' }} checked={billMode === 'credito'} onChange={() => setBillMode('credito')} />{t('Factura aparte')}
          {billMode === 'credito' && <><input style={{ width: 160 }} placeholder={t('Número de factura')} value={billNumber} onChange={(e) => setBillNumber(e.target.value)} /><input style={{ width: 150 }} type="date" value={billDate} onChange={(e) => setBillDate(e.target.value)} /></>}</label>
        <label style={{ display: 'flex', gap: 6, alignItems: 'center' }}><input type="radio" style={{ width: 'auto' }} checked={billMode === 'ninguna'} onChange={() => setBillMode('ninguna')} />{t('Todavía no tengo la factura')}</label>
      </div>
      <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
        <button type="button" className="btn btn-sm btn-primary" disabled={busy || !description.trim()} onClick={save}>{t('Agregar')}</button>
        <button type="button" className="btn btn-sm" onClick={() => setOpen(false)}>{t('Cancelar')}</button>
      </div>
      {err && <div className="error-banner" style={{ marginTop: 6 }}>{err}</div>}
    </div>
  );
}
