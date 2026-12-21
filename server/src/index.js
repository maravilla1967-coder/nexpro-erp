require('dotenv').config();
const express = require('express');
const cors = require('cors');
const path = require('path');
const fs = require('fs');

const app = express();
const PORT = process.env.PORT || 4000;

app.use(cors());
app.use(express.json({ limit: '5mb' }));
app.use(express.urlencoded({ extended: true }));

// Archivos subidos (fotos de productos y vehículos). En producción (Railway) UPLOADS_DIR
// debe apuntar a un volumen persistente, p. ej. /data/uploads, para que las fotos no se
// pierdan en cada despliegue.
const uploadsDir = process.env.UPLOADS_DIR || path.join(__dirname, '..', 'uploads');
fs.mkdirSync(uploadsDir, { recursive: true });
app.use('/uploads', express.static(uploadsDir));

// Carga datos iniciales de referencia (tipos de equipo, tipos de producto, servicios de
// ejemplo) la primera vez que arranca contra una base de datos nueva. Es seguro llamarlo
// en cada arranque: no duplica nada si ya existen.
try {
  require('../db/seed').seed();
} catch (err) {
  console.error('No se pudo cargar el seed inicial:', err.message);
}

// Importa una sola vez las órdenes de compra históricas que Jorge llevaba en su Excel de
// control. Protegido por una bandera en app_settings, así que es seguro llamarlo en cada
// arranque: después de la primera vez no hace nada.
try {
  require('../db/import-historical-pos').importHistoricalPOs();
} catch (err) {
  console.error('No se pudo importar las órdenes de compra históricas:', err.message);
}
try {
  require('../db/cleanup-test-invoices').cleanupTestInvoices();
} catch (err) {
  console.error('No se pudo borrar la factura de prueba FAC-0001:', err.message);
}
try {
  require('../db/import-maxxsuite').importMaxxsuite();
} catch (err) {
  console.error('No se pudo importar el catálogo de MaxxSuite:', err.message);
}
try {
  require('./utils/receiving').backfillReceivedQty();
} catch (err) {
  console.error('No se pudo preparar la recepción por líneas:', err.message);
}
try {
  require('./utils/payments').backfillLegacyPaidInvoices();
} catch (err) {
  console.error('No se pudo preparar el registro de cobros:', err.message);
}
// Devuelve a las órdenes de compra ya importadas su número original del Excel de control
// (una sola vez; protegido por bandera).
try {
  require('../db/import-historical-pos').restoreOriginalPoNumbers();
} catch (err) {
  console.error('No se pudo restaurar la numeración original de las órdenes de compra:', err.message);
}

// Una sola vez: enlaza las recepciones ya hechas con la llamada que les corresponde (mismo
// teléfono / correo / cliente y mismo producto, o el VIN / serial dicho en la llamada).
try {
  const { get: dbGet, all: dbAll, run: dbRun } = require('../db');
  if (!dbGet("SELECT value FROM app_settings WHERE key = 'request_vehicle_autolink_v1'")) {
    const { autoLinkVehicle } = require('./utils/requestLinks');
    let n = 0;
    for (const v of dbAll("SELECT id FROM vehicles WHERE received_at >= datetime('now', '-365 days') AND NOT EXISTS (SELECT 1 FROM crm_requests r WHERE r.vehicle_id = vehicles.id)")) {
      n += autoLinkVehicle(v.id, null).length;
    }
    dbRun("INSERT INTO app_settings (key, value) VALUES ('request_vehicle_autolink_v1', ?)", [String(n)]);
    console.log(`Enlace llamada ↔ recepción: ${n} solicitud(es) enlazada(s)`);
  }
} catch (err) {
  console.error('No se pudo enlazar las llamadas con las recepciones:', err.message);
}

app.get('/api/health', (req, res) => res.json({ ok: true }));

// Autenticación: login, aceptar invitación, etc. No requiere sesión previa.
app.use('/api/auth', require('./routes/auth'));
// Microsoft devuelve aquí al usuario después de autorizar su Outlook (sin sesión del ERP).
app.use('/api/mail', require('./routes/mail').publicRouter);
// Registro de lo que pasa en el navegador (p. ej. Safari al guardar un pago con archivo), para
// poder ver en los logs de Railway dónde falla algo que no llega a enviarse al servidor.
app.post('/api/client-log', (req, res) => {
  try { console.log('[navegador]', JSON.stringify(req.body || {}).slice(0, 3000), '|', String(req.headers['user-agent'] || '').slice(0, 160)); } catch (_) {}
  res.status(204).end();
});

// A partir de aquí, toda la API requiere una sesión válida.
const { requireAuth, requireAdmin } = require('./middleware/auth');
app.use('/api', requireAuth);
// Usuarios que no son administradores: modificar o borrar documentos requiere autorización.
app.use('/api', require('./middleware/changeControl').changeControl);
// Cada cotización tiene su oportunidad en el CRM (se crea/actualiza sola tras cada cambio).
const { syncQuoteOpportunities, syncAfterWrites } = require('./utils/quoteOpportunities');
app.use('/api', syncAfterWrites);
try { const r = syncQuoteOpportunities(); if (r.created || r.updated) console.log('Oportunidades desde cotizaciones:', r); } catch (e) { console.error('Sincronizar oportunidades:', e.message); }

app.use('/api/users', requireAdmin, require('./routes/users'));
app.use('/api/approvals', require('./routes/approvals'));

// Rutas API de negocio
app.use('/api/dashboard', require('./routes/dashboard'));
app.use('/api/customers', require('./routes/customers'));
app.use('/api/crm', require('./routes/crm'));
app.use('/api/options', require('./routes/options'));
app.use('/api/mail', require('./routes/mail'));
app.use('/api/followups', require('./routes/followups'));
app.use('/api/products', require('./routes/products'));
app.use('/api/suppliers', require('./routes/suppliers'));
app.use('/api/purchase-orders', require('./routes/purchaseOrders'));
app.use('/api/sales-orders', require('./routes/salesOrders'));
app.use('/api/invoices', require('./routes/invoices'));
app.use('/api/vehicles', require('./routes/vehicles'));
app.use('/api/services', require('./routes/services'));
app.use('/api/mechanics', require('./routes/mechanics'));
app.use('/api/work-orders', require('./routes/workOrders'));
app.use('/api/warranties', require('./routes/warranties'));
app.use('/api/payables', require('./routes/payables'));
app.use('/api/service-vouchers', require('./routes/serviceVouchers'));
app.use('/api/bank', require('./routes/bank'));
app.use('/api/serials', require('./routes/serials'));
app.use('/api/search', require('./routes/search'));

// Servir el frontend compilado (producción)
const clientDist = path.join(__dirname, '..', '..', 'client', 'dist');
if (fs.existsSync(clientDist)) {
  // index.html nunca se guarda en el caché del navegador: así, después de cada publicación,
  // Safari/Chrome cargan la versión nueva del ERP sin tener que forzar la recarga. Los
  // archivos de /assets llevan un nombre único por versión y sí se pueden guardar.
  const noCache = (res) => res.set('Cache-Control', 'no-cache, no-store, must-revalidate');
  app.use(express.static(clientDist, {
    setHeaders: (res, filePath) => {
      if (filePath.endsWith('index.html')) noCache(res);
      else if (filePath.includes(`${path.sep}assets${path.sep}`)) res.set('Cache-Control', 'public, max-age=31536000, immutable');
    },
  }));
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api') || req.path.startsWith('/uploads')) return next();
    noCache(res);
    res.sendFile(path.join(clientDist, 'index.html'));
  });
}

app.use((err, req, res, next) => {
  console.error(err);
  res.status(500).json({ error: err.message || 'Error interno del servidor' });
});

// Corrección única (21-dic-2026, autorizada por Jorge): OC 277 — el pago total ($442.07) ya está en la
// factura nueva; se elimina el pago de $217.07 que quedó en la factura anulada (duplicaba la salida del
// banco), la factura nueva queda con el número correcto 11211147 y se le relacionan las dos recepciones.
try {
  const { get: fGet, run: fRun, all: fAll } = require('../db');
  const po = fGet(`SELECT id FROM purchase_orders WHERE number = '277'`);
  const ok = po
    && fGet(`SELECT 1 FROM supplier_bills WHERE id = 20 AND purchase_order_id = ? AND bill_number = '11211147' AND status = 'anulada'`, [po.id])
    && fGet(`SELECT 1 FROM supplier_bills WHERE id = 21 AND purchase_order_id = ? AND bill_number = '1121147' AND ABS(amount - 442.07) < 0.005`, [po.id])
    && fGet(`SELECT 1 FROM supplier_bill_payments WHERE id = 6 AND bill_id = 20 AND ABS(amount - 217.07) < 0.005`)
    && fGet(`SELECT 1 FROM supplier_bill_payments WHERE bill_id = 21 AND ABS(amount - 442.07) < 0.005`)
    && fGet('SELECT COUNT(*) AS n FROM supplier_bill_payments WHERE bill_id = 20').n === 1;
  if (ok) {
    fRun('BEGIN');
    fRun('DELETE FROM supplier_bill_payments WHERE id = 6 AND bill_id = 20');
    fRun(`UPDATE supplier_bills SET bill_number = '11211147-ANULADA',
          notes = TRIM(COALESCE(notes, '') || char(10) || 'Reemplazada por la factura única 11211147 (id 21); su pago de $217.07 se eliminó porque el pago total está en esa factura.') WHERE id = 20`);
    fRun(`UPDATE supplier_bills SET bill_number = '11211147', goods_receipt_id = 13,
          notes = TRIM(COALESCE(notes, '') || char(10) || 'Factura única OC 277: partes $217.07 + mano de obra $225.00') WHERE id = 21`);
    fRun(`UPDATE goods_receipts SET bill_id = 21 WHERE id = 14 AND purchase_order_id = ?`, [po.id]);
    fRun('COMMIT');
    console.log('FIX2 OC277 aplicado');
  }
  if (po) console.log('FIX2 OC277 estado', JSON.stringify({
    bills: fAll('SELECT id, bill_number, amount, status, goods_receipt_id FROM supplier_bills WHERE purchase_order_id = ?', [po.id]),
    payments: fAll('SELECT p.id, p.bill_id, p.amount, p.bank_account_id FROM supplier_bill_payments p JOIN supplier_bills b ON b.id = p.bill_id WHERE b.purchase_order_id = ?', [po.id]),
    receipts: fAll('SELECT id, number, bill_id FROM goods_receipts WHERE purchase_order_id = ?', [po.id]) }));
} catch (e) { try { require('../db').run('ROLLBACK'); } catch (_) {} console.log('FIX2 OC277 error', e.message); }

app.listen(PORT, () => {
  console.log(`Nexpro ERP API escuchando en puerto ${PORT}`);
  // Seguimiento automático de correos sin respuesta (cada 10 minutos)
  require('./utils/followups').startScheduler();
});
