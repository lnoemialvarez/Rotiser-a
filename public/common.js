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
  pendiente: 'Sin cobrar (Mesa)',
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
    if (res.status === 401 && !window.location.pathname.endsWith('/login.html')) {
      window.location.href = '/login.html';
    }
    throw new Error(data.error || `Error HTTP ${res.status}`);
  }
  return data;
}

export async function applyRoleNavigation() {
  try {
    const me = await api('/api/auth/me');
    if (!me.authenticated) {
      if (!window.location.pathname.endsWith('/login.html')) {
        window.location.href = '/login.html';
      }
      return null;
    }

    const role = me.role;
    const linkCaja = document.querySelector('.nav-link[href="/"]');
    const linkCocina = document.querySelector('.nav-link[href="/cocina.html"]');
    const linkAdmin = document.querySelector('.nav-link[href="/admin.html"]');
    const btnWifi = document.getElementById('btnWifiModal');

    if (role === 'caja') {
      if (linkCocina) linkCocina.style.display = 'none';
      if (linkAdmin) linkAdmin.style.display = 'none';
      if (btnWifi) btnWifi.style.display = 'none';
    } else if (role === 'cocina') {
      if (linkCaja) linkCaja.style.display = 'none';
      if (linkAdmin) linkAdmin.style.display = 'none';
      if (btnWifi) btnWifi.style.display = 'none';
    }

    const topbarRight = document.querySelector('.topbar-right');
    if (topbarRight && !document.getElementById('btnRoleLogout')) {
      const logoutBtn = document.createElement('button');
      logoutBtn.id = 'btnRoleLogout';
      logoutBtn.type = 'button';
      logoutBtn.className = 'btn btn-ghost btn-sm';
      logoutBtn.textContent = 'Salir';
      logoutBtn.addEventListener('click', async () => {
        await api('/api/auth/logout', { method: 'POST' }).catch(() => {});
        window.location.href = '/login.html';
      });
      topbarRight.appendChild(logoutBtn);
    }

    return role;
  } catch {
    return null;
  }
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
      const info = await api('/api/admin/access-links');
      const cocinaHtml = (info.cocinaLinks || [])
        .map(
          (u) => `
          <div style="padding:8px 10px;border:1px solid var(--border);border-radius:8px;margin-bottom:8px;background:var(--surface-alt);">
            <div style="font-size:0.8rem;color:var(--muted);">Link exclusivo COCINA (no puede ver Caja ni Admin):</div>
            <strong style="font-size:0.95rem;word-break:break-all;">${escapeHtml(u)}</strong>
          </div>`
        )
        .join('');

      const cajaHtml = (info.cajaLinks || [])
        .map(
          (u) => `
          <div style="padding:8px 10px;border:1px solid var(--border);border-radius:8px;margin-bottom:8px;background:var(--surface-alt);">
            <div style="font-size:0.8rem;color:var(--muted);">Link exclusivo CAJA (no puede ver Cocina ni Admin):</div>
            <strong style="font-size:0.95rem;word-break:break-all;">${escapeHtml(u)}</strong>
          </div>`
        )
        .join('');

      body.innerHTML = `
        ${cocinaHtml}
        ${cajaHtml}
        <p style="font-size:0.84rem;color:var(--muted);margin-top:10px;">
          Abrí cada link en el dispositivo correspondiente. Si no conecta, verificá que Windows Firewall permita el puerto ${escapeHtml(info.port)} en red privada.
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
  if (order.table_number) {
    lines.push(`Mesa:   ${order.table_number}`);
  }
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
