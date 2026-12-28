import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createAppServer } from '../src/server.js';

async function requestJson(baseUrl, method, route, body, cookie = '') {
  const headers = {};
  if (body) headers['Content-Type'] = 'application/json';
  if (cookie) headers.Cookie = cookie;
  const res = await fetch(`${baseUrl}${route}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json();
  const setCookie = res.headers.get('set-cookie') || '';
  return { status: res.status, data, cookie: setCookie.split(';')[0] };
}

async function loginAs(baseUrl, role, pin) {
  const res = await requestJson(baseUrl, 'POST', '/api/auth/login', { role, pin });
  assert.equal(res.status, 200);
  assert.ok(res.cookie.includes('roticeria_session='));
  return res.cookie;
}

test('API HTTP, SSE y flujo completo con sesión Admin', async () => {
  const app = createAppServer({ dbPath: ':memory:' });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const { port } = app.server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  const receivedEvents = [];
  const sseAbort = new AbortController();

  try {
    const adminCookie = await loginAs(baseUrl, 'admin', '1234');

    const sseReady = new Promise((resolve, reject) => {
      const req = http.get(
        `${baseUrl}/api/events`,
        { headers: { Cookie: adminCookie } },
        (res) => {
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
        }
      );
      req.on('error', reject);
    });

    await sseReady;

    const info = await requestJson(baseUrl, 'GET', '/api/info', null, adminCookie);
    assert.equal(info.status, 200);
    assert.equal(info.data.port, port);

    const catRes = await requestJson(baseUrl, 'GET', '/api/catalog', null, adminCookie);
    assert.equal(catRes.status, 200);
    const burger = catRes.data.products.find((p) => p.name === 'Hamburguesa Normal');
    assert.ok(burger);
    const variantId = burger.variants[0].id;

    const orderRes = await requestJson(
      baseUrl,
      'POST',
      '/api/orders',
      {
        customerName: 'Sofía',
        orderType: 'mostrador',
        paymentMethod: 'transferencia',
        items: [{ variantId, quantity: 1, notes: 'Sin cebolla' }],
      },
      adminCookie
    );
    assert.equal(orderRes.status, 201);
    const orderId = orderRes.data.order.id;

    const patchRes = await requestJson(
      baseUrl,
      'PATCH',
      `/api/orders/${orderId}/status`,
      { status: 'preparing' },
      adminCookie
    );
    assert.equal(patchRes.status, 200);
    assert.equal(patchRes.data.order.kitchen_status, 'preparing');

    await new Promise((r) => setTimeout(r, 80));

    assert.ok(receivedEvents.some((e) => e.event === 'order:created'));
    assert.ok(receivedEvents.some((e) => e.event === 'order:updated'));

    const kitchenRes = await requestJson(baseUrl, 'GET', '/api/kitchen/summary', null, adminCookie);
    assert.equal(kitchenRes.status, 200);
    assert.equal(kitchenRes.data.counts.preparing, 1);

    const csvRes = await fetch(`${baseUrl}/api/reports/export.csv`, {
      headers: { Cookie: adminCookie },
    });
    assert.equal(csvRes.status, 200);
    const csvText = await csvRes.text();
    assert.ok(csvText.includes('Sofía'));
    assert.ok(csvText.includes('Hamburguesa Normal'));
  } finally {
    sseAbort.abort();
    await app.closeAll();
  }
});

test('Aislamiento estricto por rol (Caja, Cocina, Admin), enlaces directos y subida de imagen', async () => {
  const app = createAppServer({ dbPath: ':memory:' });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const { port } = app.server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // Sin sesión: HTML redirige a login.html y API devuelve 401
    const unauthHome = await fetch(`${baseUrl}/`, { redirect: 'manual' });
    assert.equal(unauthHome.status, 302);
    assert.ok(unauthHome.headers.get('location').includes('/login.html'));

    const unauthApi = await fetch(`${baseUrl}/api/catalog`);
    assert.equal(unauthApi.status, 401);

    const publicRoutes = [
      '/login.html',
      '/login.js',
      '/styles.css',
      '/common.js',
      '/assets/hamburguesa.svg',
      '/assets/pancho.svg',
      '/assets/papas.svg',
      '/assets/pizza.svg',
      '/assets/empanada.svg',
      '/assets/bebida.svg',
      '/assets/cerveza.svg',
      '/assets/helado.svg',
    ];
    for (const route of publicRoutes) {
      const res = await fetch(`${baseUrl}${route}`);
      assert.equal(res.status, 200, `Ruta pública falló: ${route}`);
    }

    // Sesión Admin accede a todas las vistas
    const adminCookie = await loginAs(baseUrl, 'admin', '1234');
    for (const route of ['/', '/index.html', '/cocina.html', '/admin.html', '/caja.js', '/cocina.js', '/admin.js']) {
      const res = await fetch(`${baseUrl}${route}`, { headers: { Cookie: adminCookie } });
      assert.equal(res.status, 200, `Admin no pudo acceder a: ${route}`);
    }

    // Obtener links exclusivos desde Admin
    const linksRes = await requestJson(baseUrl, 'GET', '/api/admin/access-links', null, adminCookie);
    assert.equal(linksRes.status, 200);
    const cajaPath = new URL(linksRes.data.localCajaLink).pathname;
    const cocinaPath = new URL(linksRes.data.localCocinaLink).pathname;

    // Entrar como CAJA vía link exclusivo HTTP
    const cajaAccess = await fetch(`${baseUrl}${cajaPath}`, { redirect: 'manual' });
    assert.equal(cajaAccess.status, 302);
    assert.equal(cajaAccess.headers.get('location'), '/');
    const cajaCookie = (cajaAccess.headers.get('set-cookie') || '').split(';')[0];
    assert.ok(cajaCookie.includes('roticeria_session='));

    // Caja puede ver Caja, pero NO Cocina ni Admin
    assert.equal((await fetch(`${baseUrl}/`, { headers: { Cookie: cajaCookie } })).status, 200);
    const cajaToCocina = await fetch(`${baseUrl}/cocina.html`, {
      headers: { Cookie: cajaCookie },
      redirect: 'manual',
    });
    assert.equal(cajaToCocina.status, 302);
    assert.equal(cajaToCocina.headers.get('location'), '/');
    const cajaToAdmin = await fetch(`${baseUrl}/admin.html`, {
      headers: { Cookie: cajaCookie },
      redirect: 'manual',
    });
    assert.equal(cajaToAdmin.status, 302);
    assert.equal(cajaToAdmin.headers.get('location'), '/');
    assert.equal(
      (await fetch(`${baseUrl}/api/kitchen/summary`, { headers: { Cookie: cajaCookie } })).status,
      403
    );
    assert.equal(
      (await fetch(`${baseUrl}/api/cash/summary`, { headers: { Cookie: cajaCookie } })).status,
      403
    );

    // Entrar como COCINA vía link exclusivo HTTP
    const cocinaAccess = await fetch(`${baseUrl}${cocinaPath}`, { redirect: 'manual' });
    assert.equal(cocinaAccess.status, 302);
    assert.equal(cocinaAccess.headers.get('location'), '/cocina.html');
    const cocinaCookie = (cocinaAccess.headers.get('set-cookie') || '').split(';')[0];

    // Cocina puede ver Cocina, pero NO Caja ni Admin
    assert.equal(
      (await fetch(`${baseUrl}/cocina.html`, { headers: { Cookie: cocinaCookie } })).status,
      200
    );
    const cocinaToCaja = await fetch(`${baseUrl}/`, {
      headers: { Cookie: cocinaCookie },
      redirect: 'manual',
    });
    assert.equal(cocinaToCaja.status, 302);
    assert.equal(cocinaToCaja.headers.get('location'), '/cocina.html');
    const cocinaToAdmin = await fetch(`${baseUrl}/admin.html`, {
      headers: { Cookie: cocinaCookie },
      redirect: 'manual',
    });
    assert.equal(cocinaToAdmin.status, 302);
    assert.equal(cocinaToAdmin.headers.get('location'), '/cocina.html');
    assert.equal(
      (await fetch(`${baseUrl}/api/catalog`, { headers: { Cookie: cocinaCookie } })).status,
      403
    );

    // Caja crea un pedido, Cocina lo prepara y marca listo (no puede marcar entregado), Caja marca ítem entregado
    const catRes = await requestJson(baseUrl, 'GET', '/api/catalog', null, cajaCookie);
    const pancho = catRes.data.products.find((p) => p.name === 'Super Pancho');
    const orderRes = await requestJson(
      baseUrl,
      'POST',
      '/api/orders',
      {
        orderType: 'mostrador',
        paymentMethod: 'efectivo',
        cashReceived: 10000,
        items: [{ variantId: pancho.variants[0].id, quantity: 2 }],
      },
      cajaCookie
    );
    assert.equal(orderRes.status, 201);
    const orderId = orderRes.data.order.id;
    const itemId = orderRes.data.order.items[0].id;

    // Cocina intenta marcar entregado -> 403; marcar preparing -> 200
    const cocinaDeliver = await requestJson(
      baseUrl,
      'PATCH',
      `/api/orders/${orderId}/status`,
      { status: 'delivered' },
      cocinaCookie
    );
    assert.equal(cocinaDeliver.status, 403);

    const cocinaPrep = await requestJson(
      baseUrl,
      'PATCH',
      `/api/orders/${orderId}/status`,
      { status: 'preparing' },
      cocinaCookie
    );
    assert.equal(cocinaPrep.status, 200);

    // Caja marca ítem entregado y luego pedido entregado
    const itemDeliv = await requestJson(
      baseUrl,
      'PATCH',
      `/api/orders/${orderId}/items/${itemId}/delivered`,
      { delivered: true },
      cajaCookie
    );
    assert.equal(itemDeliv.status, 200);
    assert.equal(itemDeliv.data.order.items[0].item_delivered, true);

    const cajaDeliver = await requestJson(
      baseUrl,
      'PATCH',
      `/api/orders/${orderId}/status`,
      { status: 'delivered' },
      cajaCookie
    );
    assert.equal(cajaDeliver.status, 200);

    // Flujo Pedido Abierto / Mesa desde Caja -> Cocina -> Agregar ítem -> Cobrar
    const openTableRes = await requestJson(
      baseUrl,
      'POST',
      '/api/orders',
      {
        isOpen: true,
        tableNumber: '7',
        customerName: 'Mesa Test',
        items: [{ variantId: pancho.variants[0].id, quantity: 1 }],
      },
      cajaCookie
    );
    assert.equal(openTableRes.status, 201);
    const openTabId = openTableRes.data.order.id;
    assert.equal(openTableRes.data.order.is_open, true);
    assert.equal(openTableRes.data.order.table_number, '7');

    const openListRes = await requestJson(baseUrl, 'GET', '/api/orders?openOnly=1', null, cajaCookie);
    assert.ok(openListRes.data.orders.some((o) => o.id === openTabId));
    const paidListRes = await requestJson(
      baseUrl,
      'GET',
      '/api/orders?paidActiveOnly=1',
      null,
      cajaCookie
    );
    assert.ok(!paidListRes.data.orders.some((o) => o.id === openTabId));

    // Cocina ve el pedido abierto y lo marca LISTO
    const kitchenBeforeAdd = await requestJson(
      baseUrl,
      'GET',
      '/api/kitchen/summary',
      null,
      cocinaCookie
    );
    assert.equal(
      kitchenBeforeAdd.data.orders.find((o) => o.id === openTabId).table_number,
      '7'
    );
    await requestJson(
      baseUrl,
      'PATCH',
      `/api/orders/${openTabId}/status`,
      { status: 'ready' },
      cocinaCookie
    );

    // Cocina no puede agregar ítems ni cobrar
    const cocinaAddForbidden = await requestJson(
      baseUrl,
      'POST',
      `/api/orders/${openTabId}/items`,
      { items: [{ variantId: pancho.variants[0].id, quantity: 1 }] },
      cocinaCookie
    );
    assert.equal(cocinaAddForbidden.status, 403);

    // Caja agrega otro pancho -> vuelve a pending en Cocina y duplica total
    const addItemsRes = await requestJson(
      baseUrl,
      'POST',
      `/api/orders/${openTabId}/items`,
      { items: [{ variantId: pancho.variants[0].id, quantity: 1 }] },
      cajaCookie
    );
    assert.equal(addItemsRes.status, 200);
    assert.equal(addItemsRes.data.addedNeedsKitchen, true);
    assert.equal(addItemsRes.data.order.kitchen_status, 'pending');
    assert.equal(addItemsRes.data.order.total, pancho.variants[0].price * 2);

    // Caja cobra la mesa
    const payOpenRes = await requestJson(
      baseUrl,
      'POST',
      `/api/orders/${openTabId}/pay`,
      { paymentMethod: 'efectivo', cashReceived: 10000 },
      cajaCookie
    );
    assert.equal(payOpenRes.status, 200);
    assert.equal(payOpenRes.data.order.is_open, false);
    assert.equal(payOpenRes.data.order.payment_status, 'paid');

    const openListAfterPay = await requestJson(
      baseUrl,
      'GET',
      '/api/orders?openOnly=1',
      null,
      cajaCookie
    );
    assert.ok(!openListAfterPay.data.orders.some((o) => o.id === openTabId));

    // Regenerar links invalida sesiones anteriores de Caja y Cocina
    await requestJson(baseUrl, 'POST', '/api/admin/rotate-links', {}, adminCookie);
    assert.equal(
      (await fetch(`${baseUrl}/api/catalog`, { headers: { Cookie: cajaCookie } })).status,
      401
    );
    assert.equal(
      (await fetch(`${baseUrl}/api/kitchen/summary`, { headers: { Cookie: cocinaCookie } })).status,
      401
    );

    // Subir imagen desde Admin
    const tinyPngBase64 =
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
    const uploadRes = await requestJson(
      baseUrl,
      'POST',
      '/api/upload-image',
      { dataUrl: `data:image/png;base64,${tinyPngBase64}`, filename: 'test.png' },
      adminCookie
    );
    assert.equal(uploadRes.status, 201);
    assert.equal((await fetch(`${baseUrl}${uploadRes.data.imageUrl}`)).status, 200);
  } finally {
    await app.closeAll();
  }
});
