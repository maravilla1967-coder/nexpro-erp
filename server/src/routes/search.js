const express = require('express');
const { all } = require('../../db');

const router = express.Router();

const MAX_PER_GROUP = 6;

function like(q) { return `%${q}%`; }

// Cada buscador: type/label/icon fijos; rows(q) corre la consulta y devuelve filas ya con
// {id, title, subtitle, path}. Si una tabla no existe todavía (instalación vieja sin migrar),
// se ignora esa categoría en vez de tumbar toda la búsqueda.
function searchers() {
  return [
    {
      type: 'customers', label: 'Clientes', icon: '🤝',
      rows: (q) => all(
        `SELECT id, name, tax_id, email, phone, city
         FROM customers
         WHERE name LIKE ? OR tax_id LIKE ? OR email LIKE ? OR phone LIKE ? OR city LIKE ? OR address LIKE ? OR notes LIKE ?
         ORDER BY name LIMIT ?`,
        [like(q), like(q), like(q), like(q), like(q), like(q), like(q), MAX_PER_GROUP]
      ).map((c) => ({
        id: c.id,
        title: c.name,
        subtitle: [c.tax_id, c.phone || c.email, c.city].filter(Boolean).join(' · '),
        path: `/clientes/${c.id}`,
      })),
    },
    {
      type: 'contacts', label: 'Contactos', icon: '👤',
      rows: (q) => all(
        `SELECT ct.id, ct.name, ct.role, ct.email, ct.phone, cu.id as customer_id, cu.name as customer_name
         FROM contacts ct JOIN customers cu ON cu.id = ct.customer_id
         WHERE ct.name LIKE ? OR ct.email LIKE ? OR ct.phone LIKE ?
         ORDER BY ct.name LIMIT ?`,
        [like(q), like(q), like(q), MAX_PER_GROUP]
      ).map((c) => ({
        id: c.id,
        title: c.name,
        subtitle: [c.role, `Contacto de ${c.customer_name}`].filter(Boolean).join(' · '),
        path: `/clientes/${c.customer_id}`,
      })),
    },
    {
      type: 'vehicles', label: 'Vehículos', icon: '🚚',
      rows: (q) => all(
        `SELECT v.id, v.vin, v.make, v.model, v.year, v.plate, cu.name as customer_name
         FROM vehicles v LEFT JOIN customers cu ON cu.id = v.customer_id
         WHERE v.vin LIKE ? OR v.make LIKE ? OR v.model LIKE ? OR v.plate LIKE ? OR v.notes LIKE ? OR cu.name LIKE ?
         ORDER BY v.received_at DESC LIMIT ?`,
        [like(q), like(q), like(q), like(q), like(q), like(q), MAX_PER_GROUP]
      ).map((v) => ({
        id: v.id,
        title: v.vin,
        subtitle: [[v.make, v.model, v.year].filter(Boolean).join(' '), v.customer_name].filter(Boolean).join(' · '),
        path: `/vehiculos/${v.id}`,
      })),
    },
    {
      type: 'crm_requests', label: 'Solicitudes', icon: '📥',
      rows: (q) => all(
        `SELECT r.id, r.number, r.subject, r.status, cu.name as customer_name
         FROM crm_requests r JOIN customers cu ON cu.id = r.customer_id
         WHERE r.number LIKE ? OR r.subject LIKE ? OR r.notes LIKE ? OR cu.name LIKE ?
         ORDER BY r.created_at DESC LIMIT ?`,
        [like(q), like(q), like(q), like(q), MAX_PER_GROUP]
      ).map((r) => ({
        id: r.id,
        title: r.number,
        subtitle: [r.subject, r.customer_name, r.status].filter(Boolean).join(' · '),
        path: `/crm/solicitudes?abrir=${r.id}`,
      })),
    },
    {
      type: 'opportunities', label: 'Oportunidades', icon: '🎯',
      rows: (q) => all(
        `SELECT o.id, o.title, o.stage, cu.name as customer_name
         FROM opportunities o JOIN customers cu ON cu.id = o.customer_id
         WHERE o.title LIKE ? OR o.notes LIKE ? OR cu.name LIKE ?
         ORDER BY o.updated_at DESC LIMIT ?`,
        [like(q), like(q), like(q), MAX_PER_GROUP]
      ).map((o) => ({
        id: o.id,
        title: o.title,
        subtitle: [o.customer_name, o.stage].filter(Boolean).join(' · '),
        path: `/crm/oportunidades?abrir=${o.id}`,
      })),
    },
    {
      type: 'sales_orders', label: 'Pedidos (Órdenes de venta)', icon: '🧾',
      rows: (q) => all(
        `SELECT so.id, so.number, so.status, so.customer_po_number, cu.name as customer_name
         FROM sales_orders so JOIN customers cu ON cu.id = so.customer_id
         WHERE so.number LIKE ? OR so.notes LIKE ? OR so.customer_po_number LIKE ? OR cu.name LIKE ?
         ORDER BY so.created_at DESC LIMIT ?`,
        [like(q), like(q), like(q), like(q), MAX_PER_GROUP]
      ).map((so) => ({
        id: so.id,
        title: so.number,
        subtitle: [cuSubtitle(so.customer_name, so.status), so.customer_po_number ? `PO ${so.customer_po_number}` : null].filter(Boolean).join(' · '),
        path: `/pedidos?abrir=${so.id}`,
      })),
    },
    {
      type: 'purchase_orders', label: 'Órdenes de Compra', icon: '🛒',
      rows: (q) => all(
        `SELECT po.id, po.number, po.status, s.name as supplier_name
         FROM purchase_orders po JOIN suppliers s ON s.id = po.supplier_id
         WHERE po.number LIKE ? OR po.notes LIKE ? OR s.name LIKE ?
         ORDER BY po.created_at DESC LIMIT ?`,
        [like(q), like(q), like(q), MAX_PER_GROUP]
      ).map((po) => ({
        id: po.id,
        title: po.number,
        subtitle: [po.supplier_name, po.status].filter(Boolean).join(' · '),
        path: `/compras?ver=${po.id}`,
      })),
    },
    {
      type: 'invoices', label: 'Facturas', icon: '💵',
      rows: (q) => all(
        `SELECT i.id, i.number, i.status, i.total, cu.name as customer_name
         FROM invoices i JOIN customers cu ON cu.id = i.customer_id
         WHERE i.number LIKE ? OR i.notes LIKE ? OR cu.name LIKE ?
         ORDER BY i.created_at DESC LIMIT ?`,
        [like(q), like(q), like(q), MAX_PER_GROUP]
      ).map((i) => ({
        id: i.id,
        title: i.number,
        subtitle: [i.customer_name, i.status, money(i.total)].filter(Boolean).join(' · '),
        path: `/facturas/${i.id}`,
      })),
    },
    {
      type: 'work_orders', label: 'Órdenes de Trabajo', icon: '🔧',
      rows: (q) => all(
        `SELECT wo.id, wo.number, wo.status, v.vin, v.make, v.model, cu.name as customer_name
         FROM work_orders wo
         JOIN vehicles v ON v.id = wo.vehicle_id
         LEFT JOIN customers cu ON cu.id = v.customer_id
         WHERE wo.number LIKE ? OR wo.notes LIKE ? OR wo.diagnosis LIKE ? OR wo.resolution LIKE ?
            OR v.vin LIKE ? OR cu.name LIKE ?
         ORDER BY wo.created_at DESC LIMIT ?`,
        [like(q), like(q), like(q), like(q), like(q), like(q), MAX_PER_GROUP]
      ).map((wo) => ({
        id: wo.id,
        title: wo.number,
        subtitle: [[wo.vin, wo.make, wo.model].filter(Boolean).join(' '), cuSubtitle(wo.customer_name, wo.status)].filter(Boolean).join(' · '),
        path: `/ordenes-trabajo/${wo.id}/documento`,
      })),
    },
    {
      type: 'warranties', label: 'Garantías', icon: '🛡️',
      rows: (q) => all(
        `SELECT w.id, w.number, w.status, w.item_description, w.vin, w.serial_number, w.manufacturer_claim_number, cu.name as customer_name
         FROM warranties w LEFT JOIN customers cu ON cu.id = w.customer_id
         WHERE w.number LIKE ? OR w.item_description LIKE ? OR w.vin LIKE ? OR w.serial_number LIKE ?
            OR w.manufacturer_claim_number LIKE ? OR w.problem_description LIKE ? OR cu.name LIKE ?
         ORDER BY w.created_at DESC LIMIT ?`,
        [like(q), like(q), like(q), like(q), like(q), like(q), like(q), MAX_PER_GROUP]
      ).map((w) => ({
        id: w.id,
        title: w.number,
        subtitle: [w.item_description || w.vin, cuSubtitle(w.customer_name, w.status)].filter(Boolean).join(' · '),
        path: `/garantias?ver=${w.id}`,
      })),
    },
    {
      type: 'service_vouchers', label: 'Pagos sin factura', icon: '🧰',
      rows: (q) => all(
        `SELECT sv.id, sv.number, sv.description, sv.amount, s.name as supplier_name
         FROM service_vouchers sv JOIN suppliers s ON s.id = sv.supplier_id
         WHERE sv.number LIKE ? OR sv.description LIKE ? OR sv.service_type LIKE ? OR s.name LIKE ?
         ORDER BY sv.created_at DESC LIMIT ?`,
        [like(q), like(q), like(q), like(q), MAX_PER_GROUP]
      ).map((sv) => ({
        id: sv.id,
        title: sv.number,
        subtitle: [sv.supplier_name, money(sv.amount)].filter(Boolean).join(' · '),
        path: `/pagos-sin-factura/${sv.id}/documento`,
      })),
    },
    {
      type: 'product_serials', label: 'Números de serie', icon: '🔢',
      rows: (q) => all(
        `SELECT ps.id, ps.serial, ps.status, p.id as product_id, p.name as product_name, p.sku
         FROM product_serials ps JOIN products p ON p.id = ps.product_id
         WHERE ps.serial LIKE ?
         ORDER BY ps.created_at DESC LIMIT ?`,
        [like(q), MAX_PER_GROUP]
      ).map((ps) => ({
        id: ps.id,
        title: ps.serial,
        subtitle: [ps.product_name, ps.sku, ps.status].filter(Boolean).join(' · '),
        path: `/seriales?producto=${ps.product_id}&q=${encodeURIComponent(ps.serial)}`,
      })),
    },
    {
      type: 'products', label: 'Productos', icon: '🏷️',
      rows: (q) => all(
        `SELECT id, sku, name, selling_price
         FROM products
         WHERE name LIKE ? OR sku LIKE ? OR description LIKE ? OR vendor_item_number LIKE ?
         ORDER BY name LIMIT ?`,
        [like(q), like(q), like(q), like(q), MAX_PER_GROUP]
      ).map((p) => ({
        id: p.id,
        title: p.name,
        subtitle: [p.sku, money(p.selling_price)].filter(Boolean).join(' · '),
        path: `/productos?q=${encodeURIComponent(p.sku || p.name)}`,
      })),
    },
    {
      type: 'suppliers', label: 'Proveedores', icon: '🏭',
      rows: (q) => all(
        `SELECT id, name, code, email, phone
         FROM suppliers
         WHERE name LIKE ? OR code LIKE ? OR tax_id LIKE ? OR email LIKE ? OR phone LIKE ?
         ORDER BY name LIMIT ?`,
        [like(q), like(q), like(q), like(q), like(q), MAX_PER_GROUP]
      ).map((s) => ({
        id: s.id,
        title: s.name,
        subtitle: [s.code, s.phone || s.email].filter(Boolean).join(' · '),
        path: `/proveedores?q=${encodeURIComponent(s.name)}`,
      })),
    },
  ];
}

function money(n) {
  const v = Number(n || 0);
  return `$${v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}
function cuSubtitle(name, status) { return [name, status].filter(Boolean).join(' · '); }

router.get('/', (req, res) => {
  const q = (req.query.q || '').trim();
  if (q.length < 2) return res.json({ q, groups: [] });
  const groups = [];
  for (const s of searchers()) {
    try {
      const items = s.rows(q);
      if (items.length) groups.push({ type: s.type, label: s.label, icon: s.icon, items });
    } catch (err) {
      // Una tabla/columna que no exista todavía (instalación sin migrar) no debe tumbar la
      // búsqueda completa: se omite esa categoría y se sigue con las demás.
      console.error(`[search] ${s.type}:`, err.message);
    }
  }
  res.json({ q, groups });
});

module.exports = router;
