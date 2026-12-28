import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createStore, AppError } from './store.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

const COOKIE_NAME = 'roticeria_session';
const SESSION_MAX_AGE_SEC = 30 * 24 * 60 * 60;
const NON_KITCHEN_CATEGORIES = new Set(['gaseosas', 'cervezas', 'bebidas', 'helados']);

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

function sendJson(res, status, data, extraHeaders = {}) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(body);
}

function sendRedirect(res, location, extraHeaders = {}) {
  res.writeHead(302, {
    Location: location,
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end();
}

function parseCookies(req) {
  const raw = req.headers.cookie || '';
  const map = {};
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) {
      try {
        map[key] = decodeURIComponent(val);
      } catch {
        map[key] = val;
      }
    }
  }
  return map;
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
 * Crea el servidor HTTP y el bus SSE en tiempo real para Caja, Cocina y Admin.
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
  const sseClients = new Set(); // { res, role }

  function signSession(role) {
    const cfg = store.getAuthConfig();
    const tv =
      role === 'caja' ? cfg.cajaToken : role === 'cocina' ? cfg.cocinaToken : 'admin';
    const payload = Buffer.from(
      JSON.stringify({ role, tv, exp: Date.now() + SESSION_MAX_AGE_SEC * 1000 })
    ).toString('base64url');
    const sig = crypto
      .createHmac('sha256', cfg.authSecret)
      .update(payload)
      .digest('base64url');
    return `${payload}.${sig}`;
  }

  function makeSessionCookie(role) {
    const token = signSession(role);
    return `${COOKIE_NAME}=${encodeURIComponent(token)}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${SESSION_MAX_AGE_SEC}`;
  }

  function clearSessionCookie() {
    return `${COOKIE_NAME}=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0`;
  }

  function getSessionRole(req) {
    const cookies = parseCookies(req);
    const raw = cookies[COOKIE_NAME];
    if (!raw) return null;
    const dotIdx = raw.indexOf('.');
    if (dotIdx === -1) return null;
    const payloadB64 = raw.slice(0, dotIdx);
    const sigB64 = raw.slice(dotIdx + 1);
    if (!payloadB64 || !sigB64) return null;

    const cfg = store.getAuthConfig();
    const expectedSig = crypto
      .createHmac('sha256', cfg.authSecret)
      .update(payloadB64)
      .digest('base64url');
    if (sigB64.length !== expectedSig.length) return null;
    if (!crypto.timingSafeEqual(Buffer.from(sigB64), Buffer.from(expectedSig))) {
      return null;
    }

    try {
      const data = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
      if (!data || !['admin', 'caja', 'cocina'].includes(data.role)) return null;
      if (!data.exp || Date.now() > data.exp) return null;
      if (data.role === 'caja' && data.tv !== cfg.cajaToken) return null;
      if (data.role === 'cocina' && data.tv !== cfg.cocinaToken) return null;
      return data.role;
    } catch {
      return null;
    }
  }

  function getHomeForRole(role) {
    if (role === 'cocina') return '/cocina.html';
    if (role === 'admin') return '/admin.html';
    if (role === 'caja') return '/';
    return '/login.html';
  }

  function filterOrderForKitchen(order) {
    if (!order || !Array.isArray(order.items)) return order;
    const foodItems = order.items.filter(
      (it) => !NON_KITCHEN_CATEGORIES.has((it.category_name || '').trim().toLowerCase())
    );
    return { ...order, items: foodItems };
  }

  function broadcast(eventName, payload = {}) {
    for (const client of sseClients) {
      try {
        if (client.role === 'cocina') {
          if (['cash:updated', 'stock:updated', 'catalog:updated', 'settings:updated'].includes(eventName)) {
            continue;
          }
          if (payload?.order && ['order:created', 'order:updated', 'order:cancelled'].includes(eventName)) {
            const filteredOrder = filterOrderForKitchen(payload.order);
            if (eventName === 'order:created' && filteredOrder.items.length === 0) {
              continue;
            }
            const line = `event: ${eventName}\ndata: ${JSON.stringify({ ...payload, order: filteredOrder })}\n\n`;
            client.res.write(line);
            continue;
          }
        }
        const line = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
        client.res.write(line);
      } catch {
        sseClients.delete(client);
      }
    }
  }

  const heartbeatTimer = setInterval(() => {
    for (const client of sseClients) {
      try {
        client.res.write(': ping\n\n');
      } catch {
        sseClients.delete(client);
      }
    }
  }, 20000);
  heartbeatTimer.unref?.();

  function buildAccessLinksPayload() {
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 3000;
    const ips = getLocalIpv4Addresses();
    const cfg = store.getAuthConfig();
    const baseHosts = ips.length > 0 ? ips.map((ip) => `http://${ip}:${port}`) : [`http://localhost:${port}`];

    return {
      port,
      localUrl: `http://localhost:${port}`,
      lanUrls: ips.map((ip) => `http://${ip}:${port}`),
      kitchenUrls: ips.map((ip) => `http://${ip}:${port}/acceso/cocina/${cfg.cocinaToken}`),
      cajaLinks: baseHosts.map((h) => `${h}/acceso/caja/${cfg.cajaToken}`),
      cocinaLinks: baseHosts.map((h) => `${h}/acceso/cocina/${cfg.cocinaToken}`),
      localCajaLink: `http://localhost:${port}/acceso/caja/${cfg.cajaToken}`,
      localCocinaLink: `http://localhost:${port}/acceso/cocina/${cfg.cocinaToken}`,
      pins: {
        cajaPin: cfg.cajaPin,
        cocinaPin: cfg.cocinaPin,
      },
    };
  }

  async function handleApi(req, res, urlObj) {
    const method = req.method || 'GET';
    const pathname = urlObj.pathname;

    if (method === 'GET' && pathname === '/api/health') {
      return sendJson(res, 200, { ok: true, time: new Date().toISOString() });
    }

    if (method === 'GET' && pathname === '/api/auth/me') {
      const role = getSessionRole(req);
      return sendJson(res, 200, { authenticated: Boolean(role), role });
    }

    if (method === 'POST' && pathname === '/api/auth/login') {
      const body = await readJsonBody(req);
      const role = String(body.role || '').toLowerCase();
      if (!['admin', 'caja', 'cocina'].includes(role)) {
        throw new AppError('Perfil inválido.');
      }
      if (!store.verifyRolePin(role, body.pin)) {
        return sendJson(res, 401, { error: 'PIN incorrecto para ese perfil.' });
      }
      return sendJson(
        res,
        200,
        { ok: true, role, redirectTo: getHomeForRole(role) },
        { 'Set-Cookie': makeSessionCookie(role) }
      );
    }

    if (method === 'POST' && pathname === '/api/auth/logout') {
      return sendJson(res, 200, { ok: true }, { 'Set-Cookie': clearSessionCookie() });
    }

    const role = getSessionRole(req);
    if (!role) {
      return sendJson(res, 401, { error: 'Sesión requerida. Ingresá con tu perfil.' });
    }

    if (method === 'GET' && pathname === '/api/events') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
      });
      res.write(`event: hello\ndata: ${JSON.stringify({ ok: true, role, time: new Date().toISOString() })}\n\n`);
      const clientObj = { res, role };
      sseClients.add(clientObj);
      req.on('close', () => {
        sseClients.delete(clientObj);
      });
      return;
    }

    if (method === 'GET' && pathname === '/api/catalog') {
      if (role !== 'admin' && role !== 'caja') {
        return sendJson(res, 403, { error: 'Sin permiso para ver el catálogo de Caja.' });
      }
      const includeInactive = role === 'admin' && urlObj.searchParams.get('includeInactive') === '1';
      return sendJson(res, 200, store.getCatalog({ includeInactive }));
    }

    if (method === 'GET' && pathname === '/api/settings') {
      if (role !== 'admin' && role !== 'caja') {
        return sendJson(res, 403, { error: 'Acceso denegado.' });
      }
      return sendJson(res, 200, store.getSettings());
    }

    if (method === 'GET' && pathname === '/api/orders') {
      if (role !== 'admin' && role !== 'caja') {
        return sendJson(res, 403, { error: 'Sin permiso para ver los pedidos de Caja.' });
      }
      const orders = store.listOrders({
        date: urlObj.searchParams.get('date') || undefined,
        sessionId: urlObj.searchParams.get('sessionId') || undefined,
        status: urlObj.searchParams.get('status') || undefined,
        paymentMethod: urlObj.searchParams.get('paymentMethod') || undefined,
        search: urlObj.searchParams.get('search') || undefined,
        activeKitchenOnly: urlObj.searchParams.get('activeKitchenOnly') === '1',
        openOnly: urlObj.searchParams.get('openOnly') === '1',
        paidActiveOnly: urlObj.searchParams.get('paidActiveOnly') === '1',
      });
      return sendJson(res, 200, { orders });
    }

    if (method === 'POST' && pathname === '/api/orders') {
      if (role !== 'admin' && role !== 'caja') {
        return sendJson(res, 403, { error: 'Sin permiso para crear pedidos.' });
      }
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
      const nextStatus = String(body.status || '');
      if (role === 'caja' && nextStatus !== 'delivered') {
        return sendJson(res, 403, { error: 'Caja solo puede marcar pedidos como entregados.' });
      }
      if (role === 'cocina' && nextStatus === 'delivered') {
        return sendJson(res, 403, { error: 'Cocina no puede marcar pedidos como entregados.' });
      }
      const order = store.updateKitchenStatus(Number(statusMatch[1]), nextStatus);
      broadcast('order:updated', { order });
      return sendJson(res, 200, { order });
    }

    const itemDelivMatch = pathname.match(/^\/api\/orders\/(\d+)\/items\/(\d+)\/delivered$/);
    if (method === 'PATCH' && itemDelivMatch) {
      if (role !== 'admin' && role !== 'caja') {
        return sendJson(res, 403, { error: 'Solo Caja o Admin pueden marcar ítems entregados.' });
      }
      const body = await readJsonBody(req);
      const order = store.toggleOrderItemDelivered(
        Number(itemDelivMatch[1]),
        Number(itemDelivMatch[2]),
        Boolean(body.delivered)
      );
      broadcast('order:updated', { order });
      return sendJson(res, 200, { order });
    }

    const addItemsMatch = pathname.match(/^\/api\/orders\/(\d+)\/items$/);
    if (method === 'POST' && addItemsMatch) {
      if (role !== 'admin' && role !== 'caja') {
        return sendJson(res, 403, { error: 'Solo Caja o Admin pueden agregar ítems a un pedido abierto.' });
      }
      const body = await readJsonBody(req);
      const result = store.addItemsToOpenOrder(Number(addItemsMatch[1]), body);
      broadcast('order:updated', {
        order: result.order,
        addedNeedsKitchen: result.addedNeedsKitchen,
      });
      broadcast('stock:updated', {});
      broadcast('cash:updated', {});
      return sendJson(res, 200, result);
    }

    const payOpenMatch = pathname.match(/^\/api\/orders\/(\d+)\/pay$/);
    if (method === 'POST' && payOpenMatch) {
      if (role !== 'admin' && role !== 'caja') {
        return sendJson(res, 403, { error: 'Solo Caja o Admin pueden cobrar un pedido abierto.' });
      }
      const body = await readJsonBody(req);
      const order = store.payOpenOrder(Number(payOpenMatch[1]), body);
      broadcast('order:updated', { order });
      broadcast('cash:updated', {});
      return sendJson(res, 200, { order });
    }

    if (method === 'GET' && pathname === '/api/kitchen/summary') {
      if (role !== 'admin' && role !== 'cocina') {
        return sendJson(res, 403, { error: 'Sin permiso para ver la pantalla de Cocina.' });
      }
      return sendJson(res, 200, store.getKitchenSummary());
    }

    // Desde aquí en adelante: SOLO ADMIN
    if (role !== 'admin') {
      return sendJson(res, 403, { error: 'Esta acción requiere perfil Administrador.' });
    }

    if (method === 'GET' && (pathname === '/api/info' || pathname === '/api/admin/access-links')) {
      return sendJson(res, 200, buildAccessLinksPayload());
    }

    if (method === 'POST' && pathname === '/api/admin/rotate-links') {
      store.rotateAccessTokens();
      return sendJson(res, 200, buildAccessLinksPayload());
    }

    if (method === 'POST' && pathname === '/api/admin/change-role-pin') {
      const body = await readJsonBody(req);
      return sendJson(res, 200, store.updateRolePin(body));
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

    const cancelMatch = pathname.match(/^\/api\/orders\/(\d+)\/cancel$/);
    if (method === 'POST' && cancelMatch) {
      const body = await readJsonBody(req);
      const order = store.cancelOrder(Number(cancelMatch[1]), body.reason);
      broadcast('order:cancelled', { order });
      broadcast('stock:updated', {});
      broadcast('cash:updated', {});
      return sendJson(res, 200, { order });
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

  function handleAccessRoute(req, res, urlObj) {
    const accessMatch = urlObj.pathname.match(/^\/acceso\/(caja|cocina)\/([^/]+)$/);
    if (accessMatch) {
      const targetRole = accessMatch[1];
      const token = accessMatch[2];
      if (!store.verifyRoleToken(targetRole, token)) {
        return sendRedirect(res, `/login.html?role=${targetRole}&error=link`);
      }
      return sendRedirect(res, getHomeForRole(targetRole), {
        'Set-Cookie': makeSessionCookie(targetRole),
      });
    }

    if (urlObj.pathname === '/caja' || urlObj.pathname === '/cocina' || urlObj.pathname === '/admin') {
      const desired = urlObj.pathname.slice(1);
      const role = getSessionRole(req);
      if (role === 'admin' || role === desired) {
        return sendRedirect(res, getHomeForRole(desired));
      }
      if (role) {
        return sendRedirect(res, getHomeForRole(role));
      }
      return sendRedirect(res, `/login.html?role=${desired}`);
    }

    return false;
  }

  function checkStaticAccess(req, res, relPath) {
    const role = getSessionRole(req);

    const isCajaAsset = relPath === '/index.html' || relPath === '/caja.js';
    const isCocinaAsset = relPath === '/cocina.html' || relPath === '/cocina.js';
    const isAdminAsset = relPath === '/admin.html' || relPath === '/admin.js';

    if (isCajaAsset) {
      if (role === 'admin' || role === 'caja') return true;
      if (!role) {
        if (relPath.endsWith('.html')) sendRedirect(res, '/login.html');
        else sendJson(res, 401, { error: 'Sesión requerida.' });
        return false;
      }
      if (relPath.endsWith('.html')) sendRedirect(res, getHomeForRole(role));
      else sendJson(res, 403, { error: 'Acceso denegado.' });
      return false;
    }

    if (isCocinaAsset) {
      if (role === 'admin' || role === 'cocina') return true;
      if (!role) {
        if (relPath.endsWith('.html')) sendRedirect(res, '/login.html?role=cocina');
        else sendJson(res, 401, { error: 'Sesión requerida.' });
        return false;
      }
      if (relPath.endsWith('.html')) sendRedirect(res, getHomeForRole(role));
      else sendJson(res, 403, { error: 'Acceso denegado.' });
      return false;
    }

    if (isAdminAsset) {
      if (role === 'admin') return true;
      if (!role) {
        if (relPath.endsWith('.html')) sendRedirect(res, '/login.html?role=admin');
        else sendJson(res, 401, { error: 'Sesión requerida.' });
        return false;
      }
      if (relPath.endsWith('.html')) sendRedirect(res, getHomeForRole(role));
      else sendJson(res, 403, { error: 'Acceso denegado.' });
      return false;
    }

    return true;
  }

  function handleStatic(req, res, urlObj) {
    if (handleAccessRoute(req, res, urlObj) !== false) {
      return;
    }

    let relPath = decodeURIComponent(urlObj.pathname);
    if (relPath === '/') relPath = '/index.html';

    if (!checkStaticAccess(req, res, relPath)) {
      return;
    }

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
        client.res.end();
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
    const cfg = app.store.getAuthConfig();
    const hostDisplay = ips[0] || 'localhost';
    console.log('====================================================');
    console.log('  ROTICERIA K&M - Sistema con Perfiles Independientes');
    console.log('====================================================');
    console.log(`  Ingreso (elegir perfil): http://localhost:${port}/login.html`);
    console.log(`  Link exclusivo CAJA:     http://${hostDisplay}:${port}/acceso/caja/${cfg.cajaToken}`);
    console.log(`  Link exclusivo COCINA:   http://${hostDisplay}:${port}/acceso/cocina/${cfg.cocinaToken}`);
    console.log(`  Admin (PIN ${cfg.adminPin}):        http://localhost:${port}/admin.html`);
    console.log('====================================================');
  });

  process.on('SIGINT', async () => {
    await app.closeAll();
    process.exit(0);
  });
}
