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

test('API HTTP y sincronización SSE en tiempo real entre Caja y Cocina', async () => {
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
    const burger = catRes.data.products.find((p) => p.name === 'Hamburguesa Normal');
    assert.ok(burger);
    const variantId = burger.variants[0].id;

    const orderRes = await requestJson(baseUrl, 'POST', '/api/orders', {
      customerName: 'Sofía',
      orderType: 'mostrador',
      paymentMethod: 'transferencia',
      items: [{ variantId, quantity: 1, notes: 'Sin cebolla' }],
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
    assert.ok(csvText.includes('Hamburguesa Normal'));
  } finally {
    sseAbort.abort();
    await app.closeAll();
  }
});

test('Archivos estáticos, PIN Admin, subida de imagen y flujo completo de caja', async () => {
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
      '/assets/hamburguesa.svg',
      '/assets/pancho.svg',
      '/assets/papas.svg',
      '/assets/pizza.svg',
      '/assets/empanada.svg',
      '/assets/bebida.svg',
      '/assets/cerveza.svg',
      '/assets/helado.svg',
    ];
    for (const route of staticRoutes) {
      const res = await fetch(`${baseUrl}${route}`);
      assert.equal(res.status, 200, `Ruta estática falló: ${route}`);
    }

    // Seguridad: evitar path traversal
    const traversal = await fetch(`${baseUrl}/../package.json`);
    assert.ok(traversal.status === 403 || traversal.status === 404);

    // Verificar PIN Admin
    const badPin = await requestJson(baseUrl, 'POST', '/api/admin/verify-pin', {
      pin: '9999',
    });
    assert.equal(badPin.status, 401);

    const goodPin = await requestJson(baseUrl, 'POST', '/api/admin/verify-pin', {
      pin: '1234',
    });
    assert.equal(goodPin.status, 200);

    // Agregar aderezo y condimento editables vía HTTP
    const addAderezo = await requestJson(baseUrl, 'POST', '/api/quick-notes', {
      label: 'Alioli',
      noteGroup: 'aderezo',
    });
    assert.equal(addAderezo.status, 201);
    assert.equal(addAderezo.data.note.note_group, 'aderezo');

    // Verificar y alternar configuración de comanda vía HTTP
    const getSettings = await requestJson(baseUrl, 'GET', '/api/settings');
    assert.equal(getSettings.status, 200);
    assert.equal(getSettings.data.comandaEnabled, false);

    const putSettings = await requestJson(baseUrl, 'PUT', '/api/settings', {
      comandaEnabled: true,
    });
    assert.equal(putSettings.status, 200);
    assert.equal(putSettings.data.comandaEnabled, true);

    // Subir imagen de prueba (PNG 1x1) y verificar que se sirva
    const tinyPngBase64 =
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
    const uploadRes = await requestJson(baseUrl, 'POST', '/api/upload-image', {
      dataUrl: `data:image/png;base64,${tinyPngBase64}`,
      filename: 'test.png',
    });
    assert.equal(uploadRes.status, 201);
    assert.ok(uploadRes.data.imageUrl.startsWith('/uploads/'));
    const imgFetch = await fetch(`${baseUrl}${uploadRes.data.imageUrl}`);
    assert.equal(imgFetch.status, 200);

    // Crear producto nuevo desde Admin con la imagen subida
    const catalogRes = await requestJson(baseUrl, 'GET', '/api/catalog');
    const panchoCat = catalogRes.data.categories.find((c) => c.name === 'Panchos');

    const prodRes = await requestJson(baseUrl, 'POST', '/api/products', {
      name: 'Pancho Alemán',
      categoryId: panchoCat.id,
      stockQty: 15,
      unitLabel: 'unidad',
      imageUrl: uploadRes.data.imageUrl,
      variants: [{ name: 'Única', price: 5200, stockMultiplier: 1 }],
    });
    assert.equal(prodRes.status, 201);
    const pancho = prodRes.data.product;
    assert.equal(pancho.image_url, uploadRes.data.imageUrl);

    // Apertura de caja, venta y cierre
    const openRes = await requestJson(baseUrl, 'POST', '/api/cash/open', {
      openingAmount: 5000,
    });
    assert.equal(openRes.status, 201);

    const orderRes = await requestJson(baseUrl, 'POST', '/api/orders', {
      paymentMethod: 'efectivo',
      cashReceived: 15000,
      items: [{ variantId: pancho.variants[0].id, quantity: 2 }],
    });
    assert.equal(orderRes.status, 201);
    assert.equal(orderRes.data.order.change_given, 4600);

    // Marcar ítem como entregado en Mostrador
    const itemId = orderRes.data.order.items[0].id;
    const itemDelivRes = await requestJson(
      baseUrl,
      'PATCH',
      `/api/orders/${orderRes.data.order.id}/items/${itemId}/delivered`,
      { delivered: true }
    );
    assert.equal(itemDelivRes.status, 200);
    assert.equal(itemDelivRes.data.order.items[0].item_delivered, true);

    const closeRes = await requestJson(baseUrl, 'POST', '/api/cash/close', {
      countedCash: 15400,
    });
    assert.equal(closeRes.status, 200);
    assert.equal(closeRes.data.summary.expectedCash, 15400);
  } finally {
    await app.closeAll();
  }
});
