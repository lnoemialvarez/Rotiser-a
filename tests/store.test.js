import test from 'node:test';
import assert from 'node:assert/strict';
import { createStore } from '../src/store.js';

test('Etapa 1: catálogo inicial, venta con fracciones/combos, stock, cocina y cierre de caja', () => {
  const store = createStore(':memory:');
  try {
    const catalog = store.getCatalog();
    assert.ok(catalog.categories.length >= 5);
    assert.ok(catalog.products.length >= 8);
    assert.ok(catalog.quickNotes.length >= 5);

    const pollo = catalog.products.find((p) => p.name === 'Pollo al Spiedo');
    const empanadas = catalog.products.find((p) => p.name === 'Empanadas de Carne');
    const comboFam = catalog.products.find((p) =>
      p.name.startsWith('Combo Familiar')
    );
    const papas = catalog.products.find((p) => p.name === 'Papas Fritas');
    assert.ok(pollo && empanadas && comboFam && papas);

    const medioPolloVar = pollo.variants.find((v) => v.name === '1/2 Pollo');
    const docenaVar = empanadas.variants.find((v) => v.name === 'Docena (12)');
    const comboVar = comboFam.variants[0];

    store.openCashSession({ openingAmount: 10000, notes: 'Turno noche' });

    const order1 = store.createOrder({
      customerName: 'Martín',
      orderType: 'mostrador',
      paymentMethod: 'efectivo',
      cashReceived: 30000,
      notes: 'Llamar fuerte',
      items: [
        { variantId: medioPolloVar.id, quantity: 1, notes: 'Sin sal' },
        { variantId: docenaVar.id, quantity: 1, notes: 'Bien cocidas' },
      ],
    });

    assert.equal(order1.order_number, 1);
    assert.equal(order1.total, 9000 + 13500);
    assert.equal(order1.change_given, 7500);
    assert.equal(order1.kitchen_status, 'pending');

    // Verificar descuento de stock: 20 - 0.5 = 19.5 pollos; 60 - 12 = 48 empanadas
    let updatedCatalog = store.getCatalog();
    assert.equal(
      updatedCatalog.products.find((p) => p.id === pollo.id).stock_qty,
      19.5
    );
    assert.equal(
      updatedCatalog.products.find((p) => p.id === empanadas.id).stock_qty,
      48
    );

    // Venta de combo con pago mixto
    const order2 = store.createOrder({
      customerName: 'Laura',
      orderType: 'retiro',
      paymentMethod: 'mixto',
      paymentDetails: { efectivo: 10000, transferencia: 13500, tarjeta: 0 },
      items: [{ variantId: comboVar.id, quantity: 1, notes: 'Salsa aparte' }],
    });
    assert.equal(order2.order_number, 2);
    assert.equal(order2.total, 23500);

    // Combo descontó 1 pollo (19.5 -> 18.5) y 1.5 papas (30 -> 28.5)
    updatedCatalog = store.getCatalog();
    assert.equal(
      updatedCatalog.products.find((p) => p.id === pollo.id).stock_qty,
      18.5
    );
    assert.equal(
      updatedCatalog.products.find((p) => p.id === papas.id).stock_qty,
      28.5
    );

    // Resumen de cocina consolidado
    const kitchen = store.getKitchenSummary();
    assert.equal(kitchen.counts.pending, 2);
    const polloPrep = kitchen.prepSummary.find((x) =>
      x.label.includes('Pollo al Spiedo')
    );
    assert.ok(polloPrep);

    // Transiciones de estado en cocina
    const prepOrder = store.updateKitchenStatus(order1.id, 'preparing');
    assert.equal(prepOrder.kitchen_status, 'preparing');
    assert.ok(prepOrder.preparing_at);

    const readyOrder = store.updateKitchenStatus(order1.id, 'ready');
    assert.equal(readyOrder.kitchen_status, 'ready');

    // Anular order2 y verificar restauración automática de stock
    const cancelled = store.cancelOrder(order2.id, 'Cliente canceló');
    assert.equal(cancelled.kitchen_status, 'cancelled');
    assert.throws(() => store.cancelOrder(order2.id), /ya estaba anulado/);

    updatedCatalog = store.getCatalog();
    assert.equal(
      updatedCatalog.products.find((p) => p.id === pollo.id).stock_qty,
      19.5
    );
    assert.equal(
      updatedCatalog.products.find((p) => p.id === papas.id).stock_qty,
      30
    );

    // Cierre de caja: apertura 10000 + order1 efectivo 22500 = 32500
    const closed = store.closeCashSession({ countedCash: 32500, notes: 'Todo ok' });
    assert.equal(closed.summary.totalSales, 22500);
    assert.equal(closed.summary.expectedCash, 32500);
    assert.equal(closed.summary.difference, 0);
    assert.equal(closed.summary.cancelledCount, 1);
  } finally {
    store.close();
  }
});
