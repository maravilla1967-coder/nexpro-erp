import { useEffect } from 'react';
import { useI18n } from '../i18n.jsx';

export const MOBILE_QUERY = '(max-width: 900px)';

// En el celular cada fila de una tabla se muestra como una tarjeta (ver "Versión para celular"
// en styles.css). Para eso cada celda necesita saber el título de su columna: aquí se copia el
// texto del encabezado a data-label en todas las tablas, sin tener que tocar cada pantalla.
function setAttr(el, name, value) {
  if (el.getAttribute(name) !== value) el.setAttribute(name, value);
}

function labelTable(table, selectAllText) {
  const head = table.tHead && table.tHead.rows[0]; // sin encabezado: tarjeta sin títulos
  const labels = [];
  for (const th of head ? head.cells : []) {
    const isCheck = !!th.querySelector('.row-check');
    if (isCheck) setAttr(th, 'data-label', selectAllText);
    const text = isCheck ? '' : th.textContent.trim();
    for (let i = 0; i < (th.colSpan || 1); i += 1) labels.push(text);
  }
  const sections = [...table.tBodies, ...(table.tFoot ? [table.tFoot] : [])];
  for (const section of sections) {
    for (const row of section.rows) {
      let col = 0;
      let titled = false;
      for (const td of row.cells) {
        const span = td.colSpan || 1;
        setAttr(td, 'data-label', span > 1 ? '' : (labels[col] || ''));
        // La primera celda con contenido (número, nombre…) es el título de la tarjeta.
        const isCheck = !!td.querySelector(':scope > .row-check');
        const isTitle = !titled && !isCheck && (td.textContent.trim() !== '' || !!td.querySelector('input, select, textarea'));
        if (isTitle) titled = true;
        const wide = !head || span > 1 || !!td.querySelector('button, .btn, textarea, table');
        setAttr(td, 'data-cell', isCheck ? 'check' : isTitle ? 'title' : wide ? 'wide' : 'value');
        col += span;
      }
    }
  }
  setAttr(table, 'data-cards', '');
}

export default function MobileTables() {
  const { t } = useI18n();
  const selectAllText = t('Seleccionar todo');
  useEffect(() => {
    const mq = window.matchMedia(MOBILE_QUERY);
    let frame = 0;
    const run = () => {
      frame = 0;
      if (mq.matches) document.querySelectorAll('#root table').forEach((table) => labelTable(table, selectAllText));
    };
    const schedule = () => { if (!frame && mq.matches) frame = requestAnimationFrame(run); };
    const observer = new MutationObserver(schedule);
    observer.observe(document.getElementById('root'), { childList: true, subtree: true, characterData: true });
    mq.addEventListener('change', schedule);
    schedule();
    return () => { observer.disconnect(); mq.removeEventListener('change', schedule); cancelAnimationFrame(frame); };
  }, [selectAllText]);
  return null;
}
