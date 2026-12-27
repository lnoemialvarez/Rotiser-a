import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

/**
 * Abre o crea la base de datos SQLite e inicializa el esquema completo.
 * @param {string} dbPath Ruta al archivo SQLite o ':memory:' para pruebas.
 * @returns {DatabaseSync}
 */
export function openDatabase(dbPath) {
  if (dbPath !== ':memory:') {
    const dir = path.dirname(dbPath);
    fs.mkdirSync(dir, { recursive: true });
  }

  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys = ON;');
  if (dbPath !== ':memory:') {
    db.exec('PRAGMA journal_mode = WAL;');
  }

  db.exec(`
    CREATE TABLE IF NOT EXISTS categories (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      sort_order INTEGER NOT NULL DEFAULT 0,
      active INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS products (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      category_id INTEGER NOT NULL REFERENCES categories(id),
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      track_stock INTEGER NOT NULL DEFAULT 1,
      stock_qty REAL NOT NULL DEFAULT 0,
      low_stock_threshold REAL NOT NULL DEFAULT 3,
      unit_label TEXT NOT NULL DEFAULT 'unidad',
      image_url TEXT NOT NULL DEFAULT '',
      is_combo INTEGER NOT NULL DEFAULT 0,
      active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS product_variants (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      price REAL NOT NULL,
      stock_multiplier REAL NOT NULL DEFAULT 1,
      sort_order INTEGER NOT NULL DEFAULT 0,
      active INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS combo_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      combo_product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
      component_product_id INTEGER NOT NULL REFERENCES products(id),
      quantity REAL NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS quick_notes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      label TEXT NOT NULL UNIQUE,
      note_group TEXT NOT NULL DEFAULT 'general',
      sort_order INTEGER NOT NULL DEFAULT 0,
      active INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS cash_sessions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      opened_at TEXT NOT NULL,
      closed_at TEXT,
      opening_amount REAL NOT NULL DEFAULT 0,
      closing_counted_cash REAL,
      expected_cash REAL,
      notes TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed'))
    );

    CREATE TABLE IF NOT EXISTS orders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_number INTEGER NOT NULL,
      business_date TEXT NOT NULL,
      cash_session_id INTEGER REFERENCES cash_sessions(id),
      customer_name TEXT NOT NULL DEFAULT '',
      order_type TEXT NOT NULL DEFAULT 'mostrador' CHECK (order_type IN ('mostrador', 'retiro')),
      payment_method TEXT NOT NULL CHECK (payment_method IN ('efectivo', 'transferencia', 'tarjeta', 'mixto')),
      payment_details_json TEXT NOT NULL DEFAULT '{}',
      cash_received REAL NOT NULL DEFAULT 0,
      change_given REAL NOT NULL DEFAULT 0,
      total REAL NOT NULL,
      notes TEXT NOT NULL DEFAULT '',
      kitchen_status TEXT NOT NULL DEFAULT 'pending' CHECK (kitchen_status IN ('pending', 'preparing', 'ready', 'delivered', 'cancelled')),
      cancel_reason TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      preparing_at TEXT,
      ready_at TEXT,
      delivered_at TEXT,
      cancelled_at TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_orders_business_date ON orders(business_date);
    CREATE INDEX IF NOT EXISTS idx_orders_kitchen_status ON orders(kitchen_status);
    CREATE INDEX IF NOT EXISTS idx_orders_session ON orders(cash_session_id);

    CREATE TABLE IF NOT EXISTS order_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
      product_id INTEGER NOT NULL REFERENCES products(id),
      variant_id INTEGER REFERENCES product_variants(id),
      product_name TEXT NOT NULL,
      variant_name TEXT NOT NULL,
      quantity INTEGER NOT NULL,
      unit_price REAL NOT NULL,
      subtotal REAL NOT NULL,
      stock_multiplier REAL NOT NULL DEFAULT 1,
      notes TEXT NOT NULL DEFAULT '',
      item_delivered INTEGER NOT NULL DEFAULT 0,
      is_combo INTEGER NOT NULL DEFAULT 0,
      combo_components_json TEXT NOT NULL DEFAULT '[]'
    );

    CREATE TABLE IF NOT EXISTS stock_movements (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      product_id INTEGER NOT NULL REFERENCES products(id),
      delta REAL NOT NULL,
      reason TEXT NOT NULL CHECK (reason IN ('opening', 'restock', 'sale', 'cancel_restore', 'adjustment')),
      reference_id INTEGER,
      note TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );
  `);

  const productCols = db.prepare('PRAGMA table_info(products)').all();
  if (!productCols.some((c) => c.name === 'image_url')) {
    db.exec("ALTER TABLE products ADD COLUMN image_url TEXT NOT NULL DEFAULT ''");
  }

  const noteCols = db.prepare('PRAGMA table_info(quick_notes)').all();
  if (!noteCols.some((c) => c.name === 'note_group')) {
    db.exec("ALTER TABLE quick_notes ADD COLUMN note_group TEXT NOT NULL DEFAULT 'general'");
  }

  const orderItemCols = db.prepare('PRAGMA table_info(order_items)').all();
  if (!orderItemCols.some((c) => c.name === 'item_delivered')) {
    db.exec('ALTER TABLE order_items ADD COLUMN item_delivered INTEGER NOT NULL DEFAULT 0');
  }

  return db;
}

/**
 * Devuelve la fecha local actual en formato YYYY-MM-DD.
 * @param {Date} [date]
 * @returns {string}
 */
export function getLocalDateString(date = new Date()) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}
