import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { api } from '../api.js';
import { useI18n } from '../i18n.jsx';

// Busca mientras se escribe (debounce) en todas las tablas del ERP: clientes, vehículos,
// solicitudes, oportunidades, pedidos, órdenes de compra, facturas, órdenes de trabajo,
// garantías, pagos sin factura, seriales, productos y proveedores. Se abre con el botón de la
// barra lateral o con Ctrl/Cmd+K desde cualquier pantalla.
const OPEN_EVENT = 'nexpro:open-search';
export function openGlobalSearch() { window.dispatchEvent(new Event(OPEN_EVENT)); }

export default function GlobalSearch() {
  const { t } = useI18n();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [groups, setGroups] = useState([]);
  const [loading, setLoading] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef(null);
  const boxRef = useRef(null);

  // Ctrl/Cmd+K abre el buscador desde cualquier parte de la app; Escape lo cierra.
  useEffect(() => {
    function onKeyDown(e) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setOpen(true);
      } else if (e.key === 'Escape') {
        setOpen(false);
      }
    }
    const onOpen = () => setOpen(true); // botón 🔍 de la barra superior en el celular
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener(OPEN_EVENT, onOpen);
    return () => { window.removeEventListener('keydown', onKeyDown); window.removeEventListener(OPEN_EVENT, onOpen); };
  }, []);

  useEffect(() => {
    if (open) setTimeout(() => inputRef.current && inputRef.current.focus(), 10);
    else { setQ(''); setGroups([]); setActiveIndex(0); }
  }, [open]);

  useEffect(() => {
    const term = q.trim();
    if (term.length < 2) { setGroups([]); setLoading(false); return; }
    setLoading(true);
    const handle = setTimeout(() => {
      api.get('/search', { q: term })
        .then((data) => { setGroups(data.groups || []); setActiveIndex(0); })
        .catch(() => setGroups([]))
        .finally(() => setLoading(false));
    }, 250);
    return () => clearTimeout(handle);
  }, [q]);

  const flatItems = useMemo(
    () => groups.flatMap((g) => g.items.map((item) => ({ ...item, groupLabel: g.label, groupIcon: g.icon }))),
    [groups]
  );

  function go(item) {
    setOpen(false);
    navigate(item.path);
  }

  function onKeyDownInput(e) {
    if (e.key === 'ArrowDown') { e.preventDefault(); setActiveIndex((i) => Math.min(i + 1, flatItems.length - 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActiveIndex((i) => Math.max(i - 1, 0)); }
    else if (e.key === 'Enter') { e.preventDefault(); if (flatItems[activeIndex]) go(flatItems[activeIndex]); }
  }

  if (!open) {
    return (
      <button type="button" className="global-search-trigger" onClick={() => setOpen(true)} title={t('Buscar en todo el ERP (Ctrl+K)')}>
        <span>🔍</span>
        <span>{t('Buscar en todo el ERP')}</span>
        <span className="global-search-kbd">Ctrl K</span>
      </button>
    );
  }

  let runningIndex = -1;

  // Portal a document.body: la barra lateral usa position: sticky, lo que crea su propio
  // contexto de apilamiento y dejaría este overlay (aunque sea position:fixed) atrapado detrás
  // del contenido de .main en vez de taparlo.
  return createPortal(
    <div className="global-search-overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) setOpen(false); }}>
      <div className="global-search-box" ref={boxRef}>
        <div className="global-search-input-row">
          <span className="global-search-icon">🔍</span>
          <input
            ref={inputRef}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={onKeyDownInput}
            placeholder={t('Clientes, VIN, # de factura, producto, PO, serial…')}
          />
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => setOpen(false)}>Esc</button>
        </div>
        <div className="global-search-results">
          {q.trim().length < 2 && (
            <div className="global-search-hint">{t('Escribe al menos 2 letras para buscar en todo el ERP.')}</div>
          )}
          {q.trim().length >= 2 && !loading && flatItems.length === 0 && (
            <div className="global-search-hint">{t('No se encontraron resultados para')} “{q.trim()}”.</div>
          )}
          {groups.map((g) => (
            <div key={g.type} className="global-search-group">
              <div className="global-search-group-label">{g.icon} {t(g.label)}</div>
              {g.items.map((item) => {
                runningIndex += 1;
                const idx = runningIndex;
                return (
                  <button
                    type="button"
                    key={`${g.type}-${item.id}`}
                    className={`global-search-item ${idx === activeIndex ? 'active' : ''}`}
                    onMouseEnter={() => setActiveIndex(idx)}
                    onClick={() => go(item)}
                  >
                    <div className="global-search-item-title">{item.title}</div>
                    {item.subtitle && <div className="global-search-item-subtitle">{item.subtitle}</div>}
                  </button>
                );
              })}
            </div>
          ))}
        </div>
      </div>
    </div>,
    document.body
  );
}
