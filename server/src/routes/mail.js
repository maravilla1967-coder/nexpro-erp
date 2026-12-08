const express = require('express');
const crypto = require('crypto');
const multer = require('multer');
const { get, run } = require('../../db');
const { requireAdmin } = require('../middleware/auth');

// Correo de Microsoft 365 (Outlook): el ERP envía los correos directamente desde la cuenta de
// Outlook de cada usuario (p. ej. je.ramirez@nexprotrucks.com) usando Microsoft Graph.
//
// 1) El administrador registra el ERP en Microsoft Entra (portal.azure.com) y pega aquí el
//    Tenant ID, el Client ID y el Client Secret (pantalla "Mi correo (Outlook)").
// 2) Cada usuario pulsa "Conectar mi Outlook" una vez y autoriza con su cuenta de Microsoft.
// 3) Desde ahí, "Enviar" manda el correo desde su cuenta; queda en su carpeta Enviados.
//
// Permisos delegados que pide: Mail.Send, Mail.Read (para ver si el cliente respondió y detener el
// seguimiento automático), User.Read, offline_access (para no pedir login cada vez).

const SCOPES = 'offline_access openid profile email User.Read Mail.Send Mail.Read';
const GRAPH = process.env.GRAPH_BASE || 'https://graph.microsoft.com/v1.0';
const LOGIN = process.env.MS_LOGIN_BASE || 'https://login.microsoftonline.com';

function setting(key) {
  const r = get('SELECT value FROM app_settings WHERE key = ?', [key]);
  return r ? r.value : null;
}
function setSetting(key, value) {
  if (get('SELECT key FROM app_settings WHERE key = ?', [key])) run('UPDATE app_settings SET value = ? WHERE key = ?', [value, key]);
  else run('INSERT INTO app_settings (key, value) VALUES (?, ?)', [key, value]);
}
function config() {
  return { tenantId: setting('ms_tenant_id'), clientId: setting('ms_client_id'), clientSecret: setting('ms_client_secret') };
}
const configured = () => { const c = config(); return !!(c.tenantId && c.clientId && c.clientSecret); };

// Dirección a la que Microsoft devuelve al usuario después de autorizar. Debe estar registrada
// tal cual en la app de Entra ("Redirect URI", tipo Web).
function redirectUri(req) {
  const proto = (req.get('x-forwarded-proto') || req.protocol || 'https').split(',')[0].trim();
  return `${proto}://${req.get('host')}/api/mail/callback`;
}

async function tokenRequest(params) {
  const c = config();
  const body = new URLSearchParams({ client_id: c.clientId, client_secret: c.clientSecret, scope: SCOPES, ...params });
  const r = await fetch(`${LOGIN}/${encodeURIComponent(c.tenantId)}/oauth2/v2.0/token`, {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body,
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error_description ? String(data.error_description).split('\r\n')[0] : `Microsoft respondió ${r.status}`);
  return data;
}

function saveTokens(userId, email, tok) {
  const expires = Date.now() + (Number(tok.expires_in) || 3600) * 1000 - 60000;
  const ex = get('SELECT user_id FROM mail_accounts WHERE user_id = ?', [userId]);
  if (ex) {
    run(`UPDATE mail_accounts SET email = COALESCE(?, email), access_token = ?, refresh_token = COALESCE(?, refresh_token), expires_at = ?, scopes = COALESCE(?, scopes), updated_at = datetime('now') WHERE user_id = ?`,
      [email, tok.access_token, tok.refresh_token || null, expires, tok.scope || null, userId]);
  } else {
    run(`INSERT INTO mail_accounts (user_id, email, access_token, refresh_token, expires_at, scopes) VALUES (?,?,?,?,?,?)`,
      [userId, email, tok.access_token, tok.refresh_token || null, expires, tok.scope || null]);
  }
}

async function accessTokenFor(userId) {
  const acc = get('SELECT * FROM mail_accounts WHERE user_id = ?', [userId]);
  if (!acc) return null;
  if (acc.access_token && acc.expires_at > Date.now()) return { token: acc.access_token, email: acc.email };
  if (!acc.refresh_token) return null;
  const tok = await tokenRequest({ grant_type: 'refresh_token', refresh_token: acc.refresh_token });
  saveTokens(userId, null, tok);
  return { token: tok.access_token, email: acc.email };
}


const canReadMail = (acc) => /mail\.read/i.test(String(acc.scopes || ''));

class GraphError extends Error {
  constructor(message, status) { super(message); this.status = status; this.needsConnect = status === 401 || status === 403; }
}

// Llamada a Microsoft Graph con el Outlook del usuario
async function graph(userId, method, path, body) {
  const acc = await accessTokenFor(userId);
  if (!acc) throw new GraphError('Tu Outlook no está conectado. Ve a "Mi correo (Outlook)" y pulsa "Conectar mi Outlook".', 401);
  const r = await fetch(`${GRAPH}${path}`, {
    method, headers: { Authorization: `Bearer ${acc.token}`, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (r.status === 401) {
    run('UPDATE mail_accounts SET expires_at = 0 WHERE user_id = ?', [userId]);
    throw new GraphError('Microsoft pidió volver a conectar tu Outlook. Pulsa "Conectar mi Outlook" otra vez.', 401);
  }
  if (r.status === 403) throw new GraphError('Outlook no dio permiso para esta acción. Vuelve a conectar tu Outlook en "Mi correo (Outlook)".', 403);
  const data = r.status === 202 || r.status === 204 ? {} : await r.json().catch(() => ({}));
  if (!r.ok) throw new GraphError(`Outlook respondió: ${(data.error && data.error.message) || r.status}`, r.status);
  return { data, email: acc.email };
}

const recipients = (list) => list.map((address) => ({ emailAddress: { address } }));

// Envía un correo nuevo. Se crea primero como borrador para conocer su conversación (hilo) y así
// poder seguir ese hilo: ver si el cliente responde y mandar los seguimientos como respuesta.
async function sendNew(userId, { to, cc, subject, body, files }) {
  const { data: draft, email } = await graph(userId, 'POST', '/me/messages', {
    subject: String(subject || ''),
    body: { contentType: 'Text', content: String(body || '') },
    toRecipients: recipients(to), ccRecipients: recipients(cc || []),
    attachments: (files || []).map((f) => ({
      '@odata.type': '#microsoft.graph.fileAttachment', name: f.originalname,
      contentType: f.mimetype || 'application/octet-stream', contentBytes: f.buffer.toString('base64'),
    })),
  });
  await graph(userId, 'POST', `/me/messages/${encodeURIComponent(draft.id)}/send`);
  return { from: email, conversationId: draft.conversationId || null };
}

// Mensajes de un hilo (los propios y los del cliente)
async function conversationMessages(userId, conversationId) {
  const f = encodeURIComponent(`conversationId eq '${String(conversationId).replace(/'/g, "''")}'`);
  const { data } = await graph(userId, 'GET', `/me/messages?$filter=${f}&$select=id,from,sentDateTime,receivedDateTime,isDraft,bodyPreview&$top=50`);
  return data.value || [];
}

// Responde dentro del mismo hilo (así el cliente ve toda la conversación). Si no se encuentra el
// mensaje original, envía un correo nuevo con "RE:" en el asunto.
async function sendFollowupMail(userId, { to, subject, body, conversationId }) {
  const acc = get('SELECT email FROM mail_accounts WHERE user_id = ?', [userId]);
  const me = String((acc && acc.email) || '').toLowerCase();
  if (conversationId) {
    try {
      const mine = (await conversationMessages(userId, conversationId))
        .filter((m) => !m.isDraft && String(m.from && m.from.emailAddress && m.from.emailAddress.address || '').toLowerCase() === me)
        .sort((a, b) => String(b.sentDateTime).localeCompare(String(a.sentDateTime)));
      if (mine.length) {
        const { data: draft } = await graph(userId, 'POST', `/me/messages/${encodeURIComponent(mine[0].id)}/createReply`, {
          message: { toRecipients: recipients(to) }, comment: body,
        });
        await graph(userId, 'POST', `/me/messages/${encodeURIComponent(draft.id)}/send`);
        return { threaded: true };
      }
    } catch (e) { if (e.needsConnect) throw e; }
  }
  const subj = /^re:/i.test(String(subject || '')) ? subject : `RE: ${subject || ''}`;
  await sendNew(userId, { to, subject: subj, body });
  return { threaded: false };
}

// Contesta directamente el correo del cliente (va a quien escribió, en el mismo hilo)
async function replyToMessage(userId, messageId, body) {
  const { data: draft } = await graph(userId, 'POST', `/me/messages/${encodeURIComponent(messageId)}/createReply`, { comment: body });
  await graph(userId, 'POST', `/me/messages/${encodeURIComponent(draft.id)}/send`);
}

// ¿Respondió el cliente después de `since`? Busca en el hilo y también correos nuevos que el
// cliente haya mandado por separado. Devuelve { at, from, preview } o null.
async function findReply(userId, { conversationId, to, since }) {
  const acc = get('SELECT email, scopes FROM mail_accounts WHERE user_id = ?', [userId]);
  if (!acc) throw new GraphError('Tu Outlook no está conectado.', 401);
  if (!canReadMail(acc)) throw new GraphError('Para ver si el cliente respondió, vuelve a conectar tu Outlook (falta el permiso de lectura).', 403);
  const me = String(acc.email || '').toLowerCase();
  // Fechas del ERP: 'YYYY-MM-DD HH:MM:SS' en UTC
  const sinceMs = Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(since) ? since : `${String(since).replace(' ', 'T')}Z`);
  const fromOf = (m) => String(m.from && m.from.emailAddress && m.from.emailAddress.address || '').toLowerCase();
  const hits = [];
  if (conversationId) {
    for (const m of await conversationMessages(userId, conversationId)) {
      if (!m.isDraft && fromOf(m) && fromOf(m) !== me && Date.parse(m.receivedDateTime) > sinceMs) hits.push(m);
    }
  }
  for (const addr of to) {
    const f = encodeURIComponent(`from/emailAddress/address eq '${addr.replace(/'/g, "''")}' and receivedDateTime ge ${new Date(sinceMs).toISOString()}`);
    try {
      const { data } = await graph(userId, 'GET', `/me/messages?$filter=${f}&$select=id,from,receivedDateTime,isDraft,bodyPreview&$top=5`);
      (data.value || []).filter((m) => !m.isDraft).forEach((m) => hits.push(m));
    } catch (e) { if (e.needsConnect) throw e; }
  }
  if (!hits.length) return null;
  hits.sort((a, b) => String(a.receivedDateTime).localeCompare(String(b.receivedDateTime)));
  return { id: hits[0].id, at: hits[0].receivedDateTime, from: fromOf(hits[0]), preview: String(hits[0].bodyPreview || '').slice(0, 400) };
}

// Estados de autorización pendientes (state → usuario), válidos 15 minutos.
const pending = new Map();

// ---------- Ruta pública: Microsoft vuelve aquí después de autorizar ----------
const publicRouter = express.Router();
publicRouter.get('/callback', async (req, res) => {
  const back = (msg, ok) => res.redirect(`/mi-correo?${ok ? 'ok=1' : `error=${encodeURIComponent(msg)}`}`);
  try {
    if (req.query.error) return back(String(req.query.error_description || req.query.error).split('\r\n')[0]);
    const st = pending.get(String(req.query.state || ''));
    pending.delete(String(req.query.state || ''));
    if (!st || st.expires < Date.now()) return back('La autorización venció o no es válida. Vuelve a pulsar "Conectar mi Outlook".');
    const tok = await tokenRequest({ grant_type: 'authorization_code', code: String(req.query.code || ''), redirect_uri: st.redirectUri });
    const me = await (await fetch(`${GRAPH}/me?$select=mail,userPrincipalName,displayName`, {
      headers: { Authorization: `Bearer ${tok.access_token}` },
    })).json();
    saveTokens(st.userId, me.mail || me.userPrincipalName || null, tok);
    return back(null, true);
  } catch (e) {
    return back(e.message);
  }
});

// ---------- Rutas con sesión del ERP ----------
const router = express.Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 3 * 1024 * 1024, files: 10 } });

router.get('/status', (req, res) => {
  const acc = get('SELECT email, scopes, updated_at FROM mail_accounts WHERE user_id = ?', [req.user.id]);
  const c = config();
  res.json({
    configured: configured(),
    connected: !!acc,
    email: acc ? acc.email : null,
    // ¿Puede el ERP ver las respuestas del cliente? (permiso Mail.Read; las conexiones viejas no lo tienen)
    canTrackReplies: !!(acc && canReadMail(acc)),
    redirectUri: redirectUri(req),
    // El administrador ve qué está configurado (nunca el secreto completo)
    config: req.user.role === 'admin' ? {
      tenantId: c.tenantId || '', clientId: c.clientId || '',
      secretSet: !!c.clientSecret, secretHint: c.clientSecret ? `••••${String(c.clientSecret).slice(-4)}` : '',
    } : undefined,
  });
});

router.put('/config', requireAdmin, (req, res) => {
  const b = req.body || {};
  const tenantId = String(b.tenantId || '').trim();
  const clientId = String(b.clientId || '').trim();
  if (!tenantId || !clientId) return res.status(400).json({ error: 'Tenant ID y Client ID son obligatorios' });
  setSetting('ms_tenant_id', tenantId);
  setSetting('ms_client_id', clientId);
  if (String(b.clientSecret || '').trim()) setSetting('ms_client_secret', String(b.clientSecret).trim());
  res.json({ ok: true });
});

router.get('/connect-url', (req, res) => {
  if (!configured()) return res.status(400).json({ error: 'Falta configurar la conexión con Microsoft 365 (lo hace el administrador en esta misma pantalla).' });
  const state = crypto.randomBytes(24).toString('hex');
  const ru = redirectUri(req);
  pending.set(state, { userId: req.user.id, redirectUri: ru, expires: Date.now() + 15 * 60000 });
  const c = config();
  const params = new URLSearchParams({
    client_id: c.clientId, response_type: 'code', redirect_uri: ru, response_mode: 'query',
    scope: SCOPES, state, prompt: 'select_account',
  });
  if (req.query.hint) params.set('login_hint', String(req.query.hint));
  res.json({ url: `https://login.microsoftonline.com/${encodeURIComponent(c.tenantId)}/oauth2/v2.0/authorize?${params}` });
});

router.post('/disconnect', (req, res) => {
  run('DELETE FROM mail_accounts WHERE user_id = ?', [req.user.id]);
  res.json({ ok: true });
});

const splitAddr = (s) => String(s || '').split(/[,;\s]+/).map((x) => x.trim()).filter((x) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(x));

// Enviar un correo desde la cuenta de Outlook del usuario. Campos: to, cc, subject, body y
// archivos adjuntos (campo "files", hasta 3 MB en total).
router.post('/send', upload.array('files', 10), async (req, res) => {
  try {
    const b = req.body || {};
    const to = splitAddr(b.to);
    if (!to.length) return res.status(400).json({ error: 'Escribe un correo válido en "Para".' });
    const files = req.files || [];
    const total = files.reduce((s, f) => s + f.size, 0);
    if (total > 3 * 1024 * 1024) return res.status(400).json({ error: 'Los adjuntos pasan de 3 MB en total. Quita alguno o envía uno más liviano.' });
    let sent;
    try {
      sent = await sendNew(req.user.id, { to, cc: splitAddr(b.cc), subject: b.subject, body: b.body, files });
    } catch (e) {
      if (e.needsConnect) return res.status(409).json({ error: e.message, needsConnect: true });
      if (e instanceof GraphError) return res.status(502).json({ error: `Outlook no aceptó el correo: ${e.message}` });
      throw e;
    }
    // Seguimiento automático: si el cliente no responde, el ERP le vuelve a escribir con otro enfoque
    let followup = null;
    if (String(b.followUp || '') === '1' && (b.customerId || b.requestId)) {
      followup = require('../utils/followups').startFollowup({
        userId: req.user.id, customerId: b.customerId, requestId: b.requestId, kind: b.kind, lang: b.lang,
        to, contactName: b.contactName, subject: b.subject, conversationId: sent.conversationId,
      });
    }
    res.json({ ok: true, from: sent.from, followup });
  } catch (e) {
    const net = /fetch failed|ENOTFOUND|ECONN|timeout/i.test(e.message);
    res.status(502).json({ error: net ? 'No se pudo conectar con Microsoft en este momento. Intenta de nuevo en un minuto.' : e.message });
  }
});

module.exports = router;
module.exports.publicRouter = publicRouter;
module.exports.sendFollowupMail = sendFollowupMail;
module.exports.findReply = findReply;
module.exports.replyToMessage = replyToMessage;
module.exports.GraphError = GraphError;
