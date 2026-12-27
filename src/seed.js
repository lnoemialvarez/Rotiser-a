import crypto from 'node:crypto';

/**
 * Carga las listas iniciales de aderezos, condimentos y aclaraciones si aún no existen.
 * @param {import('node:sqlite').DatabaseSync} db
 */
function ensureGroupedQuickNotes(db) {
  const seeded = db
    .prepare("SELECT value FROM settings WHERE key = 'extras_notes_seeded'")
    .get();
  if (seeded?.value === '1') return;

  const upsertNote = db.prepare(`
    INSERT INTO quick_notes (label, note_group, sort_order, active)
    VALUES (?, ?, ?, 1)
    ON CONFLICT(label) DO UPDATE SET note_group = excluded.note_group, active = 1
  `);

  const aderezos = [
    'Mayonesa',
    'Ketchup',
    'Mostaza',
    'Picante',
    'Salsa Golf',
    'Salsa KyM',
    'Chimichurri',
  ];
  aderezos.forEach((label, idx) => upsertNote.run(label, 'aderezo', idx + 1));

  const condimentos = [
    'Pimienta',
    'Ajo',
    'Orégano',
    'Ají molido',
    'Provenzal',
    'Pimentón',
  ];
  condimentos.forEach((label, idx) => upsertNote.run(label, 'condimento', idx + 1));

  db.prepare(
    "INSERT INTO settings (key, value) VALUES ('extras_notes_seeded', '1') ON CONFLICT(key) DO UPDATE SET value = excluded.value"
  ).run();
}

function ensureNotesCleanup(db) {
  const cleaned = db
    .prepare("SELECT value FROM settings WHERE key = 'notes_cleanup_v1'")
    .get();
  if (cleaned?.value === '1') return;

  db.prepare(
    "UPDATE quick_notes SET active = 0 WHERE label IN ('Con salsa KyM', 'Sin salsa KyM', 'Condimentadas')"
  ).run();
  db.prepare(
    "INSERT INTO settings (key, value) VALUES ('notes_cleanup_v1', '1') ON CONFLICT(key) DO UPDATE SET value = excluded.value"
  ).run();
}

function ensureHeladosCategory(db) {
  const seeded = db
    .prepare("SELECT value FROM settings WHERE key = 'helados_seeded_v1'")
    .get();
  if (seeded?.value === '1') return;

  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO categories (name, sort_order, active) VALUES ('Helados', 8, 1)
    ON CONFLICT(name) DO UPDATE SET sort_order = 8, active = 1
  `).run();
  const cat = db.prepare("SELECT id FROM categories WHERE name = 'Helados'").get();

  const existingProds = db
    .prepare('SELECT COUNT(*) AS count FROM products WHERE category_id = ?')
    .get(cat.id).count;

  if (existingProds === 0) {
    const insertProduct = db.prepare(`
      INSERT INTO products (
        category_id, name, description, track_stock, stock_qty,
        low_stock_threshold, unit_label, image_url, is_combo, active, created_at
      ) VALUES (?, ?, ?, 1, ?, ?, ?, '/assets/helado.svg', 0, 1, ?)
    `);
    const insertVariant = db.prepare(`
      INSERT INTO product_variants (
        product_id, name, price, stock_multiplier, sort_order, active
      ) VALUES (?, 'Única', ?, 1, 1, 1)
    `);
    const helados = [
      ['Palito de Agua', 'Editable desde Admin', 1500, 30, 5, 'unidad'],
      ['Palito Bombón', 'Editable desde Admin', 2200, 30, 5, 'unidad'],
      ['Helado 1/4 Kg', 'Editable desde Admin', 4500, 20, 4, 'pote'],
      ['Helado 1/2 Kg', 'Editable desde Admin', 8000, 20, 4, 'pote'],
      ['Helado 1 Kg', 'Editable desde Admin', 14500, 15, 3, 'pote'],
    ];
    for (const [name, desc, price, stockQty, low, unit] of helados) {
      const res = insertProduct.run(cat.id, name, desc, stockQty, low, unit, now);
      insertVariant.run(Number(res.lastInsertRowid), price);
    }
  }

  db.prepare(
    "INSERT INTO settings (key, value) VALUES ('helados_seeded_v1', '1') ON CONFLICT(key) DO UPDATE SET value = excluded.value"
  ).run();
}

function ensureRoleAuthSettings(db) {
  const defaults = [
    ['admin_pin', '1234'],
    ['caja_pin', '1111'],
    ['cocina_pin', '2222'],
    ['comanda_enabled', '0'],
    ['caja_token', crypto.randomBytes(8).toString('hex')],
    ['cocina_token', crypto.randomBytes(8).toString('hex')],
    ['auth_secret', crypto.randomBytes(16).toString('hex')],
  ];
  const stmt = db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)');
  for (const [k, v] of defaults) {
    stmt.run(k, v);
  }
}

/**
 * Carga el menú oficial de la roticería (Menú K&M), completamente editable desde Admin.
 * @param {import('node:sqlite').DatabaseSync} db
 */
export function seedInitialData(db) {
  ensureRoleAuthSettings(db);

  const menuVersionRow = db
    .prepare("SELECT value FROM settings WHERE key = 'menu_version'")
    .get();
  if (menuVersionRow?.value === 'kym_v1') {
    ensureGroupedQuickNotes(db);
    ensureNotesCleanup(db);
    ensureHeladosCategory(db);
    return;
  }

  const countRow = db.prepare('SELECT COUNT(*) AS count FROM categories').get();
  const ordersCount = db.prepare('SELECT COUNT(*) AS count FROM orders').get().count;

  const now = new Date().toISOString();
  db.exec('BEGIN IMMEDIATE;');
  try {
    if (countRow.count > 0 && ordersCount === 0) {
      db.exec(`
        DELETE FROM stock_movements;
        DELETE FROM combo_items;
        DELETE FROM product_variants;
        DELETE FROM products;
        DELETE FROM categories;
        DELETE FROM quick_notes;
      `);
    } else if (countRow.count > 0) {
      // Hay pedidos históricos: desactivar el menú anterior sin romper claves foráneas
      db.exec(`
        UPDATE categories SET active = 0;
        UPDATE products SET active = 0;
        UPDATE product_variants SET active = 0;
        UPDATE quick_notes SET active = 0;
      `);
    }

    const upsertCategory = db.prepare(`
      INSERT INTO categories (name, sort_order, active) VALUES (?, ?, 1)
      ON CONFLICT(name) DO UPDATE SET sort_order = excluded.sort_order, active = 1
    `);

    const catIds = {};
    const categories = [
      ['Hamburguesas', 1],
      ['Panchos', 2],
      ['Papas fritas', 3],
      ['Pizzas', 4],
      ['Empanadas', 5],
      ['Gaseosas', 6],
      ['Cervezas', 7],
    ];
    for (const [name, order] of categories) {
      upsertCategory.run(name, order);
      const row = db.prepare('SELECT id FROM categories WHERE name = ?').get(name);
      catIds[name] = row.id;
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
        prod.trackStock !== false ? 1 : 0,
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

    // 1. HAMBURGUESAS (incluye papas fritas)
    createProd(
      'Hamburguesas',
      {
        name: 'Hamburguesa Normal',
        description: 'Incluye papas fritas',
        stockQty: 30,
        lowStockThreshold: 5,
        imageUrl: '/assets/hamburguesa.svg',
      },
      [
        { name: 'Simple', price: 6500 },
        { name: 'Doble', price: 7900 },
      ]
    );

    createProd(
      'Hamburguesas',
      {
        name: 'Con Queso Cremoso',
        description: 'Incluye papas fritas',
        stockQty: 30,
        lowStockThreshold: 5,
        imageUrl: '/assets/hamburguesa.svg',
      },
      [
        { name: 'Simple', price: 7000 },
        { name: 'Doble', price: 8500 },
      ]
    );

    createProd(
      'Hamburguesas',
      {
        name: 'Hamburguesa KyM',
        description: 'Cebolla caramelizada, paleta, tomate, salsa KyM. Incluye papas fritas',
        stockQty: 25,
        lowStockThreshold: 5,
        imageUrl: '/assets/hamburguesa.svg',
      },
      [
        { name: 'Simple', price: 7500 },
        { name: 'Doble', price: 9000 },
      ]
    );

    createProd(
      'Hamburguesas',
      {
        name: 'Hamburguesa Kymortal',
        description: 'Incluye papas fritas',
        stockQty: 20,
        lowStockThreshold: 4,
        imageUrl: '/assets/hamburguesa.svg',
      },
      [
        { name: 'Simple', price: 9000 },
        { name: 'Doble', price: 10900 },
      ]
    );

    createProd(
      'Hamburguesas',
      {
        name: 'Extra Medallón',
        description: 'Adicional de carne para hamburguesa',
        stockQty: 40,
        lowStockThreshold: 5,
        imageUrl: '/assets/hamburguesa.svg',
      },
      [{ name: 'Única', price: 2300 }]
    );

    // 2. PANCHOS
    const panchos = [
      ['Super Pancho', '', 2500, 40],
      ['Pancho con Huevo', '', 3300, 30],
      ['Pancho con Cheddar', '', 3500, 30],
      ['Pancho con J&Q', 'Jamón y queso', 4000, 30],
      ['Pancho KyM', 'Salchicha ahumada, salsa criolla, chimichurri, salsa KyM', 4500, 25],
      ['Pancho con Poncho', '', 3500, 30],
    ];
    for (const [name, description, price, stockQty] of panchos) {
      createProd(
        'Panchos',
        {
          name,
          description,
          stockQty,
          lowStockThreshold: 6,
          imageUrl: '/assets/pancho.svg',
        },
        [{ name: 'Única', price }]
      );
    }

    // 3. PAPAS FRITAS
    createProd(
      'Papas fritas',
      {
        name: 'Porción de Papas',
        description: 'Opción con aderezos (+$500) o condimentadas (+$300)',
        stockQty: 35,
        lowStockThreshold: 6,
        unitLabel: 'porción',
        imageUrl: '/assets/papas.svg',
      },
      [{ name: 'Única', price: 6900 }]
    );

    createProd(
      'Papas fritas',
      {
        name: 'Papas con Cheddar',
        description: 'Porción con salsa cheddar',
        stockQty: 25,
        lowStockThreshold: 5,
        unitLabel: 'porción',
        imageUrl: '/assets/papas.svg',
      },
      [{ name: 'Única', price: 7900 }]
    );

    createProd(
      'Papas fritas',
      {
        name: 'Salchipapa',
        description: 'Papas fritas con salchicha',
        stockQty: 25,
        lowStockThreshold: 5,
        unitLabel: 'porción',
        imageUrl: '/assets/papas.svg',
      },
      [{ name: 'Única', price: 7900 }]
    );

    createProd(
      'Papas fritas',
      {
        name: 'Cono de Papas',
        description: 'Porción en cono',
        stockQty: 40,
        lowStockThreshold: 8,
        unitLabel: 'cono',
        imageUrl: '/assets/papas.svg',
      },
      [{ name: 'Única', price: 3900 }]
    );

    createProd(
      'Papas fritas',
      {
        name: 'Extra Aderezos',
        description: 'Adicional para papas fritas',
        trackStock: false,
        imageUrl: '/assets/papas.svg',
      },
      [{ name: 'Única', price: 500 }]
    );

    createProd(
      'Papas fritas',
      {
        name: 'Extra Condimentadas',
        description: 'Pimienta, ajo y orégano',
        trackStock: false,
        imageUrl: '/assets/papas.svg',
      },
      [{ name: 'Única', price: 300 }]
    );

    // 4. PIZZAS
    const pizzas = [
      ['Muzza', 9900],
      ['Especial', 12500],
      ['Choclo', 13500],
      ['Napolitana', 10500],
      ['Fugazzeta', 10500],
      ['Hawaiana', 14500],
      ['Pizzetas', 3500],
    ];
    for (const [name, price] of pizzas) {
      createProd(
        'Pizzas',
        {
          name,
          stockQty: 20,
          lowStockThreshold: 4,
          unitLabel: 'pizza',
          imageUrl: '/assets/pizza.svg',
        },
        [{ name: 'Única', price }]
      );
    }

    // 5. EMPANADAS
    const empanadas = ['Empanadas de Carne', 'Empanadas de Jamón y Queso', 'Empanadas de Carne Picante'];
    for (const name of empanadas) {
      createProd(
        'Empanadas',
        {
          name,
          stockQty: 60,
          lowStockThreshold: 12,
          unitLabel: 'unidad',
          imageUrl: '/assets/empanada.svg',
        },
        [
          { name: '1/2 Docena', price: 6000, multiplier: 6 },
          { name: '1 Docena', price: 11500, multiplier: 12 },
        ]
      );
    }

    // 6. GASEOSAS
    const gaseosas = [
      ['Agua 500cc', 900],
      ['Coca Cola 500cc', 2000],
      ['Fanta 500cc', 2000],
      ['Sprite 500cc', 2000],
      ['Coca Cola 1.2L', 3500],
      ['Fanta 1.2L', 3500],
      ['Sprite 1.2L', 3500],
      ['Talca 3L', 2900],
      ['Agua Saborizada 1.5L', 2000],
      ['Coca Cola 2.5L Retorn.', 4900],
      ['Coca Cola Descart.', 5500],
    ];
    for (const [name, price] of gaseosas) {
      createProd(
        'Gaseosas',
        {
          name,
          stockQty: 30,
          lowStockThreshold: 6,
          unitLabel: 'botella',
          imageUrl: '/assets/bebida.svg',
        },
        [{ name: 'Única', price }]
      );
    }

    // 7. CERVEZAS
    const cervezas = [
      ['Lata Quilmes', 3000],
      ['Lata Baja Cero', 2900],
      ['Lata Dr. Lemon', 3000],
      ['Lata Fernet', 3000],
      ['Porroncito', 2000],
      ['Latón Quilmes', 3500],
      ['Quilmes 1L', 4000],
      ['Dr. Lemon 750ml', 3500],
      ['Vino Estancia Mendoza', 5500],
      ['Champagne', 6000],
      ['Fernet Búho', 11500],
    ];
    for (const [name, price] of cervezas) {
      createProd(
        'Cervezas',
        {
          name,
          stockQty: 24,
          lowStockThreshold: 4,
          unitLabel: 'unidad',
          imageUrl: '/assets/cerveza.svg',
        },
        [{ name: 'Única', price }]
      );
    }

    const insertNote = db.prepare(
      `INSERT INTO quick_notes (label, note_group, sort_order, active) VALUES (?, 'general', ?, 1)
       ON CONFLICT(label) DO UPDATE SET note_group = 'general', sort_order = excluded.sort_order, active = 1`
    );
    const notes = [
      'Sin sal',
      'Sin cebolla',
      'Sin aderezos',
      'Aderezos aparte',
      'Para llevar',
    ];
    notes.forEach((label, idx) => insertNote.run(label, idx + 1));

    ensureGroupedQuickNotes(db);
    ensureNotesCleanup(db);
    ensureHeladosCategory(db);

    db.prepare(
      "INSERT INTO settings (key, value) VALUES ('menu_version', 'kym_v1') ON CONFLICT(key) DO UPDATE SET value = excluded.value"
    ).run();

    db.exec('COMMIT;');
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  }
}
