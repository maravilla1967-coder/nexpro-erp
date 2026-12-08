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
function approachFor(f, step) {
  if (f.kind === 'espera_po') return step === 1 ? 'Recordar aprobación / PO' : 'Cierre';
  if (f.kind === 'espera_cambios') return step === 1 ? 'Recordar cambios' : 'Cierre';
  if (f.kind === 'reactivacion' && step === 1) return 'Retomar después de unos meses';
  return APPROACH[step - 1];
}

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
  // Después de "1 interesado" o "2 cambios": un recordatorio puntual y luego el cierre
  if (f.kind === 'espera_po' || f.kind === 'espera_cambios') {
    if (step === 1) {
      const po = f.kind === 'espera_po';
      return lang === 'es'
        ? `${name ? `Hola ${name},` : 'Hola,'}\n\n${po ? `Le recuerdo que para avanzar con ${thing} solo necesitamos su aprobación por escrito o la orden de compra (PO). ¿Le ayudo con algo para poder enviarla?` : `Quedo atento a los cambios que quiere en ${thing} (especificaciones, presupuesto o tiempo de entrega) para enviarle la versión actualizada.`}\n\n${sig}`
        : `${name ? `Hi ${name},` : 'Hello,'}\n\n${po ? `Just a reminder: to move forward with ${thing} we only need your written approval or the purchase order (PO). Is there anything I can help with so you can send it?` : `I am waiting for the changes you would like on ${thing} (specs, budget or delivery time) so I can send you the updated version.`}\n\n${sig}`;
    }
    step = 4;
  }
  if (f.kind === 'reactivacion' && step === 1) {
    return lang === 'es'
      ? `${name ? `Hola ${name},` : 'Hola,'}\n\nHace unos meses me pidió que le escribiera más adelante sobre ${thing}. ¿Es un buen momento para retomarlo? Si quiere, le envío la información actualizada con precios y tiempos de entrega de hoy.\n\n${sig}`
      : `${name ? `Hi ${name},` : 'Hello,'}\n\nA few months ago you asked me to check back with you about ${thing}. Is this a good time to pick it up again? If you like, I can send you updated information with today's pricing and delivery times.\n\n${sig}`;
  }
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
    run(`UPDATE mail_followups SET status = 'reemplazado', stop_reason = 'Se envió un correo nuevo', updated_at = ? WHERE request_id = ? AND status IN ('activo','pausado','pospuesto')`, [nowIso(), rq.id]);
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
                       AND subject NOT LIKE '%Respuesta del cliente (%'
                       AND COALESCE(occurred_at, created_at) > ? ORDER BY COALESCE(occurred_at, created_at) LIMIT 1`, [f.customer_id, f.started_at]);
  if (inbound) return `El cliente se comunicó (${inbound.type}): ${inbound.subject}`;
  return null;
}

function stop(f, status, reason, extra = {}) {
  run(`UPDATE mail_followups SET status = ?, stop_reason = ?, reply_at = COALESCE(?, reply_at), reply_from = COALESCE(?, reply_from), reply_preview = COALESCE(?, reply_preview),
       next_at = NULL, last_error = NULL, updated_at = ? WHERE id = ?`,
  [status, reason, extra.at || null, extra.from || null, extra.preview || null, nowIso(), f.id]);
}

// ---------- Respuesta del cliente: el ERP actúa solo ----------
// Se lee la primera línea de la respuesta. Si es una de las opciones del correo 3 (o una frase
// equivalente), el ERP contesta y actúa sin intervención:
//   1 sigue interesado → pide la aprobación / orden de compra para avanzar
//   2 cambios          → pregunta qué cambiar y sigue pendiente de su respuesta
//   3 más adelante     → lo vuelve a contactar solo en 3 meses
//   4 otra decisión    → agradece y marca la solicitud como perdida
// Cualquier otra respuesta (una pregunta, un precio…) necesita una persona: se detiene y se avisa.
const REACTIVATE_DAYS = 63; // ≈ 3 meses en días hábiles

// Primera línea con contenido (sin saludo tipo "Hola Jorge," / "Hi," ni texto citado)
function firstLine(text) {
  return String(text || '').split(/\r?\n/).map((x) => x.trim())
    .find((x) => x && !/^>/.test(x) && !/^(hola|hi|hello|hey|dear|estimad[oa]|buen(os|as)? (d[ií]as|tardes|noches)|good (morning|afternoon|evening))\b[^.?!]{0,40}[,:!]?$/i.test(x)) || '';
}
function classifyReply(text) {
  const all = String(text || '').split(/\n(?:-{2,}|_{2,}|From:|De:|On .+wrote:|El .+escribió:)/)[0].slice(0, 300);
  // Si pregunta algo, contesta una persona (no se responde en automático encima de una pregunta)
  if (all.includes('?')) return null;
  const line = firstLine(all);
  const num = line.match(/^(?:opci[oó]n|option|#|n[uú]mero|number)?\s*([1-4])(?:[\s.)\-:,!]|$)/i);
  if (num) return Number(num[1]);
  if (/no (nos |me )?interesa|not interested|(went|go|going) (in |with )?(another|a different) (direction|option|vendor)|otra decisi[oó]n|ya compramos|already (bought|purchased)|no gracias|no thanks/i.test(all)) return 4;
  if (/m[aá]s adelante|ahora no|not (right )?now|in a few months|en unos meses|next year|el pr[oó]ximo a[nñ]o|check back later/i.test(all)) return 3;
  if (/^(s[ií],? )?(me|nos) interesa|^seguimos interesados|still interested|^(yes|s[ií])[,.!]? (we are |I am |I'm |we're )?interested|send (me )?the next step|let'?s (move|go) forward/i.test(line)) return 1;
  return null;
}

const OUTCOME = { 1: 'interesado', 2: 'cambios', 3: 'mas_adelante', 4: 'perdido' };
function autoAnswer(f, choice) {
  const lang = f.lang === 'es' ? 'es' : 'en';
  const user = f.user_id ? get('SELECT name FROM users WHERE id = ?', [f.user_id]) : null;
  const sig = SIGNATURE[lang](user && user.name);
  const name = firstName(f.contact_name);
  const hi = lang === 'es' ? (name ? `Hola ${name},` : 'Hola,') : (name ? `Hi ${name},` : 'Hello,');
  const thing = whatWasSent(f, lang);
  const es = {
    1: `${hi}\n\n¡Excelente, gracias por confirmar! Para avanzar con ${thing} solo necesitamos su aprobación por escrito o su orden de compra (PO). Con eso le confirmamos el tiempo de entrega y los siguientes pasos.\n\nPuede responder este mismo correo con la PO o la aprobación.\n\n${sig}`,
    2: `${hi}\n\nCon gusto la ajustamos. ¿Qué le gustaría cambiar — especificaciones, presupuesto o tiempo de entrega? Respóndame aquí con los detalles y le envío ${thing} actualizada.\n\n${sig}`,
    3: `${hi}\n\nEntendido, gracias por avisarme. Le escribo de nuevo en unos meses. Si antes necesita algo, responda este correo o llame al 786-631-5922.\n\n${sig}`,
    4: `${hi}\n\nGracias por avisarnos; lo tenemos en cuenta. Cuando necesite equipos, servicio o repuestos, con gusto le ayudamos — solo responda este correo o llame al 786-631-5922.\n\n${sig}`,
  };
  const en = {
    1: `${hi}\n\nGreat, thank you for confirming! To move forward with ${thing} we only need your written approval or your purchase order (PO). With that we will confirm the delivery time and the next steps.\n\nYou can simply reply to this email with the PO or your approval.\n\n${sig}`,
    2: `${hi}\n\nHappy to adjust it. What would you like to change — specs, budget or delivery time? Reply here with the details and I will send you an updated version of ${thing}.\n\n${sig}`,
    3: `${hi}\n\nUnderstood, thank you for letting me know. I will reach out again in a few months. If you need anything before then, just reply to this email or call 786-631-5922.\n\n${sig}`,
    4: `${hi}\n\nThank you for letting us know. Whenever you need equipment, service or parts, we will be glad to help — just reply to this email or call 786-631-5922.\n\n${sig}`,
  };
  return (lang === 'es' ? es : en)[choice];
}

// Vuelve a dejar el seguimiento esperando respuesta desde ahora (sin repetir los primeros enfoques)
function rearm(f, { step, nextAt, kind, maxSteps }) {
  run(`UPDATE mail_followups SET status = 'activo', step = ?, kind = COALESCE(?, kind), max_steps = COALESCE(?, max_steps), started_at = ?, next_at = ?, stop_reason = NULL, last_error = NULL, updated_at = ? WHERE id = ?`,
    [step, kind || null, maxSteps || null, nowIso(), nextAt, nowIso(), f.id]);
}

async function onReply(f, reply, mail) {
  const choice = classifyReply(reply.preview);
  logActivity(f, { type: 'email', direction: 'entrante', subject: `Respuesta del cliente (${reply.from})${choice ? ` — opción ${choice}: ${OUTCOME[choice].replace('_', ' ')}` : ''}`,
    notes: reply.preview, msg: { to: null, subject: f.subject, body: reply.preview } });
  run('UPDATE mail_followups SET reply_at = ?, reply_from = ?, reply_preview = ?, outcome = ? WHERE id = ?',
    [reply.at || nowIso(), reply.from, reply.preview, choice ? OUTCOME[choice] : 'respuesta_libre', f.id]);

  if (!choice) {
    // Una pregunta, un precio, algo distinto: lo tiene que ver una persona
    stop(f, 'respondido', 'El cliente respondió con algo que necesita una persona (no es una de las opciones)', reply);
    logActivity(f, { type: 'tarea', done: 0, dueDate: nowIso().slice(0, 10), subject: 'El cliente respondió y necesita una respuesta personal', notes: reply.preview });
    return 'manual';
  }

  const body = autoAnswer(f, choice);
  try {
    if (reply.id) await mail.replyToMessage(f.user_id, reply.id, body);
    else await mail.sendFollowupMail(f.user_id, { to: f.to_addr.split(/,\s*/), subject: f.subject, body, conversationId: f.conversation_id });
  } catch (e) {
    stop(f, 'respondido', `El cliente eligió la opción ${choice}, pero no se pudo enviar la respuesta automática: ${e.message}`, reply);
    logActivity(f, { type: 'tarea', done: 0, dueDate: nowIso().slice(0, 10), subject: `Contestar al cliente (opción ${choice}): falló la respuesta automática`, notes: e.message });
    return 'error';
  }
  logActivity(f, { type: 'email', direction: 'saliente', subject: `Respuesta automática a la opción ${choice} enviada a ${reply.from}`, notes: body, msg: { to: reply.from, subject: `RE: ${f.subject || ''}`, body } });

  if (choice === 1) {
    // Interesado: se le pidió la PO / aprobación; si no la manda, se le recuerda una vez y luego el cierre
    rearm(f, { step: 0, maxSteps: 2, kind: 'espera_po', nextAt: nextBusinessMorning(new Date(), WAIT[1]) });
    if (f.request_id) run("UPDATE crm_requests SET priority = CASE WHEN priority IN ('baja','normal') THEN 'alta' ELSE priority END, updated_at = ? WHERE id = ?", [nowIso(), f.request_id]);
  } else if (choice === 2) {
    // Cambios: queda esperando los detalles; si no llegan, un recordatorio y luego el cierre
    rearm(f, { step: 0, maxSteps: 2, kind: 'espera_cambios', nextAt: nextBusinessMorning(new Date(), WAIT[1]) });
  } else if (choice === 3) {
    // Más adelante: se le vuelve a escribir solo en unos 3 meses y sigue el ciclo normal
    rearm(f, { step: 0, maxSteps: MAX_STEPS, kind: 'reactivacion', nextAt: nextBusinessMorning(new Date(), REACTIVATE_DAYS) });
    run("UPDATE mail_followups SET status = 'pospuesto' WHERE id = ?", [f.id]);
  } else if (choice === 4) {
    stop(f, 'respondido', 'El cliente tomó otra decisión (opción 4): solicitud marcada como perdida', reply);
    if (f.request_id) run("UPDATE crm_requests SET status = 'perdida', updated_at = ? WHERE id = ? AND status NOT IN ('ganada')", [nowIso(), f.request_id]);
  }
  return OUTCOME[choice];
}

// ---------- Ciclo: revisar respuestas y enviar los seguimientos que tocan ----------
let running = false;
async function runFollowups({ force = false, onlyId = null } = {}) {
  if (running) return { skipped: true };
  running = true;
  const mail = require('../routes/mail');
  const out = { checked: 0, replied: 0, sent: 0, closed: 0, errors: 0 };
  try {
    const list = all(`SELECT * FROM mail_followups WHERE status IN ('activo','pospuesto') ${onlyId ? 'AND id = ?' : ''} ORDER BY next_at`, onlyId ? [onlyId] : []);
    for (const f of list) {
      out.checked += 1;
      const now = new Date();
      const due = force || (f.next_at && ms(f.next_at) <= now.getTime());
      // Revisar respuestas: cuando toca enviar, o cada hora para avisar pronto
      const checkNow = due || !f.last_checked_at || now.getTime() - ms(f.last_checked_at) > 15 * 60000;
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
      if (reply) { await onReply(f, reply, mail); out.replied += 1; continue; }
      if (!due) continue;
      if (!force && !officeHours(now)) continue;

      // Ya se enviaron todos: se cierra sin respuesta y se deja la tarea de llamar
      if (f.step >= f.max_steps) {
        stop(f, 'sin_respuesta', `Sin respuesta después de ${f.max_steps} seguimientos`);
        logActivity(f, { type: 'tarea', done: 0, dueDate: nowIso().slice(0, 10), subject: `Llamar al cliente: no respondió ${f.max_steps} correos de seguimiento`, notes: f.to_addr });
        out.closed += 1;
        continue;
      }

      if (f.status === 'pospuesto') run("UPDATE mail_followups SET status = 'activo' WHERE id = ?", [f.id]);
      const step = f.step + 1;
      const body = followupText(f, step);
      try {
        const r = await mail.sendFollowupMail(f.user_id, { to: f.to_addr.split(/,\s*/), subject: f.subject, body, conversationId: f.conversation_id });
        run('UPDATE mail_followups SET step = ?, last_sent_at = ?, next_at = ?, updated_at = ? WHERE id = ?',
          [step, nowIso(), nextBusinessMorning(now, WAIT[step]), nowIso(), f.id]);
        logActivity(f, { type: 'email', direction: 'saliente', subject: `Seguimiento automático ${step}/${f.max_steps} (${approachFor(f, step)}) enviado a ${f.to_addr}${r.threaded ? '' : ' (correo nuevo)'}`,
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

module.exports = { approachFor, classifyReply, startFollowup, runFollowups, startScheduler, followupText, nextBusinessMorning, officeHours, APPROACH, MAX_STEPS };
