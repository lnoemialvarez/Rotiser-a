import test from 'node:test';
import assert from 'node:assert/strict';
import { createStore } from '../src/store.js';

test('Menú K&M completo, PIN Admin, ventas con empanadas/extras, stock, cocina y cierre', () => {
  const store = createStore(':memory:');
  try {
    const catalog = store.getCatalog();
    assert.deepEqual(
      catalog.categories.map((c) => c.name),
      ['Hamburguesas', 'Panchos', 'Papas fritas', 'Pizzas', 'Empanadas', 'Gaseosas', 'Cervezas', 'Helados']
    );
    assert.ok(catalog.products.length >= 40);
    assert.ok(catalog.quickNotes.some((q) => q.note_group === 'aderezo' && q.label === 'Mayonesa'));
    assert.ok(catalog.quickNotes.some((q) => q.note_group === 'condimento' && q.label === 'Orégano'));
    assert.ok(
      !catalog.quickNotes.some((q) =>
        ['Con salsa KyM', 'Sin salsa KyM', 'Condimentadas'].includes(q.label)
      )
    );
    const customAderezo = store.createQuickNote('Barbacoa', 'aderezo');
    assert.equal(customAderezo.note_group, 'aderezo');

    // Configuración de comanda desactivada por defecto y modificable
    assert.equal(catalog.settings.comandaEnabled, false);
    assert.equal(store.updateSettings({ comandaEnabled: true }).comandaEnabled, true);
    assert.equal(store.getSettings().comandaEnabled, true);
    store.updateSettings({ comandaEnabled: false });

    // Verificar papas con extras integrados al precio y nota
    const papas = catalog.products.find((p) => p.name === 'Porción de Papas');
    const extraAd = catalog.products.find((p) => p.name === 'Extra Aderezos');
    const extraCond = catalog.products.find((p) => p.name === 'Extra Condimentadas');
    assert.ok(papas && extraAd && extraCond);

    // Verificar PIN Admin inicial y cambio de PIN
    assert.equal(store.verifyAdminPin('1234'), true);
    assert.equal(store.verifyAdminPin('0000'), false);
    store.updateAdminPin({ currentPin: '1234', newPin: '4321' });
    assert.equal(store.verifyAdminPin('4321'), true);
    assert.equal(store.verifyAdminPin('1234'), false);

    const burgerKym = catalog.products.find((p) => p.name === 'Hamburguesa KyM');
    const muzza = catalog.products.find((p) => p.name === 'Muzza');
    const empanadaCarne = catalog.products.find((p) => p.name === 'Empanadas de Carne');
    const lataQuilmes = catalog.products.find((p) => p.name === 'Lata Quilmes');
    assert.ok(burgerKym && muzza && empanadaCarne && lataQuilmes);
    assert.equal(burgerKym.image_url, '/assets/hamburguesa.svg');
    assert.equal(empanadaCarne.image_url, '/assets/empanada.svg');
    assert.equal(lataQuilmes.image_url, '/assets/cerveza.svg');

    const burgerDoble = burgerKym.variants.find((v) => v.name === 'Doble');
    const mediaDocena = empanadaCarne.variants.find((v) => v.name === '1/2 Docena');
    assert.equal(burgerDoble.price, 9000);
    assert.equal(mediaDocena.price, 6000);
    assert.equal(muzza.variants[0].price, 9900);

    store.openCashSession({ openingAmount: 10000, notes: 'Turno noche' });

    const order1 = store.createOrder({
      customerName: 'Martín',
      orderType: 'mostrador',
      paymentMethod: 'efectivo',
      cashReceived: 25000,
      notes: 'Llamar fuerte',
      items: [
        { variantId: burgerDoble.id, quantity: 1, notes: 'Sin cebolla' },
        { variantId: mediaDocena.id, quantity: 1, notes: 'Bien cocidas' },
        {
          variantId: papas.variants[0].id,
          quantity: 1,
          extraVariantIds: [extraAd.variants[0].id, extraCond.variants[0].id],
          notes: 'Aderezos (+$500): Mayonesa | Condimentadas (+$300): Orégano',
        },
      ],
    });

    assert.equal(order1.order_number, 1);
    assert.equal(order1.total, 9000 + 6000 + 7700);
    assert.equal(order1.items[2].unit_price, 7700);
    assert.ok(order1.items[2].notes.includes('Mayonesa'));
    assert.equal(order1.change_given, 2300);
    assert.equal(order1.kitchen_status, 'pending');

    // Stock: burgerKym 25 - 1 = 24; empanadaCarne 60 - 6 = 54
    let updatedCatalog = store.getCatalog();
    assert.equal(updatedCatalog.products.find((p) => p.id === burgerKym.id).stock_qty, 24);
    assert.equal(updatedCatalog.products.find((p) => p.id === empanadaCarne.id).stock_qty, 54);

    // Venta con pago mixto
    const order2 = store.createOrder({
      customerName: 'Laura',
      orderType: 'retiro',
      paymentMethod: 'mixto',
      paymentDetails: { efectivo: 5000, transferencia: 7900, tarjeta: 0 },
      items: [
        { variantId: muzza.variants[0].id, quantity: 1, notes: '' },
        { variantId: lataQuilmes.variants[0].id, quantity: 1, notes: '' },
      ],
    });
    assert.equal(order2.order_number, 2);
    assert.equal(order2.total, 9900 + 3000);

    // Resumen de cocina consolidado: no debe incluir bebidas
    const kitchen = store.getKitchenSummary();
    assert.equal(kitchen.counts.pending, 2);
    assert.ok(kitchen.prepSummary.some((x) => x.label.includes('Hamburguesa KyM')));
    assert.ok(!kitchen.prepSummary.some((x) => x.label.includes('Lata Quilmes')));
    const kOrder2 = kitchen.orders.find((o) => o.id === order2.id);
    assert.equal(kOrder2.items.length, 1);
    assert.equal(kOrder2.items[0].product_name, 'Muzza');

    // Pedido solo de helados + bebidas no va a Cocina ni a Pedidos en curso en Caja
    const helado = catalog.products.find((p) => p.category_name === 'Helados');
    assert.ok(helado);
    const heladoDrinkOrder = store.createOrder({
      orderType: 'mostrador',
      paymentMethod: 'efectivo',
      items: [
        { variantId: lataQuilmes.variants[0].id, quantity: 1 },
        { variantId: helado.variants[0].id, quantity: 1 },
      ],
    });
    assert.equal(heladoDrinkOrder.kitchen_status, 'delivered');
    assert.ok(
      !store.listOrders({ activeKitchenOnly: true }).some((o) => o.id === heladoDrinkOrder.id)
    );
    assert.ok(!store.getKitchenSummary().orders.some((o) => o.id === heladoDrinkOrder.id));
    store.cancelOrder(heladoDrinkOrder.id, 'Limpieza test');

    // Marcar entrega parcial por ítem en pedido de mostrador
    const toggled = store.toggleOrderItemDelivered(order1.id, order1.items[0].id, true);
    assert.equal(toggled.items[0].item_delivered, true);
    assert.equal(toggled.items[1].item_delivered, false);

    // Transiciones de estado en cocina
    const prepOrder = store.updateKitchenStatus(order1.id, 'preparing');
    assert.equal(prepOrder.kitchen_status, 'preparing');
    const readyOrder = store.updateKitchenStatus(order1.id, 'ready');
    assert.equal(readyOrder.kitchen_status, 'ready');

    // Anular order2 y verificar restauración automática de stock
    const cancelled = store.cancelOrder(order2.id, 'Cliente canceló');
    assert.equal(cancelled.kitchen_status, 'cancelled');
    assert.throws(() => store.cancelOrder(order2.id), /ya estaba anulado/);

    updatedCatalog = store.getCatalog();
    assert.equal(updatedCatalog.products.find((p) => p.id === muzza.id).stock_qty, 20);
    assert.equal(updatedCatalog.products.find((p) => p.id === lataQuilmes.id).stock_qty, 24);

    // Cierre de caja: apertura 10000 + order1 efectivo 22700 = 32700
    const closed = store.closeCashSession({ countedCash: 32700, notes: 'Todo ok' });
    assert.equal(closed.summary.totalSales, 22700);
    assert.equal(closed.summary.expectedCash, 32700);
    assert.equal(closed.summary.difference, 0);
    assert.equal(closed.summary.cancelledCount, 2);
  } finally {
    store.close();
  }
});

test('pedidos abiertos (mesas): abrir, agregar ítems, preparar en cocina y cobrar', () => {
  const store = createStore(':memory:');
  try {
    store.openCashSession({ openingCash: 5000 });
    const catalog = store.getCatalog();
    const pancho = catalog.products.find((p) => p.name === 'Super Pancho');
    const muzza = catalog.products.find((p) => p.name === 'Muzza');
    const agua = catalog.products.find((p) => p.name === 'Agua 500cc');

    // Exige número de mesa al abrir pedido sin cobrar
    assert.throws(
      () =>
        store.createOrder({
          isOpen: true,
          tableNumber: '   ',
          items: [{ variantId: pancho.variants[0].id, quantity: 1 }],
        }),
      /número de mesa/
    );

    // Abrir Mesa 4 con 1 Super Pancho ($2500)
    const openOrder = store.createOrder({
      isOpen: true,
      tableNumber: 'Mesa 4',
      customerName: 'Sofi',
      items: [{ variantId: pancho.variants[0].id, quantity: 1 }],
    });
    assert.equal(openOrder.is_open, true);
    assert.equal(openOrder.payment_status, 'unpaid');
    assert.equal(openOrder.table_number, 'Mesa 4');
    assert.equal(openOrder.total, pancho.variants[0].price);

    // Separado en listOrders(openOnly) y fuera de paidActiveOnly y ventas cobradas
    assert.equal(store.listOrders({ openOnly: true }).length, 1);
    assert.equal(store.listOrders({ paidActiveOnly: true }).length, 0);
    let cash = store.getCashSummary();
    assert.equal(cash.totalSales, 0);
    assert.equal(cash.openTabsCount, 1);
    assert.equal(cash.openTabsTotal, pancho.variants[0].price);

    // Cocina lo prepara y marca LISTO -> el primer ítem queda item_kitchen_done = true
    store.updateKitchenStatus(openOrder.id, 'preparing');
    const readyTab = store.updateKitchenStatus(openOrder.id, 'ready');
    assert.equal(readyTab.items[0].item_kitchen_done, true);

    // Cliente pide 1 Muzza y 1 Agua más -> cocina vuelve a pending solo para preparar lo nuevo
    const added = store.addItemsToOpenOrder(openOrder.id, {
      items: [
        { variantId: muzza.variants[0].id, quantity: 1 },
        { variantId: agua.variants[0].id, quantity: 1 },
      ],
    });
    assert.equal(added.addedNeedsKitchen, true);
    assert.equal(added.order.kitchen_status, 'pending');
    assert.equal(
      added.order.total,
      pancho.variants[0].price + muzza.variants[0].price + agua.variants[0].price
    );

    const kSummary = store.getKitchenSummary();
    const kTab = kSummary.orders.find((o) => o.id === openOrder.id);
    assert.ok(kTab);
    // Cocina ve alimentos (Pancho marcado Ya salió + Muzza nueva), sin Agua
    assert.equal(kTab.items.length, 2);
    assert.equal(kTab.items.find((i) => i.product_name === 'Super Pancho').item_kitchen_done, true);
    assert.equal(kTab.items.find((i) => i.product_name === 'Muzza').item_kitchen_done, false);
    // Prep summary no vuelve a contar el Super Pancho que ya salió
    assert.ok(!kSummary.prepSummary.some((p) => p.label.includes('Super Pancho')));
    assert.equal(kSummary.prepSummary.find((p) => p.label.includes('Muzza')).quantity, 1);

    // Cocina prepara lo nuevo y marca listo; Caja cobra por transferencia
    store.updateKitchenStatus(openOrder.id, 'ready');
    const paidOrder = store.payOpenOrder(openOrder.id, {
      paymentMethod: 'transferencia',
      markDelivered: true,
    });
    assert.equal(paidOrder.is_open, false);
    assert.equal(paidOrder.payment_status, 'paid');
    assert.equal(paidOrder.payment_method, 'transferencia');
    assert.equal(paidOrder.kitchen_status, 'delivered');
    assert.equal(store.listOrders({ openOnly: true }).length, 0);

    cash = store.getCashSummary();
    assert.equal(cash.openTabsCount, 0);
    assert.equal(
      cash.totalSales,
      pancho.variants[0].price + muzza.variants[0].price + agua.variants[0].price
    );
  } finally {
    store.close();
  }
});
