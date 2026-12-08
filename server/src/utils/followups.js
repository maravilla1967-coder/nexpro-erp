const { all, get, run, nowIso } = require('../../db');

// Seguimiento automático de los correos que se envían desde el CRM.
//
// Cuando se envía un correo al cliente (cotización, seguimiento…) desde el Outlook conectado, el
// ERP abre un "seguimiento". Si el cliente no responde, le vuelve a escribir en el mismo hilo,
// cada vez con un enfoque distinto:
//   1. Revisión amable        — ¿lo recibió? ¿alguna duda?
//   2. Ayuda / valor          — podemos ajustar especificaciones, presupuesto o tiempos; llamada de 10 min
//   3. Una sola pregunta fácil — responda con un número (1 sigue interesado, 2 cambios, 3 más adelante, 4 no)
//   4. Cierre                 — cerramos el seguimiento por ahora, la puerta queda abierta
// Se detiene solo en cuanto hay algo concreto: el cliente responde (en el hilo o en un correo
// nuevo), llama o escribe y se registra en el CRM, la solicitud se gana / pierde / cierra, o la
// cotización se factura. Si después del último no hay respuesta, deja una tarea para llamarlo.
//
// Los correos salen en días hábiles, en horario de oficina de Miami.

const TZ = 'America/New_York';
// Días hábiles de espera antes de cada seguimiento (el último número es la espera final antes
// de dar el seguimiento por terminado sin respuesta)
const WAIT = [2, 3, 5, 7, 4];
const MAX_STEPS = 4;

// ---------- Horario de Miami ----------
function etParts(d) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: TZ, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', weekday: 'short',
  }).formatToParts(d).map((x) => [x.type, x.value]));
  return { y: +p.year, m: +p.month, d: +p.day, h: +p.hour, min: +p.minute, wd: p.weekday };
}
// Fecha UTC que corresponde a y-m-d hh:mm en Miami
function etToUtc(y, m, d, h, min) {
  let guess = Date.UTC(y, m - 1, d, h, min);
  for (let i = 0; i < 2; i += 1) {
    const p = etParts(new Date(guess));
    const shown = Date.UTC(p.y, p.m - 1, p.d, p.h, p.min);
    guess += Date.UTC(y, m - 1, d, h, min) - shown;
  }
  return new Date(guess);
}
// Fechas del ERP ('YYYY-MM-DD HH:MM:SS', UTC) o ISO → milisegundos
const ms = (s) => (s ? Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(s) ? s : `${String(s).replace(' ', 'T')}Z`) : NaN);
const isWeekend = (wd) => wd === 'Sat' || wd === 'Sun';

// N días hábiles después de `from`, a media mañana en Miami (9:30–10:10)
function nextBusinessMorning(from, days) {
  let p = etParts(from);
  let cursor = Date.UTC(p.y, p.m - 1, p.d, 12);
  let n = 0;
  while (n < days) {
    cursor += 86400000;
    const wd = new Date(cursor).getUTCDay();
    if (wd !== 0 && wd !== 6) n += 1;
  }
  const c = new Date(cursor);
  return etToUtc(c.getUTCFullYear(), c.getUTCMonth() + 1, c.getUTCDate(), 9, 30 + Math.floor(Math.random() * 40)).toISOString();
}
// ¿Es horario de oficina en Miami? (lunes a viernes, 8:00–18:00)
function officeHours(d = new Date()) {
  const p = etParts(d);
  return !isWeekend(p.wd) && p.h >= 8 && p.h < 18;
}

// ---------- Textos de cada seguimiento ----------
const SIGNATURE = {
  en: (user) => `Best regards,\n${user ? `${user}\n` : ''}Nexpro Trucks & Equipment Corp.\n7380 NW 77th CT, Miami, FL 33166\nTel: 786-631-5922 · Cell: 786-837-1612 · WhatsApp: 786-867-0496\ninfo@nexprotrucks.com · nexprotrucks.com`,
  es: (user) => `Cordial saludo,\n${user ? `${user}\n` : ''}Nexpro Trucks & Equipment Corp.\n7380 NW 77th CT, Miami, FL 33166\nTel: 786-631-5922 · Cel: 786-837-1612 · WhatsApp: 786-867-0496\ninfo@nexprotrucks.com · nexprotrucks.com`,
};
const firstName = (n) => String(n || '').trim().split(/\s+/)[0] || '';
const APPROACH = ['Revisión amable', 'Ayuda / ajustes', 'Pregunta fácil', 'Cierre'];

function whatWasSent(f, lang) {
  const so = f.sales_order_id ? get('SELECT number FROM sales_orders WHERE id = ?', [f.sales_order_id]) : null;
  const rq = f.request_id ? get('SELECT number, subject FROM crm_requests WHERE id = ?', [f.request_id]) : null;
  if (lang === 'es') {
    if (f.kind === 'cotizacion' && so) return `la cotización ${so.number}${rq ? ` (solicitud ${rq.number})` : ''}`;
    if (rq) return `su solicitud ${rq.number}${rq.subject ? ` — ${rq.subject}` : ''}`;
    return 'mi correo anterior';
  }
  if (f.kind === 'cotizacion' && so) return `quote ${so.number}${rq ? ` (request ${rq.number})` : ''}`;
  if (rq) return `your request ${rq.number}${rq.subject ? ` — ${rq.subject}` : ''}`;
  return 'my previous email';
}

// Texto del seguimiento número `step` (1..4), con un enfoque distinto cada vez
function followupText(f, step) {
  const lang = f.lang === 'es' ? 'es' : 'en';
  const user = f.user_id ? get('SELECT name FROM users WHERE id = ?', [f.user_id]) : null;
  const sig = SIGNATURE[lang](user && user.name);
  const name = firstName(f.contact_name);
  const thing = whatWasSent(f, lang);
  if (lang === 'es') {
    const hi = name ? `Hola ${name},` : 'Hola,';
    return [
      `${hi}\n\nQuería confirmar que recibió ${thing}. ¿Tuvo oportunidad de revisarla? Si algo no está claro o prefiere otra configuración, respóndame aquí mismo y lo ajusto.\n\n${sig}`,
      `${hi}\n\nLe escribo de nuevo sobre ${thing}. Muchos de nuestros clientes nos piden ajustar las especificaciones, el presupuesto o el tiempo de entrega antes de decidir, y con gusto lo hacemos también para usted.\n\nSi le queda más fácil, lo revisamos juntos en una llamada de 10 minutos. ¿Qué día y hora le sirven?\n\n${sig}`,
      `${hi}\n\nNo quiero llenarle el correo, así que una pregunta rápida sobre ${thing}. Basta con responder con el número:\n\n1. Sigo interesado — envíeme el siguiente paso\n2. Necesito cambios en la cotización o las especificaciones\n3. Ahora no — escríbame en unos meses\n4. Tomamos otra decisión\n\nCualquier respuesta nos ayuda a atenderle mejor.\n\n${sig}`,
      `${hi}\n\nComo no he recibido respuesta, voy a cerrar por ahora el seguimiento de ${thing} para no seguir escribiéndole. Si sus planes cambian o necesita algo más — equipos, servicio o repuestos — responda este correo o llame al 786-631-5922 y lo retomamos de inmediato.\n\nGracias por tener en cuenta a Nexpro.\n\n${sig}`,
    ][step - 1];
  }
  const hi = name ? `Hi ${name},` : 'Hello,';
  return [
    `${hi}\n\nI wanted to make sure you received ${thing}. Did you have a chance to review it? If anything is unclear or you would prefer a different configuration, just reply here and I will take care of it.\n\n${sig}`,
    `${hi}\n\nFollowing up on ${thing}. Many of our customers ask us to adjust the specs, the budget or the delivery time before they decide, and we are happy to do the same for you.\n\nIf it is easier, we can go over it together in a quick 10-minute call. What day and time work for you?\n\n${sig}`,
    `${hi}\n\nI don't want to fill your inbox, so here is one quick question about ${thing}. Just reply with the number:\n\n1. Still interested — send me the next step\n2. I need changes to the quote or the specs\n3. Not right now — check back in a few months\n4. We went in another direction\n\nAny answer helps us serve you better.\n\n${sig}`,
    `${hi}\n\nSince I haven't heard back, I will close the follow-up on ${thing} for now so I don't keep writing. If your plans change or you need anything else — equipment, service or parts — just reply to this email or call 786-631-5922 and we will pick it up right away.\n\nThank you for considering Nexpro.\n\n${sig}`,
  ][step - 1];
}

// ---------- Registro en el CRM ----------
function requestNumber(f) {
  const r = f.request_id ? get('SELECT number FROM crm_requests WHERE id = ?', [f.request_id]) : null;
  return r ? `${r.number}: ` : '';
}
function logActivity(f, { type = 'nota', subject, notes, direction = null, done = 1, dueDate = null, msg = null }) {
  if (!f.customer_id) return;
  run(`INSERT INTO activities (customer_id, type, subject, notes, done, due_date, request_id, direction, created_by, occurred_at, msg_to, msg_subject, msg_body)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  [f.customer_id, type, `${requestNumber(f)}${subject}`, notes || null, done, dueDate, f.request_id || null, direction, f.user_id || null, nowIso(),
    msg ? msg.to : null, msg ? msg.subject : null, msg ? msg.body : null]);
}

// ---------- Inicio ----------
function startFollowup({ userId, customerId, requestId, kind, lang, to, contactName, subject, conversationId }) {
  const rq = requestId ? get('SELECT id, customer_id, sales_order_id, contact_id FROM crm_requests WHERE id = ?', [requestId]) : null;
  const cid = Number(customerId) || (rq && rq.customer_id) || null;
  if (!cid) return null;
  const cust = get('SELECT preferred_language FROM customers WHERE id = ?', [cid]);
  let contact = contactName;
  if (!contact && rq && rq.contact_id) { const k = get('SELECT name FROM contacts WHERE id = ?', [rq.contact_id]); contact = k && k.name; }
  const toAddr = (Array.isArray(to) ? to : [to]).filter(Boolean).join(', ');
  // Un solo seguimiento activo por solicitud y destinatario: el nuevo correo lo reemplaza
  if (rq) {
    run(`UPDATE mail_followups SET status = 'reemplazado', stop_reason = 'Se envió un correo nuevo', updated_at = ? WHERE request_id = ? AND status IN ('activo','pausado')`, [nowIso(), rq.id]);
  }
  const id = run(`INSERT INTO mail_followups (user_id, customer_id, request_id, sales_order_id, kind, lang, to_addr, contact_name, subject, conversation_id, max_steps, status, next_at, last_sent_at)
                  VALUES (?,?,?,?,?,?,?,?,?,?,?,'activo',?,?)`,
  [userId, cid, rq ? rq.id : null, rq ? rq.sales_order_id : null, kind || 'seguimiento', (lang || (cust && cust.preferred_language) || 'en') === 'es' ? 'es' : 'en',
    toAddr, contact || null, subject || null, conversationId || null, MAX_STEPS, nextBusinessMorning(new Date(), WAIT[0]), nowIso()]).lastInsertRowid;
  const f = get('SELECT * FROM mail_followups WHERE id = ?', [id]);
  logActivity(f, { subject: `Seguimiento automático activado (${MAX_STEPS} correos si no responde)`, notes: `Primer seguimiento: ${f.next_at.slice(0, 10)}` });
  return { id, nextAt: f.next_at };
}

// ---------- ¿Ya hay algo concreto? (sin consultar Outlook) ----------
function concreteInCrm(f) {
  if (f.request_id) {
    const r = get('SELECT status, sales_order_id FROM crm_requests WHERE id = ?', [f.request_id]);
    if (!r) return 'La solicitud se eliminó';
    if (['ganada', 'perdida', 'cerrada'].includes(r.status)) return `La solicitud quedó ${r.status}`;
    const soId = r.sales_order_id || f.sales_order_id;
    if (soId) {
      const inv = get("SELECT number FROM invoices WHERE sales_order_id = ? AND status NOT IN ('anulada','cancelado') LIMIT 1", [soId]);
      if (inv) return `La cotización se facturó (${inv.number})`;
      const so = get('SELECT status FROM sales_orders WHERE id = ?', [soId]);
      if (so && ['aprobado', 'facturado', 'aprobada', 'facturada'].includes(so.status)) return `La cotización quedó ${so.status}`;
    }
  }
  // El cliente llamó, escribió o vino y quedó registrado en el CRM después del correo
  const inbound = get(`SELECT type, subject FROM activities WHERE customer_id = ? AND direction = 'entrante'
                       AND COALESCE(occurred_at, created_at) > ? ORDER BY COALESCE(occurred_at, created_at) LIMIT 1`, [f.customer_id, f.started_at]);
  if (inbound) return `El cliente se comunicó (${inbound.type}): ${inbound.subject}`;
  return null;
}

function stop(f, status, reason, extra = {}) {
  run(`UPDATE mail_followups SET status = ?, stop_reason = ?, reply_at = COALESCE(?, reply_at), reply_from = COALESCE(?, reply_from), reply_preview = COALESCE(?, reply_preview),
       next_at = NULL, last_error = NULL, updated_at = ? WHERE id = ?`,
  [status, reason, extra.at || null, extra.from || null, extra.preview || null, nowIso(), f.id]);
}

// Respuesta del cliente encontrada en Outlook: se detiene y se deja la tarea de contestarle
function onReply(f, reply) {
  stop(f, 'respondido', 'El cliente respondió el correo', reply);
  logActivity(f, { type: 'email', direction: 'entrante', subject: `Respuesta del cliente (${reply.from})`, notes: reply.preview, msg: { to: null, subject: f.subject, body: reply.preview } });
  logActivity(f, { type: 'tarea', done: 0, dueDate: nowIso().slice(0, 10), subject: 'Contestar al cliente: respondió el correo (seguimiento detenido)', notes: reply.preview });
}

// ---------- Ciclo: revisar respuestas y enviar los seguimientos que tocan ----------
let running = false;
async function runFollowups({ force = false, onlyId = null } = {}) {
  if (running) return { skipped: true };
  running = true;
  const mail = require('../routes/mail');
  const out = { checked: 0, replied: 0, sent: 0, closed: 0, errors: 0 };
  try {
    const list = all(`SELECT * FROM mail_followups WHERE status = 'activo' ${onlyId ? 'AND id = ?' : ''} ORDER BY next_at`, onlyId ? [onlyId] : []);
    for (const f of list) {
      out.checked += 1;
      const now = new Date();
      const due = force || (f.next_at && ms(f.next_at) <= now.getTime());
      // Revisar respuestas: cuando toca enviar, o cada hora para avisar pronto
      const checkNow = due || !f.last_checked_at || now.getTime() - ms(f.last_checked_at) > 3600000;
      if (!checkNow) continue;

      const reason = concreteInCrm(f);
      if (reason) { stop(f, 'detenido', reason); logActivity(f, { subject: `Seguimiento automático detenido: ${reason}` }); out.closed += 1; continue; }

      let reply = null;
      try {
        reply = await mail.findReply(f.user_id, { conversationId: f.conversation_id, to: f.to_addr.split(/,\s*/), since: f.started_at });
      } catch (e) {
        // Sin poder ver las respuestas no se envía nada (para no escribirle a quien ya contestó)
        run("UPDATE mail_followups SET status = CASE WHEN ? THEN 'pausado' ELSE status END, last_error = ?, last_checked_at = ?, updated_at = ? WHERE id = ?",
          [e.needsConnect ? 1 : 0, e.message, nowIso(), nowIso(), f.id]);
        if (e.needsConnect) logActivity(f, { type: 'tarea', done: 0, dueDate: nowIso().slice(0, 10), subject: 'Seguimiento automático en pausa: vuelve a conectar tu Outlook', notes: e.message });
        out.errors += 1;
        continue;
      }
      run('UPDATE mail_followups SET last_checked_at = ?, last_error = NULL WHERE id = ?', [nowIso(), f.id]);
      if (reply) { onReply(f, reply); out.replied += 1; continue; }
      if (!due) continue;
      if (!force && !officeHours(now)) continue;

      // Ya se enviaron todos: se cierra sin respuesta y se deja la tarea de llamar
      if (f.step >= f.max_steps) {
        stop(f, 'sin_respuesta', `Sin respuesta después de ${f.max_steps} seguimientos`);
        logActivity(f, { type: 'tarea', done: 0, dueDate: nowIso().slice(0, 10), subject: `Llamar al cliente: no respondió ${f.max_steps} correos de seguimiento`, notes: f.to_addr });
        out.closed += 1;
        continue;
      }

      const step = f.step + 1;
      const body = followupText(f, step);
      try {
        const r = await mail.sendFollowupMail(f.user_id, { to: f.to_addr.split(/,\s*/), subject: f.subject, body, conversationId: f.conversation_id });
        run('UPDATE mail_followups SET step = ?, last_sent_at = ?, next_at = ?, updated_at = ? WHERE id = ?',
          [step, nowIso(), nextBusinessMorning(now, WAIT[step]), nowIso(), f.id]);
        logActivity(f, { type: 'email', direction: 'saliente', subject: `Seguimiento automático ${step}/${f.max_steps} (${APPROACH[step - 1]}) enviado a ${f.to_addr}${r.threaded ? '' : ' (correo nuevo)'}`,
          notes: body, msg: { to: f.to_addr, subject: `RE: ${f.subject || ''}`, body } });
        out.sent += 1;
      } catch (e) {
        run("UPDATE mail_followups SET status = CASE WHEN ? THEN 'pausado' ELSE status END, last_error = ?, updated_at = ? WHERE id = ?", [e.needsConnect ? 1 : 0, e.message, nowIso(), f.id]);
        out.errors += 1;
      }
    }
  } finally { running = false; }
  return out;
}

function startScheduler() {
  if (process.env.FOLLOWUPS_DISABLED === '1') return;
  const tick = () => runFollowups().then((r) => { if (r.sent || r.replied || r.closed || r.errors) console.log('Seguimientos:', JSON.stringify(r)); }).catch((e) => console.error('Seguimientos:', e.message));
  setTimeout(tick, 60000);
  setInterval(tick, 10 * 60000);
}

module.exports = { startFollowup, runFollowups, startScheduler, followupText, nextBusinessMorning, officeHours, APPROACH, MAX_STEPS };
