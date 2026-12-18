import React, { useState } from 'react';
import { createPortal } from 'react-dom';
import { api } from '../api.js';
import { useI18n, pickLang } from '../i18n.jsx';
import Modal from './Modal.jsx';

// Crear un servicio del catálogo sin salir de la orden de trabajo (o del documento que se
// esté haciendo). Se abre en un portal para no quedar anidado dentro del <form> del documento.
export function QuickServiceModal({ initial = {}, onCreated, onClose }) {
  const { t } = useI18n();
  const [f, setF] = useState({
    name: initial.name || '', nameEn: '', description: '',
    pricingType: initial.pricingType || 'servicio_completo',
    hourlyRate: initial.hourlyRate ? String(initial.hourlyRate) : '',
    flatPrice: initial.flatPrice ? String(initial.flatPrice) : '',
  });
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });

  async function save(e) {
    e.preventDefault(); e.stopPropagation();
    if (!f.name.trim()) { setError(t('El nombre del servicio es obligatorio')); return; }
    setSaving(true); setError('');
    try {
      const created = await api.post('/services', {
        name: f.name.trim(), nameEn: f.nameEn.trim() || null, description: f.description.trim() || null,
        pricingType: f.pricingType, hourlyRate: parseFloat(f.hourlyRate) || 0, flatPrice: parseFloat(f.flatPrice) || 0, active: true,
      });
      onCreated(created);
    } catch (err) { setError(err.message); setSaving(false); }
  }

  return createPortal(
    <div style={{ position: 'relative', zIndex: 60 }}>
      <Modal title={t('Nuevo servicio')} onClose={onClose}>
        <form onSubmit={save} noValidate>
          {error && <div className="error-banner">{error}</div>}
          <div className="grid grid-2">
            <div className="field"><label>{t('Nombre *')}</label><input autoFocus value={f.name} onChange={set('name')} /></div>
            <div className="field"><label>{t('Nombre (inglés)')}</label><input value={f.nameEn} onChange={set('nameEn')} placeholder={t('Opcional — para documentos en inglés')} /></div>
          </div>
          <div className="field"><label>{t('Descripción')}</label><textarea rows={2} value={f.description} onChange={set('description')} /></div>
          <div className="grid grid-2">
            <div className="field"><label>{t('Tipo de tarifa')}</label>
              <select value={f.pricingType} onChange={set('pricingType')}>
                <option value="servicio_completo">{t('Servicio completo')}</option>
                <option value="hora">{t('Por hora')}</option>
              </select>
            </div>
            {f.pricingType === 'hora'
              ? <div className="field"><label>{t('Costo por hora ($)')}</label><input type="number" step="0.01" value={f.hourlyRate} onChange={set('hourlyRate')} /></div>
              : <div className="field"><label>{t('Precio del servicio completo ($)')}</label><input type="number" step="0.01" value={f.flatPrice} onChange={set('flatPrice')} /></div>}
          </div>
          <div className="muted" style={{ fontSize: 12 }}>{t('Queda guardado en el Catálogo de servicios y se agrega a esta orden.')}</div>
          <div className="modal-footer">
            <button type="button" className="btn" onClick={onClose}>{t('Cancelar')}</button>
            <button type="submit" className="btn btn-primary" disabled={saving}>{saving ? t('Guardando…') : t('Crear y agregar a la orden')}</button>
          </div>
        </form>
      </Modal>
    </div>,
    document.body,
  );
}

const NEW = '__new__';

// Selector de servicio del catálogo con "— manual —" y "＋ Crear servicio nuevo…".
export default function ServiceSelect({ services, value, onChange, onCreateNew }) {
  const { t, lang } = useI18n();
  return (
    <select value={value || ''} onChange={(e) => (e.target.value === NEW ? onCreateNew() : onChange(e.target.value))}>
      <option value="">— manual —</option>
      {services.map((sv) => <option key={sv.id} value={sv.id}>{pickLang(sv.name, sv.name_en, lang)}</option>)}
      <option value={NEW}>{t('＋ Crear servicio nuevo…')}</option>
    </select>
  );
}
