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

  // Conectar cliente SSE simulando pantalla de cocina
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

    // Crear pedido desde caja
    const orderRes = await requestJson(baseUrl, 'POST', '/api/orders', {
      customerName: 'Sofía',
      orderType: 'mostrador',
      paymentMethod: 'transferencia',
      items: [{ variantId, quantity: 1, notes: 'Cortado en presas' }],
    });
    assert.equal(orderRes.status, 201);
    const orderId = orderRes.data.order.id;

    // Actualizar estado desde cocina
    const patchRes = await requestJson(
      baseUrl,
      'PATCH',
      `/api/orders/${orderId}/status`,
      { status: 'preparing' }
    );
    assert.equal(patchRes.status, 200);
    assert.equal(patchRes.data.order.kitchen_status, 'preparing');

    // Esperar brevemente a que lleguen los eventos SSE
    await new Promise((r) => setTimeout(r, 80));

    assert.ok(receivedEvents.some((e) => e.event === 'order:created'));
    assert.ok(receivedEvents.some((e) => e.event === 'order:updated'));

    // Verificar resumen de cocina y exportación CSV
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
