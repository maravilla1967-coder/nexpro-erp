const express = require('express');
const { all, get, run, nowIso } = require('../../db');
const { nextDocNumber, nextPoNumber } = require('../utils/numbering');
const { requireModuleEdit } = require('../middleware/auth');
const { makeUploader } = require('../middleware/upload');

const router = express.Router();
router.use(requireModuleEdit('ordenes_trabajo'));
const upload = makeUploader('work-orders');

function calcServiceTotal(svc) {
  if (svc.pricingType === 'servicio_completo' || svc.pricing_type === 'servicio_completo') {
    return Number(svc.flatPrice ?? svc.flat_price ?? 0);
  }
  const hours = Number(svc.hours ?? 0);
  const rate = Number(svc.hourlyRate ?? svc.hourly_rate ?? 0);
  return Math.round(hours * rate * 100) / 100;
}

function calcPartTotal(part) {
  const qty = Number(part.quantity ?? 1);
  const unitCost = Number(part.unitCost ?? part.unit_cost ?? 0);
  return Math.round(qty * unitCost * 100) / 100;
}

function withDetails(wo) {
  if (!wo) return wo;
  const services = all(
    `SELECT wos.*, s.name as service_name FROM work_order_services wos
     LEFT JOIN services s ON s.id = wos.service_id WHERE wos.work_order_id = ?`,
    [wo.id]
  );
  const parts = all(
    `SELECT wop.*, pr.sku AS product_sku, pr.name AS product_name FROM work_order_parts wop
     LEFT JOIN products pr ON pr.id = wop.product_id WHERE wop.work_order_id = ? ORDER BY wop.id`,
    [wo.id]
  );
  wo.services = services;
  wo.parts = parts;
  wo.photos = all('SELECT * FROM work_order_photos WHERE work_order_id = ? ORDER BY id', [wo.id]);
  const servicesTotal = services.reduce((sum, s) => sum + Number(s.total), 0);
  const partsTotal = parts.reduce((sum, p) => sum + Number(p.total), 0);
  wo.total = Math.round((servicesTotal + partsTotal) * 100) / 100;
  // Orden(es) de compra al proveedor que hace el trabajo: costo del servicio para seguimiento.
  wo.purchase_orders = all(
    `SELECT po.id, po.number, po.status, po.supplier_id, s.name AS supplier_name,
            ROUND((SELECT COALESCE(SUM(i.quantity * i.unit_cost),0) FROM purchase_order_items i WHERE i.purchase_order_id = po.id), 2) AS total,
            ROUND((SELECT COALESCE(SUM(b.amount),0) FROM supplier_bills b WHERE b.purchase_order_id = po.id AND b.status != 'anulada'), 2) AS billed,
            ROUND((SELECT COALESCE(SUM(p.amount),0) FROM supplier_bill_payments p JOIN supplier_bills b ON b.id = p.bill_id
                   WHERE b.purchase_order_id = po.id AND b.status != 'anulada'), 2) AS paid,
            (SELECT COUNT(*) FROM goods_receipts gr WHERE gr.purchase_order_id = po.id) AS receipts, po.wo_auto
     FROM purchase_orders po LEFT JOIN suppliers s ON s.id = po.supplier_id
     WHERE po.work_order_id = ? AND po.status != 'cancelado' ORDER BY po.id`, [wo.id]);
  // Líneas de cada orden de compra vinculada que todavía no están en la orden de trabajo.
  const inWo = new Set([...services.map((s) => s.description), ...parts.map((p) => p.description)]);
  for (const p of wo.purchase_orders) {
    p.new_lines = p.wo_auto ? 0 : all('SELECT description FROM purchase_order_items WHERE purchase_order_id = ?', [p.id]).filter((i) => !inWo.has(i.description)).length;
  }
  const po = wo.purchase_orders[wo.purchase_orders.length - 1];
  if (po) {
    // ¿La orden de compra todavía refleja la orden de trabajo? (proveedor y líneas)
    const want = vendorPoLines(wo.id);
    const have = all('SELECT description, quantity, unit_cost FROM purchase_order_items WHERE purchase_order_id = ? ORDER BY id', [po.id]);
    // Se comparan líneas y cantidades, no precios: el costo real del proveedor se ajusta en la orden de compra.
    const key = (l) => `${l.description}|${Number(l.quantity)}`;
    po.in_sync = !po.wo_auto || po.supplier_id === wo.supplier_id && want.length === have.length && want.every((l, i) => key(l) === key(have[i]));
    po.editable = po.status === 'borrador' && !po.receipts && !(po.billed > 0);
  }
  return wo;
}

// Líneas de la orden de compra al proveedor, tomadas de la orden de trabajo: los servicios
// (horas × tarifa o precio fijo) y las partes que suministra e instala el proveedor. Cada
// línea lleva la orden de trabajo, el VIN y el serial, para seguir el costo por equipo.
function vendorPoLines(woId) {
  const wo = get(`SELECT wo.number, v.vin FROM work_orders wo LEFT JOIN vehicles v ON v.id = wo.vehicle_id WHERE wo.id = ?`, [woId]);
  if (!wo) return [];
  const ref = [`OT ${wo.number}`, wo.vin ? `VIN ${wo.vin}` : null].filter(Boolean).join(' · ');
  const lines = [];
  for (const s of all('SELECT * FROM work_order_services WHERE work_order_id = ? ORDER BY id', [woId])) {
    const hourly = s.pricing_type !== 'servicio_completo';
    lines.push({ productId: null, serviceId: s.service_id || null, description: `${s.description} — ${ref}`,
      quantity: hourly ? Number(s.hours) || 0 : 1, unitCost: hourly ? Number(s.hourly_rate) || 0 : Number(s.flat_price) || 0 });
  }
  for (const p of all(`SELECT * FROM work_order_parts WHERE work_order_id = ? AND action = 'proveedor' ORDER BY id`, [woId])) {
    lines.push({ productId: p.product_id || null, description: `${p.description}${p.serial ? ` — SN ${p.serial}` : ''} — ${ref}`,
      quantity: Number(p.quantity) || 1, unitCost: Number(p.unit_cost) || 0 });
  }
  return lines.filter((l) => l.quantity > 0);
}

// Crea (o actualiza mientras siga en borrador, sin recepciones ni facturas) la orden de compra
// al proveedor asignado a la orden de trabajo. Devuelve { po, created } o { error }.
function syncVendorPo(woId, { createOnly = false } = {}) {
  const wo = get(`SELECT wo.*, v.vin, v.make, v.model, v.year, c.name AS customer_name FROM work_orders wo
                  LEFT JOIN vehicles v ON v.id = wo.vehicle_id LEFT JOIN customers c ON c.id = v.customer_id WHERE wo.id = ?`, [woId]);
  if (!wo || !wo.supplier_id) return { error: 'La orden de trabajo no está asignada a un proveedor.' };
  const lines = vendorPoLines(woId);
  if (lines.length === 0) return { error: 'La orden de trabajo no tiene servicios ni partes del proveedor para la orden de compra.' };
  const notes = [`Generada desde la orden de trabajo ${wo.number}.`,
    `Equipo: VIN ${wo.vin || '—'}${[wo.make, wo.model, wo.year].filter(Boolean).length ? ` (${[wo.make, wo.model, wo.year].filter(Boolean).join(' ').trim()})` : ''}${wo.customer_name ? ` · Cliente ${wo.customer_name}` : ''}.`,
    'Costos iniciales tomados de la orden de trabajo: ajústalos con la cotización del proveedor.'].join('\n');
  const existing = get(`SELECT * FROM purchase_orders WHERE work_order_id = ? AND status != 'cancelado' ORDER BY id DESC LIMIT 1`, [woId]);
  const insertLines = (poId) => {
    for (const l of lines) run('INSERT INTO purchase_order_items (purchase_order_id, product_id, service_id, description, quantity, unit_cost) VALUES (?,?,?,?,?,?)',
      [poId, l.productId, l.serviceId || null, l.description, l.quantity, l.unitCost]);
  };
  if (!existing) {
    const number = nextPoNumber();
    const poId = run(`INSERT INTO purchase_orders (number, supplier_id, status, order_date, notes, vehicle_id, work_order_id, wo_auto) VALUES (?,?,?,?,?,?,?,1)`,
      [number, wo.supplier_id, 'borrador', new Date().toISOString().slice(0, 10), notes, wo.vehicle_id, woId]).lastInsertRowid;
    insertLines(poId);
    return { po: get('SELECT * FROM purchase_orders WHERE id = ?', [poId]), created: true };
  }
  if (createOnly) return { po: existing, created: false };
  if (!existing.wo_auto) return { error: `La orden de compra ${existing.number} se vinculó a mano; sus líneas se cambian desde Órdenes de compra.` };
  const locked = existing.status !== 'borrador'
    || get('SELECT 1 FROM goods_receipts WHERE purchase_order_id = ? UNION SELECT 1 FROM supplier_bills WHERE purchase_order_id = ? LIMIT 1', [existing.id, existing.id]);
  if (locked) return { error: `La orden de compra ${existing.number} ya fue enviada, recibida o facturada; cámbiala desde Órdenes de compra.` };
  run('UPDATE purchase_orders SET supplier_id = ?, vehicle_id = ? WHERE id = ?', [wo.supplier_id, wo.vehicle_id, existing.id]);
  // Conserva el costo que ya se haya ajustado en la orden de compra para la misma línea.
  const prev = new Map(all('SELECT description, unit_cost FROM purchase_order_items WHERE purchase_order_id = ?', [existing.id]).map((r) => [r.description, r.unit_cost]));
  for (const l of lines) if (prev.has(l.description)) l.unitCost = prev.get(l.description);
  run('DELETE FROM purchase_order_items WHERE purchase_order_id = ?', [existing.id]);
  insertLines(existing.id);
  return { po: get('SELECT * FROM purchase_orders WHERE id = ?', [existing.id]), created: false };
}

// Guarda las partes de la orden. Cada parte puede llevar número de serie:
//  - productSerialId: una unidad del inventario con control de seriales (queda "instalada" en el vehículo)
//  - serial: texto libre (ej. la bomba o el PTO que instala un proveedor y no pasa por inventario).
// Si se escribe un serial a mano y coincide con uno disponible del mismo producto, se liga solo.
function insertParts(workOrderId, parts) {
  if (!Array.isArray(parts)) return;
  for (const p of parts) {
    if (!p.description) continue;
    const total = calcPartTotal(p);
    const productId = p.productId || p.product_id || null;
    let serial = (p.serial || '').trim() || null;
    let productSerialId = p.productSerialId || p.product_serial_id || null;
    if (productSerialId) {
      const ps = get('SELECT * FROM product_serials WHERE id = ?', [productSerialId]);
      if (!ps) productSerialId = null; else serial = ps.serial;
    } else if (serial && productId) {
      const ps = get(`SELECT id FROM product_serials WHERE product_id = ? AND serial = ? AND status = 'disponible'`, [productId, serial]);
      if (ps) productSerialId = ps.id;
    }
    run(
      `INSERT INTO work_order_parts (work_order_id, product_id, description, action, quantity, unit_cost, total, notes, serial, product_serial_id)
       VALUES (?,?,?,?,?,?,?,?,?,?)`,
      [workOrderId, productId, p.description, p.action || 'reemplazada', Number(p.quantity ?? 1), Number(p.unitCost ?? p.unit_cost ?? 0), total, p.notes || null, serial, productSerialId]
    );
  }
}

// Sincroniza el estado de los seriales de inventario con las partes de la orden:
// los nuevos quedan "instalado" en el vehículo; los que se quitaron vuelven a "disponible".
function syncPartSerials(workOrderId, previousSerialIds, userId) {
  const wo = get('SELECT wo.number, wo.vehicle_id, v.vin, v.customer_id FROM work_orders wo JOIN vehicles v ON v.id = wo.vehicle_id WHERE wo.id = ?', [workOrderId]);
  if (!wo) return;
  const current = all('SELECT product_serial_id FROM work_order_parts WHERE work_order_id = ? AND product_serial_id IS NOT NULL', [workOrderId])
    .map((r) => r.product_serial_id);
  const today = new Date().toISOString().slice(0, 10);
  for (const id of current) {
    if (previousSerialIds.includes(id)) continue;
    const ps = get('SELECT * FROM product_serials WHERE id = ?', [id]);
    if (!ps || (ps.status === 'instalado' && ps.vehicle_id === wo.vehicle_id)) continue;
    run(`UPDATE product_serials SET status='instalado', vehicle_id=?, customer_id=COALESCE(customer_id, ?), status_date=? WHERE id=?`,
      [wo.vehicle_id, wo.customer_id || null, today, id]);
    run('INSERT INTO serial_events (serial_id, event, reference, notes, created_by) VALUES (?,?,?,?,?)',
      [id, 'instalado', `${wo.number} · VIN ${wo.vin}`, 'Instalado desde la orden de trabajo', userId || null]);
  }
  for (const id of previousSerialIds) {
    if (current.includes(id)) continue;
    const ps = get('SELECT * FROM product_serials WHERE id = ?', [id]);
    if (!ps || ps.status !== 'instalado' || ps.vehicle_id !== wo.vehicle_id) continue;
    run(`UPDATE product_serials SET status='disponible', vehicle_id=NULL, customer_id=NULL, invoice_id=NULL, status_date=? WHERE id=?`, [today, id]);
    run('INSERT INTO serial_events (serial_id, event, reference, notes, created_by) VALUES (?,?,?,?,?)',
      [id, 'disponible', wo.number, 'Se quitó de la orden de trabajo', userId || null]);
  }
}

function serialIdsOf(workOrderId) {
  return all('SELECT product_serial_id FROM work_order_parts WHERE work_order_id = ? AND product_serial_id IS NOT NULL', [workOrderId])
    .map((r) => r.product_serial_id);
}

router.get('/', (req, res) => {
  const { status } = req.query;
  let sql = `SELECT wo.*, v.vin, v.make, v.model, v.year, v.chassis_type, v.plate, m.name as mechanic_name, sp.name as supplier_name, i.number as invoice_number
             FROM work_orders wo
             LEFT JOIN suppliers sp ON sp.id = wo.supplier_id
             LEFT JOIN vehicles v ON v.id = wo.vehicle_id
             LEFT JOIN mechanics m ON m.id = wo.mechanic_id
             LEFT JOIN invoices i ON i.id = wo.invoice_id WHERE 1=1`;
  const params = [];
  if (status) {
    sql += ' AND wo.status = ?';
    params.push(status);
  }
  sql += ' ORDER BY wo.created_at DESC';
  const list = all(sql, params);
  res.json(list.map(withDetails));
});

router.get('/:id', (req, res) => {
  const wo = get(
    `SELECT wo.*, v.vin, v.make, v.model, v.year, v.chassis_type, v.plate, v.customer_id, m.name as mechanic_name, sp.name as supplier_name, i.number as invoice_number
     FROM work_orders wo
     LEFT JOIN suppliers sp ON sp.id = wo.supplier_id
     LEFT JOIN vehicles v ON v.id = wo.vehicle_id
     LEFT JOIN mechanics m ON m.id = wo.mechanic_id
     LEFT JOIN invoices i ON i.id = wo.invoice_id WHERE wo.id = ?`,
    [req.params.id]
  );
  if (!wo) return res.status(404).json({ error: 'Orden de trabajo no encontrada' });
  res.json(withDetails(wo));
});

router.post('/', (req, res) => {
  const b = req.body;
  if (!b.vehicleId) return res.status(400).json({ error: 'El vehículo es obligatorio' });
  // Número de orden de trabajo: NX-WO-AAAAMMDD-NN (el código WO identifica que es una
  // orden de trabajo y no un pedido o una factura).
  const number = nextDocNumber('work_orders', 'WO');
  const result = run(
    `INSERT INTO work_orders (number, vehicle_id, mechanic_id, supplier_id, status, notes, diagnosis, resolution) VALUES (?,?,?,?,?,?,?,?)`,
    [number, b.vehicleId, b.supplierId ? null : (b.mechanicId || null), b.supplierId || null, b.status || 'pendiente', b.notes || null, b.diagnosis || null, b.resolution || null]
  );
  const woId = result.lastInsertRowid;
  if (Array.isArray(b.services)) {
    for (const svc of b.services) {
      const total = calcServiceTotal(svc);
      run(
        `INSERT INTO work_order_services (work_order_id, service_id, description, pricing_type, hours, hourly_rate, flat_price, total)
         VALUES (?,?,?,?,?,?,?,?)`,
        [woId, svc.serviceId || null, svc.description, svc.pricingType || 'hora', svc.hours ?? 0, svc.hourlyRate ?? 0, svc.flatPrice ?? 0, total]
      );
    }
  }
  insertParts(woId, b.parts);
  syncPartSerials(woId, [], req.user && req.user.id);
  // actualizar estado del vehiculo
  run(`UPDATE vehicles SET status = 'en_servicio' WHERE id = ? AND status = 'recibido'`, [b.vehicleId]);
  // Trabajo de un proveedor: la orden de compra queda lista (en borrador) para pedírselo y seguir el costo.
  if (b.supplierId) syncVendorPo(woId, { createOnly: true });
  res.status(201).json(withDetails(get('SELECT * FROM work_orders WHERE id = ?', [woId])));
});

router.put('/:id', (req, res) => {
  const b = req.body;
  const existing = get('SELECT * FROM work_orders WHERE id = ?', [req.params.id]);
  if (!existing) return res.status(404).json({ error: 'Orden de trabajo no encontrada' });
  if (b.status === 'cancelado' && existing.status !== 'cancelado') {
    const inv = woInvoiced(existing.id);
    if (inv) return res.status(400).json({ error: `La orden ya está facturada (${inv.number}). Elimina o anula esa factura primero.` });
  }
  run(
    `UPDATE work_orders SET mechanic_id=?, supplier_id=?, status=?, notes=?, diagnosis=?, resolution=?, updated_at=? WHERE id=?`,
    [b.supplierId ? null : (b.mechanicId !== undefined ? b.mechanicId : existing.mechanic_id),
     b.supplierId !== undefined ? (b.supplierId || null) : (b.mechanicId ? null : existing.supplier_id), b.status ?? existing.status, b.notes ?? existing.notes,
     b.diagnosis ?? existing.diagnosis, b.resolution ?? existing.resolution, nowIso(), req.params.id]
  );
  if (Array.isArray(b.services)) {
    run('DELETE FROM work_order_services WHERE work_order_id = ?', [req.params.id]);
    for (const svc of b.services) {
      const total = calcServiceTotal(svc);
      run(
        `INSERT INTO work_order_services (work_order_id, service_id, description, pricing_type, hours, hourly_rate, flat_price, total)
         VALUES (?,?,?,?,?,?,?,?)`,
        [req.params.id, svc.serviceId || null, svc.description, svc.pricingType || 'hora', svc.hours ?? 0, svc.hourlyRate ?? 0, svc.flatPrice ?? 0, total]
      );
    }
  }
  if (Array.isArray(b.parts)) {
    const before = serialIdsOf(req.params.id);
    run('DELETE FROM work_order_parts WHERE work_order_id = ?', [req.params.id]);
    insertParts(req.params.id, b.parts);
    syncPartSerials(Number(req.params.id), before, req.user && req.user.id);
  }
  if (b.status === 'completado') {
    run(`UPDATE vehicles SET status = 'completado' WHERE id = ?`, [existing.vehicle_id]);
  }
  if (get('SELECT supplier_id FROM work_orders WHERE id = ?', [req.params.id]).supplier_id) syncVendorPo(Number(req.params.id), { createOnly: true });
  res.json(withDetails(get('SELECT * FROM work_orders WHERE id = ?', [req.params.id])));
});

// Generar la orden de compra al proveedor, o actualizarla con la orden de trabajo si sigue en borrador.
router.post('/:id/purchase-order', (req, res) => {
  const r = syncVendorPo(Number(req.params.id));
  if (r.error) return res.status(400).json({ error: r.error });
  res.status(r.created ? 201 : 200).json({ purchaseOrder: r.po, workOrder: fullWo(Number(req.params.id)) });
});

function fullWo(id) {
  return withDetails(get(`SELECT wo.*, v.vin, v.make, v.model, v.year, v.chassis_type, v.plate, v.customer_id, m.name as mechanic_name, sp.name as supplier_name, i.number as invoice_number
     FROM work_orders wo LEFT JOIN suppliers sp ON sp.id = wo.supplier_id LEFT JOIN vehicles v ON v.id = wo.vehicle_id
     LEFT JOIN mechanics m ON m.id = wo.mechanic_id LEFT JOIN invoices i ON i.id = wo.invoice_id WHERE wo.id = ?`, [id]));
}

// Órdenes de compra que se pueden vincular a esta orden de trabajo (sin orden de trabajo todavía):
// primero las del mismo vehículo y las del proveedor asignado.
router.get('/:id/linkable-purchase-orders', (req, res) => {
  const wo = get('SELECT * FROM work_orders WHERE id = ?', [req.params.id]);
  if (!wo) return res.status(404).json({ error: 'Orden de trabajo no encontrada' });
  const list = all(`SELECT po.id, po.number, po.status, po.order_date, po.created_at, po.supplier_id, s.name AS supplier_name, v.vin AS vehicle_vin,
        ROUND((SELECT COALESCE(SUM(i.quantity * i.unit_cost),0) FROM purchase_order_items i WHERE i.purchase_order_id = po.id), 2) AS total,
        (SELECT GROUP_CONCAT(i.description, ' · ') FROM purchase_order_items i WHERE i.purchase_order_id = po.id) AS items_text,
        (CASE WHEN po.vehicle_id = ? THEN 2 WHEN po.supplier_id = ? THEN 1 ELSE 0 END) AS rank,
        po.work_order_id, ow.number AS other_wo_number, COALESCE(po.is_warranty, 0) AS is_warranty
     FROM purchase_orders po LEFT JOIN suppliers s ON s.id = po.supplier_id LEFT JOIN vehicles v ON v.id = po.vehicle_id
     LEFT JOIN work_orders ow ON ow.id = po.work_order_id
     WHERE (po.work_order_id IS NULL OR po.work_order_id != ?) AND po.status != 'cancelado'
     ORDER BY (po.work_order_id IS NULL) DESC, rank DESC, po.id DESC LIMIT 600`, [wo.vehicle_id, wo.supplier_id || -1, wo.id]);
  res.json(list);
});

// Vincular una orden de compra que ya existe (aunque esté recibida o facturada). Con importItems,
// sus líneas pasan a la orden de trabajo: productos y partes como partes "suministra/instala el
// proveedor" con sus seriales recibidos (quedan instalados en el vehículo), y los servicios / mano
// de obra como servicios. Se traen a costo: el precio de venta se ajusta en la orden de trabajo.
router.post('/:id/link-purchase-order', (req, res) => {
  const woId = Number(req.params.id);
  const wo = get('SELECT * FROM work_orders WHERE id = ?', [woId]);
  if (!wo) return res.status(404).json({ error: 'Orden de trabajo no encontrada' });
  if (woInvoiced(woId) && req.body.importItems) return res.status(400).json({ error: 'La orden de trabajo ya está facturada: no se le pueden agregar líneas.' });
  const po = get('SELECT * FROM purchase_orders WHERE id = ?', [Number((req.body || {}).purchaseOrderId)]);
  if (!po) return res.status(404).json({ error: 'Orden de compra no encontrada' });
  if (po.status === 'cancelado') return res.status(400).json({ error: 'Esa orden de compra está anulada.' });
  if (po.work_order_id && po.work_order_id !== woId && !req.body.move) {
    const other = get('SELECT number FROM work_orders WHERE id = ?', [po.work_order_id]);
    return res.status(409).json({ error: `La orden de compra ${po.number} ya está vinculada a la orden de trabajo ${other ? other.number : po.work_order_id}.`, otherWo: other ? other.number : null });
  }
  if (po.work_order_id && po.work_order_id !== woId) {
    // Se mueve a esta orden de trabajo: deja de ser la generada automáticamente para la otra.
    run('UPDATE purchase_orders SET wo_auto = 0 WHERE id = ?', [po.id]);
  }
  run('UPDATE purchase_orders SET work_order_id = ?, vehicle_id = ? WHERE id = ?', [woId, wo.vehicle_id, po.id]);
  if (!wo.supplier_id && !wo.mechanic_id) run('UPDATE work_orders SET supplier_id = ? WHERE id = ?', [po.supplier_id, woId]);
  let imported = 0;
  if (req.body.importItems) {
    const items = all(`SELECT i.*, p.track_serials FROM purchase_order_items i LEFT JOIN products p ON p.id = i.product_id
                       WHERE i.purchase_order_id = ? ORDER BY i.id`, [po.id]);
    const have = new Set([
      ...all('SELECT description FROM work_order_services WHERE work_order_id = ?', [woId]).map((r) => r.description),
      ...all('SELECT description FROM work_order_parts WHERE work_order_id = ?', [woId]).map((r) => r.description),
    ]);
    const parts = [];
    for (const it of items) {
      if (have.has(it.description)) continue; // ya estaba en la orden de trabajo
      const qty = Number(it.quantity) || 0;
      if (!(qty > 0)) continue;
      if (it.service_id || it.is_service || !it.product_id && /mano de obra|labor|instalaci|installation|montaje|install|mount/i.test(it.description)) {
        const total = Math.round(qty * Number(it.unit_cost || 0) * 100) / 100;
        run(`INSERT INTO work_order_services (work_order_id, service_id, description, pricing_type, hours, hourly_rate, flat_price, total)
             VALUES (?,?,?,?,?,?,?,?)`, [woId, it.service_id || null, it.description, 'servicio_completo', 0, 0, total, total]);
        imported++;
        continue;
      }
      const serials = it.product_id ? all(`SELECT id FROM product_serials WHERE purchase_order_id = ? AND product_id = ? AND status = 'disponible' ORDER BY id`, [po.id, it.product_id]) : [];
      if (serials.length) {
        for (const ps of serials.slice(0, Math.ceil(qty))) parts.push({ productId: it.product_id, description: it.description, quantity: 1, unitCost: it.unit_cost, action: 'proveedor', productSerialId: ps.id });
        const rest = qty - Math.min(serials.length, Math.ceil(qty));
        if (rest > 0) parts.push({ productId: it.product_id, description: it.description, quantity: rest, unitCost: it.unit_cost, action: 'proveedor' });
      } else {
        parts.push({ productId: it.product_id || null, description: it.description, quantity: qty, unitCost: it.unit_cost, action: 'proveedor' });
      }
    }
    if (parts.length) {
      const before = serialIdsOf(woId);
      insertParts(woId, parts);
      syncPartSerials(woId, before, req.user && req.user.id);
      imported += parts.length;
    }
  }
  res.json({ imported, workOrder: fullWo(woId) });
});

// Desvincular (si se vinculó la orden de compra equivocada). No borra las líneas ya traídas.
router.post('/:id/unlink-purchase-order', (req, res) => {
  run('UPDATE purchase_orders SET work_order_id = NULL WHERE id = ? AND work_order_id = ?', [Number((req.body || {}).purchaseOrderId), req.params.id]);
  res.json({ workOrder: fullWo(Number(req.params.id)) });
});

// Una orden de trabajo facturada no se borra ni se anula: primero se elimina o anula la factura.
function woInvoiced(id) {
  return get(`SELECT i.number FROM work_orders w JOIN invoices i ON i.id = w.invoice_id
              WHERE w.id = ? AND i.status NOT IN ('anulada','cancelado')`, [id]);
}

router.delete('/:id', (req, res) => {
  const inv = woInvoiced(req.params.id);
  if (inv) return res.status(400).json({ error: `La orden ya está facturada (${inv.number}). Elimina o anula esa factura primero.` });
  const before = serialIdsOf(req.params.id);
  run('DELETE FROM work_order_parts WHERE work_order_id = ?', [req.params.id]);
  syncPartSerials(Number(req.params.id), before, req.user && req.user.id);
  run('DELETE FROM work_orders WHERE id = ?', [req.params.id]);
  res.status(204).end();
});

// ---- Fotos de la orden de trabajo (evidencia del daño, repuestos, trabajo terminado...) ----
router.post('/:id/photos', upload.array('photos', 10), (req, res) => {
  const wo = get('SELECT * FROM work_orders WHERE id = ?', [req.params.id]);
  if (!wo) return res.status(404).json({ error: 'Orden de trabajo no encontrada' });
  const files = req.files || [];
  for (const f of files) {
    run('INSERT INTO work_order_photos (work_order_id, photo_url) VALUES (?,?)', [req.params.id, `/uploads/work-orders/${f.filename}`]);
  }
  res.status(201).json(withDetails(get('SELECT * FROM work_orders WHERE id = ?', [req.params.id])));
});

router.delete('/:id/photos/:photoId', (req, res) => {
  run('DELETE FROM work_order_photos WHERE id = ? AND work_order_id = ?', [req.params.photoId, req.params.id]);
  res.status(204).end();
});

module.exports = router;
