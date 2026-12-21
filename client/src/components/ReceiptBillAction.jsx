import React, { useState } from 'react';
import { api } from '../api.js';
import { useI18n } from '../i18n.jsx';

const fmt$ = (n) => `$${Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const today = () => new Date().toISOString().slice(0, 10);

// Recepción sin factura (p. ej. la mano de obra que se agregó después): sumarla a una factura del
// proveedor que ya existe en la orden, o registrar una factura nueva por su valor.
export default function ReceiptBillAction({ po, receipt, onDone }) {
  const { t } = useI18n();
  const bills = (po.bills || []).filter((b) => b.status !== 'anulada');
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState(bills.length ? 'existente' : 'credito');
  const [billId, setBillId] = useState(bills.length ? String(bills[bills.length - 1].id) : '');
  const [billNumber, setBillNumber] = useState('');
  const [billDate, setBillDate] = useState(today());
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  if (!open) return <><span className="muted">{t('sin factura')}</span> · <button type="button" className="link-btn" onClick={() => setOpen(true)}>{t('Facturar')}</button></>;
  async function save() {
    setBusy(true); setErr('');
    try { onDone(await api.post(`/purchase-orders/${po.id}/receipts/${receipt.id}/bill`, { mode, billId, billNumber, billDate })); setOpen(false); }
    catch (ex) { setErr(ex.message); } finally { setBusy(false); }
  }
  return (
    <div style={{ display: 'grid', gap: 6, minWidth: 240 }}>
      {bills.length > 0 && (
        <label style={{ display: 'flex', gap: 6, alignItems: 'center' }}><input type="radio" style={{ width: 'auto' }} checked={mode === 'existente'} onChange={() => setMode('existente')} />{t('Viene en la factura')}
          <select value={billId} onChange={(e) => setBillId(e.target.value)} disabled={mode !== 'existente'} style={{ width: 'auto' }}>
            {bills.map((b) => <option key={b.id} value={b.id}>{b.bill_number || `#${b.id}`} · {fmt$(b.amount)}</option>)}
          </select></label>
      )}
      <label style={{ display: 'flex', gap: 6, alignItems: 'center' }}><input type="radio" style={{ width: 'auto' }} checked={mode === 'credito'} onChange={() => setMode('credito')} />{t('Factura aparte')}</label>
      {mode === 'credito' && (
        <div style={{ display: 'flex', gap: 6 }}>
          <input placeholder={t('Número de factura')} value={billNumber} onChange={(e) => setBillNumber(e.target.value)} />
          <input type="date" value={billDate} onChange={(e) => setBillDate(e.target.value)} />
        </div>
      )}
      {mode === 'existente' && <span className="muted" style={{ fontSize: 12 }}>{t('Se suma su valor al monto de esa factura (queda con saldo si ya estaba pagada).')}</span>}
      <div style={{ display: 'flex', gap: 6 }}>
        <button type="button" className="btn btn-sm btn-primary" disabled={busy || (mode === 'existente' && !billId)} onClick={save}>{t('Guardar')}</button>
        <button type="button" className="btn btn-sm" onClick={() => setOpen(false)}>{t('Cancelar')}</button>
      </div>
      {err && <div className="error-banner">{err}</div>}
    </div>
  );
}
