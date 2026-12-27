import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { createStore, AppError } from './store.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
};

/**
 * Obtiene las direcciones IPv4 locales del equipo para conexión en red WiFi.
 * @returns {string[]}
 */
export function getLocalIpv4Addresses() {
  const interfaces = os.networkInterfaces();
  const ips = [];
  for (const list of Object.values(interfaces)) {
    if (!list) continue;
    for (const iface of list) {
      if (iface.family === 'IPv4' && !iface.internal) {
        ips.push(iface.address);
      }
    }
  }
  return ips;
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function readJsonBody(req, maxBytes = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let raw = '';
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new AppError('Cuerpo de la solicitud demasiado grande.', 413));
        req.destroy();
        return;
      }
      raw += chunk.toString('utf8');
    });
    req.on('end', () => {
      if (!raw.trim()) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new AppError('JSON inválido en la solicitud.', 400));
      }
    });
    req.on('error', reject);
  });
}

/**
 * Crea el servidor HTTP y el bus SSE en tiempo real para Caja y Cocina.
 * @param {{ dbPath?: string, publicDir?: string, seed?: boolean }} [options]
 */
export function createAppServer(options = {}) {
  const dbPath = options.dbPath ?? path.join(ROOT_DIR, 'data', 'roticeria.db');
  const publicDir = options.publicDir ?? path.join(ROOT_DIR, 'public');
  const uploadsDir =
    options.uploadsDir ??
    (dbPath === ':memory:'
      ? path.join(os.tmpdir(), 'roticeria-test-uploads')
      : path.join(path.dirname(dbPath), 'uploads'));
  const store = createStore(dbPath, { seed: options.seed });
  const sseClients = new Set();

  function broadcast(eventName, payload = {}) {
    const line = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const client of sseClients) {
      try {
        client.write(line);
      } catch {
        sseClients.delete(client);
      }
    }
  }

  const heartbeatTimer = setInterval(() => {
    for (const client of sseClients) {
      try {
        client.write(': ping\n\n');
      } catch {
        sseClients.delete(client);
      }
    }
  }, 20000);
  heartbeatTimer.unref?.();

  async function handleApi(req, res, urlObj) {
    const method = req.method || 'GET';
    const pathname = urlObj.pathname;

    if (method === 'GET' && pathname === '/api/health') {
      return sendJson(res, 200, { ok: true, time: new Date().toISOString() });
    }

    if (method === 'GET' && pathname === '/api/info') {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 3000;
      const ips = getLocalIpv4Addresses();
      return sendJson(res, 200, {
        port,
        localUrl: `http://localhost:${port}`,
        lanUrls: ips.map((ip) => `http://${ip}:${port}`),
        kitchenUrls: ips.map((ip) => `http://${ip}:${port}/cocina.html`),
      });
    }

    if (method === 'GET' && pathname === '/api/events') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
      });
      res.write(`event: hello\ndata: ${JSON.stringify({ ok: true, time: new Date().toISOString() })}\n\n`);
      sseClients.add(res);
      req.on('close', () => {
        sseClients.delete(res);
      });
      return;
    }

    if (method === 'GET' && pathname === '/api/catalog') {
      const includeInactive = urlObj.searchParams.get('includeInactive') === '1';
      return sendJson(res, 200, store.getCatalog({ includeInactive }));
    }

    if (method === 'POST' && pathname === '/api/categories') {
      const body = await readJsonBody(req);
      const category = store.createCategory(body);
      broadcast('catalog:updated', { categoryId: category.id });
      return sendJson(res, 201, { category });
    }

    if (method === 'POST' && pathname === '/api/products') {
      const body = await readJsonBody(req);
      const product = store.createProduct(body);
      broadcast('catalog:updated', { productId: product.id });
      return sendJson(res, 201, { product });
    }

    const productMatch = pathname.match(/^\/api\/products\/(\d+)$/);
    if (method === 'PUT' && productMatch) {
      const body = await readJsonBody(req);
      const product = store.updateProduct(Number(productMatch[1]), body);
      broadcast('catalog:updated', { productId: product.id });
      return sendJson(res, 200, { product });
    }

    if (method === 'POST' && pathname === '/api/quick-notes') {
      const body = await readJsonBody(req);
      const note = store.createQuickNote(body.label, body.noteGroup);
      broadcast('catalog:updated', {});
      return sendJson(res, 201, { note });
    }

    const noteMatch = pathname.match(/^\/api\/quick-notes\/(\d+)$/);
    if (method === 'DELETE' && noteMatch) {
      store.deleteQuickNote(Number(noteMatch[1]));
      broadcast('catalog:updated', {});
      return sendJson(res, 200, { ok: true });
    }

    if (method === 'POST' && pathname === '/api/admin/verify-pin') {
      const body = await readJsonBody(req);
      if (!store.verifyAdminPin(body.pin)) {
        return sendJson(res, 401, { error: 'PIN de administrador incorrecto.' });
      }
      return sendJson(res, 200, { ok: true });
    }

    if (method === 'POST' && pathname === '/api/admin/change-pin') {
      const body = await readJsonBody(req);
      const result = store.updateAdminPin(body);
      return sendJson(res, 200, result);
    }

    if (method === 'GET' && pathname === '/api/settings') {
      return sendJson(res, 200, store.getSettings());
    }

    if (method === 'PUT' && pathname === '/api/settings') {
      const body = await readJsonBody(req);
      const settings = store.updateSettings(body);
      broadcast('settings:updated', settings);
      return sendJson(res, 200, settings);
    }

    if (method === 'POST' && pathname === '/api/upload-image') {
      const body = await readJsonBody(req, 5 * 1024 * 1024);
      const dataUrl = String(body.dataUrl || '');
      const match = dataUrl.match(/^data:image\/(png|jpeg|jpg|webp|svg\+xml);base64,([A-Za-z0-9+/=]+)$/);
      if (!match) {
        throw new AppError('Formato de imagen inválido. Usá PNG, JPG o WEBP.');
      }
      const extMap = {
        png: 'png',
        jpeg: 'jpg',
        jpg: 'jpg',
        webp: 'webp',
        'svg+xml': 'svg',
      };
      const ext = extMap[match[1]];
      const buffer = Buffer.from(match[2], 'base64');
      if (buffer.length > 3 * 1024 * 1024) {
        throw new AppError('La imagen supera el límite de 3 MB.');
      }
      fs.mkdirSync(uploadsDir, { recursive: true });
      const fileName = `prod-${Date.now()}-${Math.random().toString(16).slice(2, 8)}.${ext}`;
      fs.writeFileSync(path.join(uploadsDir, fileName), buffer);
      return sendJson(res, 201, { imageUrl: `/uploads/${fileName}` });
    }

    if (method === 'POST' && pathname === '/api/stock/adjust') {
      const body = await readJsonBody(req);
      const product = store.adjustStock(body.productId, body);
      broadcast('stock:updated', { productId: product.id });
      return sendJson(res, 200, { product });
    }

    if (method === 'POST' && pathname === '/api/stock/bulk') {
      const body = await readJsonBody(req);
      const products = store.bulkSetStock(body.items);
      broadcast('stock:updated', {});
      return sendJson(res, 200, { products });
    }

    if (method === 'GET' && pathname === '/api/stock/movements') {
      const limit = Number(urlObj.searchParams.get('limit') || 80);
      return sendJson(res, 200, { movements: store.getStockMovements({ limit }) });
    }

    if (method === 'GET' && pathname === '/api/orders') {
      const orders = store.listOrders({
        date: urlObj.searchParams.get('date') || undefined,
        sessionId: urlObj.searchParams.get('sessionId') || undefined,
        status: urlObj.searchParams.get('status') || undefined,
        paymentMethod: urlObj.searchParams.get('paymentMethod') || undefined,
        search: urlObj.searchParams.get('search') || undefined,
        activeKitchenOnly: urlObj.searchParams.get('activeKitchenOnly') === '1',
      });
      return sendJson(res, 200, { orders });
    }

    if (method === 'POST' && pathname === '/api/orders') {
      const body = await readJsonBody(req);
      const order = store.createOrder(body);
      broadcast('order:created', { order });
      broadcast('stock:updated', {});
      broadcast('cash:updated', {});
      return sendJson(res, 201, { order });
    }

    const statusMatch = pathname.match(/^\/api\/orders\/(\d+)\/status$/);
    if (method === 'PATCH' && statusMatch) {
      const body = await readJsonBody(req);
      const order = store.updateKitchenStatus(Number(statusMatch[1]), body.status);
      broadcast('order:updated', { order });
      return sendJson(res, 200, { order });
    }

    const itemDelivMatch = pathname.match(/^\/api\/orders\/(\d+)\/items\/(\d+)\/delivered$/);
    if (method === 'PATCH' && itemDelivMatch) {
      const body = await readJsonBody(req);
      const order = store.toggleOrderItemDelivered(
        Number(itemDelivMatch[1]),
        Number(itemDelivMatch[2]),
        Boolean(body.delivered)
      );
      broadcast('order:updated', { order });
      return sendJson(res, 200, { order });
    }

    const cancelMatch = pathname.match(/^\/api\/orders\/(\d+)\/cancel$/);
    if (method === 'POST' && cancelMatch) {
      const body = await readJsonBody(req);
      const order = store.cancelOrder(Number(cancelMatch[1]), body.reason);
      broadcast('order:cancelled', { order });
      broadcast('stock:updated', {});
      broadcast('cash:updated', {});
      return sendJson(res, 200, { order });
    }

    if (method === 'GET' && pathname === '/api/kitchen/summary') {
      return sendJson(res, 200, store.getKitchenSummary());
    }

    if (method === 'GET' && pathname === '/api/cash/summary') {
      const summary = store.getCashSummary({
        date: urlObj.searchParams.get('date') || undefined,
        sessionId: urlObj.searchParams.get('sessionId') || undefined,
      });
      return sendJson(res, 200, summary);
    }

    if (method === 'POST' && pathname === '/api/cash/open') {
      const body = await readJsonBody(req);
      const session = store.openCashSession(body);
      broadcast('cash:updated', { session });
      return sendJson(res, 201, { session });
    }

    if (method === 'POST' && pathname === '/api/cash/close') {
      const body = await readJsonBody(req);
      const result = store.closeCashSession(body);
      broadcast('cash:updated', { session: result.session });
      return sendJson(res, 200, result);
    }

    if (method === 'GET' && pathname === '/api/reports/export.csv') {
      const date = urlObj.searchParams.get('date') || undefined;
      const sessionId = urlObj.searchParams.get('sessionId') || undefined;
      const csv = store.exportDailyCsv({ date, sessionId });
      const fileDate = date || new Date().toISOString().slice(0, 10);
      res.writeHead(200, {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="ventas-roticeria-${fileDate}.csv"`,
        'Cache-Control': 'no-store',
      });
      res.end(csv);
      return;
    }

    return sendJson(res, 404, { error: 'Ruta de API no encontrada.' });
  }

  function handleStatic(req, res, urlObj) {
    let relPath = decodeURIComponent(urlObj.pathname);
    if (relPath === '/') relPath = '/index.html';

    let baseDir = path.resolve(publicDir);
    let targetPath = path.resolve(baseDir, `.${relPath}`);

    if (relPath.startsWith('/uploads/')) {
      baseDir = path.resolve(uploadsDir);
      const subRel = relPath.slice('/uploads'.length);
      targetPath = path.resolve(baseDir, `.${subRel}`);
    }

    if (!targetPath.startsWith(baseDir)) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Acceso denegado');
      return;
    }

    if (!fs.existsSync(targetPath) || fs.statSync(targetPath).isDirectory()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Archivo no encontrado');
      return;
    }

    const ext = path.extname(targetPath).toLowerCase();
    const mime = MIME_TYPES[ext] || 'application/octet-stream';
    res.writeHead(200, {
      'Content-Type': mime,
      'Cache-Control': 'no-cache',
    });
    fs.createReadStream(targetPath).pipe(res);
  }

  const server = http.createServer(async (req, res) => {
    try {
      const urlObj = new URL(req.url || '/', 'http://localhost');
      if (urlObj.pathname.startsWith('/api/')) {
        await handleApi(req, res, urlObj);
      } else {
        handleStatic(req, res, urlObj);
      }
    } catch (err) {
      const status = err instanceof AppError ? err.status : 500;
      const message = err instanceof AppError ? err.message : 'Error interno del servidor.';
      if (status >= 500) {
        console.error('[server error]', err);
      }
      if (!res.headersSent) {
        sendJson(res, status, { error: message });
      }
    }
  });

  function closeAll() {
    clearInterval(heartbeatTimer);
    for (const client of sseClients) {
      try {
        client.end();
      } catch {
        // ignorar
      }
    }
    sseClients.clear();
    return new Promise((resolve) => {
      server.close(() => {
        store.close();
        resolve();
      });
    });
  }

  return { server, store, broadcast, closeAll };
}

const isMainModule =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);

if (isMainModule) {
  const port = Number(process.env.PORT || 3000);
  const host = process.env.HOST || '0.0.0.0';
  const app = createAppServer();

  app.server.listen(port, host, () => {
    const ips = getLocalIpv4Addresses();
    console.log('====================================================');
    console.log('  ROTICERIA - Sistema de Caja y Cocina en Tiempo Real');
    console.log('====================================================');
    console.log(`  Caja (esta PC):    http://localhost:${port}`);
    if (ips.length > 0) {
      for (const ip of ips) {
        console.log(`  Red local (WiFi):  http://${ip}:${port}`);
        console.log(`  Cocina (tablet):   http://${ip}:${port}/cocina.html`);
      }
    } else {
      console.log(`  Cocina (local):    http://localhost:${port}/cocina.html`);
    }
    console.log('====================================================');
  });

  process.on('SIGINT', async () => {
    await app.closeAll();
    process.exit(0);
  });
}
