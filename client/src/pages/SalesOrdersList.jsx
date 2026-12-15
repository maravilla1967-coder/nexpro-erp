import React, { useEffect, useState } from 'react';
import CustomerPicker from '../components/CustomerPicker.jsx';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { api } from '../api.js';
import Modal from '../components/Modal.jsx';
import Pill from '../components/Pill.jsx';
import LineItemsEditor from '../components/LineItemsEditor.jsx';
import { useAuth } from '../auth.jsx';
import { useI18n } from '../i18n.jsx';
import ListExportBar, { useListExport, SelectAllBox, RowBox } from '../components/ListExport.jsx';
const soDate = (r) => r.created_at;
const soNumber = (r) => r.number;
const SO_COLUMNS = [
  { label: 'Número', value: (r) => r.number, mono: true },
  { label: 'Fecha', value: (r) => (r.created_at || '').slice(0, 10) },
  { label: 'Cliente', value: (r) => r.customer_name },
  { label: 'Estado', value: (r) => r.status },
  { label: 'Total', value: (r) => r.total, type: 'money' },
];

export default function SalesOrdersList() {
  const { t } = useI18n();
  const { isAdmin } = useAuth();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const [list, setList] = useState([]);
  const ex = useListExport({ rows: list, getDate: soDate, getNumber: soNumber });
  const [customers, setCustomers] = useState([]);
  const [products, setProducts] = useState([]);
  const [services, setServices] = useState([]);
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState(null);
  const [customerId, setCustomerId] = useState('');
  const [items, setItems] = useState([{ productId: '', description: '', quantity: 1, unitPrice: 0 }]);
  const [customerPoNumber, setCustomerPoNumber] = useState('');
  const [uploadingDocs, setUploadingDocs] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  function load() { api.get('/sales-orders').then(setList).catch(console.error); }
  useEffect(() => {
    load();
    api.get('/customers').then(setCustomers);
    api.get('/products').then(setProducts);
    api.get('/services').then(setServices).catch(() => {});
  }, []);

  function openNew() {
    setEditing(null);
    setCustomerId(''); setItems([{ productId: '', description: '', quantity: 1, unitPrice: 0 }]);
    setCustomerPoNumber(''); setError(''); setModalOpen(true);
  }

  async function openEdit(id) {
    const so = await api.get(`/sales-orders/${id}`);
    setEditing(so);
    setCustomerId(String(so.customer_id));
    setItems(so.items.length > 0
      ? so.items.map((i) => ({ productId: i.product_id || '', description: i.description, quantity: i.quantity, unitPrice: i.unit_price }))
      : [{ productId: '', description: '', quantity: 1, unitPrice: 0 }]);
    setCustomerPoNumber(so.customer_po_number || '');
    setError(''); setModalOpen(true);
  }

  async function uploadSoDocs(fileList) {
    if (!editing || !fileList || fileList.length === 0) return;
    const fd = new FormData();
    Array.from(fileList).forEach((file) => fd.append('files', file));
    setUploadingDocs(true);
    try {
      const updated = await api.postForm(`/sales-orders/${editing.id}/attachments`, fd);
      setEditing(updated);
    } catch (err) {
      setError(err.message);
    } finally {
      setUploadingDocs(false);
    }
  }

  async function deleteSoDoc(attachmentId) {
    if (!editing || !window.confirm(t('¿Eliminar este archivo adjunto?'))) return;
    await api.del(`/sales-orders/${editing.id}/attachments/${attachmentId}`);
    const updated = await api.get(`/sales-orders/${editing.id}`);
    setEditing(updated);
  }

  // Abrir directo un pedido desde otra pantalla (p. ej. una solicitud del CRM): /pedidos?abrir=ID
  useEffect(() => {
    const id = params.get('abrir');
    if (id) { openEdit(id).catch(() => {}); setParams({}, { replace: true }); }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  async function save(e) {
    e.preventDefault();
    const payload = {
      customerId,
      items: items.filter((i) => i.description).map((i) => ({ productId: i.productId || null, description: i.description, quantity: parseFloat(i.quantity) || 0, unitPrice: parseFloat(i.unitPrice) || 0 })),
      customerPoNumber: customerPoNumber.trim() || null,
    };
    try {
      if (editing) {
        const result = await api.put(`/sales-orders/${editing.id}`, payload);
        if (result && result.pending) {
          setModalOpen(false);
          setNotice(result.message || t('Los cambios se enviaron para autorización del administrador.'));
          load();
          return;
        }
      } else {
        await api.post('/sales-orders', payload);
      }
      setModalOpen(false); load();
    } catch (err) { setError(err.message); }
  }

  async function convertToInvoice(so) {
    if (!window.confirm(`${t('Generar factura a partir del pedido')} ${so.number}?`)) return;
    try {
      const invoice = await api.post('/invoices', { salesOrderId: so.id });
      navigate(`/facturas/${invoice.id}`);
    } catch (err) {
      window.alert(err.message);
      if (err.data && err.data.invoiceId) navigate(`/facturas/${err.data.invoiceId}`); else load();
    }
  }

  async function deleteSo(so) {
    if (!window.confirm(`${t('¿Eliminar el pedido')} ${so.number}?\n\n${t('Esto no se puede deshacer.')}`)) return;
    try {
      const result = await api.del(`/sales-orders/${so.id}`);
      if (result && result.pending) setNotice(result.message || t('Los cambios se enviaron para autorización del administrador.'));
    } catch (err) { window.alert(err.message); }
    load();
  }

  async function updateStatus(id, status) {
    const result = await api.put(`/sales-orders/${id}`, { status });
    if (result && result.pending) {
      setNotice(result.message || t('Los cambios se enviaron para autorización del administrador.'));
    }
    load();
  }

  return (
    <>
      <div className="topbar">
        <div><h1>{t('Órdenes de Pedido')}</h1><div className="sub">{t('Pedidos / cotizaciones de clientes, previos a la factura')}</div></div>
        <button className="btn btn-primary" onClick={openNew}>{t('+ Nuevo pedido')}</button>
      </div>
      <div className="content">
        {notice && <div className="error-banner" style={{ background: '#fef3c7', color: '#92400e' }}>{notice}</div>}
        <div className="card">
          {list.length === 0 ? <div className="empty-state">{t('No hay pedidos todavía.')}</div> : (
            <><ListExportBar ex={ex} title={t('Pedidos')} filename="pedidos" columns={SO_COLUMNS} />
            <table>
              <thead><tr><th><SelectAllBox ex={ex} /></th><th>{t('Número')}</th><th>{t('Cliente')}</th><th>{t('Estado')}</th><th>{t('Fecha')}</th><th></th></tr></thead>
              <tbody>
                {ex.visible.map((so) => (
                  <tr key={so.id}>
                    <td><RowBox ex={ex} row={so} /></td>
                    <td className="mono clickable" onClick={() => openEdit(so.id)}>
                      {so.number}
                      {so.customer_po_number ? <div className="muted" style={{ fontSize: 11 }}>{t('PO cliente')}: {so.customer_po_number}</div> : null}
                      {so.attachments_count > 0 ? <span className="muted" title={t('Orden de compra del cliente')}> 📎{so.attachments_count > 1 ? ` ${so.attachments_count}` : ''}</span> : null}
                    </td>
                    <td>{so.customer_name}</td>
                    <td>
                      {so.invoice_id ? (
                        <span title={t('Ya está facturado: el estado no se puede cambiar mientras la factura exista.')}><Pill value="facturado" /></span>
                      ) : (
                      <select value={so.status} onChange={(e) => updateStatus(so.id, e.target.value)} style={{ width: 140, display: 'inline-block' }}>
                        <option value="borrador">{t('borrador')}</option>
                        <option value="pendiente">{t('pendiente')}</option>
                        <option value="aprobado">{t('aprobado')}</option>
                        <option value="en_proceso">{t('en_proceso')}</option>
                        {(isAdmin || so.status === 'cancelado') && <option value="cancelado">{t('Anulado (cancelado)')}</option>}
                        {so.status === 'facturado' && <option value="facturado" disabled>{t('facturado')}</option>}
                      </select>
                      )}
                    </td>
                    <td className="muted">{so.created_at}</td>
                    <td>
                      <div className="row-actions">
                        <button className="btn-row-action edit" onClick={() => openEdit(so.id)}>{t('Editar')}</button>
                        <Link className="btn-row-action" to={`/pedidos/${so.id}/documento`}>{t('Imprimir')}</Link>
                        {so.invoice_id ? (
                          <Link className="btn-row-action" to={`/facturas/${so.invoice_id}`}>{t('Ver factura')} {so.invoice_number}</Link>
                        ) : (
                          <>
                            {so.status !== 'facturado' && <button className="btn-row-action" onClick={() => convertToInvoice(so)}>{t('Facturar')}</button>}
                            {so.status !== 'facturado' && <button className="btn-row-action delete" onClick={() => deleteSo(so)}>{t('Eliminar')}</button>}
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table></>
          )}
        </div>
      </div>

      {modalOpen && (
        <Modal title={editing ? `${t('Editar pedido')} ${editing.number}` : t('Nuevo pedido')} onClose={() => setModalOpen(false)} wide>
          <form onSubmit={save}>
            {error && <div className="error-banner">{error}</div>}
            <div className="field"><label>{t('Cliente *')}</label>
              <CustomerPicker required customers={customers} value={customerId} onChange={setCustomerId} />
            </div>
            <LineItemsEditor items={items} setItems={setItems} products={products} services={services} priceLabel="Precio unit." priceSourceField="selling_price" />

            <div className="field" style={{ marginTop: 10 }}>
              <label>{t('PO del cliente (opcional)')}</label>
              <input className="mono" value={customerPoNumber} onChange={(e) => setCustomerPoNumber(e.target.value)}
                placeholder={t('Número de la orden de compra que mandó el cliente')} />
            </div>

            <label style={{ fontSize: 12, fontWeight: 600, color: 'var(--steel)', marginTop: 10, display: 'block' }}>{t('Orden de compra del cliente')}</label>
            {editing ? (
              <div className="file-list">
                {(editing.attachments || []).map((a) => (
                  <div className="file-list-item" key={a.id}>
                    <a href={a.file_url} target="_blank" rel="noreferrer">{a.original_name || a.file_url.split('/').pop()}</a>
                    <button type="button" className="link-btn admin-only" onClick={() => deleteSoDoc(a.id)}>✕</button>
                  </div>
                ))}
                <label className="btn btn-sm" style={{ marginTop: 6, display: 'inline-block', cursor: 'pointer' }}>
                  {uploadingDocs ? t('Subiendo…') : t('+ Adjuntar archivo')}
                  <input type="file" multiple hidden disabled={uploadingDocs} onChange={(e) => { uploadSoDocs(e.target.files); e.target.value = ''; }} />
                </label>
              </div>
            ) : (
              <div className="muted" style={{ fontSize: 13, marginTop: 6 }}>{t('Guarda el pedido primero para poder adjuntar la orden de compra del cliente.')}</div>
            )}

            <div className="modal-footer">
              <button type="button" className="btn" onClick={() => setModalOpen(false)}>{t('Cancelar')}</button>
              <button type="submit" className="btn btn-primary">{t('Guardar')}</button>
            </div>
          </form>
        </Modal>
      )}
    </>
  );
}
