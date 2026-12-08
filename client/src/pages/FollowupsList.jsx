import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api.js';
import Modal from '../components/Modal.jsx';
import { useI18n } from '../i18n.jsx';

const FILTERS = [['activos', 'Activos'], ['respondido', 'Respondieron'], ['sin_respuesta', 'Sin respuesta'], ['detenido', 'Detenidos'], ['todos', 'Todos']];
const STATUS = {
  activo: ['green', 'activo'], pausado: ['amber', 'en pausa'], respondido: ['blue', 'respondió'],
  sin_respuesta: ['red', 'sin respuesta'], pospuesto: ['blue', 'en 3 meses'], detenido: ['gray', 'detenido'], reemplazado: ['gray', 'reemplazado'],
};
const OUTCOME = { interesado: '🔥 Interesado — se le pidió la aprobación / PO', cambios: '✏️ Pidió cambios — se le preguntó qué cambiar', mas_adelante: '📅 Más adelante — se le escribe de nuevo en unos 3 meses', perdido: '❌ Tomó otra decisión — solicitud marcada perdida', respuesta_libre: '👤 Respondió algo que necesita una persona' };
const when = (s) => (s ? new Date(/Z|[+-]\d\d:?\d\d$/.test(s) ? s : `${String(s).replace(' ', 'T')}Z`).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : '—');

// Seguimientos automáticos de correo: qué cliente, en qué paso va, cuándo sale el próximo y qué
// pasó (respondió, se detuvo, no respondió). Se puede ver el próximo correo, enviarlo ya, pausar o detener.
export default function FollowupsList() {
  const { t } = useI18n();
  const [status, setStatus] = useState('activos');
  const [list, setList] = useState([]);
  const [preview, setPreview] = useState(null);
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState('');

  function load() { api.get('/followups', { status }).then(setList).catch((e) => setError(e.message)); }
  useEffect(() => { load(); }, [status]);

  async function act(f, action) {
    if (action === 'stop' && !window.confirm(`${t('¿Detener el seguimiento a')} ${f.customer_name}?`)) return;
    if (action === 'send-now' && !window.confirm(`${t('¿Enviar ya el seguimiento')} ${f.next_step}/${f.max_steps} ${t('a')} ${f.to_addr}?`)) return;
    setBusy(f.id); setError('');
    try { await api.post(`/followups/${f.id}/${action}`, {}); load(); } catch (e) { setError(e.message); } finally { setBusy(null); }
  }
  async function showPreview(f) {
    try { setPreview({ f, ...(await api.get(`/followups/${f.id}/preview`)) }); } catch (e) { setError(e.message); }
  }

  return (
    <>
      <div className="topbar">
        <div>
          <h1>{t('Seguimientos de correo')}</h1>
          <div className="sub">{t('Si el cliente no responde, el ERP le vuelve a escribir con otro enfoque (hasta 4 veces). Si responde con una de las opciones, le contesta y actúa solo; si pregunta algo, te avisa.')}</div>
        </div>
      </div>
      <div className="content">
        {error && <div className="error-banner">{error}</div>}
        <div className="toolbar">
          <div className="seg">
            {FILTERS.map(([k, l]) => <button key={k} type="button" className={`seg-btn ${status === k ? 'active' : ''}`} onClick={() => setStatus(k)}>{t(l)}</button>)}
          </div>
        </div>
        <div className="card">
          {list.length === 0 ? <div className="empty-state">{t('No hay seguimientos con este filtro. Se crean al enviar un correo desde el CRM con "Enviar desde" y la casilla de seguimiento marcada.')}</div> : (
            <table>
              <thead><tr><th>{t('Cliente')}</th><th>{t('Correo')}</th><th>{t('Paso')}</th><th>{t('Estado')}</th><th>{t('Próximo / resultado')}</th><th></th></tr></thead>
              <tbody>
                {list.map((f) => {
                  const [color, label] = STATUS[f.status] || ['gray', f.status];
                  return (
                    <tr key={f.id}>
                      <td><Link to={`/clientes/${f.customer_id}`}>{f.customer_name}</Link>
                        {f.request_number && <div className="muted mono" style={{ fontSize: 12 }}><Link to={`/crm/solicitudes?abrir=${f.request_id}`}>{f.request_number}</Link></div>}</td>
                      <td style={{ maxWidth: 280 }}>{f.subject}<div className="muted" style={{ fontSize: 12 }}>{f.to_addr} · {t('enviado')} {when(f.started_at)}{f.user_name ? ` · ${f.user_name}` : ''}</div></td>
                      <td>{f.step}/{f.max_steps}</td>
                      <td><span className={`pill ${color}`}>{t(label)}</span></td>
                      <td style={{ fontSize: 13, maxWidth: 320 }}>
                        {['activo', 'pospuesto'].includes(f.status) && f.next_step && <>{t('Seguimiento')} {f.next_step} — {t(f.next_approach)}<div className="muted">{when(f.next_at)}</div></>}
                        {f.status === 'activo' && !f.next_step && <span className="muted">{t('Último plazo para responder:')} {when(f.next_at)}</span>}
                        {f.outcome && <div style={{ fontWeight: 600 }}>{t(OUTCOME[f.outcome] || f.outcome)}</div>}
                        {f.reply_at && <><strong>{f.reply_from}</strong> · {when(f.reply_at)}<div className="muted">“{String(f.reply_preview || '').slice(0, 140)}”</div></>}
                        {['detenido', 'sin_respuesta', 'reemplazado', 'pausado', 'respondido'].includes(f.status) && f.stop_reason && <span className="muted">{f.stop_reason}</span>}
                        {f.last_error && <div className="text-danger" style={{ fontSize: 12 }}>{f.last_error} {/conect/i.test(f.last_error) && <Link to="/mi-correo">{t('Ir a Mi correo')}</Link>}</div>}
                      </td>
                      <td style={{ whiteSpace: 'nowrap' }}>
                        {['activo', 'pausado', 'pospuesto'].includes(f.status) && (
                          <>
                            {f.next_step && <button type="button" className="link-btn" onClick={() => showPreview(f)}>{t('Ver próximo')}</button>}{' '}
                            {f.next_step && <button type="button" className="link-btn" disabled={busy === f.id} onClick={() => act(f, 'send-now')}>{t('Enviar ya')}</button>}{' '}
                            {f.status !== 'pausado'
                              ? <button type="button" className="link-btn" disabled={busy === f.id} onClick={() => act(f, 'pause')}>{t('Pausar')}</button>
                              : <button type="button" className="link-btn" disabled={busy === f.id} onClick={() => act(f, 'resume')}>{t('Reanudar')}</button>}{' '}
                            <button type="button" className="link-btn" style={{ color: 'var(--red)' }} disabled={busy === f.id} onClick={() => act(f, 'stop')}>{t('Detener')}</button>
                          </>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      </div>
      {preview && (
        <Modal title={`${t('Próximo seguimiento')} ${preview.step}/${preview.f.max_steps} — ${t(preview.approach || '')}`} onClose={() => setPreview(null)} wide>
          <div className="muted" style={{ fontSize: 13, marginBottom: 8 }}>{t('Para')}: {preview.to} · {t('Sale')}: {when(preview.f.next_at)} · {t('Asunto')}: {preview.subject}</div>
          <pre style={{ whiteSpace: 'pre-wrap', fontFamily: 'inherit', fontSize: 14, background: 'var(--bg, #f8fafc)', padding: 12, borderRadius: 8 }}>{preview.body}</pre>
          <div className="modal-footer"><button type="button" className="btn" onClick={() => setPreview(null)}>{t('Cerrar')}</button></div>
        </Modal>
      )}
    </>
  );
}
