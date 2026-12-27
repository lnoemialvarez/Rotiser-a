/**
 * Utilidades compartidas entre Caja, Cocina y Administración.
 */

export function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function formatMoney(amount) {
  const num = Number(amount || 0);
  return '$' + num.toLocaleString('es-AR', {
    minimumFractionDigits: num % 1 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  });
}

export function formatTime(isoString) {
  if (!isoString) return '-';
  return new Date(isoString).toLocaleTimeString('es-AR', {
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function formatQty(num) {
  const n = Number(num || 0);
  return Number.isInteger(n) ? String(n) : String(Math.round(n * 100) / 100);
}

export const STATUS_LABELS = {
  pending: 'Pendiente',
  preparing: 'En preparación',
  ready: 'Listo',
  delivered: 'Entregado',
  cancelled: 'Anulado',
};

export const PAYMENT_LABELS = {
  efectivo: 'Efectivo',
  transferencia: 'Transferencia',
  tarjeta: 'Tarjeta',
  mixto: 'Mixto',
};

export async function api(path, options = {}) {
  const res = await fetch(path, {
    method: options.method || 'GET',
    headers: options.body ? { 'Content-Type': 'application/json' } : undefined,
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  const text = await res.text();
  let data = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { error: text };
  }
  if (!res.ok) {
    throw new Error(data.error || `Error HTTP ${res.status}`);
  }
  return data;
}

let toastTimer = null;
export function showToast(message, isError = false) {
  const el = document.getElementById('toast');
  if (!el) return;
  el.textContent = message;
  el.classList.toggle('error', Boolean(isError));
  el.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), 3200);
}

export function connectSse(handlers = {}) {
  const pill = document.getElementById('sseStatus');
  let es = null;
  let reconnectTimer = null;

  function setOnline(online) {
    if (!pill) return;
    pill.classList.toggle('offline', !online);
    const label = pill.querySelector('.sse-text');
    if (label) label.textContent = online ? 'En vivo' : 'Reconectando...';
  }

  function start() {
    es = new EventSource('/api/events');
    es.addEventListener('hello', () => {
      setOnline(true);
      handlers.onReconnect?.();
    });
    for (const [eventName, fn] of Object.entries(handlers)) {
      if (eventName === 'onReconnect') continue;
      es.addEventListener(eventName, (ev) => {
        try {
          fn(JSON.parse(ev.data || '{}'));
        } catch {
          fn({});
        }
      });
    }
    es.onerror = () => {
      setOnline(false);
      es.close();
      clearTimeout(reconnectTimer);
      reconnectTimer = setTimeout(start, 2500);
    };
  }

  start();
  return () => {
    clearTimeout(reconnectTimer);
    es?.close();
  };
}

export function setupWifiModal() {
  const btn = document.getElementById('btnWifiModal');
  const backdrop = document.getElementById('wifiModal');
  const closeBtn = document.getElementById('closeWifiModal');
  const body = document.getElementById('wifiUrlsBody');
  if (!btn || !backdrop || !body) return;

  btn.addEventListener('click', async () => {
    backdrop.classList.remove('hidden');
    body.innerHTML = '<p>Buscando direcciones de red...</p>';
    try {
      const info = await api('/api/info');
      const lanLinks = info.kitchenUrls.length
        ? info.kitchenUrls
            .map(
              (u) => `
              <div style="padding:8px 10px;border:1px solid var(--border);border-radius:8px;margin-bottom:8px;background:var(--surface-alt);">
                <div style="font-size:0.8rem;color:var(--muted);">Pantalla de Cocina (tablet / celular en el mismo WiFi):</div>
                <strong style="font-size:1rem;word-break:break-all;">${escapeHtml(u)}</strong>
              </div>`
            )
            .join('')
        : `<p>No se detectó IP de red WiFi. En esta PC podés abrir <strong>${escapeHtml(info.localUrl)}/cocina.html</strong>.</p>`;

      const cajaLinks = info.lanUrls.length
        ? info.lanUrls
            .map((u) => `<div><code>${escapeHtml(u)}</code></div>`)
            .join('')
        : `<div><code>${escapeHtml(info.localUrl)}</code></div>`;

      body.innerHTML = `
        ${lanLinks}
        <div style="margin-top:10px;font-size:0.88rem;color:var(--muted);">
          <strong>Acceso Caja desde otro dispositivo:</strong>
          ${cajaLinks}
        </div>
        <p style="font-size:0.84rem;color:var(--muted);margin-top:10px;">
          Si otro dispositivo no conecta, verificá que Windows Firewall permita el puerto ${escapeHtml(info.port)} en red privada.
        </p>
      `;
    } catch (err) {
      body.innerHTML = `<p style="color:var(--danger);">${escapeHtml(err.message)}</p>`;
    }
  });

  closeBtn?.addEventListener('click', () => backdrop.classList.add('hidden'));
  backdrop.addEventListener('click', (ev) => {
    if (ev.target === backdrop) backdrop.classList.add('hidden');
  });
}

export function buildTicketText(order) {
  const lines = [
    '==============================',
    '     ROTICERÍA - COMANDA      ',
    '  (Documento no fiscal)       ',
    '==============================',
    `Pedido: #${order.order_number}   ${formatTime(order.created_at)}`,
    `Tipo:   ${order.order_type === 'retiro' ? 'Para retirar' : 'Mostrador'}`,
  ];
  if (order.customer_name) {
    lines.push(`Cliente: ${order.customer_name}`);
  }
  lines.push('------------------------------');
  for (const it of order.items || []) {
    const varTxt =
      it.variant_name === 'Única' || it.variant_name === 'Combo completo'
        ? ''
        : ` (${it.variant_name})`;
    lines.push(`${it.quantity}x ${it.product_name}${varTxt}`);
    lines.push(`   ${formatMoney(it.unit_price)} c/u -> ${formatMoney(it.subtotal)}`);
    if (it.notes) {
      lines.push(`   * ${it.notes}`);
    }
  }
  if (order.notes) {
    lines.push('------------------------------');
    lines.push(`Nota: ${order.notes}`);
  }
  lines.push('------------------------------');
  lines.push(`TOTAL: ${formatMoney(order.total)}`);
  lines.push(`Pago:  ${PAYMENT_LABELS[order.payment_method] || order.payment_method}`);
  if (order.payment_method === 'efectivo' && order.cash_received > 0) {
    lines.push(`Recibido: ${formatMoney(order.cash_received)}`);
    lines.push(`Vuelto:   ${formatMoney(order.change_given)}`);
  }
  lines.push('==============================');
  return lines.join('\n');
}
