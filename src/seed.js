/**
 * Carga datos iniciales de ejemplo de roticería si la base de datos está vacía.
 * @param {import('node:sqlite').DatabaseSync} db
 */
export function seedInitialData(db) {
  const countRow = db.prepare('SELECT COUNT(*) AS count FROM categories').get();
  if (countRow.count > 0) {
    return;
  }

  const now = new Date().toISOString();
  db.exec('BEGIN IMMEDIATE;');
  try {
    const insertCategory = db.prepare(
      'INSERT INTO categories (name, sort_order, active) VALUES (?, ?, 1)'
    );

    const catIds = {};
    const categories = [
      ['Pollos y Carnes', 1],
      ['Empanadas y Tartas', 2],
      ['Guarniciones', 3],
      ['Combos', 4],
      ['Bebidas', 5],
    ];
    for (const [name, order] of categories) {
      const res = insertCategory.run(name, order);
      catIds[name] = Number(res.lastInsertRowid);
    }

    const insertProduct = db.prepare(`
      INSERT INTO products (
        category_id, name, description, track_stock, stock_qty,
        low_stock_threshold, unit_label, is_combo, active, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
    `);
    const insertVariant = db.prepare(`
      INSERT INTO product_variants (
        product_id, name, price, stock_multiplier, sort_order, active
      ) VALUES (?, ?, ?, ?, ?, 1)
    `);
    const insertComboItem = db.prepare(`
      INSERT INTO combo_items (combo_product_id, component_product_id, quantity)
      VALUES (?, ?, ?)
    `);

    const productIds = {};
    const createProd = (cat, prod, variants) => {
      const res = insertProduct.run(
        catIds[cat],
        prod.name,
        prod.description ?? '',
        prod.trackStock ? 1 : 0,
        prod.stockQty ?? 0,
        prod.lowStockThreshold ?? 3,
        prod.unitLabel ?? 'unidad',
        prod.isCombo ? 1 : 0,
        now
      );
      const pid = Number(res.lastInsertRowid);
      productIds[prod.name] = pid;
      variants.forEach((v, idx) => {
        insertVariant.run(pid, v.name, v.price, v.multiplier ?? 1, idx + 1);
      });
      return pid;
    };

    createProd(
      'Pollos y Carnes',
      {
        name: 'Pollo al Spiedo',
        description: 'Pollo dorado al spiedo con condimento de la casa',
        trackStock: true,
        stockQty: 20,
        lowStockThreshold: 4,
        unitLabel: 'pollo',
      },
      [
        { name: 'Entero', price: 16500, multiplier: 1 },
        { name: '1/2 Pollo', price: 9000, multiplier: 0.5 },
        { name: '1/4 Pollo', price: 5000, multiplier: 0.25 },
      ]
    );

    createProd(
      'Pollos y Carnes',
      {
        name: 'Milanesa de Carne',
        description: 'Clásica o napolitana',
        trackStock: true,
        stockQty: 15,
        lowStockThreshold: 3,
        unitLabel: 'porción',
      },
      [
        { name: 'Clásica', price: 7800, multiplier: 1 },
        { name: 'Napolitana', price: 9500, multiplier: 1 },
      ]
    );

    createProd(
      'Empanadas y Tartas',
      {
        name: 'Empanadas de Carne',
        description: 'Carne cortada a cuchillo al horno',
        trackStock: true,
        stockQty: 60,
        lowStockThreshold: 12,
        unitLabel: 'unidad',
      },
      [
        { name: 'Unidad', price: 1300, multiplier: 1 },
        { name: 'Media Docena (6)', price: 7200, multiplier: 6 },
        { name: 'Docena (12)', price: 13500, multiplier: 12 },
      ]
    );

    createProd(
      'Empanadas y Tartas',
      {
        name: 'Empanadas de Jamón y Queso',
        description: 'Jamón cocido y muzzarella',
        trackStock: true,
        stockQty: 48,
        lowStockThreshold: 12,
        unitLabel: 'unidad',
      },
      [
        { name: 'Unidad', price: 1300, multiplier: 1 },
        { name: 'Media Docena (6)', price: 7200, multiplier: 6 },
        { name: 'Docena (12)', price: 13500, multiplier: 12 },
      ]
    );

    createProd(
      'Empanadas y Tartas',
      {
        name: 'Tarta de Verdura',
        description: 'Acelga, queso y huevo',
        trackStock: true,
        stockQty: 8,
        lowStockThreshold: 2,
        unitLabel: 'tarta',
      },
      [
        { name: 'Porción (1/4)', price: 3200, multiplier: 0.25 },
        { name: 'Entera', price: 11000, multiplier: 1 },
      ]
    );

    createProd(
      'Guarniciones',
      {
        name: 'Papas Fritas',
        description: 'Porción recién hecha',
        trackStock: true,
        stockQty: 30,
        lowStockThreshold: 5,
        unitLabel: 'porción',
      },
      [
        { name: 'Chica', price: 3500, multiplier: 1 },
        { name: 'Grande', price: 5200, multiplier: 1.5 },
      ]
    );

    createProd(
      'Guarniciones',
      {
        name: 'Ensalada Rusa',
        description: 'Papa, zanahoria, arvejas y mayonesa',
        trackStock: true,
        stockQty: 16,
        lowStockThreshold: 3,
        unitLabel: 'porción',
      },
      [
        { name: '250g', price: 3200, multiplier: 0.5 },
        { name: '500g', price: 5600, multiplier: 1 },
      ]
    );

    createProd(
      'Bebidas',
      {
        name: 'Gaseosa 1.5L',
        description: 'Línea cola o lima limón bien fría',
        trackStock: true,
        stockQty: 24,
        lowStockThreshold: 4,
        unitLabel: 'botella',
      },
      [{ name: '1.5 Litros', price: 3800, multiplier: 1 }]
    );

    const comboFamiliarId = createProd(
      'Combos',
      {
        name: 'Combo Familiar Pollo + Papas + Gaseosa',
        description: '1 Pollo al Spiedo + 1 Papa Grande + 1 Gaseosa 1.5L',
        trackStock: false,
        stockQty: 0,
        lowStockThreshold: 0,
        unitLabel: 'combo',
        isCombo: true,
      },
      [{ name: 'Combo completo', price: 23500, multiplier: 1 }]
    );
    insertComboItem.run(comboFamiliarId, productIds['Pollo al Spiedo'], 1);
    insertComboItem.run(comboFamiliarId, productIds['Papas Fritas'], 1.5);
    insertComboItem.run(comboFamiliarId, productIds['Gaseosa 1.5L'], 1);

    const comboMedioId = createProd(
      'Combos',
      {
        name: 'Combo 1/2 Pollo + Papas Chicas',
        description: 'Ideal para 2 personas',
        trackStock: false,
        stockQty: 0,
        lowStockThreshold: 0,
        unitLabel: 'combo',
        isCombo: true,
      },
      [{ name: 'Combo completo', price: 11500, multiplier: 1 }]
    );
    insertComboItem.run(comboMedioId, productIds['Pollo al Spiedo'], 0.5);
    insertComboItem.run(comboMedioId, productIds['Papas Fritas'], 1);

    const insertNote = db.prepare(
      'INSERT INTO quick_notes (label, sort_order, active) VALUES (?, ?, 1)'
    );
    const notes = [
      'Sin sal',
      'Bien cocido',
      'Salsa aparte',
      'Sin cebolla',
      'Cortado en presas',
      'Para llevar',
      'Sin mayonesa',
    ];
    notes.forEach((label, idx) => insertNote.run(label, idx + 1));

    db.exec('COMMIT;');
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  }
}
