import {
  api,
  escapeHtml,
  formatQty,
  formatTime,
  STATUS_LABELS,
  showToast,
  connectSse,
  applyRoleNavigation,
} from '/common.js';

const state = {
  orders: [],
  prepSummary: [],
  counts: { pending: 0, preparing: 0, ready: 0 },
  filter: 'all',
  soundEnabled: true,
};

const el = {
  kdsFilters: document.getElementById('kdsFilters'),
  prepSummaryList: document.getElementById('prepSummaryList'),
  kdsGrid: document.getElementById('kdsGrid'),
  lastUpdated: document.getElementById('lastUpdated'),
  btnSoundToggle: document.getElementById('btnSoundToggle'),
  btnFullscreen: document.getElementById('btnFullscreen'),
};

function playNewOrderChime() {
  if (!state.soundEnabled) return;
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const notes = [660, 880];
    notes.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      const start = ctx.currentTime + idx * 0.14;
      gain.gain.setValueAtTime(0.001, start);
      gain.gain.exponentialRampToValueAtTime(0.18, start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, start + 0.22);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(start);
      osc.stop(start + 0.24);
    });
  } catch {
    // Algunos navegadores bloquean audio antes de la primera interacción
  }
}

function getElapsedMinutes(iso) {
  return Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 60000));
}

function renderFilters() {
  const totalActive =
    state.counts.pending + state.counts.preparing + state.counts.ready;
  const items = [
    { key: 'all', label: `Todos activos (${totalActive})` },
    { key: 'pending', label: `Pendientes (${state.counts.pending})` },
    { key: 'preparing', label: `En preparación (${state.counts.preparing})` },
    { key: 'ready', label: `Listos (${state.counts.ready})` },
  ];

  el.kdsFilters.innerHTML = items
    .map(
      (it) =>
        `<button type="button" class="kds-counter-pill ${state.filter === it.key ? 'active' : ''}" data-filter="${it.key}">${it.label}</button>`
    )
    .join('');
}

function renderPrepSummary() {
  if (state.prepSummary.length === 0) {
    el.prepSummaryList.innerHTML =
      '<div style="color:var(--muted);font-size:0.9rem;padding:10px 0;">Sin productos pendientes de preparación.</div>';
    return;
  }

  el.prepSummaryList.innerHTML = state.prepSummary
    .map(
      (row) => `
      <div class="prep-row">
        <span style="font-weight:600;">${escapeHtml(row.label)}</span>
        <span class="prep-qty">${formatQty(row.quantity)}</span>
      </div>
    `
    )
    .join('');
}

const KITCHEN_STATUS_ORDER = { pending: 0, preparing: 1, ready: 2 };

function renderOrders() {
  const visible = state.orders
    .filter((o) => state.filter === 'all' || o.kitchen_status === state.filter)
    .slice()
    .sort(
      (a, b) =>
        (KITCHEN_STATUS_ORDER[a.kitchen_status] ?? 9) -
          (KITCHEN_STATUS_ORDER[b.kitchen_status] ?? 9) || a.id - b.id
    );

  if (visible.length === 0) {
    el.kdsGrid.innerHTML =
      '<div class="card" style="padding:36px;text-align:center;color:var(--muted);grid-column:1/-1;font-size:1.05rem;">No hay pedidos en esta vista. Cuando Caja envíe uno, aparecerá acá al instante.</div>';
    return;
  }

  el.kdsGrid.innerHTML = visible
    .map((order) => {
      const mins = getElapsedMinutes(order.created_at);
      const isLate = mins >= 15 && order.kitchen_status !== 'ready';

      const itemsHtml = order.items
        .map((it) => {
          const varTxt =
            it.variant_name === 'Única' || it.variant_name === 'Combo completo'
              ? ''
              : ` (${it.variant_name})`;
          const comboHtml =
            it.is_combo && it.combo_components?.length
              ? `<div class="kds-combo-sub">Incluye: ${it.combo_components
                  .map((c) => `${formatQty(c.quantity * it.quantity)} ${escapeHtml(c.component_name)}`)
                  .join(', ')}</div>`
              : '';
          return `
            <div class="kds-item" style="${it.item_kitchen_done ? 'opacity:0.65;' : ''}">
              <div class="kds-item-main">${it.quantity}x ${escapeHtml(it.product_name)}${escapeHtml(varTxt)}${it.item_kitchen_done ? ' <span style="font-size:0.75rem;color:var(--success);font-weight:700;">✓ Ya salió</span>' : ''}</div>
              ${comboHtml}
              ${it.notes ? `<div class="kds-item-note">⚠ ${escapeHtml(it.notes)}</div>` : ''}
            </div>
          `;
        })
        .join('');

      let actionsHtml = '';
      if (order.kitchen_status === 'pending') {
        actionsHtml = `
          <button type="button" class="btn btn-primary" style="flex:1;" data-order-id="${order.id}" data-next="preparing">
            Empezar a preparar
          </button>
        `;
      } else if (order.kitchen_status === 'preparing') {
        actionsHtml = `
          <button type="button" class="btn btn-secondary btn-sm" data-order-id="${order.id}" data-next="pending" title="Volver">←</button>
          <button type="button" class="btn btn-success" style="flex:1;" data-order-id="${order.id}" data-next="ready">
            Marcar LISTO
          </button>
        `;
      } else if (order.kitchen_status === 'ready') {
        actionsHtml = `
          <button type="button" class="btn btn-secondary btn-sm" data-order-id="${order.id}" data-next="preparing" title="Volver a preparación">←</button>
          <span style="flex:1;text-align:center;font-weight:700;color:var(--success);font-size:0.9rem;align-self:center;">
            ✓ Listo — Entrega Caja
          </span>
        `;
      }

      return `
        <article class="card kds-card status-${order.kitchen_status}">
          <div class="kds-card-head">
            <div>
              <div class="kds-order-num">
                #${order.order_number}
                ${order.table_number ? ` · Mesa ${escapeHtml(order.table_number)}` : ''}
                ${order.customer_name ? ` · ${escapeHtml(order.customer_name)}` : ''}
              </div>
              <div style="font-size:0.82rem;opacity:0.95;">
                ${STATUS_LABELS[order.kitchen_status]} · ${order.order_type === 'retiro' ? 'Para retirar' : 'Mostrador'} · ${formatTime(order.created_at)}
              </div>
            </div>
            <span class="kds-timer ${isLate ? 'late' : ''}">${mins} min</span>
          </div>

          <div class="kds-card-body">
            ${itemsHtml}
            ${order.notes ? `<div class="kds-order-note">Nota pedido: ${escapeHtml(order.notes)}</div>` : ''}
          </div>

          <div class="kds-card-actions">
            ${actionsHtml}
          </div>
        </article>
      `;
    })
    .join('');
}

async function refreshKitchen() {
  const data = await api('/api/kitchen/summary');
  state.orders = data.orders;
  state.prepSummary = data.prepSummary;
  state.counts = data.counts;
  el.lastUpdated.textContent = new Date().toLocaleTimeString('es-AR', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
  renderFilters();
  renderPrepSummary();
  renderOrders();
}

el.kdsFilters.addEventListener('click', (ev) => {
  const btn = ev.target.closest('[data-filter]');
  if (!btn) return;
  state.filter = btn.dataset.filter;
  renderFilters();
  renderOrders();
});

el.kdsGrid.addEventListener('click', async (ev) => {
  const btn = ev.target.closest('[data-next]');
  if (!btn) return;
  const orderId = btn.dataset.orderId;
  const nextStatus = btn.dataset.next;
  btn.disabled = true;
  try {
    await api(`/api/orders/${orderId}/status`, {
      method: 'PATCH',
      body: { status: nextStatus },
    });
    await refreshKitchen();
  } catch (err) {
    showToast(err.message, true);
    btn.disabled = false;
  }
});

el.btnSoundToggle.addEventListener('click', () => {
  state.soundEnabled = !state.soundEnabled;
  el.btnSoundToggle.textContent = state.soundEnabled
    ? 'Sonido: ACTIVADO'
    : 'Sonido: SILENCIADO';
  if (state.soundEnabled) playNewOrderChime();
});

el.btnFullscreen.addEventListener('click', () => {
  if (!document.fullscreenElement) {
    document.documentElement.requestFullscreen?.().catch(() => {});
  } else {
    document.exitFullscreen?.().catch(() => {});
  }
});

connectSse({
  onReconnect: () => refreshKitchen().catch(() => {}),
  'order:created': (data) => {
    const items = data?.order?.items || [];
    const nonKitchen = new Set(['gaseosas', 'cervezas', 'bebidas', 'helados']);
    const hasFood = items.some(
      (i) => !nonKitchen.has((i.category_name || '').trim().toLowerCase())
    );
    if (hasFood) {
      playNewOrderChime();
      showToast(`Nuevo pedido #${data.order.order_number}`);
    }
    refreshKitchen().catch(() => {});
  },
  'order:updated': (data) => {
    if (data?.addedNeedsKitchen && data?.order) {
      playNewOrderChime();
      const mesa = data.order.table_number ? ` (Mesa ${data.order.table_number})` : '';
      showToast(`Nuevos ítems en pedido #${data.order.order_number}${mesa}`);
    }
    refreshKitchen().catch(() => {});
  },
  'order:cancelled': () => refreshKitchen().catch(() => {}),
});

applyRoleNavigation();

// Actualiza los contadores de minutos cada 30 segundos
setInterval(() => renderOrders(), 30000);

refreshKitchen().catch((err) => showToast(err.message, true));
