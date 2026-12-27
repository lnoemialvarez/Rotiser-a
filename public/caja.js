import {
  api,
  escapeHtml,
  formatMoney,
  formatQty,
  formatTime,
  STATUS_LABELS,
  showToast,
  connectSse,
  setupWifiModal,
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
};

const state = {
  categories: [],
  products: [],
  quickNotes: [],
  selectedCategoryId: 'all',
  search: '',
  cart: [], // { uid, productId, variantId, productName, variantName, price, quantity, notes }
  orderType: 'mostrador',
  paymentMethod: 'efectivo',
  editingNoteUid: null,
  liveOrders: [],
};

const el = {
  searchInput: document.getElementById('searchInput'),
  categoryPills: document.getElementById('categoryPills'),
  productGrid: document.getElementById('productGrid'),
  cartItems: document.getElementById('cartItems'),
  cartTotal: document.getElementById('cartTotal'),
  btnOpenCheckout: document.getElementById('btnOpenCheckout'),
  btnClearCart: document.getElementById('btnClearCart'),
  liveOrdersRow: document.getElementById('liveOrdersRow'),
  variantModal: document.getElementById('variantModal'),
  variantModalTitle: document.getElementById('variantModalTitle'),
  variantModalBody: document.getElementById('variantModalBody'),
  checkoutModal: document.getElementById('checkoutModal'),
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
  mixTarjeta: document.getElementById('mixTarjeta'),
  mixDiffLabel: document.getElementById('mixDiffLabel'),
  btnConfirmOrder: document.getElementById('btnConfirmOrder'),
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

function renderProducts() {
  const q = state.search.trim().toLowerCase();
  const filtered = state.products.filter((p) => {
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

function addToCart(productId, variantId, initialNotes = '') {
  const product = state.products.find((p) => p.id === Number(productId));
  if (!product) return;
  const variant = product.variants.find((v) => v.id === Number(variantId));
  if (!variant) return;

  if ((product.track_stock || product.is_combo) && product.effective_stock_qty <= 0) {
    showToast(`Atención: "${product.name}" figura sin stock.`, true);
  }

  const cleanNotes = String(initialNotes || '').trim();
  const existing = state.cart.find(
    (item) => item.variantId === variant.id && item.notes === cleanNotes
  );
  if (existing) {
    existing.quantity += 1;
  } else {
    state.cart.push({
      uid: `${Date.now()}-${Math.random().toString(16).slice(2)}`,
      productId: product.id,
      variantId: variant.id,
      productName: product.name,
      variantName: variant.name,
      price: variant.price,
      quantity: 1,
      notes: cleanNotes,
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

function handleProductTap(productId) {
  const product = state.products.find((p) => p.id === Number(productId));
  if (!product || !product.variants.length) return;

  if (product.name === 'Extra Aderezos' || product.name === 'Extra Condimentadas') {
    const group = product.name === 'Extra Aderezos' ? 'aderezo' : 'condimento';
    const baseVar = product.variants[0];
    el.variantModalTitle.textContent = `${product.name} (${formatMoney(baseVar.price)})`;
    el.variantModalBody.innerHTML = `
      ${buildChipSelectorHtml(group)}
      <button type="button" class="btn btn-primary btn-lg" style="width:100%;margin-top:12px;" data-pick-standalone-extra="1" data-pick-prod="${product.id}" data-pick-var="${baseVar.id}" data-extra-group="${group}">
        Agregar al pedido (${formatMoney(baseVar.price)})
      </button>
    `;
    el.variantModal.classList.remove('hidden');
    return;
  }

  const isBurger =
    product.category_name === 'Hamburguesas' && product.name !== 'Extra Medallón';
  const isPancho = product.category_name === 'Panchos';
  const isFries =
    product.category_name === 'Papas fritas' && !product.name.startsWith('Extra ');

  const extraMedallon = isBurger
    ? state.products.find((p) => p.name === 'Extra Medallón' && p.variants.length)
    : null;
  const friesExtras = isFries
    ? ['Extra Aderezos', 'Extra Condimentadas']
        .map((n) => state.products.find((p) => p.name === n && p.variants.length))
        .filter(Boolean)
    : [];

  if (
    product.variants.length === 1 &&
    !isBurger &&
    !isPancho &&
    !extraMedallon &&
    friesExtras.length === 0
  ) {
    addToCart(product.id, product.variants[0].id);
    return;
  }

  el.variantModalTitle.textContent = product.name;
  const descHtml = product.description
    ? `<p style="margin:0 0 10px;color:var(--muted);font-size:0.9rem;">${escapeHtml(product.description)}</p>`
    : '';

  if (friesExtras.length > 0 && product.variants.length === 1) {
    const baseVar = product.variants[0];
    const extrasHtml = friesExtras
      .map((ex) => {
        const group = ex.name === 'Extra Aderezos' ? 'aderezo' : 'condimento';
        return `
          <div style="border:1px solid var(--border);border-radius:10px;margin-bottom:8px;background:var(--surface-alt);overflow:hidden;">
            <label style="display:flex;align-items:center;justify-content:space-between;padding:10px 12px;cursor:pointer;">
              <span style="display:flex;align-items:center;gap:8px;font-weight:700;">
                <input type="checkbox" class="extra-prod-chk" data-ex-prod="${ex.id}" data-ex-var="${ex.variants[0].id}" data-ex-price="${ex.variants[0].price}" data-ex-group="${group}" />
                ${escapeHtml(ex.name.replace('Extra ', 'Con '))}
              </span>
              <strong style="color:var(--primary);">+${formatMoney(ex.variants[0].price)}</strong>
            </label>
            <div class="extra-subpanel" style="display:none;" data-subpanel-group="${group}">
              ${buildChipSelectorHtml(group)}
            </div>
          </div>`;
      })
      .join('');

    el.variantModalBody.innerHTML = `
      ${descHtml}
      ${extrasHtml}
      <button type="button" id="btnAddModalItem" class="btn btn-primary btn-lg" style="width:100%;margin-top:6px;" data-base-price="${baseVar.price}" data-pick-prod="${product.id}" data-pick-var="${baseVar.id}">
        Agregar (${formatMoney(baseVar.price)})
      </button>
    `;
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
          <button type="button" class="variant-picker-btn burger-var-option ${idx === 0 ? 'active' : ''}" style="margin-bottom:0;" data-var-id="${v.id}" data-var-price="${v.price}">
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

function renderCart() {
  const total = getCartTotal();
  el.cartTotal.textContent = formatMoney(total);
  el.btnOpenCheckout.disabled = state.cart.length === 0;

  if (state.cart.length === 0) {
    el.cartItems.innerHTML =
      '<div style="color:var(--muted);text-align:center;padding:34px 10px;">Tocá un producto para sumarlo al pedido.</div>';
    return;
  }

  el.cartItems.innerHTML = state.cart
    .map((item) => {
      const varLabel =
        item.variantName === 'Única' ? '' : `${escapeHtml(item.variantName)} · `;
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
            <button type="button" class="btn btn-secondary btn-sm" data-action="note">
              ${item.notes ? 'Editar nota' : '+ Nota'}
            </button>
            <strong>${formatMoney(item.price * item.quantity)}</strong>
          </div>
        </div>
      `;
    })
    .join('');
}

function updatePaymentPreviews() {
  const total = getCartTotal();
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
      Number(el.mixEfectivo.value || 0) +
      Number(el.mixTransferencia.value || 0) +
      Number(el.mixTarjeta.value || 0);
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

function openNoteModal(uid) {
  const item = state.cart.find((c) => c.uid === uid);
  if (!item) return;
  state.editingNoteUid = uid;
  el.noteModalTitle.textContent = `Nota: ${item.productName}`;

  const activeTokens = new Set(
    item.notes
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
  );

  const groups = [
    { key: 'aderezo', title: 'Aderezos' },
    { key: 'condimento', title: 'Condimentos' },
    { key: 'general', title: 'Aclaraciones' },
  ];

  el.quickNoteChips.innerHTML = groups
    .map((g) => {
      const items = getNotesByGroup(g.key);
      if (items.length === 0) return '';
      return `
        <div style="width:100%;margin-bottom:6px;">
          <div style="font-size:0.78rem;font-weight:700;color:var(--muted);margin-bottom:4px;">${g.title}</div>
          <div style="display:flex;flex-wrap:wrap;gap:6px;">
            ${items
              .map(
                (qn) =>
                  `<button type="button" class="chip-btn ${activeTokens.has(qn.label) ? 'active' : ''}" data-note-label="${escapeHtml(qn.label)}">${escapeHtml(qn.label)}</button>`
              )
              .join('')}
          </div>
        </div>
      `;
    })
    .join('');

  const quickSet = new Set(state.quickNotes.map((q) => q.label));
  const customParts = Array.from(activeTokens).filter((t) => !quickSet.has(t));
  el.customItemNote.value = customParts.join(', ');
  el.noteModal.classList.remove('hidden');
}

function renderLiveOrders() {
  if (state.liveOrders.length === 0) {
    el.liveOrdersRow.innerHTML =
      '<div style="color:var(--muted);font-size:0.9rem;">No hay pedidos activos en cocina en este momento.</div>';
    return;
  }

  const badgeClass = {
    pending: 'badge-low',
    preparing: 'badge-info',
    ready: 'badge-ok',
  };

  el.liveOrdersRow.innerHTML = state.liveOrders
    .map(
      (o) => `
      <div class="mini-order-pill">
        <div style="display:flex;justify-content:space-between;align-items:center;">
          <strong>#${o.order_number} ${o.customer_name ? `· ${escapeHtml(o.customer_name)}` : ''}</strong>
          <span class="badge ${badgeClass[o.kitchen_status] || 'badge-info'}">${STATUS_LABELS[o.kitchen_status] || o.kitchen_status}</span>
        </div>
        <div style="font-size:0.82rem;color:var(--muted);">
          ${formatTime(o.created_at)} · ${formatMoney(o.total)} · ${o.items.reduce((s, i) => s + i.quantity, 0)} ítems
        </div>
        ${
          o.kitchen_status === 'ready'
            ? `<button type="button" class="btn btn-success btn-sm" data-deliver-id="${o.id}">Marcar Entregado</button>`
            : ''
        }
      </div>
    `
    )
    .join('');
}

async function loadCatalog() {
  const data = await api('/api/catalog');
  state.categories = data.categories;
  state.products = data.products;
  state.quickNotes = data.quickNotes;
  renderCategories();
  renderProducts();
}

async function loadLiveOrders() {
  const data = await api('/api/orders?activeKitchenOnly=1');
  state.liveOrders = data.orders;
  renderLiveOrders();
}

async function confirmOrder() {
  if (state.cart.length === 0) return;
  const total = getCartTotal();
  const payload = {
    customerName: el.customerName.value.trim(),
    orderType: state.orderType,
    paymentMethod: state.paymentMethod,
    notes: el.orderNotes.value.trim(),
    items: state.cart.map((c) => ({
      variantId: c.variantId,
      quantity: c.quantity,
      notes: c.notes,
    })),
  };

  if (state.paymentMethod === 'efectivo') {
    const rec = Number(el.cashReceived.value || 0);
    payload.cashReceived = rec > 0 ? rec : total;
  } else if (state.paymentMethod === 'mixto') {
    payload.paymentDetails = {
      efectivo: Number(el.mixEfectivo.value || 0),
      transferencia: Number(el.mixTransferencia.value || 0),
      tarjeta: Number(el.mixTarjeta.value || 0),
    };
  }

  el.btnConfirmOrder.disabled = true;
  try {
    const { order } = await api('/api/orders', { method: 'POST', body: payload });
    el.checkoutModal.classList.add('hidden');
    showToast(`Pedido #${order.order_number} cerrado (${formatMoney(order.total)})`);

    state.cart = [];
    el.customerName.value = '';
    el.orderNotes.value = '';
    el.cashReceived.value = '';
    el.mixEfectivo.value = '0';
    el.mixTransferencia.value = '0';
    el.mixTarjeta.value = '0';
    renderCart();

    el.ticketPreview.textContent = buildTicketText(order);
    el.ticketModal.classList.remove('hidden');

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
  const burgerOpt = ev.target.closest('.burger-var-option');
  if (burgerOpt) {
    el.variantModalBody.querySelectorAll('.burger-var-option').forEach((b) =>
      b.classList.toggle('active', b === burgerOpt)
    );
    const addBtn = document.getElementById('btnAddModalItem');
    if (addBtn) {
      addBtn.dataset.pickVar = burgerOpt.dataset.varId;
      addBtn.dataset.basePrice = burgerOpt.dataset.varPrice;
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

  addToCart(btn.dataset.pickProd, btn.dataset.pickVar, itemNotes);
  el.variantModalBody.querySelectorAll('.extra-prod-chk:checked').forEach((chk) => {
    const group = chk.dataset.exGroup;
    let extraNote = '';
    if (group) {
      const selected = Array.from(
        el.variantModalBody.querySelectorAll(`.extra-option-chip[data-chip-group="${group}"].active`)
      ).map((c) => c.dataset.chipLabel);
      extraNote = selected.join(', ');
    }
    addToCart(chk.dataset.exProd, chk.dataset.exVar, extraNote);
  });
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

el.btnOpenCheckout.addEventListener('click', openCheckoutModal);
document.getElementById('closeCheckoutModal').addEventListener('click', () => {
  el.checkoutModal.classList.add('hidden');
});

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
    el.cashReceived.value = val === 'exact' ? String(getCartTotal()) : val;
    updatePaymentPreviews();
  });
});

[el.cashReceived, el.mixEfectivo, el.mixTransferencia, el.mixTarjeta].forEach((input) =>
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
    item.notes = selectedChips.join(', ');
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

el.liveOrdersRow.addEventListener('click', async (ev) => {
  const btn = ev.target.closest('[data-deliver-id]');
  if (!btn) return;
  try {
    await api(`/api/orders/${btn.dataset.deliverId}/status`, {
      method: 'PATCH',
      body: { status: 'delivered' },
    });
    showToast('Pedido marcado como entregado');
    loadLiveOrders();
  } catch (err) {
    showToast(err.message, true);
  }
});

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
});

Promise.all([loadCatalog(), loadLiveOrders()]).catch((err) =>
  showToast(err.message, true)
);
