import {
  api,
  escapeHtml,
  formatMoney,
  formatQty,
  formatTime,
  STATUS_LABELS,
  PAYMENT_LABELS,
  showToast,
  connectSse,
  setupWifiModal,
  applyRoleNavigation,
  buildTicketText,
} from '/common.js';

const CATEGORY_FALLBACK_IMG = {
  hamburguesas: '/assets/hamburguesa.svg',
  panchos: '/assets/pancho.svg',
  'papas fritas': '/assets/papas.svg',
  pizzas: '/assets/pizza.svg',
  empanadas: '/assets/empanada.svg',
  gaseosas: '/assets/bebida.svg',
  cervezas: '/assets/cerveza.svg',
  bebidas: '/assets/bebida.svg',
  helados: '/assets/helado.svg',
};

const NON_KITCHEN_CATEGORIES = new Set(['gaseosas', 'cervezas', 'bebidas', 'helados']);

function orderNeedsKitchen(order) {
  return (order.items || []).some(
    (it) => !NON_KITCHEN_CATEGORIES.has((it.category_name || '').trim().toLowerCase())
  );
}

const state = {
  categories: [],
  products: [],
  quickNotes: [],
  comandaEnabled: false,
  selectedCategoryId: 'all',
  search: '',
  cart: [], // { uid, productId, variantId, productName, variantName, price, quantity, notes, extraVariantIds }
  orderType: 'mostrador',
  paymentMethod: 'efectivo',
  editingNoteUid: null,
  liveOrders: [],
  openOrders: [],
  addingToOrderId: null,
  payingOrderId: null,
  activeTab: 'new',
};

const el = {
  viewNewOrder: document.getElementById('viewNewOrder'),
  viewOpenOrders: document.getElementById('viewOpenOrders'),
  viewLiveOrders: document.getElementById('viewLiveOrders'),
  tabBtnNew: document.getElementById('tabBtnNew'),
  tabBtnOpen: document.getElementById('tabBtnOpen'),
  tabBtnLive: document.getElementById('tabBtnLive'),
  openOrdersBadge: document.getElementById('openOrdersBadge'),
  liveOrdersBadge: document.getElementById('liveOrdersBadge'),
  btnGoNewFromOpen: document.getElementById('btnGoNewFromOpen'),
  btnGoNewFromLive: document.getElementById('btnGoNewFromLive'),
  searchInput: document.getElementById('searchInput'),
  categoryPills: document.getElementById('categoryPills'),
  productGrid: document.getElementById('productGrid'),
  cartItems: document.getElementById('cartItems'),
  cartTotal: document.getElementById('cartTotal'),
  addToOrderBanner: document.getElementById('addToOrderBanner'),
  addToOrderLabel: document.getElementById('addToOrderLabel'),
  btnCancelAddToOrder: document.getElementById('btnCancelAddToOrder'),
  btnOpenCheckout: document.getElementById('btnOpenCheckout'),
  btnOpenTableModal: document.getElementById('btnOpenTableModal'),
  btnClearCart: document.getElementById('btnClearCart'),
  openOrdersRow: document.getElementById('openOrdersRow'),
  liveOrdersRow: document.getElementById('liveOrdersRow'),
  orderDetailModal: document.getElementById('orderDetailModal'),
  orderDetailTitle: document.getElementById('orderDetailTitle'),
  orderDetailBody: document.getElementById('orderDetailBody'),
  variantModal: document.getElementById('variantModal'),
  variantModalTitle: document.getElementById('variantModalTitle'),
  variantModalBody: document.getElementById('variantModalBody'),
  checkoutModal: document.getElementById('checkoutModal'),
  checkoutModalTitle: document.getElementById('checkoutModalTitle'),
  checkoutNewOrderFields: document.getElementById('checkoutNewOrderFields'),
  payMarkDeliveredRow: document.getElementById('payMarkDeliveredRow'),
  payMarkDeliveredChk: document.getElementById('payMarkDeliveredChk'),
  checkoutTotalAmount: document.getElementById('checkoutTotalAmount'),
  checkoutItemCount: document.getElementById('checkoutItemCount'),
  checkoutSummaryList: document.getElementById('checkoutSummaryList'),
  customerName: document.getElementById('customerName'),
  orderNotes: document.getElementById('orderNotes'),
  cashBox: document.getElementById('cashBox'),
  cashReceived: document.getElementById('cashReceived'),
  changePreview: document.getElementById('changePreview'),
  mixedBox: document.getElementById('mixedBox'),
  mixEfectivo: document.getElementById('mixEfectivo'),
  mixTransferencia: document.getElementById('mixTransferencia'),
  mixDiffLabel: document.getElementById('mixDiffLabel'),
  btnConfirmOrder: document.getElementById('btnConfirmOrder'),
  openTableModal: document.getElementById('openTableModal'),
  openTableTotalAmount: document.getElementById('openTableTotalAmount'),
  openTableItemCount: document.getElementById('openTableItemCount'),
  openTableNumber: document.getElementById('openTableNumber'),
  openTableCustomer: document.getElementById('openTableCustomer'),
  openTableNotes: document.getElementById('openTableNotes'),
  btnConfirmOpenTable: document.getElementById('btnConfirmOpenTable'),
  noteModal: document.getElementById('noteModal'),
  noteModalTitle: document.getElementById('noteModalTitle'),
  quickNoteChips: document.getElementById('quickNoteChips'),
  customItemNote: document.getElementById('customItemNote'),
  ticketModal: document.getElementById('ticketModal'),
  ticketPreview: document.getElementById('ticketPreview'),
};

function getCartTotal() {
  return (
    Math.round(
      state.cart.reduce((acc, item) => acc + item.price * item.quantity, 0) * 100
    ) / 100
  );
}

function getProductImage(product) {
  if (product.image_url) return product.image_url;
  const catKey = (product.category_name || '').toLowerCase();
  return CATEGORY_FALLBACK_IMG[catKey] || '/assets/hamburguesa.svg';
}

function getPriceLabel(product) {
  if (!product.variants || product.variants.length === 0) return '$0';
  if (product.variants.length === 1) {
    return formatMoney(product.variants[0].price);
  }
  const minPrice = Math.min(...product.variants.map((v) => v.price));
  return `Desde ${formatMoney(minPrice)}`;
}

function getStockBadge(product) {
  if (!product.track_stock && !product.is_combo) return '';
  const qty = product.effective_stock_qty;
  if (qty <= 0) return '<span class="badge badge-out">Sin stock</span>';
  if (!product.is_combo && qty <= product.low_stock_threshold) {
    return `<span class="badge badge-low">Quedan ${formatQty(qty)}</span>`;
  }
  return '';
}

function renderCategories() {
  const pills = [
    `<button type="button" class="pill ${state.selectedCategoryId === 'all' ? 'active' : ''}" data-cat="all">Todos</button>`,
    ...state.categories.map(
      (c) =>
        `<button type="button" class="pill ${String(state.selectedCategoryId) === String(c.id) ? 'active' : ''}" data-cat="${c.id}">${escapeHtml(c.name)}</button>`
    ),
  ];
  el.categoryPills.innerHTML = pills.join('');
}

function isFriesExtraProduct(p) {
  const cat = (p.category_name || '').toLowerCase();
  const name = (p.name || '').toLowerCase();
  return cat.includes('papa') && name.startsWith('extra ');
}

function renderProducts() {
  const q = state.search.trim().toLowerCase();
  const filtered = state.products.filter((p) => {
    if (isFriesExtraProduct(p)) return false;
    const matchCat =
      state.selectedCategoryId === 'all' ||
      String(p.category_id) === String(state.selectedCategoryId);
    const matchQuery =
      !q ||
      p.name.toLowerCase().includes(q) ||
      p.category_name.toLowerCase().includes(q);
    return matchCat && matchQuery;
  });

  if (filtered.length === 0) {
    el.productGrid.innerHTML =
      '<div class="card" style="padding:28px;color:var(--muted);grid-column:1/-1;text-align:center;">No hay productos en esta categoría.</div>';
    return;
  }

  el.productGrid.innerHTML = filtered
    .map((p) => {
      const isOut = (p.track_stock || p.is_combo) && p.effective_stock_qty <= 0;
      const multiSub =
        p.variants.length > 1
          ? `<div class="kiosk-sub">${p.variants.map((v) => escapeHtml(v.name)).join(' · ')}</div>`
          : '';
      return `
        <button type="button" class="kiosk-tile ${isOut ? 'out-of-stock' : ''}" data-product-id="${p.id}">
          <div class="kiosk-tile-top">
            ${getStockBadge(p)}
            <span class="kiosk-price">${escapeHtml(getPriceLabel(p))}</span>
          </div>
          <img class="kiosk-img" src="${escapeHtml(getProductImage(p))}" alt="${escapeHtml(p.name)}" loading="lazy" />
          <div>
            <div class="kiosk-name">${escapeHtml(p.name)}</div>
            ${multiSub}
          </div>
        </button>
      `;
    })
    .join('');
}

function addToCart(productId, variantId, optionsOrNotes = '') {
  const product = state.products.find((p) => p.id === Number(productId));
  if (!product) return;
  const variant = product.variants.find((v) => v.id === Number(variantId));
  if (!variant) return;

  if ((product.track_stock || product.is_combo) && product.effective_stock_qty <= 0) {
    showToast(`Atención: "${product.name}" figura sin stock.`, true);
  }

  const opts =
    typeof optionsOrNotes === 'string' ? { notes: optionsOrNotes } : optionsOrNotes || {};
  const extraNotes = String(opts.extraNotes || '').trim();
  const manualNotes = String(opts.manualNotes ?? opts.notes ?? '').trim();
  const cleanNotes = [extraNotes, manualNotes].filter(Boolean).join(' | ');
  const extraPrice = Number(opts.extraPrice || 0);
  const extraVariantIds = Array.isArray(opts.extraVariantIds)
    ? opts.extraVariantIds.map(Number).filter(Boolean)
    : [];
  const unitPrice = Math.round((variant.price + extraPrice) * 100) / 100;
  const extrasKey = extraVariantIds.join(',');

  const existing = state.cart.find(
    (item) =>
      item.variantId === variant.id &&
      item.notes === cleanNotes &&
      (item.extraVariantIds || []).join(',') === extrasKey
  );
  if (existing) {
    existing.quantity += 1;
  } else {
    state.cart.push({
      uid: `${Date.now()}-${Math.random().toString(16).slice(2)}`,
      productId: product.id,
      variantId: variant.id,
      categoryName: product.category_name || '',
      productName: product.name,
      variantName: variant.name,
      basePrice: variant.price,
      extraPrice,
      price: unitPrice,
      quantity: 1,
      extraNotes,
      manualNotes,
      notes: cleanNotes,
      extraVariantIds,
    });
  }
  renderCart();
}

function getNotesByGroup(group) {
  return state.quickNotes.filter((q) => (q.note_group || 'general') === group);
}

function buildChipSelectorHtml(group, labelPrefix = '') {
  const list = getNotesByGroup(group);
  if (list.length === 0) return '';
  const quickAction =
    group === 'condimento'
      ? '<button type="button" class="chip-btn chip-preset-classic" data-preset="classic">Mix clásico</button>'
      : '<button type="button" class="chip-btn chip-preset-all" data-preset="all">Todos</button>';
  return `
    <div class="extra-chips-box" data-group="${group}" style="padding:8px 10px 10px;border-top:1px dashed var(--border);">
      <div style="font-size:0.78rem;font-weight:700;color:var(--muted);margin-bottom:6px;">
        ${escapeHtml(labelPrefix)}Seleccioná opciones:
      </div>
      <div class="quick-note-chips" style="margin:0;">
        ${quickAction}
        ${list
          .map(
            (n) =>
              `<button type="button" class="chip-btn extra-option-chip" data-chip-group="${group}" data-chip-label="${escapeHtml(n.label)}">${escapeHtml(n.label)}</button>`
          )
          .join('')}
      </div>
    </div>
  `;
}

function buildIncludedModifiersHtml() {
  const sections = [
    { group: 'aderezo', title: 'Aderezos' },
    { group: 'condimento', title: 'Condimentos' },
  ];
  return sections
    .map(({ group, title }) => {
      if (getNotesByGroup(group).length === 0) return '';
      return `
        <div style="border:1px solid var(--border);border-radius:10px;margin-top:8px;background:var(--surface-alt);overflow:hidden;">
          <label style="display:flex;align-items:center;justify-content:space-between;padding:9px 12px;cursor:pointer;">
            <span style="display:flex;align-items:center;gap:8px;font-weight:700;">
              <input type="checkbox" class="included-mod-chk" data-mod-group="${group}" />
              Elegir ${title}
            </span>
            <span style="font-size:0.8rem;color:var(--muted);">Opcional</span>
          </label>
          <div class="extra-subpanel" style="display:none;" data-subpanel-group="${group}">
            ${buildChipSelectorHtml(group)}
          </div>
        </div>
      `;
    })
    .join('');
}

function findFriesExtra(keyword) {
  return state.products.find((p) => {
    const cat = (p.category_name || '').toLowerCase();
    const name = (p.name || '').toLowerCase();
    return cat.includes('papa') && name.includes(keyword) && p.variants.length > 0;
  });
}

function openFriesModalForCartItem(uid) {
  const item = state.cart.find((c) => c.uid === uid);
  if (!item) return;
  const product = state.products.find((p) => p.id === item.productId);
  if (!product) return;
  handleProductTap(product.id, uid);
}

function handleProductTap(productId, editingCartUid = null) {
  const product = state.products.find((p) => p.id === Number(productId));
  if (!product || !product.variants.length) return;
  const editingItem = editingCartUid
    ? state.cart.find((c) => c.uid === editingCartUid)
    : null;

  const catLower = (product.category_name || '').toLowerCase();
  const nameLower = (product.name || '').toLowerCase();

  const isBurger = catLower.includes('hamburguesa') && nameLower !== 'extra medallón';
  const isPancho = catLower.includes('pancho');
  const isFries = catLower.includes('papa') && !nameLower.startsWith('extra ');

  const extraMedallon = isBurger
    ? state.products.find(
        (p) => p.name.toLowerCase() === 'extra medallón' && p.variants.length
      )
    : null;
  const friesExtras = isFries
    ? [
        { prod: findFriesExtra('aderezo'), group: 'aderezo', title: 'Con Aderezos' },
        { prod: findFriesExtra('condiment'), group: 'condimento', title: 'Condimentadas' },
      ].filter((x) => x.prod)
    : [];

  if (
    product.variants.length === 1 &&
    !isBurger &&
    !isPancho &&
    !isFries &&
    !extraMedallon
  ) {
    addToCart(product.id, product.variants[0].id);
    return;
  }

  el.variantModalTitle.textContent = product.name;
  const descHtml = product.description
    ? `<p style="margin:0 0 10px;color:var(--muted);font-size:0.9rem;">${escapeHtml(product.description)}</p>`
    : '';

  if (isFries) {
    const defaultVar = product.variants[0];
    const selectedVar = editingItem
      ? product.variants.find((v) => v.id === editingItem.variantId) || defaultVar
      : defaultVar;
    const variantSelectorHtml =
      product.variants.length > 1
        ? `<div style="display:grid;grid-template-columns:repeat(${Math.min(product.variants.length, 2)}, 1fr);gap:8px;margin-bottom:10px;">
            ${product.variants
              .map(
                (v) => `
              <button type="button" class="variant-picker-btn modal-var-option ${v.id === selectedVar.id ? 'active' : ''}" style="margin-bottom:0;" data-var-id="${v.id}" data-var-price="${v.price}">
                <span>${escapeHtml(v.name)}</span>
                <span style="color:var(--primary);">${formatMoney(v.price)}</span>
              </button>`
              )
              .join('')}
          </div>`
        : '';

    const extrasHtml = friesExtras
      .map(({ prod, group, title }) => {
        const exVar = prod.variants[0];
        const isChecked = editingItem
          ? (editingItem.extraVariantIds || []).includes(exVar.id)
          : false;
        return `
          <div style="border:1px solid var(--border);border-radius:10px;margin-bottom:8px;background:var(--surface-alt);overflow:hidden;">
            <label style="display:flex;align-items:center;justify-content:space-between;padding:10px 12px;cursor:pointer;">
              <span style="display:flex;align-items:center;gap:8px;font-weight:700;">
                <input type="checkbox" class="extra-prod-chk" ${isChecked ? 'checked' : ''} data-merge-extra="1" data-extra-title="${escapeHtml(title)}" data-ex-prod="${prod.id}" data-ex-var="${exVar.id}" data-ex-price="${exVar.price}" data-ex-group="${group}" />
                ${escapeHtml(title)}
              </span>
              <strong style="color:var(--primary);">+${formatMoney(exVar.price)}</strong>
            </label>
            <div class="extra-subpanel" style="display:${isChecked ? 'block' : 'none'};" data-subpanel-group="${group}">
              ${buildChipSelectorHtml(group)}
            </div>
          </div>`;
      })
      .join('');

    const fallbackModHtml = extrasHtml || buildIncludedModifiersHtml();
    const initialExtraTotal = editingItem ? Number(editingItem.extraPrice || 0) : 0;

    el.variantModalBody.innerHTML = `
      ${descHtml}
      ${variantSelectorHtml}
      ${fallbackModHtml}
      <button type="button" id="btnAddModalItem" class="btn btn-primary btn-lg" style="width:100%;margin-top:8px;" data-editing-uid="${escapeHtml(editingCartUid || '')}" data-base-price="${selectedVar.price}" data-pick-prod="${product.id}" data-pick-var="${selectedVar.id}" ${extrasHtml ? '' : 'data-collect-included-mods="1"'}>
        ${editingItem ? 'Guardar cambios' : 'Agregar'} (${formatMoney(selectedVar.price + initialExtraTotal)})
      </button>
    `;
    if (editingItem?.extraNotes) {
      el.variantModalBody.querySelectorAll('.extra-option-chip').forEach((chip) => {
        if (editingItem.extraNotes.includes(chip.dataset.chipLabel)) {
          chip.classList.add('active');
        }
      });
    }
    el.variantModal.classList.remove('hidden');
    return;
  }

  if (isPancho && product.variants.length === 1) {
    const baseVar = product.variants[0];
    el.variantModalBody.innerHTML = `
      ${descHtml}
      ${buildIncludedModifiersHtml()}
      <button type="button" id="btnAddModalItem" class="btn btn-primary btn-lg" style="width:100%;margin-top:12px;" data-base-price="${baseVar.price}" data-pick-prod="${product.id}" data-pick-var="${baseVar.id}" data-collect-included-mods="1">
        Agregar (${formatMoney(baseVar.price)})
      </button>
    `;
    el.variantModal.classList.remove('hidden');
    return;
  }

  if (isBurger) {
    const defaultVar = product.variants[0];
    const extraBurgerHtml = extraMedallon
      ? `
        <label style="display:flex;align-items:center;justify-content:space-between;padding:10px 12px;border:1px solid var(--border);border-radius:10px;margin-top:6px;cursor:pointer;background:var(--surface-alt);">
          <span style="display:flex;align-items:center;gap:8px;font-weight:600;">
            <input type="checkbox" class="extra-prod-chk" data-ex-prod="${extraMedallon.id}" data-ex-var="${extraMedallon.variants[0].id}" data-ex-price="${extraMedallon.variants[0].price}" />
            + Extra Medallón
          </span>
          <strong style="color:var(--primary);">+${formatMoney(extraMedallon.variants[0].price)}</strong>
        </label>`
      : '';

    const variantSelectorHtml = `
      <div style="display:grid;grid-template-columns:repeat(${Math.min(product.variants.length, 2)}, 1fr);gap:8px;margin-bottom:4px;">
        ${product.variants
          .map(
            (v, idx) => `
          <button type="button" class="variant-picker-btn modal-var-option ${idx === 0 ? 'active' : ''}" style="margin-bottom:0;" data-var-id="${v.id}" data-var-price="${v.price}">
            <span>${escapeHtml(v.name)}</span>
            <span style="color:var(--primary);">${formatMoney(v.price)}</span>
          </button>
        `
          )
          .join('')}
      </div>
    `;

    el.variantModalBody.innerHTML =
      descHtml +
      variantSelectorHtml +
      extraBurgerHtml +
      buildIncludedModifiersHtml() +
      `<button type="button" id="btnAddModalItem" class="btn btn-primary btn-lg" style="width:100%;margin-top:12px;" data-base-price="${defaultVar.price}" data-pick-prod="${product.id}" data-pick-var="${defaultVar.id}" data-collect-included-mods="1">
        Agregar (${formatMoney(defaultVar.price)})
      </button>`;
    el.variantModal.classList.remove('hidden');
    return;
  }

  el.variantModalBody.innerHTML =
    descHtml +
    product.variants
      .map(
        (v) => `
        <button type="button" class="variant-picker-btn" data-pick-prod="${product.id}" data-pick-var="${v.id}">
          <span>${escapeHtml(v.name)}</span>
          <span style="color:var(--primary);">${formatMoney(v.price)}</span>
        </button>
      `
      )
      .join('');
  el.variantModal.classList.remove('hidden');
}

function isNoNoteCategory(categoryName) {
  const cat = (categoryName || '').toLowerCase();
  return (
    cat.includes('empanada') ||
    cat.includes('gaseosa') ||
    cat.includes('cerveza') ||
    cat.includes('bebida')
  );
}

function findOrderById(orderId) {
  const id = Number(orderId);
  return (
    state.openOrders.find((o) => o.id === id) ||
    state.liveOrders.find((o) => o.id === id) ||
    null
  );
}

function getCheckoutActiveTotal() {
  if (state.payingOrderId) {
    const order = findOrderById(state.payingOrderId);
    if (order) return Number(order.total || 0);
  }
  return getCartTotal();
}

function renderCart() {
  const total = getCartTotal();
  el.cartTotal.textContent = formatMoney(total);
  el.btnOpenCheckout.disabled = state.cart.length === 0;

  const targetOrder = state.addingToOrderId ? findOrderById(state.addingToOrderId) : null;
  if (state.addingToOrderId && !targetOrder) {
    state.addingToOrderId = null;
  }

  if (state.addingToOrderId && targetOrder) {
    el.addToOrderBanner.classList.remove('hidden');
    el.addToOrderLabel.textContent = `Agregando a #${targetOrder.order_number} · Mesa ${targetOrder.table_number || '-'}`;
    el.btnOpenCheckout.textContent = `Agregar a Mesa ${targetOrder.table_number || '#' + targetOrder.order_number}`;
    el.btnOpenTableModal.classList.add('hidden');
  } else {
    el.addToOrderBanner.classList.add('hidden');
    el.btnOpenCheckout.textContent = 'Cerrar Pedido';
    el.btnOpenTableModal.classList.remove('hidden');
    el.btnOpenTableModal.disabled = state.cart.length === 0;
  }

  if (state.cart.length === 0) {
    el.cartItems.innerHTML =
      '<div style="color:var(--muted);text-align:center;padding:34px 10px;">Tocá un producto para sumarlo al pedido.</div>';
    return;
  }

  el.cartItems.innerHTML = state.cart
    .map((item) => {
      const varLabel =
        item.variantName === 'Única' ? '' : `${escapeHtml(item.variantName)} · `;
      const hideNote = isNoNoteCategory(item.categoryName);
      const isFries = (item.categoryName || '').toLowerCase().includes('papa');
      return `
        <div class="cart-item" data-uid="${escapeHtml(item.uid)}">
          <div class="cart-item-top">
            <div>
              <strong>${escapeHtml(item.productName)}</strong>
              <div style="font-size:0.82rem;color:var(--muted);">${varLabel}${formatMoney(item.price)} c/u</div>
            </div>
            <button type="button" class="btn btn-secondary btn-sm" data-action="remove" title="Quitar">✕</button>
          </div>
          ${item.notes ? `<div class="cart-item-note">Nota: ${escapeHtml(item.notes)}</div>` : ''}
          <div class="cart-item-controls">
            <div class="qty-box">
              <button type="button" data-action="dec">-</button>
              <strong style="min-width:20px;text-align:center;">${item.quantity}</strong>
              <button type="button" data-action="inc">+</button>
            </div>
            <div style="display:flex;gap:4px;flex-wrap:wrap;">
              ${
                isFries
                  ? `<button type="button" class="btn btn-secondary btn-sm" data-action="fries-extras">+ Aderezos</button>`
                  : ''
              }
              ${
                hideNote
                  ? ''
                  : `<button type="button" class="btn btn-secondary btn-sm" data-action="note">${item.manualNotes ? 'Editar nota' : '+ Nota'}</button>`
              }
            </div>
            <strong>${formatMoney(item.price * item.quantity)}</strong>
          </div>
        </div>
      `;
    })
    .join('');
}

function updatePaymentPreviews() {
  const total = getCheckoutActiveTotal();
  el.cashBox.style.display = state.paymentMethod === 'efectivo' ? 'block' : 'none';
  el.mixedBox.style.display = state.paymentMethod === 'mixto' ? 'block' : 'none';

  if (state.paymentMethod === 'efectivo') {
    const rec = Number(el.cashReceived.value || 0);
    if (!rec || rec <= total) {
      el.changePreview.textContent = rec > 0 && rec < total ? 'Falta efectivo' : '$0';
      el.changePreview.style.color = rec > 0 && rec < total ? 'var(--danger)' : 'var(--success)';
    } else {
      el.changePreview.textContent = formatMoney(rec - total);
      el.changePreview.style.color = 'var(--success)';
    }
  } else if (state.paymentMethod === 'mixto') {
    const sum =
      Number(el.mixEfectivo.value || 0) + Number(el.mixTransferencia.value || 0);
    const diff = Math.round((total - sum) * 100) / 100;
    if (Math.abs(diff) <= 0.01) {
      el.mixDiffLabel.textContent = 'Monto completo cubierto.';
      el.mixDiffLabel.style.color = 'var(--success)';
    } else if (diff > 0) {
      el.mixDiffLabel.textContent = `Falta cubrir: ${formatMoney(diff)}`;
      el.mixDiffLabel.style.color = 'var(--warning)';
    } else {
      el.mixDiffLabel.textContent = `Excede por: ${formatMoney(Math.abs(diff))}`;
      el.mixDiffLabel.style.color = 'var(--danger)';
    }
  }
}

function openCheckoutModal() {
  if (state.cart.length === 0) return;
  state.payingOrderId = null;
  el.checkoutModalTitle.textContent = 'Cerrar Pedido';
  el.checkoutNewOrderFields.classList.remove('hidden');
  el.payMarkDeliveredRow.classList.add('hidden');
  el.btnConfirmOrder.textContent = 'Confirmar y Enviar a Cocina';

  const total = getCartTotal();
  const count = state.cart.reduce((s, i) => s + i.quantity, 0);
  el.checkoutTotalAmount.textContent = formatMoney(total);
  el.checkoutItemCount.textContent = `${count} ${count === 1 ? 'producto' : 'productos'}`;
  el.checkoutSummaryList.innerHTML = state.cart
    .map((item) => {
      const varTxt = item.variantName === 'Única' ? '' : ` (${escapeHtml(item.variantName)})`;
      return `<div style="display:flex;justify-content:space-between;padding:2px 0;">
        <span>${item.quantity}x ${escapeHtml(item.productName)}${varTxt}</span>
        <strong>${formatMoney(item.price * item.quantity)}</strong>
      </div>`;
    })
    .join('');
  updatePaymentPreviews();
  el.checkoutModal.classList.remove('hidden');
}

function openPayModal(orderId) {
  const order = findOrderById(orderId);
  if (!order || !order.is_open) return;

  state.payingOrderId = order.id;
  el.checkoutModalTitle.textContent = `Cobrar Mesa ${order.table_number || '-'} (#${order.order_number})`;
  el.checkoutNewOrderFields.classList.add('hidden');
  el.btnConfirmOrder.textContent = 'Confirmar Cobro';

  const needsKitchen = orderNeedsKitchen(order);
  const canDeliver = !needsKitchen || order.kitchen_status === 'ready';
  el.payMarkDeliveredRow.classList.toggle('hidden', !canDeliver);
  el.payMarkDeliveredChk.checked = canDeliver;

  const count = order.items.reduce((s, i) => s + i.quantity, 0);
  el.checkoutTotalAmount.textContent = formatMoney(order.total);
  el.checkoutItemCount.textContent = `${count} ${count === 1 ? 'producto' : 'productos'}`;
  el.checkoutSummaryList.innerHTML = order.items
    .map((it) => {
      const varTxt =
        it.variant_name === 'Única' || it.variant_name === 'Combo completo'
          ? ''
          : ` (${escapeHtml(it.variant_name)})`;
      return `<div style="display:flex;justify-content:space-between;padding:2px 0;">
        <span>${it.quantity}x ${escapeHtml(it.product_name)}${varTxt}</span>
        <strong>${formatMoney(it.subtotal)}</strong>
      </div>`;
    })
    .join('');
  el.cashReceived.value = '';
  el.mixEfectivo.value = '0';
  el.mixTransferencia.value = '0';
  updatePaymentPreviews();
  el.checkoutModal.classList.remove('hidden');
}

function openOpenTableModal() {
  if (state.cart.length === 0) return;
  const total = getCartTotal();
  const count = state.cart.reduce((s, i) => s + i.quantity, 0);
  el.openTableTotalAmount.textContent = formatMoney(total);
  el.openTableItemCount.textContent = `${count} ${count === 1 ? 'producto' : 'productos'}`;
  el.openTableNumber.value = '';
  el.openTableCustomer.value = '';
  el.openTableNotes.value = '';
  el.openTableModal.classList.remove('hidden');
  setTimeout(() => el.openTableNumber.focus(), 50);
}

function openNoteModal(uid) {
  const item = state.cart.find((c) => c.uid === uid);
  if (!item || isNoNoteCategory(item.categoryName)) return;
  state.editingNoteUid = uid;
  el.noteModalTitle.textContent = `Nota: ${item.productName}`;

  const currentManual = item.manualNotes !== undefined ? item.manualNotes : item.notes;
  const activeTokens = new Set(
    String(currentManual || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
  );

  // En + Nota de Caja solo se muestra la aclaración "Para llevar" y nota personalizada (sin aderezos ni condimentos)
  const paraLlevarExists = state.quickNotes.some(
    (q) => q.label.toLowerCase() === 'para llevar'
  );
  const chipsList = paraLlevarExists ? ['Para llevar'] : [];

  el.quickNoteChips.innerHTML = chipsList
    .map(
      (label) =>
        `<button type="button" class="chip-btn ${activeTokens.has(label) ? 'active' : ''}" data-note-label="${escapeHtml(label)}">${escapeHtml(label)}</button>`
    )
    .join('');

  const quickSet = new Set(chipsList);
  const customParts = Array.from(activeTokens).filter((t) => !quickSet.has(t));
  el.customItemNote.value = customParts.join(', ');
  el.noteModal.classList.remove('hidden');
}

function setActiveTab(tabName) {
  state.activeTab = tabName;
  el.tabBtnNew.classList.toggle('active', tabName === 'new');
  el.tabBtnOpen.classList.toggle('active', tabName === 'open');
  el.tabBtnLive.classList.toggle('active', tabName === 'live');
  el.viewNewOrder.classList.toggle('hidden', tabName !== 'new');
  el.viewOpenOrders.classList.toggle('hidden', tabName !== 'open');
  el.viewLiveOrders.classList.toggle('hidden', tabName !== 'live');
}

function updateTabBadges() {
  el.openOrdersBadge.textContent = String(state.openOrders.length);
  el.openOrdersBadge.classList.toggle('has-open', state.openOrders.length > 0);
  el.liveOrdersBadge.textContent = String(state.liveOrders.length);
  el.liveOrdersBadge.classList.toggle('has-live', state.liveOrders.length > 0);
}

function buildItemsPreviewHtml(items) {
  const shown = items.slice(0, 4);
  const rows = shown
    .map((it) => {
      const varTxt =
        it.variant_name === 'Única' || it.variant_name === 'Combo completo'
          ? ''
          : ` (${escapeHtml(it.variant_name)})`;
      const doneStyle = it.item_delivered ? 'text-decoration:line-through;opacity:0.55;' : '';
      return `<div style="display:flex;justify-content:space-between;gap:6px;${doneStyle}">
        <span>${it.quantity}x ${escapeHtml(it.product_name)}${varTxt}</span>
        <span style="color:var(--muted);">${formatMoney(it.subtotal)}</span>
      </div>`;
    })
    .join('');
  const remaining = items.length - shown.length;
  const moreRow =
    remaining > 0
      ? `<div style="font-size:0.78rem;color:var(--muted);">+ ${remaining} producto(s) más...</div>`
      : '';
  return `<div class="caja-order-items-preview">${rows}${moreRow}</div>`;
}

function renderOpenOrders() {
  if (state.openOrders.length === 0) {
    el.openOrdersRow.innerHTML =
      '<div style="color:var(--muted);font-size:0.95rem;padding:24px 8px;grid-column:1/-1;text-align:center;">No hay mesas o pedidos abiertos sin cobrar.</div>';
    return;
  }

  const badgeClass = {
    pending: 'badge-low',
    preparing: 'badge-info',
    ready: 'badge-ok',
    delivered: 'badge-ok',
  };

  el.openOrdersRow.innerHTML = state.openOrders
    .map((o) => {
      const deliveredCount = o.items.filter((i) => i.item_delivered).length;
      const needsKitchen = orderNeedsKitchen(o);
      const kitchenBadge = !needsKitchen
        ? '<span class="badge badge-ok">Entrega Caja</span>'
        : `<span class="badge ${badgeClass[o.kitchen_status] || 'badge-info'}">${STATUS_LABELS[o.kitchen_status] || o.kitchen_status}</span>`;

      return `
      <article class="caja-order-card" style="border-color:#f59e0b;">
        <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px;">
          <div>
            <div style="font-size:1.1rem;font-weight:800;">Mesa ${escapeHtml(o.table_number || '-')} · #${o.order_number}</div>
            <div style="font-size:0.82rem;color:var(--muted);">
              ${o.customer_name ? `${escapeHtml(o.customer_name)} · ` : ''}${formatTime(o.created_at)} · ${deliveredCount}/${o.items.length} entreg.
            </div>
          </div>
          ${kitchenBadge}
        </div>

        ${buildItemsPreviewHtml(o.items)}

        <div style="display:flex;justify-content:space-between;align-items:center;font-size:1.05rem;font-weight:800;border-top:1px solid var(--border);padding-top:8px;">
          <span style="color:var(--muted);font-size:0.85rem;font-weight:600;">Total acumulado</span>
          <span style="color:#b45309;">${formatMoney(o.total)}</span>
        </div>

        <div style="display:flex;gap:6px;flex-wrap:wrap;">
          <button type="button" class="btn btn-primary btn-sm" style="flex:1;" data-add-items-id="${o.id}">+ Agregar</button>
          <button type="button" class="btn btn-secondary btn-sm" data-detail-id="${o.id}">Detalle</button>
          <button type="button" class="btn btn-success btn-sm" style="flex:1;" data-pay-id="${o.id}">Cobrar</button>
        </div>
      </article>
    `;
    })
    .join('');
}

function renderLiveOrders() {
  if (state.liveOrders.length === 0) {
    el.liveOrdersRow.innerHTML =
      '<div style="color:var(--muted);font-size:0.95rem;padding:24px 8px;grid-column:1/-1;text-align:center;">No hay pedidos pagados activos en este momento.</div>';
    return;
  }

  const badgeClass = {
    pending: 'badge-low',
    preparing: 'badge-info',
    ready: 'badge-ok',
  };

  el.liveOrdersRow.innerHTML = state.liveOrders
    .map((o) => {
      const deliveredCount = o.items.filter((i) => i.item_delivered).length;
      const mostradorProgress =
        o.order_type === 'mostrador'
          ? ` · ${deliveredCount}/${o.items.length} entreg.`
          : '';
      const needsKitchen = orderNeedsKitchen(o);
      const canDeliver = !needsKitchen || o.kitchen_status === 'ready';
      const statusBadge = !needsKitchen
        ? '<span class="badge badge-ok">Entrega Caja</span>'
        : `<span class="badge ${badgeClass[o.kitchen_status] || 'badge-info'}">${STATUS_LABELS[o.kitchen_status] || o.kitchen_status}</span>`;

      return `
      <article class="caja-order-card">
        <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px;">
          <div>
            <div style="font-size:1.05rem;font-weight:800;">#${o.order_number}${o.table_number ? ` · Mesa ${escapeHtml(o.table_number)}` : ''}${o.customer_name ? ` · ${escapeHtml(o.customer_name)}` : ''}</div>
            <div style="font-size:0.82rem;color:var(--muted);">
              ${formatTime(o.created_at)} · ${o.order_type === 'retiro' ? 'Para retirar' : 'Mostrador'}${mostradorProgress}
            </div>
          </div>
          ${statusBadge}
        </div>

        ${buildItemsPreviewHtml(o.items)}

        <div style="display:flex;justify-content:space-between;align-items:center;font-size:1rem;font-weight:800;border-top:1px solid var(--border);padding-top:8px;">
          <span style="color:var(--muted);font-size:0.85rem;font-weight:600;">Total pagado</span>
          <span>${formatMoney(o.total)}</span>
        </div>

        <div style="display:flex;gap:6px;">
          <button type="button" class="btn btn-secondary btn-sm" style="flex:1;" data-detail-id="${o.id}">Ver detalle</button>
          ${
            canDeliver
              ? `<button type="button" class="btn btn-success btn-sm" style="flex:1;" data-deliver-id="${o.id}">Entregado</button>`
              : ''
          }
        </div>
      </article>
    `;
    })
    .join('');
}

function openOrderDetail(orderId) {
  const order = findOrderById(orderId);
  if (!order) return;

  const badgeClass = {
    pending: 'badge-low',
    preparing: 'badge-info',
    ready: 'badge-ok',
    delivered: 'badge-ok',
  };
  const isMostrador = order.order_type === 'mostrador';

  el.orderDetailTitle.textContent = order.table_number
    ? `Pedido #${order.order_number} · Mesa ${order.table_number}`
    : `Pedido #${order.order_number}`;
  const itemsHtml = order.items
    .map((it) => {
      const varTxt =
        it.variant_name === 'Única' || it.variant_name === 'Combo completo'
          ? ''
          : ` (${escapeHtml(it.variant_name)})`;
      const isDone = Boolean(it.item_delivered);
      const strikeStyle = isDone ? 'text-decoration:line-through;opacity:0.55;' : '';
      const checkControl = isMostrador
        ? `<input type="checkbox" class="detail-item-delivered-chk" data-order-id="${order.id}" data-item-id="${it.id}" ${isDone ? 'checked' : ''} style="width:18px;height:18px;cursor:pointer;" />`
        : '';
      return `
        <div style="padding:8px 0;border-bottom:1px dashed var(--border);">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
            <label style="display:flex;align-items:center;gap:8px;cursor:${isMostrador ? 'pointer' : 'default'};flex:1;${strikeStyle}">
              ${checkControl}
              <span><strong>${it.quantity}x ${escapeHtml(it.product_name)}${varTxt}</strong></span>
            </label>
            <strong style="${strikeStyle}">${formatMoney(it.subtotal)}</strong>
          </div>
          ${it.notes ? `<div class="cart-item-note" style="margin-top:4px;${strikeStyle}">${escapeHtml(it.notes)}</div>` : ''}
        </div>
      `;
    })
    .join('');

  const mostradorHint = isMostrador
    ? '<div style="font-size:0.82rem;color:var(--muted);margin-bottom:8px;">Marcá cada producto a medida que se entrega a la mesa:</div>'
    : '';

  el.orderDetailBody.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;flex-wrap:wrap;gap:8px;">
      <div>
        <div><strong>Cliente:</strong> ${order.customer_name ? escapeHtml(order.customer_name) : 'Mostrador'}</div>
        <div style="font-size:0.86rem;color:var(--muted);">
          ${formatTime(order.created_at)} · ${order.order_type === 'retiro' ? 'Para retirar' : 'Mostrador'} · ${PAYMENT_LABELS[order.payment_method] || order.payment_method}
        </div>
      </div>
      <span class="badge ${badgeClass[order.kitchen_status] || 'badge-info'}" style="font-size:0.9rem;">
        ${STATUS_LABELS[order.kitchen_status] || order.kitchen_status}
      </span>
    </div>

    ${mostradorHint}

    <div style="background:var(--surface-alt);border:1px solid var(--border);border-radius:10px;padding:4px 12px;margin-bottom:10px;">
      ${itemsHtml}
    </div>

    ${
      order.notes
        ? `<div class="kds-order-note" style="margin-bottom:10px;">Nota pedido: ${escapeHtml(order.notes)}</div>`
        : ''
    }

    <div class="total-row" style="margin-bottom:12px;">
      <span>Total</span>
      <span>${formatMoney(order.total)}</span>
    </div>

    <div style="display:flex;justify-content:flex-end;gap:8px;flex-wrap:wrap;">
      ${
        state.comandaEnabled
          ? `<button type="button" class="btn btn-secondary" data-modal-comanda="${order.id}">Ver Comanda</button>`
          : ''
      }
      ${
        order.is_open && order.payment_status === 'unpaid'
          ? `<button type="button" class="btn btn-primary" data-modal-add-items="${order.id}">+ Agregar productos</button>
             <button type="button" class="btn btn-success" data-modal-pay="${order.id}">Cobrar Mesa</button>`
          : !orderNeedsKitchen(order) || order.kitchen_status === 'ready'
            ? `<button type="button" class="btn btn-success" data-modal-deliver="${order.id}">Marcar Entregado</button>`
            : ''
      }
    </div>
  `;
  el.orderDetailModal.classList.remove('hidden');
}

async function loadCatalog() {
  const data = await api('/api/catalog');
  state.categories = data.categories;
  state.products = data.products;
  state.quickNotes = data.quickNotes;
  if (data.settings) {
    state.comandaEnabled = Boolean(data.settings.comandaEnabled);
  }
  renderCategories();
  renderProducts();
}

async function loadLiveOrders() {
  const [openData, liveData] = await Promise.all([
    api('/api/orders?openOnly=1'),
    api('/api/orders?paidActiveOnly=1'),
  ]);
  state.openOrders = openData.orders || [];
  state.liveOrders = liveData.orders || [];
  updateTabBadges();
  renderOpenOrders();
  renderLiveOrders();
  renderCart();
}

async function confirmAddToOpenOrder() {
  if (!state.addingToOrderId || state.cart.length === 0) return;
  const orderId = state.addingToOrderId;
  const payload = {
    items: state.cart.map((c) => ({
      variantId: c.variantId,
      quantity: c.quantity,
      notes: c.notes,
      extraVariantIds: c.extraVariantIds || [],
    })),
  };

  el.btnOpenCheckout.disabled = true;
  try {
    const { order } = await api(`/api/orders/${orderId}/items`, {
      method: 'POST',
      body: payload,
    });
    showToast(
      `Ítems agregados a #${order.order_number} (Mesa ${order.table_number || '-'})`
    );
    state.cart = [];
    state.addingToOrderId = null;
    await Promise.all([loadCatalog(), loadLiveOrders()]);
  } catch (err) {
    showToast(err.message, true);
  } finally {
    el.btnOpenCheckout.disabled = state.cart.length === 0;
  }
}

async function confirmOpenTable() {
  if (state.cart.length === 0) return;
  const tableNumber = el.openTableNumber.value.trim();
  if (!tableNumber) {
    showToast('Ingresá el número de mesa.', true);
    el.openTableNumber.focus();
    return;
  }

  const payload = {
    isOpen: true,
    tableNumber,
    customerName: el.openTableCustomer.value.trim(),
    orderType: 'mostrador',
    notes: el.openTableNotes.value.trim(),
    items: state.cart.map((c) => ({
      variantId: c.variantId,
      quantity: c.quantity,
      notes: c.notes,
      extraVariantIds: c.extraVariantIds || [],
    })),
  };

  el.btnConfirmOpenTable.disabled = true;
  try {
    const { order } = await api('/api/orders', { method: 'POST', body: payload });
    el.openTableModal.classList.add('hidden');
    showToast(
      `Mesa ${order.table_number} abierta (#${order.order_number}) · ${formatMoney(order.total)}`
    );

    state.cart = [];
    el.openTableNumber.value = '';
    el.openTableCustomer.value = '';
    el.openTableNotes.value = '';
    renderCart();

    if (state.comandaEnabled) {
      el.ticketPreview.textContent = buildTicketText(order);
      el.ticketModal.classList.remove('hidden');
    }

    await Promise.all([loadCatalog(), loadLiveOrders()]);
  } catch (err) {
    showToast(err.message, true);
  } finally {
    el.btnConfirmOpenTable.disabled = false;
  }
}

async function confirmOrder() {
  const isPayingOpen = Boolean(state.payingOrderId);
  if (!isPayingOpen && state.cart.length === 0) return;

  const total = getCheckoutActiveTotal();
  const payload = isPayingOpen
    ? {
        paymentMethod: state.paymentMethod,
        markDelivered: Boolean(el.payMarkDeliveredChk.checked && !el.payMarkDeliveredRow.classList.contains('hidden')),
      }
    : {
        customerName: el.customerName.value.trim(),
        orderType: state.orderType,
        paymentMethod: state.paymentMethod,
        notes: el.orderNotes.value.trim(),
        items: state.cart.map((c) => ({
          variantId: c.variantId,
          quantity: c.quantity,
          notes: c.notes,
          extraVariantIds: c.extraVariantIds || [],
        })),
      };

  if (state.paymentMethod === 'efectivo') {
    const rec = Number(el.cashReceived.value || 0);
    payload.cashReceived = rec > 0 ? rec : total;
  } else if (state.paymentMethod === 'mixto') {
    payload.paymentDetails = {
      efectivo: Number(el.mixEfectivo.value || 0),
      transferencia: Number(el.mixTransferencia.value || 0),
    };
  }

  el.btnConfirmOrder.disabled = true;
  try {
    const endpoint = isPayingOpen
      ? `/api/orders/${state.payingOrderId}/pay`
      : '/api/orders';
    const { order } = await api(endpoint, { method: 'POST', body: payload });
    el.checkoutModal.classList.add('hidden');

    if (isPayingOpen) {
      state.payingOrderId = null;
      showToast(`Mesa ${order.table_number || '-'} (#${order.order_number}) cobrada (${formatMoney(order.total)})`);
    } else {
      showToast(`Pedido #${order.order_number} cerrado (${formatMoney(order.total)})`);
      state.cart = [];
      el.customerName.value = '';
      el.orderNotes.value = '';
      renderCart();
    }

    el.cashReceived.value = '';
    el.mixEfectivo.value = '0';
    el.mixTransferencia.value = '0';

    if (state.comandaEnabled) {
      el.ticketPreview.textContent = buildTicketText(order);
      el.ticketModal.classList.remove('hidden');
    }

    await Promise.all([loadCatalog(), loadLiveOrders()]);
  } catch (err) {
    showToast(err.message, true);
  } finally {
    el.btnConfirmOrder.disabled = false;
  }
}

// Listeners
el.searchInput.addEventListener('input', (ev) => {
  state.search = ev.target.value;
  renderProducts();
});

el.categoryPills.addEventListener('click', (ev) => {
  const btn = ev.target.closest('[data-cat]');
  if (!btn) return;
  state.selectedCategoryId = btn.dataset.cat;
  renderCategories();
  renderProducts();
});

el.productGrid.addEventListener('click', (ev) => {
  const tile = ev.target.closest('[data-product-id]');
  if (!tile) return;
  handleProductTap(tile.dataset.productId);
});

function updateModalAddButtonPrice() {
  const addBtn = document.getElementById('btnAddModalItem');
  if (!addBtn) return;
  let total = Number(addBtn.dataset.basePrice || 0);
  el.variantModalBody.querySelectorAll('.extra-prod-chk:checked').forEach((c) => {
    total += Number(c.dataset.exPrice || 0);
  });
  addBtn.textContent = `Agregar (${formatMoney(total)})`;
}

el.variantModalBody.addEventListener('change', (ev) => {
  const modChk = ev.target.closest('.included-mod-chk');
  if (modChk) {
    const group = modChk.dataset.modGroup;
    const subpanel = el.variantModalBody.querySelector(
      `[data-subpanel-group="${group}"]`
    );
    if (subpanel) {
      subpanel.style.display = modChk.checked ? 'block' : 'none';
    }
    return;
  }

  const chk = ev.target.closest('.extra-prod-chk');
  if (!chk) return;
  const group = chk.dataset.exGroup;
  if (group) {
    const subpanel = el.variantModalBody.querySelector(
      `[data-subpanel-group="${group}"]`
    );
    if (subpanel) {
      subpanel.style.display = chk.checked ? 'block' : 'none';
    }
  }
  updateModalAddButtonPrice();
});

el.variantModalBody.addEventListener('click', (ev) => {
  const varOpt = ev.target.closest('.modal-var-option');
  if (varOpt) {
    el.variantModalBody.querySelectorAll('.modal-var-option').forEach((b) =>
      b.classList.toggle('active', b === varOpt)
    );
    const addBtn = document.getElementById('btnAddModalItem');
    if (addBtn) {
      addBtn.dataset.pickVar = varOpt.dataset.varId;
      addBtn.dataset.basePrice = varOpt.dataset.varPrice;
      updateModalAddButtonPrice();
    }
    return;
  }
  const presetBtn = ev.target.closest('[data-preset]');
  if (presetBtn) {
    const box = presetBtn.closest('.extra-chips-box');
    const chips = Array.from(box.querySelectorAll('.extra-option-chip'));
    if (presetBtn.dataset.preset === 'all') {
      const anyInactive = chips.some((c) => !c.classList.contains('active'));
      chips.forEach((c) => c.classList.toggle('active', anyInactive));
    } else if (presetBtn.dataset.preset === 'classic') {
      const classicSet = new Set(['Pimienta', 'Ajo', 'Orégano']);
      chips.forEach((c) =>
        c.classList.toggle('active', classicSet.has(c.dataset.chipLabel))
      );
    }
    return;
  }

  const chip = ev.target.closest('.extra-option-chip');
  if (chip) {
    chip.classList.toggle('active');
    return;
  }

  const btn = ev.target.closest('[data-pick-var]');
  if (!btn) return;

  if (btn.dataset.pickStandaloneExtra) {
    const group = btn.dataset.extraGroup;
    const selected = Array.from(
      el.variantModalBody.querySelectorAll(`.extra-option-chip[data-chip-group="${group}"].active`)
    ).map((c) => c.dataset.chipLabel);
    addToCart(btn.dataset.pickProd, btn.dataset.pickVar, selected.join(', '));
    el.variantModal.classList.add('hidden');
    return;
  }

  let itemNotes = '';
  if (btn.dataset.collectIncludedMods) {
    const parts = [];
    const aderezos = Array.from(
      el.variantModalBody.querySelectorAll('.extra-option-chip[data-chip-group="aderezo"].active')
    ).map((c) => c.dataset.chipLabel);
    if (aderezos.length > 0) parts.push(`Aderezos: ${aderezos.join(', ')}`);

    const condimentos = Array.from(
      el.variantModalBody.querySelectorAll('.extra-option-chip[data-chip-group="condimento"].active')
    ).map((c) => c.dataset.chipLabel);
    if (condimentos.length > 0) parts.push(`Condimentos: ${condimentos.join(', ')}`);

    itemNotes = parts.join(' | ');
  }

  const mergedExtraNotes = [];
  const mergedExtraVariantIds = [];
  let mergedExtraPrice = 0;
  const separateExtras = [];

  el.variantModalBody.querySelectorAll('.extra-prod-chk:checked').forEach((chk) => {
    const group = chk.dataset.exGroup;
    let extraNote = '';
    if (group) {
      const selected = Array.from(
        el.variantModalBody.querySelectorAll(`.extra-option-chip[data-chip-group="${group}"].active`)
      ).map((c) => c.dataset.chipLabel);
      extraNote = selected.join(', ');
    }

    if (chk.dataset.mergeExtra) {
      const exPrice = Number(chk.dataset.exPrice || 0);
      mergedExtraPrice += exPrice;
      mergedExtraVariantIds.push(Number(chk.dataset.exVar));
      const label = chk.dataset.extraTitle || 'Extra';
      mergedExtraNotes.push(
        extraNote
          ? `${label} (+${formatMoney(exPrice)}): ${extraNote}`
          : `${label} (+${formatMoney(exPrice)})`
      );
    } else {
      separateExtras.push({
        prodId: chk.dataset.exProd,
        varId: chk.dataset.exVar,
        notes: extraNote,
      });
    }
  });

  const combinedNotes = [itemNotes, ...mergedExtraNotes].filter(Boolean).join(' | ');
  if (btn.dataset.editingUid) {
    const existingItem = state.cart.find((c) => c.uid === btn.dataset.editingUid);
    if (existingItem) {
      const product = state.products.find((p) => p.id === Number(btn.dataset.pickProd));
      const variant = product?.variants.find((v) => v.id === Number(btn.dataset.pickVar));
      if (variant) {
        existingItem.variantId = variant.id;
        existingItem.variantName = variant.name;
        existingItem.basePrice = variant.price;
      }
      existingItem.extraPrice = mergedExtraPrice;
      existingItem.price = Math.round((existingItem.basePrice + mergedExtraPrice) * 100) / 100;
      existingItem.extraNotes = mergedExtraNotes.join(' | ');
      existingItem.extraVariantIds = mergedExtraVariantIds;
      existingItem.notes = [existingItem.extraNotes, existingItem.manualNotes]
        .filter(Boolean)
        .join(' | ');
      renderCart();
    }
  } else {
    addToCart(btn.dataset.pickProd, btn.dataset.pickVar, {
      extraNotes: mergedExtraNotes.join(' | '),
      manualNotes: itemNotes,
      notes: combinedNotes,
      extraPrice: mergedExtraPrice,
      extraVariantIds: mergedExtraVariantIds,
    });
  }

  for (const ex of separateExtras) {
    addToCart(ex.prodId, ex.varId, ex.notes);
  }
  el.variantModal.classList.add('hidden');
});

document.getElementById('closeVariantModal').addEventListener('click', () => {
  el.variantModal.classList.add('hidden');
});

el.cartItems.addEventListener('click', (ev) => {
  const btn = ev.target.closest('[data-action]');
  if (!btn) return;
  const row = btn.closest('[data-uid]');
  const uid = row?.dataset.uid;
  const idx = state.cart.findIndex((c) => c.uid === uid);
  if (idx === -1) return;

  const action = btn.dataset.action;
  if (action === 'inc') state.cart[idx].quantity += 1;
  if (action === 'dec') {
    state.cart[idx].quantity -= 1;
    if (state.cart[idx].quantity <= 0) state.cart.splice(idx, 1);
  }
  if (action === 'remove') state.cart.splice(idx, 1);
  if (action === 'fries-extras') {
    openFriesModalForCartItem(uid);
    return;
  }
  if (action === 'note') {
    openNoteModal(uid);
    return;
  }
  renderCart();
});

el.btnClearCart.addEventListener('click', () => {
  state.cart = [];
  renderCart();
});

el.btnOpenCheckout.addEventListener('click', () => {
  if (state.addingToOrderId) {
    confirmAddToOpenOrder();
  } else {
    openCheckoutModal();
  }
});
el.btnOpenTableModal.addEventListener('click', openOpenTableModal);
el.btnCancelAddToOrder.addEventListener('click', () => {
  state.addingToOrderId = null;
  renderCart();
});
document.getElementById('closeCheckoutModal').addEventListener('click', () => {
  state.payingOrderId = null;
  el.checkoutModal.classList.add('hidden');
});
document.getElementById('closeOpenTableModal').addEventListener('click', () => {
  el.openTableModal.classList.add('hidden');
});
el.btnConfirmOpenTable.addEventListener('click', confirmOpenTable);

document.querySelectorAll('[data-order-type]').forEach((btn) => {
  btn.addEventListener('click', () => {
    state.orderType = btn.dataset.orderType;
    document.querySelectorAll('[data-order-type]').forEach((b) =>
      b.classList.toggle('active', b === btn)
    );
  });
});

document.querySelectorAll('[data-pay]').forEach((btn) => {
  btn.addEventListener('click', () => {
    state.paymentMethod = btn.dataset.pay;
    document.querySelectorAll('[data-pay]').forEach((b) =>
      b.classList.toggle('active', b === btn)
    );
    updatePaymentPreviews();
  });
});

document.querySelectorAll('.cash-quick').forEach((btn) => {
  btn.addEventListener('click', () => {
    const val = btn.dataset.cash;
    el.cashReceived.value = val === 'exact' ? String(getCheckoutActiveTotal()) : val;
    updatePaymentPreviews();
  });
});

[el.cashReceived, el.mixEfectivo, el.mixTransferencia].forEach((input) =>
  input.addEventListener('input', updatePaymentPreviews)
);

el.btnConfirmOrder.addEventListener('click', confirmOrder);

el.quickNoteChips.addEventListener('click', (ev) => {
  const chip = ev.target.closest('.chip-btn');
  if (chip) chip.classList.toggle('active');
});

document.getElementById('saveItemNote').addEventListener('click', () => {
  const item = state.cart.find((c) => c.uid === state.editingNoteUid);
  if (item) {
    const selectedChips = Array.from(
      el.quickNoteChips.querySelectorAll('.chip-btn.active')
    ).map((b) => b.dataset.noteLabel);
    const custom = el.customItemNote.value.trim();
    if (custom) selectedChips.push(custom);
    item.manualNotes = selectedChips.join(', ');
    item.notes = [item.extraNotes, item.manualNotes].filter(Boolean).join(' | ');
    renderCart();
  }
  el.noteModal.classList.add('hidden');
});

document.getElementById('closeNoteModal').addEventListener('click', () => {
  el.noteModal.classList.add('hidden');
});

document.getElementById('closeTicketModal').addEventListener('click', () => {
  el.ticketModal.classList.add('hidden');
});
document.getElementById('btnNewOrderModal').addEventListener('click', () => {
  el.ticketModal.classList.add('hidden');
});
document.getElementById('btnPrintTicket').addEventListener('click', () => {
  window.print();
});

async function markOrderDelivered(orderId) {
  try {
    await api(`/api/orders/${orderId}/status`, {
      method: 'PATCH',
      body: { status: 'delivered' },
    });
    showToast('Pedido marcado como entregado');
    el.orderDetailModal.classList.add('hidden');
    loadLiveOrders();
  } catch (err) {
    showToast(err.message, true);
  }
}

[el.tabBtnNew, el.tabBtnOpen, el.tabBtnLive].forEach((btn) => {
  btn.addEventListener('click', () => setActiveTab(btn.dataset.cajaTab));
});
el.btnGoNewFromOpen.addEventListener('click', () => setActiveTab('new'));
el.btnGoNewFromLive.addEventListener('click', () => setActiveTab('new'));

el.openOrdersRow.addEventListener('click', (ev) => {
  const addBtn = ev.target.closest('[data-add-items-id]');
  if (addBtn) {
    state.addingToOrderId = Number(addBtn.dataset.addItemsId);
    renderCart();
    setActiveTab('new');
    const order = findOrderById(state.addingToOrderId);
    showToast(`Seleccioná productos para agregar a Mesa ${order?.table_number || '-'}`);
    return;
  }
  const detailBtn = ev.target.closest('[data-detail-id]');
  if (detailBtn) {
    openOrderDetail(detailBtn.dataset.detailId);
    return;
  }
  const payBtn = ev.target.closest('[data-pay-id]');
  if (payBtn) {
    openPayModal(payBtn.dataset.payId);
  }
});

el.liveOrdersRow.addEventListener('click', (ev) => {
  const detailBtn = ev.target.closest('[data-detail-id]');
  if (detailBtn) {
    openOrderDetail(detailBtn.dataset.detailId);
    return;
  }
  const deliverBtn = ev.target.closest('[data-deliver-id]');
  if (deliverBtn) {
    markOrderDelivered(deliverBtn.dataset.deliverId);
  }
});

document.getElementById('closeOrderDetailModal').addEventListener('click', () => {
  el.orderDetailModal.classList.add('hidden');
});

el.orderDetailBody.addEventListener('change', async (ev) => {
  const chk = ev.target.closest('.detail-item-delivered-chk');
  if (!chk) return;
  const orderId = chk.dataset.orderId;
  const itemId = chk.dataset.itemId;
  const delivered = chk.checked;
  try {
    const { order } = await api(`/api/orders/${orderId}/items/${itemId}/delivered`, {
      method: 'PATCH',
      body: { delivered },
    });
    const idxLive = state.liveOrders.findIndex((o) => o.id === order.id);
    if (idxLive !== -1) state.liveOrders[idxLive] = order;
    const idxOpen = state.openOrders.findIndex((o) => o.id === order.id);
    if (idxOpen !== -1) state.openOrders[idxOpen] = order;
    renderOpenOrders();
    renderLiveOrders();
    openOrderDetail(order.id);
  } catch (err) {
    chk.checked = !delivered;
    showToast(err.message, true);
  }
});

el.orderDetailBody.addEventListener('click', (ev) => {
  const addBtn = ev.target.closest('[data-modal-add-items]');
  if (addBtn) {
    el.orderDetailModal.classList.add('hidden');
    state.addingToOrderId = Number(addBtn.dataset.modalAddItems);
    renderCart();
    setActiveTab('new');
    const order = findOrderById(state.addingToOrderId);
    showToast(`Seleccioná productos para agregar a Mesa ${order?.table_number || '-'}`);
    return;
  }
  const payBtn = ev.target.closest('[data-modal-pay]');
  if (payBtn) {
    el.orderDetailModal.classList.add('hidden');
    openPayModal(payBtn.dataset.modalPay);
    return;
  }
  const deliverBtn = ev.target.closest('[data-modal-deliver]');
  if (deliverBtn) {
    markOrderDelivered(deliverBtn.dataset.modalDeliver);
    return;
  }
  const comandaBtn = ev.target.closest('[data-modal-comanda]');
  if (comandaBtn) {
    const order = findOrderById(comandaBtn.dataset.modalComanda);
    if (order) {
      el.orderDetailModal.classList.add('hidden');
      el.ticketPreview.textContent = buildTicketText(order);
      el.ticketModal.classList.remove('hidden');
    }
  }
});

applyRoleNavigation();
setupWifiModal();

connectSse({
  onReconnect: () => {
    loadCatalog().catch(() => {});
    loadLiveOrders().catch(() => {});
  },
  'order:created': () => loadLiveOrders(),
  'order:updated': (data) => {
    if (data?.order?.kitchen_status === 'ready') {
      showToast(`Pedido #${data.order.order_number} ¡LISTO EN COCINA!`);
    }
    loadLiveOrders();
  },
  'order:cancelled': () => {
    loadLiveOrders();
    loadCatalog();
  },
  'stock:updated': () => loadCatalog(),
  'catalog:updated': () => loadCatalog(),
  'settings:updated': (s) => {
    if (s && s.comandaEnabled !== undefined) {
      state.comandaEnabled = Boolean(s.comandaEnabled);
    }
  },
});

Promise.all([loadCatalog(), loadLiveOrders()]).catch((err) =>
  showToast(err.message, true)
);
