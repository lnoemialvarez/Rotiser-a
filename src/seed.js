/**
 * Carga datos iniciales editables para los 5 rubros de la roticería:
 * Hamburguesas, Panchos, Papas fritas, Pizzas y Bebidas.
 * @param {import('node:sqlite').DatabaseSync} db
 */
export function seedInitialData(db) {
  db.prepare(
    "INSERT OR IGNORE INTO settings (key, value) VALUES ('admin_pin', '1234')"
  ).run();

  const countRow = db.prepare('SELECT COUNT(*) AS count FROM categories').get();
  let shouldReseedOldDemo = false;
  if (countRow.count > 0) {
    const ordersCount = db.prepare('SELECT COUNT(*) AS count FROM orders').get().count;
    const hasOldDemo = db
      .prepare("SELECT COUNT(*) AS count FROM categories WHERE name IN ('Pollos y Carnes', 'Empanadas y Tartas')")
      .get().count;
    if (ordersCount === 0 && hasOldDemo > 0) {
      shouldReseedOldDemo = true;
    } else {
      return;
    }
  }

  const now = new Date().toISOString();
  db.exec('BEGIN IMMEDIATE;');
  try {
    if (shouldReseedOldDemo) {
      db.exec(`
        DELETE FROM stock_movements;
        DELETE FROM combo_items;
        DELETE FROM product_variants;
        DELETE FROM products;
        DELETE FROM categories;
        DELETE FROM quick_notes;
      `);
    }

    const insertCategory = db.prepare(
      'INSERT INTO categories (name, sort_order, active) VALUES (?, ?, 1)'
    );

    const catIds = {};
    const categories = [
      ['Hamburguesas', 1],
      ['Panchos', 2],
      ['Papas fritas', 3],
      ['Pizzas', 4],
      ['Bebidas', 5],
    ];
    for (const [name, order] of categories) {
      const res = insertCategory.run(name, order);
      catIds[name] = Number(res.lastInsertRowid);
    }

    const insertProduct = db.prepare(`
      INSERT INTO products (
        category_id, name, description, track_stock, stock_qty,
        low_stock_threshold, unit_label, image_url, is_combo, active, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
    `);
    const insertVariant = db.prepare(`
      INSERT INTO product_variants (
        product_id, name, price, stock_multiplier, sort_order, active
      ) VALUES (?, ?, ?, ?, ?, 1)
    `);

    const createProd = (cat, prod, variants) => {
      const res = insertProduct.run(
        catIds[cat],
        prod.name,
        prod.description ?? '',
        prod.trackStock ? 1 : 0,
        prod.stockQty ?? 0,
        prod.lowStockThreshold ?? 3,
        prod.unitLabel ?? 'unidad',
        prod.imageUrl ?? '',
        prod.isCombo ? 1 : 0,
        now
      );
      const pid = Number(res.lastInsertRowid);
      variants.forEach((v, idx) => {
        insertVariant.run(pid, v.name, v.price, v.multiplier ?? 1, idx + 1);
      });
      return pid;
    };

    // 1. Hamburguesas
    createProd(
      'Hamburguesas',
      {
        name: 'Hamburguesa Clásica',
        description: 'Medallón de carne, lechuga, tomate y aderezo',
        trackStock: true,
        stockQty: 30,
        lowStockThreshold: 5,
        unitLabel: 'unidad',
        imageUrl: '/assets/hamburguesa.svg',
      },
      [
        { name: 'Simple', price: 6500, multiplier: 1 },
        { name: 'Doble', price: 8500, multiplier: 1 },
      ]
    );

    createProd(
      'Hamburguesas',
      {
        name: 'Hamburguesa con Queso',
        description: 'Medallón de carne y doble queso cheddar',
        trackStock: true,
        stockQty: 30,
        lowStockThreshold: 5,
        unitLabel: 'unidad',
        imageUrl: '/assets/hamburguesa.svg',
      },
      [
        { name: 'Simple', price: 7000, multiplier: 1 },
        { name: 'Doble', price: 9200, multiplier: 1 },
      ]
    );

    createProd(
      'Hamburguesas',
      {
        name: 'Hamburguesa Completa',
        description: 'Jamón, queso, huevo, lechuga y tomate',
        trackStock: true,
        stockQty: 25,
        lowStockThreshold: 5,
        unitLabel: 'unidad',
        imageUrl: '/assets/hamburguesa.svg',
      },
      [
        { name: 'Simple', price: 8200, multiplier: 1 },
        { name: 'Doble', price: 10500, multiplier: 1 },
      ]
    );

    createProd(
      'Hamburguesas',
      {
        name: 'Hamburguesa Bacon & Cheddar',
        description: 'Panceta crocante, cheddar y cebolla caramelizada',
        trackStock: true,
        stockQty: 20,
        lowStockThreshold: 4,
        unitLabel: 'unidad',
        imageUrl: '/assets/hamburguesa.svg',
      },
      [
        { name: 'Simple', price: 8800, multiplier: 1 },
        { name: 'Doble', price: 11200, multiplier: 1 },
      ]
    );

    // 2. Panchos
    createProd(
      'Panchos',
      {
        name: 'Pancho Clásico',
        description: 'Salchicha, pan suave y aderezos a elección',
        trackStock: true,
        stockQty: 40,
        lowStockThreshold: 8,
        unitLabel: 'unidad',
        imageUrl: '/assets/pancho.svg',
      },
      [{ name: 'Única', price: 3200, multiplier: 1 }]
    );

    createProd(
      'Panchos',
      {
        name: 'Super Pancho',
        description: 'Salchicha larga con lluvia de papas pay',
        trackStock: true,
        stockQty: 35,
        lowStockThreshold: 6,
        unitLabel: 'unidad',
        imageUrl: '/assets/pancho.svg',
      },
      [{ name: 'Única', price: 4500, multiplier: 1 }]
    );

    createProd(
      'Panchos',
      {
        name: 'Pancho Cheddar y Panceta',
        description: 'Salchicha, cheddar fundido y panceta picada',
        trackStock: true,
        stockQty: 25,
        lowStockThreshold: 5,
        unitLabel: 'unidad',
        imageUrl: '/assets/pancho.svg',
      },
      [{ name: 'Única', price: 5400, multiplier: 1 }]
    );

    // 3. Papas fritas
    createProd(
      'Papas fritas',
      {
        name: 'Papas Fritas Clásicas',
        description: 'Crujientes al punto justo',
        trackStock: true,
        stockQty: 35,
        lowStockThreshold: 6,
        unitLabel: 'porción',
        imageUrl: '/assets/papas.svg',
      },
      [
        { name: 'Chicas', price: 3800, multiplier: 1 },
        { name: 'Grandes', price: 5500, multiplier: 1.5 },
      ]
    );

    createProd(
      'Papas fritas',
      {
        name: 'Papas Cheddar y Panceta',
        description: 'Con salsa cheddar y bacon crocante',
        trackStock: true,
        stockQty: 25,
        lowStockThreshold: 5,
        unitLabel: 'porción',
        imageUrl: '/assets/papas.svg',
      },
      [
        { name: 'Chicas', price: 5400, multiplier: 1 },
        { name: 'Grandes', price: 7500, multiplier: 1.5 },
      ]
    );

    // 4. Pizzas
    createProd(
      'Pizzas',
      {
        name: 'Pizza Muzzarella',
        description: 'Salsa de tomate, muzzarella y aceitunas',
        trackStock: true,
        stockQty: 20,
        lowStockThreshold: 4,
        unitLabel: 'pizza',
        imageUrl: '/assets/pizza.svg',
      },
      [
        { name: 'Chica (4 porc.)', price: 7500, multiplier: 0.5 },
        { name: 'Grande (8 porc.)', price: 12500, multiplier: 1 },
      ]
    );

    createProd(
      'Pizzas',
      {
        name: 'Pizza Napolitana',
        description: 'Muzzarella, tomate en rodajas, ajo y orégano',
        trackStock: true,
        stockQty: 15,
        lowStockThreshold: 3,
        unitLabel: 'pizza',
        imageUrl: '/assets/pizza.svg',
      },
      [
        { name: 'Chica (4 porc.)', price: 8500, multiplier: 0.5 },
        { name: 'Grande (8 porc.)', price: 14000, multiplier: 1 },
      ]
    );

    createProd(
      'Pizzas',
      {
        name: 'Pizza Especial',
        description: 'Muzzarella, jamón cocido y morrones',
        trackStock: true,
        stockQty: 15,
        lowStockThreshold: 3,
        unitLabel: 'pizza',
        imageUrl: '/assets/pizza.svg',
      },
      [
        { name: 'Chica (4 porc.)', price: 9200, multiplier: 0.5 },
        { name: 'Grande (8 porc.)', price: 15200, multiplier: 1 },
      ]
    );

    createProd(
      'Pizzas',
      {
        name: 'Pizza Fugazzeta',
        description: 'Doble muzzarella y cebolla caramelizada',
        trackStock: true,
        stockQty: 15,
        lowStockThreshold: 3,
        unitLabel: 'pizza',
        imageUrl: '/assets/pizza.svg',
      },
      [
        { name: 'Chica (4 porc.)', price: 8500, multiplier: 0.5 },
        { name: 'Grande (8 porc.)', price: 13800, multiplier: 1 },
      ]
    );

    // 5. Bebidas (ejemplos editables hasta definir marcas)
    createProd(
      'Bebidas',
      {
        name: 'Gaseosa 500ml',
        description: 'Marca a definir desde Admin',
        trackStock: true,
        stockQty: 40,
        lowStockThreshold: 6,
        unitLabel: 'botella',
        imageUrl: '/assets/bebida.svg',
      },
      [{ name: '500ml', price: 2500, multiplier: 1 }]
    );

    createProd(
      'Bebidas',
      {
        name: 'Gaseosa 1.5L',
        description: 'Marca a definir desde Admin',
        trackStock: true,
        stockQty: 24,
        lowStockThreshold: 4,
        unitLabel: 'botella',
        imageUrl: '/assets/bebida.svg',
      },
      [{ name: '1.5L', price: 4200, multiplier: 1 }]
    );

    createProd(
      'Bebidas',
      {
        name: 'Agua Mineral 500ml',
        description: 'Con o sin gas',
        trackStock: true,
        stockQty: 30,
        lowStockThreshold: 6,
        unitLabel: 'botella',
        imageUrl: '/assets/bebida.svg',
      },
      [{ name: '500ml', price: 1800, multiplier: 1 }]
    );

    createProd(
      'Bebidas',
      {
        name: 'Cerveza Lata 473ml',
        description: 'Bien fría',
        trackStock: true,
        stockQty: 24,
        lowStockThreshold: 4,
        unitLabel: 'lata',
        imageUrl: '/assets/bebida.svg',
      },
      [{ name: '473ml', price: 3400, multiplier: 1 }]
    );

    const insertNote = db.prepare(
      'INSERT INTO quick_notes (label, sort_order, active) VALUES (?, ?, 1)'
    );
    const notes = [
      'Sin sal',
      'Sin aderezos',
      'Sin cebolla',
      'Sin tomate',
      'Bien cocido',
      'Aderezos aparte',
      'Para llevar',
    ];
    notes.forEach((label, idx) => insertNote.run(label, idx + 1));

    db.exec('COMMIT;');
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  }
}
