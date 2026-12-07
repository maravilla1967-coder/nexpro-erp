import React, { useMemo } from 'react';
import { useI18n } from '../i18n.jsx';
import ProductPicker from './ProductPicker.jsx';

// items: [{ productId, description, quantity, unitPrice, vendorPartNumber? }]
// showPartNumber (órdenes de compra): columna "# Parte proveedor", que se llena con el
// "Item # fabricante" del producto y se puede escribir o corregir a mano.
// priceLabel: etiqueta de la columna de precio ("Costo unit." o "Precio unit.")
// services (opcional): catálogo de servicios del taller; aparecen en el mismo buscador que los
// productos y llenan la línea con su descripción y precio (tarifa por hora o precio de servicio completo).
export default function LineItemsEditor({ items, setItems, products, services = [], priceLabel = 'Precio unit.', priceSourceField = 'selling_price', showPartNumber = false }) {
  const { t } = useI18n();
  const catalog = useMemo(() => [
    ...services.filter((s) => s.active !== 0).map((s) => {
      const hourly = s.pricing_type === 'hora';
      const price = hourly ? Number(s.hourly_rate) || 0 : Number(s.flat_price) || 0;
      return { id: `svc:${s.id}`, _service: s, name: s.name, sku: hourly ? t('SERVICIO · por hora') : t('SERVICIO'),
        description: s.description || '', product_type_name: t('Servicio'), [priceSourceField]: price };
    }),
    ...products,
  ], [services, products, priceSourceField, t]);
  function update(idx, field, value) {
    const copy = [...items];
    copy[idx] = { ...copy[idx], [field]: value };
    setItems(copy);
  }
  function pickProduct(idx, productId) {
    if (String(productId).startsWith('svc:')) {
      const svc = catalog.find((c) => c.id === productId);
      const copy = [...items];
      copy[idx] = { ...copy[idx], productId: '', serviceId: svc ? svc._service.id : '',
        description: svc ? (svc.description && svc.description !== svc.name ? `${svc.name} — ${svc.description}` : svc.name) : copy[idx].description,
        unitPrice: svc ? svc[priceSourceField] : copy[idx].unitPrice };
      setItems(copy);
      return;
    }
    const product = products.find((p) => String(p.id) === String(productId));
    const copy = [...items];
    copy[idx] = {
      ...copy[idx],
      productId: productId || '', serviceId: '',
      description: product ? (product.description && product.description !== product.name ? `${product.name} — ${product.description}` : product.name) : copy[idx].description,
      unitPrice: product ? product[priceSourceField] : copy[idx].unitPrice,
      ...(showPartNumber ? { vendorPartNumber: product ? (product.vendor_item_number || '') : (copy[idx].vendorPartNumber || '') } : {}),
    };
    setItems(copy);
  }
  function addRow() { setItems([...items, { productId: '', description: '', quantity: 1, unitPrice: 0 }]); }
  function removeRow(idx) { setItems(items.filter((_, i) => i !== idx)); }

  const total = items.reduce((sum, it) => sum + (parseFloat(it.quantity) || 0) * (parseFloat(it.unitPrice) || 0), 0);

  return (
    <div>
      <table className="line-items-table">
        <thead>
          <tr><th>{t('Producto')}</th>{showPartNumber && <th style={{ width: 150 }}>{t('# Parte proveedor')}</th>}<th>{t('Descripción')}</th><th style={{ width: 90 }}>{t('Cant.')}</th><th style={{ width: 120 }}>{t(priceLabel)}</th><th style={{ width: 110 }}>{t('Subtotal')}</th><th></th></tr>
        </thead>
        <tbody>
          {items.map((it, idx) => (
            <tr key={idx}>
              <td>
                <ProductPicker products={catalog} placeholder={services.length ? t('Buscar producto o servicio…') : undefined} value={it.productId || (it.serviceId ? `svc:${it.serviceId}` : '')} priceField={priceSourceField} onChange={(id) => pickProduct(idx, id)} />
              </td>
              {showPartNumber && <td><input className="mono" value={it.vendorPartNumber || ''} placeholder={t('Ej. 279758')} onChange={(e) => update(idx, 'vendorPartNumber', e.target.value)} /></td>}
              <td><input value={it.description} onChange={(e) => update(idx, 'description', e.target.value)} /></td>
              <td><input type="number" step="0.01" value={it.quantity} onChange={(e) => update(idx, 'quantity', e.target.value)} /></td>
              <td><input type="number" step="0.01" value={it.unitPrice} onChange={(e) => update(idx, 'unitPrice', e.target.value)} /></td>
              <td className="text-right">${((parseFloat(it.quantity) || 0) * (parseFloat(it.unitPrice) || 0)).toLocaleString()}</td>
              <td><button type="button" className="link-btn" onClick={() => removeRow(idx)}>✕</button></td>
            </tr>
          ))}
        </tbody>
      </table>
      <button type="button" className="btn btn-sm" style={{ marginTop: 8 }} onClick={addRow}>+ {t('Agregar línea')}</button>
      <div className="text-right" style={{ marginTop: 10, fontWeight: 700 }}>{t('Total')}: ${total.toLocaleString()}</div>
    </div>
  );
}
