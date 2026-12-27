import { api, showToast } from '/common.js';

const params = new URLSearchParams(window.location.search);
let selectedRole = ['caja', 'cocina', 'admin'].includes(params.get('role'))
  ? params.get('role')
  : 'caja';

const roleTabs = document.getElementById('roleTabs');
const pinInput = document.getElementById('loginPinInput');
const errBox = document.getElementById('loginErrorMsg');

if (params.get('error') === 'link') {
  errBox.textContent = 'El enlace de acceso expiró o fue regenerado por Admin.';
}

function renderRoleTabs() {
  roleTabs.querySelectorAll('.role-tab').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.role === selectedRole);
  });
}

renderRoleTabs();

roleTabs.addEventListener('click', (ev) => {
  const btn = ev.target.closest('.role-tab');
  if (!btn) return;
  selectedRole = btn.dataset.role;
  renderRoleTabs();
  errBox.textContent = '';
  pinInput.focus();
});

document.getElementById('loginKeypad').addEventListener('click', (ev) => {
  const key = ev.target.closest('.pin-key');
  if (!key) return;
  if (key.dataset.digit !== undefined && pinInput.value.length < 8) {
    pinInput.value += key.dataset.digit;
  } else if (key.dataset.action === 'clear') {
    pinInput.value = '';
  } else if (key.dataset.action === 'back') {
    pinInput.value = pinInput.value.slice(0, -1);
  }
});

document.getElementById('loginForm').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  errBox.textContent = '';
  try {
    const res = await api('/api/auth/login', {
      method: 'POST',
      body: { role: selectedRole, pin: pinInput.value.trim() },
    });
    window.location.href = res.redirectTo || '/';
  } catch (err) {
    errBox.textContent = err.message;
    showToast(err.message, true);
    pinInput.value = '';
    pinInput.focus();
  }
});
