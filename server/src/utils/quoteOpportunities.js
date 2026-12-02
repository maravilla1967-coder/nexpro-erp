// Toda cotización (orden de pedido NX-QT) tiene su oportunidad en el CRM, creada y mantenida
// automáticamente: el valor sigue al total de la cotización, al facturarse pasa a "ganado" y si se
// anula pasa a "perdido". Las etapas que Jorge mueva a mano (negociación, etc.) se respetan.
const { all, get, run, nowIso } = require('../../db');

const CANCEL = ['cancelado', 'cancelada', 'anulado', 'anulada'];
const PROB = { nuevo: 10, calificado: 25, propuesta: 50, negociacion: 75, ganado: 100, perdido: 0 };

function orderState(so) {
  if (so.invoiced || so.status === 'facturado') return 'ganado';
  if (CANCEL.includes(so.status)) return 'perdido';
  if (so.status === 'aprobado') return 'negociacion';
  return 'propuesta';
}

function titleFor(so) {
  if (so.request_subject && String(so.request_subject).trim()) return String(so.request_subject).trim().slice(0, 120);
  const m = /^Oportunidad:\s*(.+)$/m.exec(so.notes || '');
  if (m) return m[1].trim().slice(0, 120);
  const items = all('SELECT description FROM sales_order_items WHERE sales_order_id = ? ORDER BY id', [so.id]);
  if (items.length) {
    let t = String(items[0].description || '').split(/ — | · /)[0].trim();
    if (t.length > 90) t = t.slice(0, 87) + '…';
    return items.length > 1 ? `${t} (+${items.length - 1})` : t;
  }
  return `Cotización ${so.number}`;
}

function syncQuoteOpportunities(onlyOrderId) {
  const where = onlyOrderId ? 'WHERE so.id = ?' : '';
  const orders = all(
    `SELECT so.*, r.subject AS request_subject,
            (SELECT COALESCE(SUM(quantity * unit_price), 0) FROM sales_order_items i WHERE i.sales_order_id = so.id) AS total,
            EXISTS (SELECT 1 FROM invoices v WHERE v.sales_order_id = so.id AND v.status NOT IN ('anulada','cancelado')) AS invoiced
       FROM sales_orders so LEFT JOIN crm_requests r ON r.id = so.request_id ${where}`,
    onlyOrderId ? [onlyOrderId] : []
  );
  let created = 0; let updated = 0;
  for (const so of orders) {
    const total = Math.round(Number(so.total || 0) * 100) / 100;
    const target = orderState(so);
    const opp = get('SELECT * FROM opportunities WHERE sales_order_id = ? ORDER BY id LIMIT 1', [so.id]);
    if (!opp) {
      run(`INSERT INTO opportunities (customer_id, title, stage, value, probability, notes, sales_order_id, created_at, updated_at)
           VALUES (?,?,?,?,?,?,?,?,?)`,
        [so.customer_id, titleFor(so), target, total, PROB[target], `Creada automáticamente desde la cotización ${so.number}`,
          so.id, so.created_at || nowIso(), nowIso()]);
      created++;
      continue;
    }
    const upd = {};
    if (total > 0 && Math.abs((Number(opp.value) || 0) - total) > 0.005) upd.value = total;
    if (opp.customer_id !== so.customer_id) upd.customer_id = so.customer_id;
    let stage = opp.stage;
    if (target === 'ganado' || target === 'perdido') stage = target;
    else if (['nuevo', 'calificado'].includes(opp.stage)) stage = target;
    if (stage !== opp.stage) { upd.stage = stage; upd.probability = PROB[stage]; }
    else if (opp.probability == null) upd.probability = PROB[stage];
    const keys = Object.keys(upd);
    if (keys.length) {
      upd.updated_at = nowIso();
      run(`UPDATE opportunities SET ${Object.keys(upd).map((k) => `${k} = ?`).join(', ')} WHERE id = ?`, [...Object.values(upd), opp.id]);
      updated++;
    }
  }
  return { created, updated };
}

// Tras cualquier cambio en el ERP se resincroniza (son pocas cotizaciones; es instantáneo).
function syncAfterWrites(req, res, next) {
  if (req.method === 'GET' || req.method === 'HEAD') return next();
  res.on('finish', () => {
    if (res.statusCode >= 400) return;
    try { syncQuoteOpportunities(); } catch (e) { console.error('Sincronizar oportunidades:', e.message); }
  });
  next();
}

module.exports = { syncQuoteOpportunities, syncAfterWrites };
