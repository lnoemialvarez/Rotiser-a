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

const todayStr = (() => {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
})();

const state = {
  activeTab: 'cash',
  cashDate: '',
  catalog: { categories: [], products: [], quickNotes: [] },
  orders: [],
  cashSummary: null,
};

const el = {
  pinGate: document.getElementById('pinGate'),
  adminMain: document.getElementById('adminMain'),
  btnAdminLock: document.getElementById('btnAdminLock'),
  pinForm: document.getElementById('pinForm'),
  pinInput: document.getElementById('pinInput'),
  pinKeypad: document.getElementById('pinKeypad'),
  cashDateFilter: document.getElementById('cashDateFilter'),
  cashKpis: document.getElementById('cashKpis'),
  paymentBreakdown: document.getElementById('paymentBreakdown'),
  cashSessionControl: document.getElementById('cashSessionControl'),
  topProductsBody: document.getElementById('topProductsBody'),
  sessionsBody: document.getElementById('sessionsBody'),
  stockTableBody: document.getElementById('stockTableBody'),
  stockMovementsBody: document.getElementById('stockMovementsBody'),
  histDate: document.getElementById('histDate'),
  histStatus: document.getElementById('histStatus'),
  histPayment: document.getElementById('histPayment'),
  histSearch: document.getElementById('histSearch'),
  historyTableBody: document.getElementById('historyTableBody'),
  menuTableBody: document.getElementById('menuTableBody'),
  quickNotesAdminList: document.getElementById('quickNotesAdminList'),
  newQuickNoteInput: document.getElementById('newQuickNoteInput'),
  productModal: document.getElementById('productModal'),
  productModalTitle: document.getElementById('productModalTitle'),
  productForm: document.getElementById('productForm'),
  prodId: document.getElementById('prodId'),
  prodName: document.getElementById('prodName'),
  prodCategory: document.getElementById('prodCategory'),
  prodDesc: document.getElementById('prodDesc'),
  prodImgPreview: document.getElementById('prodImgPreview'),
  prodImageFile: document.getElementById('prodImageFile'),
  prodImagePreset: document.getElementById('prodImagePreset'),
  prodImageUrl: document.getElementById('prodImageUrl'),
  prodUnit: document.getElementById('prodUnit'),
  prodLowThreshold: document.getElementById('prodLowThreshold'),
  prodInitialStock: document.getElementById('prodInitialStock'),
  prodInitialStockWrap: document.getElementById('prodInitialStockWrap'),
  prodIsCombo: document.getElementById('prodIsCombo'),
  prodTrackStock: document.getElementById('prodTrackStock'),
  variantsContainer: document.getElementById('variantsContainer'),
  comboSection: document.getElementById('comboSection'),
  comboItemsContainer: document.getElementById('comboItemsContainer'),
  ticketModal: document.getElementById('ticketModal'),
  ticketPreview: document.getElementById('ticketPreview'),
};

el.histDate.value = todayStr;

function switchTab(tabKey) {
  state.activeTab = tabKey;
  document.querySelectorAll('#adminTabs .tab-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tab === tabKey);
  });
  document.querySelectorAll('.tab-panel').forEach((panel) => {
    panel.classList.toggle('hidden', panel.id !== `tab-${tabKey}`);
  });
  if (tabKey === 'cash') loadCashSummary();
  if (tabKey === 'stock') loadStockView();
  if (tabKey === 'history') loadHistory();
  if (tabKey === 'menu') loadMenuView();
}

/* ==================== CAJA Y CIERRE ==================== */
async function loadCashSummary() {
  const query = state.cashDate ? `?date=${encodeURIComponent(state.cashDate)}` : '';
  const summary = await api(`/api/cash/summary${query}`);
  state.cashSummary = summary;

  const isOpen = summary.session?.status === 'open';
  el.cashKpis.innerHTML = `
    <div class="card kpi-card">
      <div class="kpi-label">Total vendido</div>
      <div class="kpi-value" style="color:var(--primary);">${formatMoney(summary.totalSales)}</div>
    </div>
    <div class="card kpi-card">
      <div class="kpi-label">Pedidos válidos / anulados</div>
      <div class="kpi-value">${summary.validCount} <span style="font-size:0.95rem;color:var(--muted);">/ ${summary.cancelledCount} anul.</span></div>
    </div>
    <div class="card kpi-card">
      <div class="kpi-label">Efectivo esperado en caja</div>
      <div class="kpi-value" style="color:var(--success);">${formatMoney(summary.expectedCash)}</div>
    </div>
    <div class="card kpi-card">
      <div class="kpi-label">Estado del turno</div>
      <div class="kpi-value" style="font-size:1.15rem;">
        ${
          summary.session
            ? isOpen
              ? `<span class="badge badge-ok" style="font-size:0.95rem;">Caja Abierta #${summary.session.id}</span>`
              : `<span class="badge badge-info" style="font-size:0.95rem;">Caja Cerrada #${summary.session.id}</span>`
            : '<span class="badge badge-low" style="font-size:0.95rem;">Sin turno activo</span>'
        }
      </div>
    </div>
  `;

  el.paymentBreakdown.innerHTML = `
    <div style="display:grid;grid-template-columns:repeat(2,1fr);gap:10px;">
      <div style="padding:10px;background:var(--surface-alt);border-radius:8px;border:1px solid var(--border);">
        <div class="kpi-label">Efectivo</div>
        <strong style="font-size:1.1rem;">${formatMoney(summary.byPayment.efectivo)}</strong>
      </div>
      <div style="padding:10px;background:var(--surface-alt);border-radius:8px;border:1px solid var(--border);">
        <div class="kpi-label">Transferencia</div>
        <strong style="font-size:1.1rem;">${formatMoney(summary.byPayment.transferencia)}</strong>
      </div>
    </div>
  `;

  if (summary.session && summary.session.status === 'open') {
    el.cashSessionControl.innerHTML = `
      <div style="font-size:0.9rem;margin-bottom:8px;">
        <strong>Turno abierto:</strong> ${formatTime(summary.session.opened_at)} ·
        <strong>Monto inicial:</strong> ${formatMoney(summary.session.opening_amount)}
      </div>
      <div class="form-grid">
        <div>
          <label class="field-label">Efectivo contado en caja</label>
          <input id="countedCashInput" class="input" type="number" min="0" step="100" value="${summary.expectedCash}" />
        </div>
        <div>
          <label class="field-label">Observaciones de cierre</label>
          <input id="closeCashNotes" class="input" type="text" placeholder="Ej. Turno noche sin novedades" />
        </div>
      </div>
      <div id="arqueoDiffText" style="margin:8px 0;font-weight:700;"></div>
      <button id="btnCloseCashSession" class="btn btn-danger" type="button">Confirmar Cierre de Caja</button>
    `;

    const countedInput = document.getElementById('countedCashInput');
    const diffEl = document.getElementById('arqueoDiffText');
    const updateDiff = () => {
      const diff = Number(countedInput.value || 0) - summary.expectedCash;
      if (Math.abs(diff) < 0.01) {
        diffEl.textContent = 'Arqueo exacto ($0 de diferencia)';
        diffEl.style.color = 'var(--success)';
      } else if (diff > 0) {
        diffEl.textContent = `Sobrante de caja: +${formatMoney(diff)}`;
        diffEl.style.color = 'var(--info)';
      } else {
        diffEl.textContent = `Faltante de caja: -${formatMoney(Math.abs(diff))}`;
        diffEl.style.color = 'var(--danger)';
      }
    };
    updateDiff();
    countedInput.addEventListener('input', updateDiff);

    document.getElementById('btnCloseCashSession').addEventListener('click', async () => {
      try {
        const res = await api('/api/cash/close', {
          method: 'POST',
          body: {
            countedCash: Number(countedInput.value || 0),
            notes: document.getElementById('closeCashNotes').value.trim(),
          },
        });
        showToast(
          `Caja cerrada. Total vendido: ${formatMoney(res.summary.totalSales)}`
        );
        loadCashSummary();
      } catch (err) {
        showToast(err.message, true);
      }
    });
  } else {
    el.cashSessionControl.innerHTML = `
      <div class="form-grid">
        <div>
          <label class="field-label">Monto inicial de caja (cambio)</label>
          <input id="openCashAmount" class="input" type="number" min="0" step="100" value="0" />
        </div>
        <div>
          <label class="field-label">Notas de apertura</label>
          <input id="openCashNotes" class="input" type="text" placeholder="Ej. Turno mediodía" />
        </div>
      </div>
      <button id="btnOpenCashSession" class="btn btn-success" type="button" style="margin-top:10px;">
        Abrir Caja / Nuevo Turno
      </button>
    `;
    document.getElementById('btnOpenCashSession').addEventListener('click', async () => {
      try {
        await api('/api/cash/open', {
          method: 'POST',
          body: {
            openingAmount: Number(document.getElementById('openCashAmount').value || 0),
            notes: document.getElementById('openCashNotes').value.trim(),
          },
        });
        state.cashDate = '';
        el.cashDateFilter.value = '';
        showToast('Nueva sesión de caja abierta');
        loadCashSummary();
      } catch (err) {
        showToast(err.message, true);
      }
    });
  }

  el.topProductsBody.innerHTML = summary.topProducts.length
    ? summary.topProducts
        .map(
          (tp) => `
        <tr>
          <td><strong>${escapeHtml(tp.product_name)}</strong> <span style="color:var(--muted);">(${escapeHtml(tp.variant_name)})</span></td>
          <td>${tp.total_qty}</td>
          <td><strong>${formatMoney(tp.total_amount)}</strong></td>
        </tr>`
        )
        .join('')
    : '<tr><td colspan="3" style="color:var(--muted);">Sin ventas registradas todavía.</td></tr>';

  el.sessionsBody.innerHTML = summary.recentSessions.length
    ? summary.recentSessions
        .map(
          (s) => `
        <tr>
          <td>#${s.id}</td>
          <td>${new Date(s.opened_at).toLocaleString('es-AR')}</td>
          <td>${s.closed_at ? new Date(s.closed_at).toLocaleString('es-AR') : '-'}</td>
          <td>${formatMoney(s.opening_amount)}</td>
          <td>${s.expected_cash != null ? formatMoney(s.expected_cash) : '-'}</td>
          <td>${s.closing_counted_cash != null ? formatMoney(s.closing_counted_cash) : '-'}</td>
          <td>${s.status === 'open' ? '<span class="badge badge-ok">Abierta</span>' : '<span class="badge badge-info">Cerrada</span>'}</td>
        </tr>`
        )
        .join('')
    : '<tr><td colspan="7" style="color:var(--muted);">No hay turnos registrados.</td></tr>';
}

/* ==================== STOCK DEL TURNO ==================== */
const REASON_LABELS = {
  opening: 'Carga de turno',
  restock: 'Reposición',
  sale: 'Venta',
  cancel_restore: 'Anulación pedido',
  adjustment: 'Ajuste manual',
};

async function loadStockView() {
  const [catalog, movData] = await Promise.all([
    api('/api/catalog?includeInactive=1'),
    api('/api/stock/movements?limit=50'),
  ]);
  state.catalog = catalog;

  const trackable = catalog.products.filter((p) => !p.is_combo);
  el.stockTableBody.innerHTML = trackable
    .map((p) => {
      const badge =
        p.stock_qty <= 0
          ? `<span class="badge badge-out">${formatQty(p.stock_qty)} ${escapeHtml(p.unit_label)}</span>`
          : p.stock_qty <= p.low_stock_threshold
            ? `<span class="badge badge-low">${formatQty(p.stock_qty)} ${escapeHtml(p.unit_label)}</span>`
            : `<span class="badge badge-ok">${formatQty(p.stock_qty)} ${escapeHtml(p.unit_label)}</span>`;

      return `
        <tr data-stock-prod="${p.id}">
          <td><strong>${escapeHtml(p.name)}</strong></td>
          <td>${escapeHtml(p.category_name)}</td>
          <td>${badge}</td>
          <td style="width:150px;">
            <input type="number" step="0.5" min="0" class="input stock-set-input" data-prod-id="${p.id}" value="${p.stock_qty}" />
          </td>
          <td>
            <div style="display:flex;gap:6px;">
              <button type="button" class="btn btn-secondary btn-sm" data-restock-id="${p.id}" data-delta="5">+5</button>
              <button type="button" class="btn btn-secondary btn-sm" data-restock-id="${p.id}" data-delta="10">+10</button>
            </div>
          </td>
        </tr>`;
    })
    .join('');

  el.stockMovementsBody.innerHTML = movData.movements.length
    ? movData.movements
        .map(
          (m) => `
        <tr>
          <td>${formatTime(m.created_at)}</td>
          <td>${escapeHtml(m.product_name)}</td>
          <td style="font-weight:700;color:${m.delta >= 0 ? 'var(--success)' : 'var(--danger)'};">
            ${m.delta >= 0 ? '+' : ''}${formatQty(m.delta)} ${escapeHtml(m.unit_label)}
          </td>
          <td>${REASON_LABELS[m.reason] || m.reason}</td>
          <td style="color:var(--muted);">${escapeHtml(m.note)}</td>
        </tr>`
        )
        .join('')
    : '<tr><td colspan="5" style="color:var(--muted);">Sin movimientos registrados.</td></tr>';
}

/* ==================== HISTORIAL DE PEDIDOS ==================== */
async function loadHistory() {
  const params = new URLSearchParams();
  if (el.histDate.value) params.set('date', el.histDate.value);
  if (el.histStatus.value !== 'all') params.set('status', el.histStatus.value);
  if (el.histPayment.value !== 'all') params.set('paymentMethod', el.histPayment.value);
  if (el.histSearch.value.trim()) params.set('search', el.histSearch.value.trim());

  const { orders } = await api(`/api/orders?${params.toString()}`);
  state.orders = orders;

  const badgeMap = {
    pending: 'badge-low',
    preparing: 'badge-info',
    ready: 'badge-ok',
    delivered: 'badge-ok',
    cancelled: 'badge-out',
  };

  el.historyTableBody.innerHTML = orders.length
    ? orders
        .map((o) => {
          const itemsSummary = o.items
            .map((i) => `${i.quantity}x ${escapeHtml(i.product_name)} (${escapeHtml(i.variant_name)})`)
            .join('<br/>');
          return `
            <tr>
              <td><strong>#${o.order_number}</strong></td>
              <td>${formatTime(o.created_at)}</td>
              <td>${o.customer_name ? escapeHtml(o.customer_name) : '-'}<div style="font-size:0.78rem;color:var(--muted);">${o.order_type}</div></td>
              <td style="font-size:0.85rem;">${itemsSummary}</td>
              <td>${PAYMENT_LABELS[o.payment_method] || o.payment_method}</td>
              <td><strong>${formatMoney(o.total)}</strong></td>
              <td><span class="badge ${badgeMap[o.kitchen_status] || ''}">${STATUS_LABELS[o.kitchen_status] || o.kitchen_status}</span></td>
              <td>
                <div style="display:flex;gap:6px;flex-wrap:wrap;">
                  <button type="button" class="btn btn-secondary btn-sm" data-print-order="${o.id}">Comanda</button>
                  ${
                    o.kitchen_status !== 'cancelled'
                      ? `<button type="button" class="btn btn-danger btn-sm" data-cancel-order="${o.id}">Anular</button>`
                      : ''
                  }
                </div>
              </td>
            </tr>`;
        })
        .join('')
    : '<tr><td colspan="8" style="color:var(--muted);">No se encontraron pedidos con estos filtros.</td></tr>';
}

/* ==================== MENÚ Y CATÁLOGO ==================== */
async function loadMenuView() {
  const catalog = await api('/api/catalog?includeInactive=1');
  state.catalog = catalog;
  const comandaToggle = document.getElementById('toggleComandaEnabled');
  if (comandaToggle && catalog.settings) {
    comandaToggle.checked = Boolean(catalog.settings.comandaEnabled);
  }
  loadAccessLinksBox();

  el.menuTableBody.innerHTML = catalog.products
    .map((p) => {
      const varTxt = p.variants
        .map((v) => `${escapeHtml(v.name)}: <strong>${formatMoney(v.price)}</strong>`)
        .join('<br/>');
      const typeTxt = p.is_combo
        ? '<span class="badge badge-info">Combo</span>'
        : p.track_stock
          ? `Stock: ${formatQty(p.stock_qty)} ${escapeHtml(p.unit_label)}`
          : 'Sin control de stock';
      return `
        <tr>
          <td>
            <div style="display:flex;align-items:center;gap:10px;">
              <img src="${escapeHtml(p.image_url || '/assets/hamburguesa.svg')}" alt="" class="admin-thumb" />
              <div>
                <strong>${escapeHtml(p.name)}</strong>
                <div style="font-size:0.8rem;color:var(--muted);">${escapeHtml(p.description)}</div>
              </div>
            </div>
          </td>
          <td>${escapeHtml(p.category_name)}</td>
          <td style="font-size:0.86rem;">${varTxt}</td>
          <td>${typeTxt}</td>
          <td>${p.active ? '<span class="badge badge-ok">Activo</span>' : '<span class="badge badge-out">Pausado</span>'}</td>
          <td>
            <div style="display:flex;gap:6px;">
              <button type="button" class="btn btn-secondary btn-sm" data-edit-prod="${p.id}">Editar</button>
              <button type="button" class="btn btn-secondary btn-sm" data-toggle-prod="${p.id}" data-active="${p.active ? 1 : 0}">
                ${p.active ? 'Pausar' : 'Activar'}
              </button>
            </div>
          </td>
        </tr>`;
    })
    .join('');

  const groups = [
    { key: 'aderezo', title: 'Aderezos (autoselección)' },
    { key: 'condimento', title: 'Condimentos (autoselección)' },
    { key: 'general', title: 'Aclaraciones generales' },
  ];
  el.quickNotesAdminList.innerHTML = groups
    .map((g) => {
      const items = catalog.quickNotes.filter(
        (qn) => (qn.note_group || 'general') === g.key
      );
      return `
        <div>
          <div class="section-label" style="margin-bottom:6px;">${g.title}</div>
          <div class="quick-note-chips" style="margin:0;">
            ${
              items.length
                ? items
                    .map(
                      (qn) => `
                  <span class="chip-btn" style="display:inline-flex;align-items:center;gap:6px;">
                    ${escapeHtml(qn.label)}
                    <button type="button" data-del-note="${qn.id}" style="border:none;background:none;cursor:pointer;font-weight:700;color:var(--danger);">✕</button>
                  </span>`
                    )
                    .join('')
                : '<span style="color:var(--muted);font-size:0.85rem;">Sin ítems cargados</span>'
            }
          </div>
        </div>
      `;
    })
    .join('');
}

function addVariantRow(v = { name: '', price: '', stock_multiplier: 1 }) {
  const row = document.createElement('div');
  row.className = 'variant-edit-row';
  row.innerHTML = `
    <input class="input v-name" placeholder="Variante (ej. 1/2 Pollo)" value="${escapeHtml(v.name || '')}" required />
    <input class="input v-price" type="number" min="0" step="50" placeholder="Precio $" value="${v.price !== undefined ? v.price : ''}" required />
    <input class="input v-mult" type="number" min="0.05" step="0.05" placeholder="Desc. stock" value="${v.stock_multiplier ?? 1}" title="Cuanto stock descuenta" required />
    <input type="hidden" class="v-id" value="${v.id || ''}" />
    <button type="button" class="btn btn-secondary btn-sm remove-row">✕</button>
  `;
  row.querySelector('.remove-row').addEventListener('click', () => {
    if (el.variantsContainer.children.length > 1) row.remove();
  });
  el.variantsContainer.appendChild(row);
}

function addComboRow(ci = { component_product_id: '', quantity: 1 }) {
  const nonCombos = state.catalog.products.filter((p) => !p.is_combo);
  const options = nonCombos
    .map(
      (p) =>
        `<option value="${p.id}" ${Number(ci.component_product_id) === p.id ? 'selected' : ''}>${escapeHtml(p.name)}</option>`
    )
    .join('');
  const row = document.createElement('div');
  row.className = 'combo-edit-row';
  row.innerHTML = `
    <select class="select c-prod">${options}</select>
    <input class="input c-qty" type="number" min="0.1" step="0.1" value="${ci.quantity ?? 1}" />
    <button type="button" class="btn btn-secondary btn-sm remove-row">✕</button>
  `;
  row.querySelector('.remove-row').addEventListener('click', () => row.remove());
  el.comboItemsContainer.appendChild(row);
}

function openProductModal(product = null) {
  el.prodCategory.innerHTML = state.catalog.categories
    .map((c) => `<option value="${c.id}">${escapeHtml(c.name)}</option>`)
    .join('');

  el.variantsContainer.innerHTML = '';
  el.comboItemsContainer.innerHTML = '';

  if (product) {
    el.productModalTitle.textContent = `Editar: ${product.name}`;
    el.prodId.value = product.id;
    el.prodName.value = product.name;
    el.prodCategory.value = product.category_id;
    el.prodDesc.value = product.description || '';
    el.prodImageUrl.value = product.image_url || '';
    el.prodImgPreview.src = product.image_url || '/assets/hamburguesa.svg';
    el.prodImagePreset.value = (product.image_url || '').startsWith('/assets/')
      ? product.image_url
      : '';
    el.prodImageFile.value = '';
    el.prodUnit.value = product.unit_label || 'unidad';
    el.prodLowThreshold.value = product.low_stock_threshold ?? 3;
    el.prodInitialStockWrap.style.display = 'none';
    el.prodIsCombo.checked = Boolean(product.is_combo);
    el.prodTrackStock.checked = Boolean(product.track_stock);
    (product.variants || []).forEach((v) => addVariantRow(v));
    (product.combo_items || []).forEach((ci) => addComboRow(ci));
  } else {
    el.productModalTitle.textContent = 'Nuevo producto o combo';
    el.prodId.value = '';
    el.prodName.value = '';
    el.prodDesc.value = '';
    el.prodImageUrl.value = '/assets/hamburguesa.svg';
    el.prodImgPreview.src = '/assets/hamburguesa.svg';
    el.prodImagePreset.value = '/assets/hamburguesa.svg';
    el.prodImageFile.value = '';
    el.prodUnit.value = 'unidad';
    el.prodLowThreshold.value = 3;
    el.prodInitialStock.value = 0;
    el.prodInitialStockWrap.style.display = 'block';
    el.prodIsCombo.checked = false;
    el.prodTrackStock.checked = true;
    addVariantRow({ name: 'Única', price: '', stock_multiplier: 1 });
  }

  el.comboSection.style.display = el.prodIsCombo.checked ? 'block' : 'none';
  el.productModal.classList.remove('hidden');
}

/* ==================== EVENTOS ==================== */
document.getElementById('adminTabs').addEventListener('click', (ev) => {
  const btn = ev.target.closest('[data-tab]');
  if (btn) switchTab(btn.dataset.tab);
});

el.cashDateFilter.addEventListener('change', () => {
  state.cashDate = el.cashDateFilter.value;
  loadCashSummary();
});

document.getElementById('btnCashCurrentSession').addEventListener('click', () => {
  state.cashDate = '';
  el.cashDateFilter.value = '';
  loadCashSummary();
});

document.getElementById('btnExportCsv').addEventListener('click', () => {
  const query = state.cashDate ? `?date=${encodeURIComponent(state.cashDate)}` : '';
  window.location.href = `/api/reports/export.csv${query}`;
});

el.stockTableBody.addEventListener('click', async (ev) => {
  const btn = ev.target.closest('[data-restock-id]');
  if (!btn) return;
  try {
    await api('/api/stock/adjust', {
      method: 'POST',
      body: {
        productId: Number(btn.dataset.restockId),
        mode: 'delta',
        quantity: Number(btn.dataset.delta),
        reason: 'restock',
        note: 'Reposición rápida',
      },
    });
    showToast(`Sumado +${btn.dataset.delta} al stock`);
    loadStockView();
  } catch (err) {
    showToast(err.message, true);
  }
});

document.getElementById('btnSaveBulkStock').addEventListener('click', async () => {
  const items = Array.from(document.querySelectorAll('.stock-set-input')).map((inp) => ({
    productId: Number(inp.dataset.prodId),
    stockQty: Number(inp.value || 0),
  }));
  try {
    await api('/api/stock/bulk', { method: 'POST', body: { items } });
    showToast('Stock del turno actualizado');
    loadStockView();
  } catch (err) {
    showToast(err.message, true);
  }
});

[el.histDate, el.histStatus, el.histPayment].forEach((ctrl) =>
  ctrl.addEventListener('change', loadHistory)
);
el.histSearch.addEventListener('input', loadHistory);

el.historyTableBody.addEventListener('click', async (ev) => {
  const printBtn = ev.target.closest('[data-print-order]');
  if (printBtn) {
    const order = state.orders.find((o) => o.id === Number(printBtn.dataset.printOrder));
    if (order) {
      el.ticketPreview.textContent = buildTicketText(order);
      el.ticketModal.classList.remove('hidden');
    }
    return;
  }
  const cancelBtn = ev.target.closest('[data-cancel-order]');
  if (cancelBtn) {
    const reason = window.prompt('Motivo de anulación (devolverá los productos al stock):', 'Error de carga');
    if (reason === null) return;
    try {
      await api(`/api/orders/${cancelBtn.dataset.cancelOrder}/cancel`, {
        method: 'POST',
        body: { reason },
      });
      showToast('Pedido anulado y stock restaurado');
      loadHistory();
    } catch (err) {
      showToast(err.message, true);
    }
  }
});

document.getElementById('btnNewCategory').addEventListener('click', async () => {
  const name = window.prompt('Nombre de la nueva categoría:');
  if (!name || !name.trim()) return;
  try {
    await api('/api/categories', { method: 'POST', body: { name: name.trim() } });
    showToast('Categoría creada');
    loadMenuView();
  } catch (err) {
    showToast(err.message, true);
  }
});

document.getElementById('btnNewProduct').addEventListener('click', () => openProductModal(null));
document.getElementById('closeProductModal').addEventListener('click', () => {
  el.productModal.classList.add('hidden');
});
document.getElementById('btnAddVariantRow').addEventListener('click', () => addVariantRow());
document.getElementById('btnAddComboRow').addEventListener('click', () => addComboRow());
el.prodIsCombo.addEventListener('change', () => {
  el.comboSection.style.display = el.prodIsCombo.checked ? 'block' : 'none';
  if (el.prodIsCombo.checked && el.comboItemsContainer.children.length === 0) {
    addComboRow();
  }
});

el.productForm.addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const variants = Array.from(el.variantsContainer.querySelectorAll('.variant-edit-row')).map(
    (row) => ({
      id: row.querySelector('.v-id').value ? Number(row.querySelector('.v-id').value) : undefined,
      name: row.querySelector('.v-name').value.trim(),
      price: Number(row.querySelector('.v-price').value),
      stockMultiplier: Number(row.querySelector('.v-mult').value),
    })
  );
  const comboItems = el.prodIsCombo.checked
    ? Array.from(el.comboItemsContainer.querySelectorAll('.combo-edit-row')).map((row) => ({
        componentProductId: Number(row.querySelector('.c-prod').value),
        quantity: Number(row.querySelector('.c-qty').value),
      }))
    : [];

  const payload = {
    name: el.prodName.value.trim(),
    categoryId: Number(el.prodCategory.value),
    description: el.prodDesc.value.trim(),
    imageUrl: el.prodImageUrl.value.trim(),
    unitLabel: el.prodUnit.value.trim(),
    lowStockThreshold: Number(el.prodLowThreshold.value || 0),
    stockQty: Number(el.prodInitialStock.value || 0),
    isCombo: el.prodIsCombo.checked,
    trackStock: el.prodTrackStock.checked,
    variants,
    comboItems,
  };

  const id = el.prodId.value;
  try {
    if (id) {
      await api(`/api/products/${id}`, { method: 'PUT', body: payload });
      showToast('Producto actualizado');
    } else {
      await api('/api/products', { method: 'POST', body: payload });
      showToast('Producto creado');
    }
    el.productModal.classList.add('hidden');
    loadMenuView();
  } catch (err) {
    showToast(err.message, true);
  }
});

el.menuTableBody.addEventListener('click', async (ev) => {
  const editBtn = ev.target.closest('[data-edit-prod]');
  if (editBtn) {
    const prod = state.catalog.products.find((p) => p.id === Number(editBtn.dataset.editProd));
    if (prod) openProductModal(prod);
    return;
  }
  const toggleBtn = ev.target.closest('[data-toggle-prod]');
  if (toggleBtn) {
    const active = toggleBtn.dataset.active === '1';
    try {
      await api(`/api/products/${toggleBtn.dataset.toggleProd}`, {
        method: 'PUT',
        body: { active: !active },
      });
      showToast(active ? 'Producto pausado' : 'Producto activado');
      loadMenuView();
    } catch (err) {
      showToast(err.message, true);
    }
  }
});

document.getElementById('btnAddQuickNote').addEventListener('click', async () => {
  const label = el.newQuickNoteInput.value.trim();
  const noteGroup = document.getElementById('newQuickNoteGroup')?.value || 'general';
  if (!label) return;
  try {
    await api('/api/quick-notes', { method: 'POST', body: { label, noteGroup } });
    el.newQuickNoteInput.value = '';
    showToast('Opción agregada');
    loadMenuView();
  } catch (err) {
    showToast(err.message, true);
  }
});

el.quickNotesAdminList.addEventListener('click', async (ev) => {
  const btn = ev.target.closest('[data-del-note]');
  if (!btn) return;
  try {
    await api(`/api/quick-notes/${btn.dataset.delNote}`, { method: 'DELETE' });
    loadMenuView();
  } catch (err) {
    showToast(err.message, true);
  }
});

document.getElementById('closeTicketModal').addEventListener('click', () => {
  el.ticketModal.classList.add('hidden');
});
document.getElementById('btnPrintTicket').addEventListener('click', () => window.print());

setupWifiModal();

el.prodImagePreset.addEventListener('change', () => {
  if (el.prodImagePreset.value) {
    el.prodImageUrl.value = el.prodImagePreset.value;
    el.prodImgPreview.src = el.prodImagePreset.value;
  }
});

el.prodImageFile.addEventListener('change', () => {
  const file = el.prodImageFile.files?.[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = async () => {
    try {
      const res = await api('/api/upload-image', {
        method: 'POST',
        body: { dataUrl: reader.result, filename: file.name },
      });
      el.prodImageUrl.value = res.imageUrl;
      el.prodImgPreview.src = res.imageUrl;
      el.prodImagePreset.value = '';
      showToast('Imagen subida correctamente');
    } catch (err) {
      showToast(err.message, true);
    }
  };
  reader.readAsDataURL(file);
});

document.getElementById('toggleComandaEnabled')?.addEventListener('change', async (ev) => {
  const comandaEnabled = ev.target.checked;
  try {
    await api('/api/settings', {
      method: 'PUT',
      body: { comandaEnabled },
    });
    showToast(comandaEnabled ? 'Comanda activada en Caja' : 'Comanda desactivada en Caja');
  } catch (err) {
    ev.target.checked = !comandaEnabled;
    showToast(err.message, true);
  }
});

async function loadAccessLinksBox() {
  const box = document.getElementById('adminAccessLinksBox');
  if (!box) return;
  try {
    const info = await api('/api/admin/access-links');
    const renderLinkRow = (label, url) => `
      <div style="padding:8px 10px;border:1px solid var(--border);border-radius:8px;background:var(--surface-alt);">
        <div style="font-size:0.78rem;color:var(--muted);font-weight:700;">${escapeHtml(label)}</div>
        <div style="display:flex;gap:6px;align-items:center;margin-top:4px;">
          <input class="input" type="text" readonly value="${escapeHtml(url)}" style="font-size:0.84rem;padding:5px 8px;" />
          <button type="button" class="btn btn-secondary btn-sm copy-link-btn" data-copy-url="${escapeHtml(url)}">Copiar</button>
        </div>
      </div>`;

    box.innerHTML = `
      ${(info.cajaLinks || []).map((u) => renderLinkRow('Link exclusivo CAJA', u)).join('')}
      ${(info.cocinaLinks || []).map((u) => renderLinkRow('Link exclusivo COCINA', u)).join('')}
      <div style="font-size:0.8rem;color:var(--muted);">
        PINs actuales — Caja: <strong>${escapeHtml(info.pins?.cajaPin || '1111')}</strong> · Cocina: <strong>${escapeHtml(info.pins?.cocinaPin || '2222')}</strong>
      </div>
      <div>
        <button id="btnRotateLinks" type="button" class="btn btn-secondary btn-sm">Regenerar links (desconecta sesiones anteriores)</button>
      </div>
    `;
  } catch (err) {
    box.innerHTML = `<div style="color:var(--danger);">${escapeHtml(err.message)}</div>`;
  }
}

document.getElementById('adminAccessLinksBox')?.addEventListener('click', async (ev) => {
  const copyBtn = ev.target.closest('.copy-link-btn');
  if (copyBtn) {
    try {
      await navigator.clipboard.writeText(copyBtn.dataset.copyUrl);
      showToast('Link copiado al portapapeles');
    } catch {
      showToast('Copiá el link manualmente desde el recuadro', true);
    }
    return;
  }
  if (ev.target.closest('#btnRotateLinks')) {
    try {
      await api('/api/admin/rotate-links', { method: 'POST' });
      showToast('Links regenerados. Se cerraron sesiones previas de Caja y Cocina.');
      loadAccessLinksBox();
    } catch (err) {
      showToast(err.message, true);
    }
  }
});

document.getElementById('changePinForm').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const role = document.getElementById('pinRoleSelect').value;
  const newPin = document.getElementById('newPinInput').value.trim();
  try {
    await api('/api/admin/change-role-pin', {
      method: 'POST',
      body: { role, newPin },
    });
    document.getElementById('newPinInput').value = '';
    showToast(`PIN de ${role} actualizado`);
    loadAccessLinksBox();
  } catch (err) {
    showToast(err.message, true);
  }
});

function unlockAdmin() {
  sessionStorage.setItem('roticeria_admin_ok', '1');
  el.pinGate.classList.add('hidden');
  el.adminMain.classList.remove('hidden');
  el.btnAdminLock.classList.add('hidden');
  loadCashSummary().catch((err) => showToast(err.message, true));
}

async function lockAdmin() {
  sessionStorage.removeItem('roticeria_admin_ok');
  await api('/api/auth/logout', { method: 'POST' }).catch(() => {});
  window.location.href = '/login.html';
}

el.pinKeypad.addEventListener('click', (ev) => {
  const key = ev.target.closest('.pin-key');
  if (!key) return;
  if (key.dataset.digit !== undefined && el.pinInput.value.length < 8) {
    el.pinInput.value += key.dataset.digit;
  } else if (key.dataset.action === 'clear') {
    el.pinInput.value = '';
  } else if (key.dataset.action === 'back') {
    el.pinInput.value = el.pinInput.value.slice(0, -1);
  }
});

el.pinForm.addEventListener('submit', async (ev) => {
  ev.preventDefault();
  try {
    await api('/api/admin/verify-pin', {
      method: 'POST',
      body: { pin: el.pinInput.value.trim() },
    });
    unlockAdmin();
  } catch (err) {
    showToast(err.message, true);
    el.pinInput.value = '';
    el.pinInput.focus();
  }
});

el.btnAdminLock.addEventListener('click', lockAdmin);

connectSse({
  'order:created': () => {
    if (sessionStorage.getItem('roticeria_admin_ok') !== '1') return;
    if (state.activeTab === 'cash') loadCashSummary();
    if (state.activeTab === 'history') loadHistory();
    if (state.activeTab === 'stock') loadStockView();
  },
  'order:cancelled': () => {
    if (sessionStorage.getItem('roticeria_admin_ok') !== '1') return;
    if (state.activeTab === 'cash') loadCashSummary();
    if (state.activeTab === 'history') loadHistory();
    if (state.activeTab === 'stock') loadStockView();
  },
  'cash:updated': () => {
    if (sessionStorage.getItem('roticeria_admin_ok') !== '1') return;
    if (state.activeTab === 'cash') loadCashSummary();
  },
  'stock:updated': () => {
    if (sessionStorage.getItem('roticeria_admin_ok') !== '1') return;
    if (state.activeTab === 'stock') loadStockView();
  },
});

applyRoleNavigation().then((role) => {
  if (role === 'admin') {
    unlockAdmin();
  }
});
