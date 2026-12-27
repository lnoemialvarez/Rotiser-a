import test from 'node:test';
import assert from 'node:assert/strict';
import { createStore } from '../src/store.js';

test('Catálogo de 5 rubros, PIN Admin, ventas con fracciones/combos, stock, cocina y cierre', () => {
  const store = createStore(':memory:');
  try {
    const catalog = store.getCatalog();
    assert.deepEqual(
      catalog.categories.map((c) => c.name),
      ['Hamburguesas', 'Panchos', 'Papas fritas', 'Pizzas', 'Bebidas']
    );
    assert.ok(catalog.products.length >= 14);
    assert.ok(catalog.quickNotes.length >= 5);

    // Verificar PIN Admin inicial y cambio de PIN
    assert.equal(store.verifyAdminPin('1234'), true);
    assert.equal(store.verifyAdminPin('0000'), false);
    store.updateAdminPin({ currentPin: '1234', newPin: '4321' });
    assert.equal(store.verifyAdminPin('4321'), true);
    assert.equal(store.verifyAdminPin('1234'), false);

    const burger = catalog.products.find((p) => p.name === 'Hamburguesa Clásica');
    const pizza = catalog.products.find((p) => p.name === 'Pizza Muzzarella');
    const papas = catalog.products.find((p) => p.name === 'Papas Fritas Clásicas');
    const bebida = catalog.products.find((p) => p.name === 'Gaseosa 500ml');
    assert.ok(burger && pizza && papas && bebida);
    assert.equal(burger.image_url, '/assets/hamburguesa.svg');

    // Crear un combo desde Admin
    const comboCat = catalog.categories.find((c) => c.name === 'Hamburguesas');
    const combo = store.createProduct({
      categoryId: comboCat.id,
      name: 'Combo Burger + Papas + Gaseosa',
      isCombo: true,
      imageUrl: '/assets/hamburguesa.svg',
      variants: [{ name: 'Única', price: 11000, stockMultiplier: 1 }],
      comboItems: [
        { componentProductId: burger.id, quantity: 1 },
        { componentProductId: papas.id, quantity: 1 },
        { componentProductId: bebida.id, quantity: 1 },
      ],
    });

    const burgerDoble = burger.variants.find((v) => v.name === 'Doble');
    const pizzaChica = pizza.variants.find((v) => v.name.startsWith('Chica'));

    store.openCashSession({ openingAmount: 10000, notes: 'Turno noche' });

    const order1 = store.createOrder({
      customerName: 'Martín',
      orderType: 'mostrador',
      paymentMethod: 'efectivo',
      cashReceived: 20000,
      notes: 'Llamar fuerte',
      items: [
        { variantId: burgerDoble.id, quantity: 1, notes: 'Sin cebolla' },
        { variantId: pizzaChica.id, quantity: 1, notes: 'Bien cocida' },
      ],
    });

    assert.equal(order1.order_number, 1);
    assert.equal(order1.total, 8500 + 7500);
    assert.equal(order1.change_given, 4000);
    assert.equal(order1.kitchen_status, 'pending');

    // Stock: burger 30 - 1 = 29; pizza 20 - 0.5 = 19.5
    let updatedCatalog = store.getCatalog();
    assert.equal(updatedCatalog.products.find((p) => p.id === burger.id).stock_qty, 29);
    assert.equal(updatedCatalog.products.find((p) => p.id === pizza.id).stock_qty, 19.5);

    // Venta de combo con pago mixto
    const order2 = store.createOrder({
      customerName: 'Laura',
      orderType: 'retiro',
      paymentMethod: 'mixto',
      paymentDetails: { efectivo: 5000, transferencia: 6000, tarjeta: 0 },
      items: [{ variantId: combo.variants[0].id, quantity: 1, notes: 'Aderezos aparte' }],
    });
    assert.equal(order2.order_number, 2);
    assert.equal(order2.total, 11000);

    // Combo descontó 1 burger (29->28), 1 papas (35->34) y 1 bebida (40->39)
    updatedCatalog = store.getCatalog();
    assert.equal(updatedCatalog.products.find((p) => p.id === burger.id).stock_qty, 28);
    assert.equal(updatedCatalog.products.find((p) => p.id === papas.id).stock_qty, 34);
    assert.equal(updatedCatalog.products.find((p) => p.id === bebida.id).stock_qty, 39);

    // Resumen de cocina consolidado
    const kitchen = store.getKitchenSummary();
    assert.equal(kitchen.counts.pending, 2);
    assert.ok(kitchen.prepSummary.some((x) => x.label.includes('Hamburguesa Clásica')));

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
    assert.equal(updatedCatalog.products.find((p) => p.id === burger.id).stock_qty, 29);
    assert.equal(updatedCatalog.products.find((p) => p.id === papas.id).stock_qty, 35);

    // Cierre de caja: apertura 10000 + order1 efectivo 16000 = 26000
    const closed = store.closeCashSession({ countedCash: 26000, notes: 'Todo ok' });
    assert.equal(closed.summary.totalSales, 16000);
    assert.equal(closed.summary.expectedCash, 26000);
    assert.equal(closed.summary.difference, 0);
    assert.equal(closed.summary.cancelledCount, 1);
  } finally {
    store.close();
  }
});
