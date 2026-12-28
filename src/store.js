import crypto from 'node:crypto';
import { openDatabase, getLocalDateString } from './db.js';
import { seedInitialData } from './seed.js';

const KITCHEN_TRANSITIONS = new Set(['pending', 'preparing', 'ready', 'delivered']);
const PAYMENT_METHODS = new Set(['efectivo', 'transferencia', 'tarjeta', 'mixto']);
const ORDER_TYPES = new Set(['mostrador', 'retiro']);
const NON_KITCHEN_CATEGORIES = new Set(['gaseosas', 'cervezas', 'bebidas', 'helados']);

/**
 * Error de validación o regla de negocio con código HTTP asociado.
 */
export class AppError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = 'AppError';
    this.status = status;
  }
}

/**
 * Crea la capa de negocio y persistencia sobre SQLite.
 * @param {string} dbPath Ruta al archivo SQLite o ':memory:'.
 * @param {{ seed?: boolean }} [options]
 */
export function createStore(dbPath, options = {}) {
  const db = openDatabase(dbPath);
  if (options.seed !== false) {
    seedInitialData(db);
  }

  function runInTransaction(fn) {
    db.exec('BEGIN IMMEDIATE;');
    try {
      const result = fn();
      db.exec('COMMIT;');
      return result;
    } catch (err) {
      db.exec('ROLLBACK;');
      throw err;
    }
  }

  function getCatalog({ includeInactive = false } = {}) {
    const catSql = includeInactive
      ? 'SELECT * FROM categories ORDER BY sort_order, id'
      : 'SELECT * FROM categories WHERE active = 1 ORDER BY sort_order, id';
    const categories = db.prepare(catSql).all();

    const prodSql = includeInactive
      ? `SELECT p.*, c.name AS category_name
         FROM products p
         JOIN categories c ON c.id = p.category_id
         ORDER BY c.sort_order, p.name`
      : `SELECT p.*, c.name AS category_name
         FROM products p
         JOIN categories c ON c.id = p.category_id
         WHERE p.active = 1 AND c.active = 1
         ORDER BY c.sort_order, p.name`;
    const products = db.prepare(prodSql).all();

    const varSql = includeInactive
      ? 'SELECT * FROM product_variants ORDER BY sort_order, id'
      : 'SELECT * FROM product_variants WHERE active = 1 ORDER BY sort_order, id';
    const variants = db.prepare(varSql).all();

    const comboRows = db
      .prepare(
        `SELECT ci.*, comp.name AS component_name, comp.stock_qty AS component_stock_qty,
                comp.track_stock AS component_track_stock, comp.unit_label AS component_unit_label
         FROM combo_items ci
         JOIN products comp ON comp.id = ci.component_product_id`
      )
      .all();

    const variantsByProd = new Map();
    for (const v of variants) {
      if (!variantsByProd.has(v.product_id)) variantsByProd.set(v.product_id, []);
      variantsByProd.get(v.product_id).push(v);
    }

    const combosByProd = new Map();
    for (const c of comboRows) {
      if (!combosByProd.has(c.combo_product_id)) combosByProd.set(c.combo_product_id, []);
      combosByProd.get(c.combo_product_id).push(c);
    }

    const enrichedProducts = products.map((p) => {
      const comboItems = combosByProd.get(p.id) || [];
      let effectiveStock = p.stock_qty;
      if (p.is_combo && comboItems.length > 0) {
        const trackedComponents = comboItems.filter((ci) => ci.component_track_stock);
        if (trackedComponents.length > 0) {
          effectiveStock = Math.min(
            ...trackedComponents.map((ci) =>
              Math.floor((ci.component_stock_qty / ci.quantity) * 100) / 100
            )
          );
        }
      }
      return {
        ...p,
        track_stock: Boolean(p.track_stock),
        is_combo: Boolean(p.is_combo),
        active: Boolean(p.active),
        effective_stock_qty: effectiveStock,
        variants: (variantsByProd.get(p.id) || []).map((v) => ({
          ...v,
          active: Boolean(v.active),
        })),
        combo_items: comboItems,
      };
    });

    const quickNotes = db
      .prepare('SELECT * FROM quick_notes WHERE active = 1 ORDER BY sort_order, id')
      .all();

    return { categories, products: enrichedProducts, quickNotes, settings: getSettings() };
  }

  function createCategory({ name, sortOrder = 0 }) {
    const clean = String(name || '').trim();
    if (!clean) throw new AppError('El nombre de la categoría es obligatorio.');
    try {
      const res = db
        .prepare('INSERT INTO categories (name, sort_order, active) VALUES (?, ?, 1)')
        .run(clean, Number(sortOrder) || 0);
      return db.prepare('SELECT * FROM categories WHERE id = ?').get(Number(res.lastInsertRowid));
    } catch (err) {
      if (String(err.message).includes('UNIQUE')) {
        throw new AppError('Ya existe una categoría con ese nombre.');
      }
      throw err;
    }
  }

  function createProduct(payload) {
    const name = String(payload.name || '').trim();
    const categoryId = Number(payload.categoryId);
    if (!name) throw new AppError('El nombre del producto es obligatorio.');
    if (!categoryId) throw new AppError('La categoría es obligatoria.');

    const variants = Array.isArray(payload.variants) ? payload.variants : [];
    if (variants.length === 0) {
      throw new AppError('El producto debe tener al menos una variante con precio.');
    }

    const now = new Date().toISOString();
    return runInTransaction(() => {
      const cat = db.prepare('SELECT id FROM categories WHERE id = ?').get(categoryId);
      if (!cat) throw new AppError('Categoría no encontrada.', 404);

      const isCombo = payload.isCombo ? 1 : 0;
      const trackStock = isCombo ? 0 : payload.trackStock !== false ? 1 : 0;
      const stockQty = Number(payload.stockQty ?? 0);
      const lowThreshold = Number(payload.lowStockThreshold ?? 3);

      const res = db
        .prepare(
          `INSERT INTO products (
            category_id, name, description, track_stock, stock_qty,
            low_stock_threshold, unit_label, image_url, is_combo, active, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`
        )
        .run(
          categoryId,
          name,
          String(payload.description || '').trim(),
          trackStock,
          Number.isFinite(stockQty) ? stockQty : 0,
          Number.isFinite(lowThreshold) ? lowThreshold : 3,
          String(payload.unitLabel || 'unidad').trim() || 'unidad',
          String(payload.imageUrl ?? payload.image_url ?? '').trim(),
          isCombo,
          now
        );
      const productId = Number(res.lastInsertRowid);

      const insertVariant = db.prepare(
        `INSERT INTO product_variants (product_id, name, price, stock_multiplier, sort_order, active)
         VALUES (?, ?, ?, ?, ?, 1)`
      );
      variants.forEach((v, idx) => {
        const vName = String(v.name || 'Única').trim();
        const price = Number(v.price);
        const mult = Number(v.stockMultiplier ?? v.stock_multiplier ?? 1);
        if (!Number.isFinite(price) || price < 0) {
          throw new AppError(`Precio inválido en variante "${vName}".`);
        }
        if (!Number.isFinite(mult) || mult <= 0) {
          throw new AppError(`Multiplicador de stock inválido en "${vName}".`);
        }
        insertVariant.run(productId, vName, price, mult, idx + 1);
      });

      if (isCombo && Array.isArray(payload.comboItems)) {
        const insertCombo = db.prepare(
          'INSERT INTO combo_items (combo_product_id, component_product_id, quantity) VALUES (?, ?, ?)'
        );
        for (const ci of payload.comboItems) {
          const compId = Number(ci.componentProductId ?? ci.component_product_id);
          const qty = Number(ci.quantity ?? 1);
          if (!compId || !Number.isFinite(qty) || qty <= 0) {
            throw new AppError('Componente de combo inválido.');
          }
          insertCombo.run(productId, compId, qty);
        }
      }

      if (trackStock && stockQty !== 0) {
        db.prepare(
          `INSERT INTO stock_movements (product_id, delta, reason, reference_id, note, created_at)
           VALUES (?, ?, 'opening', NULL, 'Stock inicial de producto', ?)`
        ).run(productId, stockQty, now);
      }

      return getCatalog({ includeInactive: true }).products.find((p) => p.id === productId);
    });
  }

  function updateProduct(productId, payload) {
    const id = Number(productId);
    const existing = db.prepare('SELECT * FROM products WHERE id = ?').get(id);
    if (!existing) throw new AppError('Producto no encontrado.', 404);

    return runInTransaction(() => {
      const name = payload.name !== undefined ? String(payload.name).trim() : existing.name;
      if (!name) throw new AppError('El nombre del producto no puede estar vacío.');

      const categoryId =
        payload.categoryId !== undefined ? Number(payload.categoryId) : existing.category_id;
      const description =
        payload.description !== undefined ? String(payload.description).trim() : existing.description;
      const isCombo = payload.isCombo !== undefined ? (payload.isCombo ? 1 : 0) : existing.is_combo;
      const trackStock = isCombo
        ? 0
        : payload.trackStock !== undefined
          ? payload.trackStock
            ? 1
            : 0
          : existing.track_stock;
      const lowThreshold =
        payload.lowStockThreshold !== undefined
          ? Number(payload.lowStockThreshold)
          : existing.low_stock_threshold;
      const unitLabel =
        payload.unitLabel !== undefined
          ? String(payload.unitLabel).trim() || 'unidad'
          : existing.unit_label;
      const imageUrl =
        payload.imageUrl !== undefined || payload.image_url !== undefined
          ? String(payload.imageUrl ?? payload.image_url ?? '').trim()
          : existing.image_url;
      const active = payload.active !== undefined ? (payload.active ? 1 : 0) : existing.active;

      db.prepare(
        `UPDATE products
         SET category_id = ?, name = ?, description = ?, track_stock = ?,
             low_stock_threshold = ?, unit_label = ?, image_url = ?, is_combo = ?, active = ?
         WHERE id = ?`
      ).run(
        categoryId,
        name,
        description,
        trackStock,
        lowThreshold,
        unitLabel,
        imageUrl,
        isCombo,
        active,
        id
      );

      if (Array.isArray(payload.variants)) {
        if (payload.variants.length === 0) {
          throw new AppError('El producto debe tener al menos una variante.');
        }
        const existingVariants = db
          .prepare('SELECT id FROM product_variants WHERE product_id = ?')
          .all(id);
        const existingIds = new Set(existingVariants.map((v) => v.id));
        const keptIds = new Set();

        const updateVar = db.prepare(
          `UPDATE product_variants
           SET name = ?, price = ?, stock_multiplier = ?, sort_order = ?, active = 1
           WHERE id = ? AND product_id = ?`
        );
        const insertVar = db.prepare(
          `INSERT INTO product_variants (product_id, name, price, stock_multiplier, sort_order, active)
           VALUES (?, ?, ?, ?, ?, 1)`
        );

        payload.variants.forEach((v, idx) => {
          const vName = String(v.name || 'Única').trim();
          const price = Number(v.price);
          const mult = Number(v.stockMultiplier ?? v.stock_multiplier ?? 1);
          if (!Number.isFinite(price) || price < 0) {
            throw new AppError(`Precio inválido en variante "${vName}".`);
          }
          if (!Number.isFinite(mult) || mult <= 0) {
            throw new AppError(`Multiplicador inválido en variante "${vName}".`);
          }
          if (v.id && existingIds.has(Number(v.id))) {
            const vid = Number(v.id);
            keptIds.add(vid);
            updateVar.run(vName, price, mult, idx + 1, vid, id);
          } else {
            const res = insertVar.run(id, vName, price, mult, idx + 1);
            keptIds.add(Number(res.lastInsertRowid));
          }
        });

        for (const vid of existingIds) {
          if (!keptIds.has(vid)) {
            db.prepare('UPDATE product_variants SET active = 0 WHERE id = ?').run(vid);
          }
        }
      }

      if (isCombo && Array.isArray(payload.comboItems)) {
        db.prepare('DELETE FROM combo_items WHERE combo_product_id = ?').run(id);
        const insertCombo = db.prepare(
          'INSERT INTO combo_items (combo_product_id, component_product_id, quantity) VALUES (?, ?, ?)'
        );
        for (const ci of payload.comboItems) {
          const compId = Number(ci.componentProductId ?? ci.component_product_id);
          const qty = Number(ci.quantity ?? 1);
          if (!compId || !Number.isFinite(qty) || qty <= 0) {
            throw new AppError('Componente de combo inválido.');
          }
          insertCombo.run(id, compId, qty);
        }
      }

      return getCatalog({ includeInactive: true }).products.find((p) => p.id === id);
    });
  }

  function createQuickNote(label, noteGroup = 'general') {
    const clean = String(label || '').trim();
    if (!clean) throw new AppError('El texto no puede estar vacío.');
    const group = ['general', 'aderezo', 'condimento'].includes(noteGroup)
      ? noteGroup
      : 'general';
    const existing = db.prepare('SELECT * FROM quick_notes WHERE label = ?').get(clean);
    if (existing) {
      db.prepare('UPDATE quick_notes SET active = 1, note_group = ? WHERE id = ?').run(
        group,
        existing.id
      );
      return db.prepare('SELECT * FROM quick_notes WHERE id = ?').get(existing.id);
    }
    const maxOrder = db.prepare('SELECT COALESCE(MAX(sort_order), 0) AS m FROM quick_notes').get().m;
    const res = db
      .prepare('INSERT INTO quick_notes (label, note_group, sort_order, active) VALUES (?, ?, ?, 1)')
      .run(clean, group, maxOrder + 1);
    return db.prepare('SELECT * FROM quick_notes WHERE id = ?').get(Number(res.lastInsertRowid));
  }

  function deleteQuickNote(id) {
    db.prepare('UPDATE quick_notes SET active = 0 WHERE id = ?').run(Number(id));
  }

  function adjustStock(productId, { mode = 'delta', quantity, reason = 'adjustment', note = '' }) {
    const id = Number(productId);
    const qty = Number(quantity);
    if (!Number.isFinite(qty)) throw new AppError('Cantidad de stock inválida.');

    const now = new Date().toISOString();
    return runInTransaction(() => {
      const product = db.prepare('SELECT * FROM products WHERE id = ?').get(id);
      if (!product) throw new AppError('Producto no encontrado.', 404);
      if (product.is_combo) {
        throw new AppError('Los combos descuentan stock de sus productos componentes.');
      }

      let delta = qty;
      let nextQty = product.stock_qty + qty;
      if (mode === 'set') {
        if (qty < 0) throw new AppError('El stock inicial no puede ser negativo.');
        delta = qty - product.stock_qty;
        nextQty = qty;
      }

      db.prepare('UPDATE products SET stock_qty = ? WHERE id = ?').run(nextQty, id);
      if (delta !== 0) {
        db.prepare(
          `INSERT INTO stock_movements (product_id, delta, reason, reference_id, note, created_at)
           VALUES (?, ?, ?, NULL, ?, ?)`
        ).run(id, delta, reason, String(note || '').trim(), now);
      }
      return db.prepare('SELECT * FROM products WHERE id = ?').get(id);
    });
  }

  function bulkSetStock(entries) {
    if (!Array.isArray(entries) || entries.length === 0) {
      throw new AppError('No se enviaron productos para actualizar.');
    }
    const now = new Date().toISOString();
    return runInTransaction(() => {
      const results = [];
      for (const entry of entries) {
        const id = Number(entry.productId);
        const qty = Number(entry.stockQty);
        if (!Number.isFinite(qty) || qty < 0) {
          throw new AppError('Cantidad inválida en carga de stock.');
        }
        const product = db.prepare('SELECT * FROM products WHERE id = ?').get(id);
        if (!product || product.is_combo) continue;

        const delta = qty - product.stock_qty;
        db.prepare('UPDATE products SET stock_qty = ? WHERE id = ?').run(qty, id);
        if (delta !== 0) {
          db.prepare(
            `INSERT INTO stock_movements (product_id, delta, reason, reference_id, note, created_at)
             VALUES (?, ?, 'opening', NULL, 'Carga de stock del turno', ?)`
          ).run(id, delta, now);
        }
        results.push(db.prepare('SELECT * FROM products WHERE id = ?').get(id));
      }
      return results;
    });
  }

  function getStockMovements({ limit = 80 } = {}) {
    return db
      .prepare(
        `SELECT sm.*, p.name AS product_name, p.unit_label
         FROM stock_movements sm
         JOIN products p ON p.id = sm.product_id
         ORDER BY sm.id DESC
         LIMIT ?`
      )
      .all(Number(limit) || 80);
  }

  function getActiveCashSession() {
    return db
      .prepare("SELECT * FROM cash_sessions WHERE status = 'open' ORDER BY id DESC LIMIT 1")
      .get() || null;
  }

  function ensureActiveCashSession() {
    const existing = getActiveCashSession();
    if (existing) return existing;
    const now = new Date().toISOString();
    const res = db
      .prepare(
        `INSERT INTO cash_sessions (opened_at, opening_amount, notes, status)
         VALUES (?, 0, 'Apertura automática al registrar venta', 'open')`
      )
      .run(now);
    return db.prepare('SELECT * FROM cash_sessions WHERE id = ?').get(Number(res.lastInsertRowid));
  }

  function openCashSession({ openingAmount = 0, notes = '' } = {}) {
    const amount = Number(openingAmount);
    if (!Number.isFinite(amount) || amount < 0) {
      throw new AppError('El monto inicial de caja debe ser mayor o igual a 0.');
    }
    return runInTransaction(() => {
      const active = getActiveCashSession();
      if (active) {
        throw new AppError('Ya hay una caja abierta. Cerrala antes de abrir una nueva.');
      }
      const now = new Date().toISOString();
      const res = db
        .prepare(
          `INSERT INTO cash_sessions (opened_at, opening_amount, notes, status)
           VALUES (?, ?, ?, 'open')`
        )
        .run(now, amount, String(notes || '').trim());
      return db.prepare('SELECT * FROM cash_sessions WHERE id = ?').get(Number(res.lastInsertRowid));
    });
  }

  function getOrderWithItems(orderId) {
    const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(Number(orderId));
    if (!order) return null;
    const items = db
      .prepare(
        `SELECT oi.*, COALESCE(c.name, '') AS category_name
         FROM order_items oi
         LEFT JOIN products p ON p.id = oi.product_id
         LEFT JOIN categories c ON c.id = p.category_id
         WHERE oi.order_id = ?
         ORDER BY oi.id`
      )
      .all(order.id)
      .map((item) => ({
        ...item,
        item_delivered: Boolean(item.item_delivered),
        item_kitchen_done: Boolean(item.item_kitchen_done),
        is_combo: Boolean(item.is_combo),
        combo_components: JSON.parse(item.combo_components_json || '[]'),
      }));
    return {
      ...order,
      is_open: Boolean(order.is_open),
      payment_details: JSON.parse(order.payment_details_json || '{}'),
      items,
    };
  }

  function resolveItemsInput(itemsInput) {
    if (!Array.isArray(itemsInput) || itemsInput.length === 0) {
      throw new AppError('El pedido debe tener al menos un producto.');
    }
    const getVariant = db.prepare(`
      SELECT v.*, p.name AS product_name, p.track_stock, p.is_combo, c.name AS category_name
      FROM product_variants v
      JOIN products p ON p.id = v.product_id
      JOIN categories c ON c.id = p.category_id
      WHERE v.id = ? AND v.active = 1 AND p.active = 1
    `);
    const getComboComponents = db.prepare(`
      SELECT ci.component_product_id, ci.quantity, p.name AS component_name, p.track_stock
      FROM combo_items ci
      JOIN products p ON p.id = ci.component_product_id
      WHERE ci.combo_product_id = ?
    `);

    const resolvedItems = [];
    let total = 0;

    for (const line of itemsInput) {
      const variantId = Number(line.variantId);
      const qty = Number(line.quantity);
      if (!variantId || !Number.isInteger(qty) || qty <= 0) {
        throw new AppError('Ítem o cantidad inválida en el pedido.');
      }

      const variant = getVariant.get(variantId);
      if (!variant) {
        throw new AppError('Una de las variantes seleccionadas no existe o está inactiva.');
      }

      const extraVariantIds = Array.isArray(line.extraVariantIds)
        ? line.extraVariantIds.map(Number).filter(Boolean)
        : [];
      let extrasUnitPrice = 0;
      for (const exVarId of extraVariantIds) {
        const exVar = getVariant.get(exVarId);
        if (!exVar) {
          throw new AppError('Uno de los adicionales seleccionados no existe o está inactivo.');
        }
        extrasUnitPrice += exVar.price;
      }

      const effectiveUnitPrice = Math.round((variant.price + extrasUnitPrice) * 100) / 100;
      const subtotal = Math.round(effectiveUnitPrice * qty * 100) / 100;
      total += subtotal;

      const comboComponents = variant.is_combo
        ? getComboComponents.all(variant.product_id)
        : [];

      resolvedItems.push({
        productId: variant.product_id,
        variantId: variant.id,
        categoryName: variant.category_name || '',
        productName: variant.product_name,
        variantName: variant.name,
        quantity: qty,
        unitPrice: effectiveUnitPrice,
        subtotal,
        stockMultiplier: variant.stock_multiplier,
        trackStock: Boolean(variant.track_stock),
        isCombo: Boolean(variant.is_combo),
        comboComponents,
        notes: String(line.notes || '').trim(),
      });
    }

    return { resolvedItems, total: Math.round(total * 100) / 100 };
  }

  function insertResolvedOrderItems(orderId, orderNumber, resolvedItems, nowIso) {
    const insertItem = db.prepare(
      `INSERT INTO order_items (
        order_id, product_id, variant_id, product_name, variant_name,
        quantity, unit_price, subtotal, stock_multiplier, notes, item_kitchen_done, is_combo, combo_components_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`
    );
    const updateStock = db.prepare('UPDATE products SET stock_qty = stock_qty - ? WHERE id = ?');
    const insertMovement = db.prepare(
      `INSERT INTO stock_movements (product_id, delta, reason, reference_id, note, created_at)
       VALUES (?, ?, 'sale', ?, ?, ?)`
    );

    for (const item of resolvedItems) {
      insertItem.run(
        orderId,
        item.productId,
        item.variantId,
        item.productName,
        item.variantName,
        item.quantity,
        item.unitPrice,
        item.subtotal,
        item.stockMultiplier,
        item.notes,
        item.isCombo ? 1 : 0,
        JSON.stringify(item.comboComponents)
      );

      if (item.isCombo) {
        for (const comp of item.comboComponents) {
          if (!comp.track_stock) continue;
          const used = Math.round(comp.quantity * item.quantity * 1000) / 1000;
          updateStock.run(used, comp.component_product_id);
          insertMovement.run(
            comp.component_product_id,
            -used,
            orderId,
            `Pedido #${orderNumber} (${item.productName})`,
            nowIso
          );
        }
      } else if (item.trackStock) {
        const used = Math.round(item.quantity * item.stockMultiplier * 1000) / 1000;
        updateStock.run(used, item.productId);
        insertMovement.run(
          item.productId,
          -used,
          orderId,
          `Pedido #${orderNumber} (${item.variantName})`,
          nowIso
        );
      }
    }
  }

  function computePaymentFields({ total, paymentMethod, paymentDetails: rawDetails, cashReceived: rawCash }) {
    if (!PAYMENT_METHODS.has(paymentMethod)) {
      throw new AppError('Medio de pago inválido.');
    }

    let paymentDetails =
      rawDetails && typeof rawDetails === 'object' ? { ...rawDetails } : {};
    let cashReceived = Number(rawCash ?? 0);
    let changeGiven = 0;

    if (paymentMethod === 'efectivo') {
      if (!Number.isFinite(cashReceived) || cashReceived <= 0) {
        cashReceived = total;
      }
      if (cashReceived < total) {
        throw new AppError('El monto recibido en efectivo es menor al total.');
      }
      changeGiven = Math.round((cashReceived - total) * 100) / 100;
      paymentDetails = { efectivo: total, recibido: cashReceived, vuelto: changeGiven };
    } else if (paymentMethod === 'mixto') {
      const ef = Number(paymentDetails.efectivo ?? 0);
      const tr = Number(paymentDetails.transferencia ?? 0);
      const ta = Number(paymentDetails.tarjeta ?? 0);
      if (
        !Number.isFinite(ef) ||
        !Number.isFinite(tr) ||
        !Number.isFinite(ta) ||
        ef < 0 ||
        tr < 0 ||
        ta < 0
      ) {
        throw new AppError('Montos inválidos en pago mixto.');
      }
      const sum = Math.round((ef + tr + ta) * 100) / 100;
      if (Math.abs(sum - total) > 0.01) {
        throw new AppError(
          `La suma del pago mixto ($${sum}) debe coincidir con el total ($${total}).`
        );
      }
      cashReceived = ef;
      changeGiven = 0;
      paymentDetails = { efectivo: ef, transferencia: tr, tarjeta: ta };
    } else {
      cashReceived = 0;
      changeGiven = 0;
      paymentDetails = { [paymentMethod]: total };
    }

    return { paymentDetails, cashReceived, changeGiven };
  }

  function createOrder(payload) {
    const isOpen = Boolean(payload.isOpen);
    const tableNumber = String(payload.tableNumber || '').trim();
    if (isOpen && !tableNumber) {
      throw new AppError('Ingresá el número de mesa para abrir el pedido.');
    }

    const orderType = isOpen
      ? 'mostrador'
      : String(payload.orderType || 'mostrador').toLowerCase();
    if (!ORDER_TYPES.has(orderType)) {
      throw new AppError('Tipo de pedido inválido.');
    }

    const now = new Date();
    const nowIso = now.toISOString();
    const businessDate = getLocalDateString(now);

    return runInTransaction(() => {
      const session = ensureActiveCashSession();
      const nextNumRow = db
        .prepare(
          'SELECT COALESCE(MAX(order_number), 0) + 1 AS next_num FROM orders WHERE business_date = ?'
        )
        .get(businessDate);
      const orderNumber = nextNumRow.next_num;

      const { resolvedItems, total } = resolveItemsInput(payload.items);

      const hasHelados = resolvedItems.some(
        (it) => it.categoryName.trim().toLowerCase() === 'helados'
      );
      const allNonKitchen = resolvedItems.every((it) =>
        NON_KITCHEN_CATEGORIES.has(it.categoryName.trim().toLowerCase())
      );
      const initialStatus =
        allNonKitchen && (hasHelados || isOpen) ? 'delivered' : 'pending';
      const deliveredAt = initialStatus === 'delivered' ? nowIso : null;

      let paymentMethod = 'pendiente';
      let paymentStatus = 'unpaid';
      let paymentDetails = {};
      let cashReceived = 0;
      let changeGiven = 0;
      let paidAt = null;

      if (!isOpen) {
        paymentMethod = String(payload.paymentMethod || '').toLowerCase();
        const computed = computePaymentFields({
          total,
          paymentMethod,
          paymentDetails: payload.paymentDetails,
          cashReceived: payload.cashReceived,
        });
        paymentDetails = computed.paymentDetails;
        cashReceived = computed.cashReceived;
        changeGiven = computed.changeGiven;
        paymentStatus = 'paid';
        paidAt = nowIso;
      }

      const orderRes = db
        .prepare(
          `INSERT INTO orders (
            order_number, business_date, cash_session_id, customer_name, table_number,
            is_open, payment_status, order_type, payment_method, payment_details_json,
            cash_received, change_given, total, notes, kitchen_status, created_at,
            delivered_at, paid_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          orderNumber,
          businessDate,
          session.id,
          String(payload.customerName || '').trim(),
          tableNumber,
          isOpen ? 1 : 0,
          paymentStatus,
          orderType,
          paymentMethod,
          JSON.stringify(paymentDetails),
          cashReceived,
          changeGiven,
          total,
          String(payload.notes || '').trim(),
          initialStatus,
          nowIso,
          deliveredAt,
          paidAt
        );
      const orderId = Number(orderRes.lastInsertRowid);

      insertResolvedOrderItems(orderId, orderNumber, resolvedItems, nowIso);
      return getOrderWithItems(orderId);
    });
  }

  function addItemsToOpenOrder(orderId, payload) {
    const id = Number(orderId);
    const nowIso = new Date().toISOString();

    return runInTransaction(() => {
      const existing = db.prepare('SELECT * FROM orders WHERE id = ?').get(id);
      if (!existing) throw new AppError('Pedido no encontrado.', 404);
      if (!existing.is_open || existing.payment_status === 'paid') {
        throw new AppError('Solo se pueden agregar productos a un pedido abierto sin cobrar.');
      }
      if (existing.kitchen_status === 'cancelled') {
        throw new AppError('El pedido está anulado.');
      }

      const { resolvedItems, total: addedTotal } = resolveItemsInput(payload.items);
      insertResolvedOrderItems(id, existing.order_number, resolvedItems, nowIso);

      const newTotal = Math.round((existing.total + addedTotal) * 100) / 100;
      const addedNeedsKitchen = resolvedItems.some(
        (it) => !NON_KITCHEN_CATEGORIES.has(it.categoryName.trim().toLowerCase())
      );

      let nextKitchenStatus = existing.kitchen_status;
      let nextReadyAt = existing.ready_at;
      let nextDeliveredAt = existing.delivered_at;
      if (addedNeedsKitchen && (existing.kitchen_status === 'ready' || existing.kitchen_status === 'delivered')) {
        nextKitchenStatus = 'pending';
        nextReadyAt = null;
        nextDeliveredAt = null;
      }

      const extraNote = String(payload.notes || '').trim();
      const nextNotes = extraNote
        ? [existing.notes, extraNote].filter(Boolean).join(' | ')
        : existing.notes;

      db.prepare(
        `UPDATE orders
         SET total = ?, kitchen_status = ?, ready_at = ?, delivered_at = ?, notes = ?
         WHERE id = ?`
      ).run(newTotal, nextKitchenStatus, nextReadyAt, nextDeliveredAt, nextNotes, id);

      return {
        order: getOrderWithItems(id),
        addedItems: resolvedItems,
        addedNeedsKitchen,
      };
    });
  }

  function payOpenOrder(orderId, payload) {
    const id = Number(orderId);
    const nowIso = new Date().toISOString();

    return runInTransaction(() => {
      const existing = getOrderWithItems(id);
      if (!existing) throw new AppError('Pedido no encontrado.', 404);
      if (!existing.is_open || existing.payment_status === 'paid') {
        throw new AppError('Este pedido ya fue cobrado.');
      }
      if (existing.kitchen_status === 'cancelled') {
        throw new AppError('No se puede cobrar un pedido anulado.');
      }

      const session = ensureActiveCashSession();
      const paymentMethod = String(payload.paymentMethod || '').toLowerCase();
      const computed = computePaymentFields({
        total: existing.total,
        paymentMethod,
        paymentDetails: payload.paymentDetails,
        cashReceived: payload.cashReceived,
      });

      const hasKitchenItems = existing.items.some(
        (it) => !NON_KITCHEN_CATEGORIES.has((it.category_name || '').trim().toLowerCase())
      );
      const allDelivered = existing.items.every((it) => it.item_delivered);
      let nextKitchenStatus = existing.kitchen_status;
      let nextDeliveredAt = existing.delivered_at;
      if (
        payload.markDelivered ||
        !hasKitchenItems ||
        (existing.kitchen_status === 'ready' && allDelivered)
      ) {
        nextKitchenStatus = 'delivered';
        nextDeliveredAt = existing.delivered_at || nowIso;
      }

      db.prepare(
        `UPDATE orders
         SET is_open = 0, payment_status = 'paid', cash_session_id = ?,
             payment_method = ?, payment_details_json = ?, cash_received = ?,
             change_given = ?, paid_at = ?, kitchen_status = ?, delivered_at = ?
         WHERE id = ?`
      ).run(
        session.id,
        paymentMethod,
        JSON.stringify(computed.paymentDetails),
        computed.cashReceived,
        computed.changeGiven,
        nowIso,
        nextKitchenStatus,
        nextDeliveredAt,
        id
      );

      return getOrderWithItems(id);
    });
  }

  function listOrders({
    date,
    sessionId,
    status,
    paymentMethod,
    search,
    activeKitchenOnly = false,
    openOnly = false,
    paidActiveOnly = false,
    limit = 150,
  } = {}) {
    const conditions = [];
    const params = [];

    if (openOnly) {
      conditions.push("is_open = 1 AND kitchen_status != 'cancelled'");
    } else if (paidActiveOnly) {
      conditions.push("is_open = 0 AND kitchen_status IN ('pending', 'preparing', 'ready')");
    } else if (activeKitchenOnly) {
      conditions.push("kitchen_status IN ('pending', 'preparing', 'ready')");
    } else if (status && status !== 'all') {
      conditions.push('kitchen_status = ?');
      params.push(status);
    }

    if (sessionId) {
      conditions.push('cash_session_id = ?');
      params.push(Number(sessionId));
    } else if (date) {
      conditions.push('business_date = ?');
      params.push(date);
    }

    if (paymentMethod && paymentMethod !== 'all') {
      conditions.push('payment_method = ?');
      params.push(paymentMethod);
    }

    if (search && String(search).trim()) {
      const q = `%${String(search).trim()}%`;
      conditions.push('(CAST(order_number AS TEXT) LIKE ? OR customer_name LIKE ? OR notes LIKE ?)');
      params.push(q, q, q);
    }

    const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const orderBy = activeKitchenOnly ? 'ORDER BY id ASC' : 'ORDER BY id DESC';
    const orders = db
      .prepare(`SELECT * FROM orders ${where} ${orderBy} LIMIT ?`)
      .all(...params, Number(limit) || 150);

    if (orders.length === 0) return [];

    const ids = orders.map((o) => o.id);
    const placeholders = ids.map(() => '?').join(',');
    const items = db
      .prepare(
        `SELECT oi.*, COALESCE(c.name, '') AS category_name
         FROM order_items oi
         LEFT JOIN products p ON p.id = oi.product_id
         LEFT JOIN categories c ON c.id = p.category_id
         WHERE oi.order_id IN (${placeholders})
         ORDER BY oi.id`
      )
      .all(...ids);

    const itemsByOrder = new Map();
    for (const item of items) {
      if (!itemsByOrder.has(item.order_id)) itemsByOrder.set(item.order_id, []);
      itemsByOrder.get(item.order_id).push({
        ...item,
        item_delivered: Boolean(item.item_delivered),
        item_kitchen_done: Boolean(item.item_kitchen_done),
        is_combo: Boolean(item.is_combo),
        combo_components: JSON.parse(item.combo_components_json || '[]'),
      });
    }

    return orders.map((o) => ({
      ...o,
      is_open: Boolean(o.is_open),
      payment_details: JSON.parse(o.payment_details_json || '{}'),
      items: itemsByOrder.get(o.id) || [],
    }));
  }

  function updateKitchenStatus(orderId, nextStatus) {
    if (!KITCHEN_TRANSITIONS.has(nextStatus)) {
      throw new AppError('Estado de cocina inválido.');
    }
    const id = Number(orderId);
    const existing = db.prepare('SELECT * FROM orders WHERE id = ?').get(id);
    if (!existing) throw new AppError('Pedido no encontrado.', 404);
    if (existing.kitchen_status === 'cancelled') {
      throw new AppError('No se puede cambiar el estado de un pedido anulado.');
    }

    const now = new Date().toISOString();
    const fields = ['kitchen_status = ?'];
    const params = [nextStatus];

    if (nextStatus === 'preparing' && !existing.preparing_at) {
      fields.push('preparing_at = ?');
      params.push(now);
    } else if (nextStatus === 'ready' && !existing.ready_at) {
      fields.push('ready_at = ?');
      params.push(now);
    } else if (nextStatus === 'delivered' && !existing.delivered_at) {
      fields.push('delivered_at = ?');
      params.push(now);
    }

    params.push(id);
    db.prepare(`UPDATE orders SET ${fields.join(', ')} WHERE id = ?`).run(...params);

    if (nextStatus === 'ready') {
      db.prepare('UPDATE order_items SET item_kitchen_done = 1 WHERE order_id = ?').run(id);
    } else if (nextStatus === 'preparing' && existing.kitchen_status === 'ready') {
      db.prepare('UPDATE order_items SET item_kitchen_done = 0 WHERE order_id = ?').run(id);
    }

    return getOrderWithItems(id);
  }

  function toggleOrderItemDelivered(orderId, itemId, delivered) {
    const oid = Number(orderId);
    const iid = Number(itemId);
    const existing = db.prepare('SELECT * FROM orders WHERE id = ?').get(oid);
    if (!existing) throw new AppError('Pedido no encontrado.', 404);
    const item = db
      .prepare('SELECT * FROM order_items WHERE id = ? AND order_id = ?')
      .get(iid, oid);
    if (!item) throw new AppError('Ítem del pedido no encontrado.', 404);

    const nextVal = delivered ? 1 : 0;
    db.prepare('UPDATE order_items SET item_delivered = ? WHERE id = ?').run(nextVal, iid);
    return getOrderWithItems(oid);
  }

  function cancelOrder(orderId, reason = '') {
    const id = Number(orderId);
    const now = new Date().toISOString();

    return runInTransaction(() => {
      const order = getOrderWithItems(id);
      if (!order) throw new AppError('Pedido no encontrado.', 404);
      if (order.kitchen_status === 'cancelled') {
        throw new AppError('El pedido ya estaba anulado.');
      }

      db.prepare(
        `UPDATE orders
         SET kitchen_status = 'cancelled', cancel_reason = ?, cancelled_at = ?
         WHERE id = ?`
      ).run(String(reason || 'Anulado desde caja').trim(), now, id);

      const restoreStock = db.prepare('UPDATE products SET stock_qty = stock_qty + ? WHERE id = ?');
      const insertMovement = db.prepare(
        `INSERT INTO stock_movements (product_id, delta, reason, reference_id, note, created_at)
         VALUES (?, ?, 'cancel_restore', ?, ?, ?)`
      );

      for (const item of order.items) {
        if (item.is_combo) {
          for (const comp of item.combo_components) {
            const prod = db
              .prepare('SELECT track_stock FROM products WHERE id = ?')
              .get(comp.component_product_id);
            if (!prod || !prod.track_stock) continue;
            const restored = Math.round(comp.quantity * item.quantity * 1000) / 1000;
            restoreStock.run(restored, comp.component_product_id);
            insertMovement.run(
              comp.component_product_id,
              restored,
              id,
              `Anulación Pedido #${order.order_number}`,
              now
            );
          }
        } else {
          const prod = db.prepare('SELECT track_stock FROM products WHERE id = ?').get(item.product_id);
          if (prod && prod.track_stock) {
            const restored = Math.round(item.quantity * item.stock_multiplier * 1000) / 1000;
            restoreStock.run(restored, item.product_id);
            insertMovement.run(
              item.product_id,
              restored,
              id,
              `Anulación Pedido #${order.order_number}`,
              now
            );
          }
        }
      }

      return getOrderWithItems(id);
    });
  }

  function getKitchenSummary() {
    const activeOrders = listOrders({ activeKitchenOnly: true, limit: 100 })
      .map((order) => ({
        ...order,
        items: order.items.filter(
          (item) => !NON_KITCHEN_CATEGORIES.has((item.category_name || '').trim().toLowerCase())
        ),
      }))
      .filter((order) => order.items.length > 0);
    const pendingItemsMap = new Map();

    for (const order of activeOrders) {
      if (order.kitchen_status !== 'pending' && order.kitchen_status !== 'preparing') {
        continue;
      }
      for (const item of order.items) {
        if (item.item_kitchen_done) continue;
        if (item.is_combo && item.combo_components.length > 0) {
          for (const comp of item.combo_components) {
            const key = `prod:${comp.component_product_id}`;
            const cur = pendingItemsMap.get(key) || {
              label: comp.component_name,
              quantity: 0,
            };
            cur.quantity = Math.round((cur.quantity + comp.quantity * item.quantity) * 100) / 100;
            pendingItemsMap.set(key, cur);
          }
        } else {
          const key = `var:${item.product_id}:${item.variant_name}`;
          const label =
            item.variant_name === 'Única' || item.variant_name === 'Combo completo'
              ? item.product_name
              : `${item.product_name} (${item.variant_name})`;
          const cur = pendingItemsMap.get(key) || { label, quantity: 0 };
          cur.quantity += item.quantity;
          pendingItemsMap.set(key, cur);
        }
      }
    }

    const prepSummary = Array.from(pendingItemsMap.values()).sort((a, b) =>
      a.label.localeCompare(b.label)
    );

    const counts = {
      pending: activeOrders.filter((o) => o.kitchen_status === 'pending').length,
      preparing: activeOrders.filter((o) => o.kitchen_status === 'preparing').length,
      ready: activeOrders.filter((o) => o.kitchen_status === 'ready').length,
    };

    return { orders: activeOrders, prepSummary, counts };
  }

  function getCashSummary({ sessionId, date } = {}) {
    let targetSession = null;
    if (sessionId) {
      targetSession = db.prepare('SELECT * FROM cash_sessions WHERE id = ?').get(Number(sessionId));
    } else if (!date) {
      targetSession = getActiveCashSession();
    }

    const targetDate = date || getLocalDateString();
    const filterBySession = Boolean(targetSession && !date);

    const orders = db
      .prepare(
        filterBySession
          ? 'SELECT * FROM orders WHERE cash_session_id = ?'
          : 'SELECT * FROM orders WHERE business_date = ?'
      )
      .all(filterBySession ? targetSession.id : targetDate);

    const byPayment = { efectivo: 0, transferencia: 0, tarjeta: 0 };
    let totalSales = 0;
    let validCount = 0;
    let cancelledCount = 0;
    let cancelledTotal = 0;
    let openTabsCount = 0;
    let openTabsTotal = 0;
    const validIds = [];

    for (const o of orders) {
      if (o.kitchen_status === 'cancelled') {
        cancelledCount += 1;
        cancelledTotal += o.total;
        continue;
      }
      if (o.payment_status === 'unpaid' || o.is_open) {
        openTabsCount += 1;
        openTabsTotal += o.total;
        continue;
      }
      validCount += 1;
      totalSales += o.total;
      validIds.push(o.id);

      const details = JSON.parse(o.payment_details_json || '{}');
      if (o.payment_method === 'mixto') {
        byPayment.efectivo += Number(details.efectivo || 0);
        byPayment.transferencia += Number(details.transferencia || 0);
        byPayment.tarjeta += Number(details.tarjeta || 0);
      } else if (byPayment[o.payment_method] !== undefined) {
        byPayment[o.payment_method] += o.total;
      }
    }

    for (const k of Object.keys(byPayment)) {
      byPayment[k] = Math.round(byPayment[k] * 100) / 100;
    }

    let topProducts = [];
    if (validIds.length > 0) {
      const placeholders = validIds.map(() => '?').join(',');
      topProducts = db
        .prepare(
          `SELECT product_name, variant_name,
                  SUM(quantity) AS total_qty,
                  ROUND(SUM(subtotal), 2) AS total_amount
           FROM order_items
           WHERE order_id IN (${placeholders})
           GROUP BY product_id, variant_name
           ORDER BY total_amount DESC, total_qty DESC
           LIMIT 15`
        )
        .all(...validIds);
    }

    const openingAmount = targetSession ? targetSession.opening_amount : 0;
    const expectedCash = Math.round((openingAmount + byPayment.efectivo) * 100) / 100;
    const recentSessions = db
      .prepare('SELECT * FROM cash_sessions ORDER BY id DESC LIMIT 15')
      .all();

    return {
      session: targetSession,
      businessDate: targetDate,
      validCount,
      cancelledCount,
      cancelledTotal: Math.round(cancelledTotal * 100) / 100,
      openTabsCount,
      openTabsTotal: Math.round(openTabsTotal * 100) / 100,
      totalSales: Math.round(totalSales * 100) / 100,
      byPayment,
      expectedCash,
      topProducts,
      recentSessions,
    };
  }

  function closeCashSession({ countedCash, notes = '' } = {}) {
    const counted = Number(countedCash);
    if (!Number.isFinite(counted) || counted < 0) {
      throw new AppError('El efectivo contado en caja debe ser mayor o igual a 0.');
    }
    return runInTransaction(() => {
      const active = getActiveCashSession();
      if (!active) {
        throw new AppError('No hay ninguna sesión de caja abierta para cerrar.');
      }
      const summary = getCashSummary({ sessionId: active.id });
      const now = new Date().toISOString();
      db.prepare(
        `UPDATE cash_sessions
         SET closed_at = ?, closing_counted_cash = ?, expected_cash = ?, notes = ?, status = 'closed'
         WHERE id = ?`
      ).run(now, counted, summary.expectedCash, String(notes || '').trim(), active.id);

      const closedSession = db.prepare('SELECT * FROM cash_sessions WHERE id = ?').get(active.id);
      return {
        session: closedSession,
        summary: {
          ...summary,
          session: closedSession,
          difference: Math.round((counted - summary.expectedCash) * 100) / 100,
        },
      };
    });
  }

  function exportDailyCsv({ date, sessionId } = {}) {
    const orders = listOrders({ date, sessionId, limit: 1000 });
    const escapeCsv = (val) => {
      const str = String(val ?? '');
      if (str.includes(',') || str.includes('"') || str.includes('\n')) {
        return `"${str.replaceAll('"', '""')}"`;
      }
      return str;
    };

    const header = [
      'Nro Pedido',
      'Fecha',
      'Hora',
      'Cliente',
      'Tipo',
      'Estado',
      'Medio de Pago',
      'Total',
      'Detalle',
      'Notas',
    ];
    const rows = [header.join(',')];

    for (const o of orders) {
      const timeStr = new Date(o.created_at).toLocaleTimeString('es-AR', {
        hour: '2-digit',
        minute: '2-digit',
      });
      const detail = o.items
        .map((it) => `${it.quantity}x ${it.product_name} (${it.variant_name})`)
        .join(' | ');
      rows.push(
        [
          o.order_number,
          o.business_date,
          timeStr,
          o.customer_name || '-',
          o.order_type,
          o.kitchen_status,
          o.payment_method,
          o.total,
          detail,
          o.notes,
        ]
          .map(escapeCsv)
          .join(',')
      );
    }

    return `\uFEFF${rows.join('\n')}`;
  }

  function getSettings() {
    const comandaRow = db
      .prepare("SELECT value FROM settings WHERE key = 'comanda_enabled'")
      .get();
    return {
      comandaEnabled: comandaRow?.value === '1',
    };
  }

  function updateSettings(payload = {}) {
    if (payload.comandaEnabled !== undefined) {
      const val = payload.comandaEnabled ? '1' : '0';
      db.prepare(
        "INSERT INTO settings (key, value) VALUES ('comanda_enabled', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value"
      ).run(val);
    }
    return getSettings();
  }

  function getSettingValue(key, fallback = '') {
    const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
    return row ? row.value : fallback;
  }

  function getAuthConfig() {
    return {
      adminPin: getSettingValue('admin_pin', '1234'),
      cajaPin: getSettingValue('caja_pin', '1111'),
      cocinaPin: getSettingValue('cocina_pin', '2222'),
      cajaToken: getSettingValue('caja_token', ''),
      cocinaToken: getSettingValue('cocina_token', ''),
      authSecret: getSettingValue('auth_secret', 'roticeria-default-secret'),
    };
  }

  function verifyRolePin(role, pin) {
    const cfg = getAuthConfig();
    const expectedMap = {
      admin: cfg.adminPin,
      caja: cfg.cajaPin,
      cocina: cfg.cocinaPin,
    };
    const expected = expectedMap[role];
    if (!expected) return false;
    return String(pin ?? '').trim() === expected;
  }

  function verifyRoleToken(role, token) {
    const cfg = getAuthConfig();
    const expected = role === 'caja' ? cfg.cajaToken : role === 'cocina' ? cfg.cocinaToken : '';
    const provided = String(token ?? '').trim();
    if (!expected || provided.length !== expected.length) return false;
    return crypto.timingSafeEqual(Buffer.from(provided), Buffer.from(expected));
  }

  function updateRolePin({ role, newPin }) {
    const keyMap = { admin: 'admin_pin', caja: 'caja_pin', cocina: 'cocina_pin' };
    const settingKey = keyMap[role];
    if (!settingKey) throw new AppError('Perfil inválido.');
    const cleanNew = String(newPin ?? '').trim();
    if (!/^\d{4,8}$/.test(cleanNew)) {
      throw new AppError('El PIN debe tener entre 4 y 8 dígitos numéricos.');
    }
    db.prepare(
      'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
    ).run(settingKey, cleanNew);
    return { ok: true };
  }

  function rotateAccessTokens() {
    const nextCaja = crypto.randomBytes(8).toString('hex');
    const nextCocina = crypto.randomBytes(8).toString('hex');
    const upsert = db.prepare(
      'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
    );
    upsert.run('caja_token', nextCaja);
    upsert.run('cocina_token', nextCocina);
    return { cajaToken: nextCaja, cocinaToken: nextCocina };
  }

  function verifyAdminPin(pin) {
    return verifyRolePin('admin', pin);
  }

  function updateAdminPin({ currentPin, newPin }) {
    if (!verifyAdminPin(currentPin)) {
      throw new AppError('El PIN actual es incorrecto.', 401);
    }
    const cleanNew = String(newPin ?? '').trim();
    if (!/^\d{4,8}$/.test(cleanNew)) {
      throw new AppError('El nuevo PIN debe tener entre 4 y 8 dígitos numéricos.');
    }
    db.prepare(
      "INSERT INTO settings (key, value) VALUES ('admin_pin', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value"
    ).run(cleanNew);
    return { ok: true };
  }

  function close() {
    db.close();
  }

  return {
    db,
    getCatalog,
    createCategory,
    createProduct,
    updateProduct,
    createQuickNote,
    deleteQuickNote,
    adjustStock,
    bulkSetStock,
    getStockMovements,
    getActiveCashSession,
    openCashSession,
    closeCashSession,
    getCashSummary,
    createOrder,
    addItemsToOpenOrder,
    payOpenOrder,
    listOrders,
    getOrder: getOrderWithItems,
    updateKitchenStatus,
    toggleOrderItemDelivered,
    cancelOrder,
    getKitchenSummary,
    exportDailyCsv,
    getSettings,
    updateSettings,
    getAuthConfig,
    verifyRolePin,
    verifyRoleToken,
    updateRolePin,
    rotateAccessTokens,
    verifyAdminPin,
    updateAdminPin,
    close,
  };
}
