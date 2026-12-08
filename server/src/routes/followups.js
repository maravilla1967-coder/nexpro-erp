const express = require('express');
const { all, get, run, nowIso } = require('../../db');
const { runFollowups, followupText, approachFor } = require('../utils/followups');

// Seguimientos automáticos de correo (ver utils/followups.js)
const router = express.Router();

const SELECT = `SELECT f.*, c.name AS customer_name, r.number AS request_number, r.subject AS request_subject, u.name AS user_name
                FROM mail_followups f LEFT JOIN customers c ON c.id = f.customer_id LEFT JOIN crm_requests r ON r.id = f.request_id
                LEFT JOIN users u ON u.id = f.user_id`;
function decorate(f) {
  if (!f) return f;
  const next = f.step < f.max_steps ? f.step + 1 : null;
  return { ...f, next_step: next, next_approach: next ? approachFor(f, next) : null };
}

router.get('/', (req, res) => {
  const s = String(req.query.status || 'activos');
  const where = s === 'activos' ? "WHERE f.status IN ('activo','pausado','pospuesto')" : s === 'todos' ? '' : 'WHERE f.status = ?';
  res.json(all(`${SELECT} ${where} ORDER BY CASE f.status WHEN 'activo' THEN 0 WHEN 'pausado' THEN 1 WHEN 'pospuesto' THEN 2 ELSE 3 END, COALESCE(f.next_at, f.updated_at) DESC LIMIT 300`,
    where.includes('?') ? [s] : []).map(decorate));
});

router.get('/by-request/:requestId', (req, res) => {
  res.json(all(`${SELECT} WHERE f.request_id = ? ORDER BY f.id DESC`, [req.params.requestId]).map(decorate));
});

// Texto del próximo correo de seguimiento (para revisarlo antes de que salga)
router.get('/:id/preview', (req, res) => {
  const f = get('SELECT * FROM mail_followups WHERE id = ?', [req.params.id]);
  if (!f) return res.status(404).json({ error: 'Seguimiento no encontrado' });
  if (f.step >= f.max_steps) return res.json({ step: null, body: null });
  res.json({ step: f.step + 1, approach: approachFor(f, f.step + 1), to: f.to_addr, subject: `RE: ${f.subject || ''}`, body: followupText(f, f.step + 1) });
});

function setStatus(id, status, reason) {
  run('UPDATE mail_followups SET status = ?, stop_reason = COALESCE(?, stop_reason), updated_at = ? WHERE id = ?', [status, reason || null, nowIso(), id]);
  return decorate(get(`${SELECT} WHERE f.id = ?`, [id]));
}

router.post('/:id/pause', (req, res) => res.json(setStatus(req.params.id, 'pausado', 'Pausado a mano')));
router.post('/:id/resume', (req, res) => {
  const f = get('SELECT * FROM mail_followups WHERE id = ?', [req.params.id]);
  if (!f) return res.status(404).json({ error: 'Seguimiento no encontrado' });
  // Si la fecha ya pasó, sale en la próxima revisión (en horario de oficina)
  run("UPDATE mail_followups SET status = 'activo', stop_reason = NULL, last_error = NULL, updated_at = ? WHERE id = ?", [nowIso(), f.id]);
  res.json(decorate(get(`${SELECT} WHERE f.id = ?`, [f.id])));
});
router.post('/:id/stop', (req, res) => {
  const user = req.user ? req.user.name : '';
  const out = setStatus(req.params.id, 'detenido', `Detenido a mano${user ? ` por ${user}` : ''}`);
  run('UPDATE mail_followups SET next_at = NULL WHERE id = ?', [req.params.id]);
  res.json(out);
});

// Revisar respuestas y enviar ya el próximo seguimiento (sin esperar la fecha ni el horario)
router.post('/:id/send-now', async (req, res) => {
  const f = get('SELECT * FROM mail_followups WHERE id = ?', [req.params.id]);
  if (!f) return res.status(404).json({ error: 'Seguimiento no encontrado' });
  if (f.status === 'pausado') run("UPDATE mail_followups SET status = 'activo' WHERE id = ?", [f.id]);
  else if (!['activo', 'pospuesto'].includes(f.status)) return res.status(400).json({ error: 'Este seguimiento ya terminó.' });
  try {
    const r = await runFollowups({ force: true, onlyId: f.id });
    if (r.skipped) return res.status(409).json({ error: 'Se están revisando los seguimientos en este momento; intenta en un minuto.' });
    res.json({ result: r, followup: decorate(get(`${SELECT} WHERE f.id = ?`, [f.id])) });
  } catch (e) { res.status(502).json({ error: e.message }); }
});

// Revisar todos ahora (respuestas + los que ya tocan)
router.post('/run', async (req, res) => {
  try { res.json(await runFollowups()); } catch (e) { res.status(502).json({ error: e.message }); }
});

module.exports = router;
