import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createAppServer } from '../src/server.js';

async function requestJson(baseUrl, method, route, body) {
  const res = await fetch(`${baseUrl}${route}`, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json();
  return { status: res.status, data };
}

test('Etapa 2: API HTTP y sincronización SSE en tiempo real entre Caja y Cocina', async () => {
  const app = createAppServer({ dbPath: ':memory:' });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const { port } = app.server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  const receivedEvents = [];
  const sseAbort = new AbortController();

  const sseReady = new Promise((resolve, reject) => {
    const req = http.get(`${baseUrl}/api/events`, (res) => {
      res.setEncoding('utf8');
      let buffer = '';
      res.on('data', (chunk) => {
        buffer += chunk;
        const blocks = buffer.split('\n\n');
        buffer = blocks.pop() || '';
        for (const block of blocks) {
          const eventMatch = block.match(/^event:\s*(.+)$/m);
          const dataMatch = block.match(/^data:\s*(.+)$/m);
          if (eventMatch && dataMatch) {
            const ev = { event: eventMatch[1], data: JSON.parse(dataMatch[1]) };
            receivedEvents.push(ev);
            if (ev.event === 'hello') resolve();
          }
        }
      });
      sseAbort.signal.addEventListener('abort', () => res.destroy());
    });
    req.on('error', reject);
  });

  try {
    await sseReady;

    const info = await requestJson(baseUrl, 'GET', '/api/info');
    assert.equal(info.status, 200);
    assert.equal(info.data.port, port);

    const catRes = await requestJson(baseUrl, 'GET', '/api/catalog');
    assert.equal(catRes.status, 200);
    const pollo = catRes.data.products.find((p) => p.name === 'Pollo al Spiedo');
    const variantId = pollo.variants[0].id;

    const orderRes = await requestJson(baseUrl, 'POST', '/api/orders', {
      customerName: 'Sofía',
      orderType: 'mostrador',
      paymentMethod: 'transferencia',
      items: [{ variantId, quantity: 1, notes: 'Cortado en presas' }],
    });
    assert.equal(orderRes.status, 201);
    const orderId = orderRes.data.order.id;

    const patchRes = await requestJson(
      baseUrl,
      'PATCH',
      `/api/orders/${orderId}/status`,
      { status: 'preparing' }
    );
    assert.equal(patchRes.status, 200);
    assert.equal(patchRes.data.order.kitchen_status, 'preparing');

    await new Promise((r) => setTimeout(r, 80));

    assert.ok(receivedEvents.some((e) => e.event === 'order:created'));
    assert.ok(receivedEvents.some((e) => e.event === 'order:updated'));

    const kitchenRes = await requestJson(baseUrl, 'GET', '/api/kitchen/summary');
    assert.equal(kitchenRes.status, 200);
    assert.equal(kitchenRes.data.counts.preparing, 1);

    const csvRes = await fetch(`${baseUrl}/api/reports/export.csv`);
    assert.equal(csvRes.status, 200);
    const csvText = await csvRes.text();
    assert.ok(csvText.includes('Sofía'));
    assert.ok(csvText.includes('Pollo al Spiedo'));
  } finally {
    sseAbort.abort();
    await app.closeAll();
  }
});

test('Etapa 6: Archivos estáticos, gestión de catálogo, stock masivo y flujo completo de caja', async () => {
  const app = createAppServer({ dbPath: ':memory:' });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const { port } = app.server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const staticRoutes = [
      '/',
      '/index.html',
      '/cocina.html',
      '/admin.html',
      '/styles.css',
      '/common.js',
      '/caja.js',
      '/cocina.js',
      '/admin.js',
    ];
    for (const route of staticRoutes) {
      const res = await fetch(`${baseUrl}${route}`);
      assert.equal(res.status, 200, `Ruta estática falló: ${route}`);
    }

    // Seguridad: evitar path traversal
    const traversal = await fetch(`${baseUrl}/../package.json`);
    assert.ok(traversal.status === 403 || traversal.status === 404);

    // Crear categoría y producto nuevo vía HTTP
    const catRes = await requestJson(baseUrl, 'POST', '/api/categories', {
      name: 'Postres',
    });
    assert.equal(catRes.status, 201);

    const prodRes = await requestJson(baseUrl, 'POST', '/api/products', {
      name: 'Flan Casero',
      categoryId: catRes.data.category.id,
      stockQty: 12,
      unitLabel: 'porción',
      variants: [{ name: 'Con dulce de leche', price: 3200, stockMultiplier: 1 }],
    });
    assert.equal(prodRes.status, 201);
    const flan = prodRes.data.product;

    // Ajuste de stock masivo y apertura de caja
    const openRes = await requestJson(baseUrl, 'POST', '/api/cash/open', {
      openingAmount: 5000,
    });
    assert.equal(openRes.status, 201);

    const bulkRes = await requestJson(baseUrl, 'POST', '/api/stock/bulk', {
      items: [{ productId: flan.id, stockQty: 20 }],
    });
    assert.equal(bulkRes.status, 200);

    // Venta y posterior anulación con restauración
    const orderRes = await requestJson(baseUrl, 'POST', '/api/orders', {
      paymentMethod: 'efectivo',
      cashReceived: 10000,
      items: [{ variantId: flan.variants[0].id, quantity: 2 }],
    });
    assert.equal(orderRes.status, 201);
    assert.equal(orderRes.data.order.change_given, 3600);

    const cancelRes = await requestJson(
      baseUrl,
      'POST',
      `/api/orders/${orderRes.data.order.id}/cancel`,
      { reason: 'Prueba' }
    );
    assert.equal(cancelRes.status, 200);
    assert.equal(cancelRes.data.order.kitchen_status, 'cancelled');

    const closeRes = await requestJson(baseUrl, 'POST', '/api/cash/close', {
      countedCash: 5000,
    });
    assert.equal(closeRes.status, 200);
    assert.equal(closeRes.data.summary.expectedCash, 5000);
  } finally {
    await app.closeAll();
  }
});
