const express = require('express');
const { all, get, run, nowIso } = require('../../db');
const { nextDocNumber } = require('../utils/numbering');
const { requireModuleEdit } = require('../middleware/auth');
const { makeDocUploader } = require('../middleware/upload');

const router = express.Router();
router.use(requireModuleEdit('pedidos'));

// Orden de compra (PO) que manda el cliente para este pedido (PDF, foto, etc.).
const docUpload = makeDocUploader('sales-order-docs');

function withItems(so) {
  if (!so) return so;
  so.items = all('SELECT * FROM sales_order_items WHERE sales_order_id = ?', [so.id]);
  so.attachments = all('SELECT * FROM sales_order_attachments WHERE sales_order_id = ? ORDER BY id', [so.id]);
  return so;
}

// ---- Lógica de aplicación real de cambios (usada directamente por admin, o por la
// ruta de aprobaciones cuando el administrador aprueba la solicitud de otro usuario) ----
// Factura vigente del pedido (si la tiene). Mientras exista, el pedido es "facturado" siempre:
// su estado no se puede cambiar a mano (antes el selector de estado permitía devolverlo a
// "aprobado" y el pedido volvía a aparecer como pendiente de facturar).
function liveInvoice(id) {
  return get(`SELECT id, number FROM invoices WHERE sales_order_id = ? AND status NOT IN ('anulada','cancelado')`, [id]);
}

function applyUpdate(id, b) {
  const existing = get('SELECT * FROM sales_orders WHERE id = ?', [id]);
  if (!existing) throw new Error('Pedido no encontrado');
  if (liveInvoice(id)) b = { ...b, status: 'facturado' };
  // El cliente también se puede cambiar al editar (antes se ignoraba y el pedido conservaba el cliente original).
  const customerId = b.customerId && get('SELECT id FROM customers WHERE id = ?', [b.customerId]) ? Number(b.customerId) : existing.customer_id;
  run(`UPDATE sales_orders SET customer_id=?, status=?, notes=?, customer_po_number=?, updated_at=? WHERE id=?`,
    [customerId, b.status ?? existing.status, b.notes ?? existing.notes, b.customerPoNumber ?? existing.customer_po_number, nowIso(), id]);

  if (Array.isArray(b.items)) {
    run('DELETE FROM sales_order_items WHERE sales_order_id = ?', [id]);
    for (const item of b.items) {
      run(
        `INSERT INTO sales_order_items (sales_order_id, product_id, description, quantity, unit_price) VALUES (?,?,?,?,?)`,
        [id, item.productId || null, item.description, item.quantity, item.unitPrice]
      );
    }
  }
  return get('SELECT * FROM sales_orders WHERE id = ?', [id]);
}

// Un pedido ya facturado no se borra: primero se elimina o anula la factura.
function assertCanDelete(id) {
  const inv = get(`SELECT number FROM invoices WHERE sales_order_id = ? AND status NOT IN ('anulada','cancelado')`, [id]);
  if (inv) throw Object.assign(new Error(`El pedido ya se facturó (${inv.number}). Elimina o anula esa factura primero.`), { status: 400 });
}

function applyDelete(id) {
  assertCanDelete(id);
  run(`UPDATE invoices SET sales_order_id = NULL WHERE sales_order_id = ?`, [id]);
  run('DELETE FROM sales_orders WHERE id = ?', [id]);
}

router.get('/', (req, res) => {
  const list = all(
    `SELECT so.*, c.name as customer_name,
            (SELECT i.id FROM invoices i WHERE i.sales_order_id = so.id AND i.status NOT IN ('anulada','cancelado')) AS invoice_id,
            (SELECT i.number FROM invoices i WHERE i.sales_order_id = so.id AND i.status NOT IN ('anulada','cancelado')) AS invoice_number,
            (SELECT COALESCE(SUM(i.quantity * i.unit_price), 0) FROM sales_order_items i WHERE i.sales_order_id = so.id) AS total,
            (SELECT COUNT(*) FROM sales_order_attachments a WHERE a.sales_order_id = so.id) AS attachments_count
     FROM sales_orders so
     LEFT JOIN customers c ON c.id = so.customer_id ORDER BY so.created_at DESC`
  );
  res.json(list);
});

router.get('/:id', (req, res) => {
  const so = get(
    `SELECT so.*, c.name as customer_name, c.address as customer_address, c.city as customer_city, c.zip as customer_zip,
            c.tax_id as customer_tax_id, c.phone as customer_phone, c.email as customer_email,
            k.name as contact_name, k.role as contact_role, k.email as contact_email, k.phone as contact_phone,
            r.number as request_number,
            (SELECT i.id FROM invoices i WHERE i.sales_order_id = so.id AND i.status NOT IN ('anulada','cancelado')) AS invoice_id,
            (SELECT i.number FROM invoices i WHERE i.sales_order_id = so.id AND i.status NOT IN ('anulada','cancelado')) AS invoice_number
     FROM sales_orders so LEFT JOIN customers c ON c.id = so.customer_id
     LEFT JOIN contacts k ON k.id = so.contact_id LEFT JOIN crm_requests r ON r.id = so.request_id WHERE so.id = ?`,
    [req.params.id]
  );
  if (!so) return res.status(404).json({ error: 'Pedido no encontrado' });
  res.json(withItems(so));
});

// Crear un pedido nuevo no pasa por aprobación: solo la edición/eliminación de uno existente.
router.post('/', (req, res) => {
  const b = req.body;
  if (!b.customerId || !Array.isArray(b.items) || b.items.length === 0) {
    return res.status(400).json({ error: 'Cliente e items son obligatorios' });
  }
  // Número de pedido/cotización: NX-QT-AAAAMMDD-NN (el código QT identifica que es un
  // pedido y no una orden de trabajo o una factura). Si más adelante se convierte en
  // factura, la factura reutiliza la misma fecha y consecutivo, cambiando QT por INV
  // (ver asInvoiceNumber en invoices.js).
  const number = nextDocNumber('sales_orders', 'QT');
  const result = run(
    `INSERT INTO sales_orders (number, customer_id, status, notes, customer_po_number) VALUES (?,?,?,?,?)`,
    [number, b.customerId, b.status || 'pendiente', b.notes || null, b.customerPoNumber || null]
  );
  const soId = result.lastInsertRowid;
  for (const item of b.items) {
    run(
      `INSERT INTO sales_order_items (sales_order_id, product_id, description, quantity, unit_price) VALUES (?,?,?,?,?)`,
      [soId, item.productId || null, item.description, item.quantity, item.unitPrice]
    );
  }
  res.status(201).json(withItems(get('SELECT * FROM sales_orders WHERE id = ?', [soId])));
});

// Editar o eliminar un pedido existente: un administrador lo aplica de inmediato;
// cualquier otro usuario con permiso de edición en "pedidos" solo puede proponer el
// cambio, que queda pendiente de autorización del administrador.
router.put('/:id', (req, res) => {
  const existing = get('SELECT * FROM sales_orders WHERE id = ?', [req.params.id]);
  if (!existing) return res.status(404).json({ error: 'Pedido no encontrado' });

  if (req.user.role === 'admin') {
    return res.json(withItems(applyUpdate(req.params.id, req.body)));
  }
  const result = run(
    `INSERT INTO approval_requests (entity_type, entity_id, action, payload, summary, requested_by)
     VALUES ('sales_order', ?, 'update', ?, ?, ?)`,
    [req.params.id, JSON.stringify(req.body), `Cambios en el pedido ${existing.number}`, req.user.id]
  );
  res.status(202).json({ pending: true, approvalId: result.lastInsertRowid, message: 'Los cambios se enviaron para autorización del administrador.' });
});

router.delete('/:id', (req, res) => {
  const existing = get('SELECT * FROM sales_orders WHERE id = ?', [req.params.id]);
  if (!existing) return res.status(404).json({ error: 'Pedido no encontrado' });

  try {
    assertCanDelete(req.params.id);
    if (req.user.role === 'admin') {
      applyDelete(req.params.id);
      return res.status(204).end();
    }
  } catch (err) { return res.status(err.status || 500).json({ error: err.message }); }
  const result = run(
    `INSERT INTO approval_requests (entity_type, entity_id, action, payload, summary, requested_by)
     VALUES ('sales_order', ?, 'delete', NULL, ?, ?)`,
    [req.params.id, `Eliminar el pedido ${existing.number}`, req.user.id]
  );
  res.status(202).json({ pending: true, approvalId: result.lastInsertRowid, message: 'La eliminación se envió para autorización del administrador.' });
});

// ---- Documentos adjuntos (la orden de compra que manda el cliente, etc.) ----
router.post('/:id/attachments', docUpload.array('files', 10), (req, res) => {
  const so = get('SELECT * FROM sales_orders WHERE id = ?', [req.params.id]);
  if (!so) return res.status(404).json({ error: 'Pedido no encontrado' });
  const files = req.files || [];
  for (const f of files) {
    run(
      'INSERT INTO sales_order_attachments (sales_order_id, file_url, original_name) VALUES (?,?,?)',
      [req.params.id, `/uploads/sales-order-docs/${f.filename}`, f.originalname]
    );
  }
  res.status(201).json(withItems(get('SELECT * FROM sales_orders WHERE id = ?', [req.params.id])));
});

router.delete('/:id/attachments/:attachmentId', (req, res) => {
  run('DELETE FROM sales_order_attachments WHERE id = ? AND sales_order_id = ?', [req.params.attachmentId, req.params.id]);
  res.status(204).end();
});

router.service = { applyUpdate, applyDelete };
module.exports = router;
