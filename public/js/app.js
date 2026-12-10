// App shell: sign-in screens, sidebar, top bar with the shared date range, router, idle logout, paste/drop screenshots.
import { api, setCsrf } from './api.js';
import { h, icon, clear, state, refreshBoot, toast, errorToast, modal, field, input, store, today, addMonthsKey, monthEnd, addDays } from './ui.js';
import { openTxForm, openScreenshotFlow } from './txform.js';
import { mountChat, toggleChat } from './chat.js';

const PAGES = {
  dashboard: { title: 'Dashboard', icon: 'layout-dashboard', load: () => import('./pages/dashboard.js') },
  transactions: { title: 'Transactions', icon: 'arrow-left-right', load: () => import('./pages/transactions.js') },
  accounts: { title: 'Accounts', icon: 'landmark', load: () => import('./pages/accounts.js') },
  income: { title: 'Income', icon: 'wallet', load: () => import('./pages/income.js') },
  loans: { title: 'Loans', icon: 'handshake', load: () => import('./pages/loans.js') },
  budgets: { title: 'Budgets', icon: 'piggy-bank', load: () => import('./pages/budgets.js') },
  bills: { title: 'Bills plan', icon: 'receipt', load: () => import('./pages/bills.js') },
  recurring: { title: 'Bills & recurring', icon: 'calendar-clock', load: () => import('./pages/recurring.js') },
  goals: { title: 'Goals', icon: 'target', load: () => import('./pages/goals.js') },
  reports: { title: 'Reports', icon: 'chart-column', load: () => import('./pages/reports.js') },
  import: { title: 'Import', icon: 'file-up', load: () => import('./pages/import.js') },
  documents: { title: 'Documents', icon: 'folder', load: () => import('./pages/documents.js') },
  settings: { title: 'Settings', icon: 'settings', load: () => import('./pages/settings.js') },
};
const NAV = [['Overview', ['dashboard', 'transactions', 'accounts', 'income']], ['Plan', ['bills', 'loans', 'budgets', 'recurring', 'goals']], ['Records', ['reports', 'documents', 'import', 'settings']]];

const root = document.getElementById('app');
let cleanup = null;
let routeToken = 0;

// ---------- range (shared date filter) ----------
export const RANGES = {
  this_month: 'This month', last_month: 'Last month', last_3: 'Last 3 months', this_year: 'This year', last_12: 'Last 12 months', custom: 'Custom',
};
export function resolveRange(r) {
  const t = today(); const k = t.slice(0, 7);
  switch (r.key) {
    case 'last_month': { const p = addMonthsKey(k, -1); return { ...r, from: p + '-01', to: monthEnd(p) }; }
    case 'last_3': { const p = addMonthsKey(k, -2); return { ...r, from: p + '-01', to: monthEnd(k) }; }
    case 'this_year': return { ...r, from: t.slice(0, 4) + '-01-01', to: t.slice(0, 4) + '-12-31' };
    case 'last_12': { const p = addMonthsKey(k, -11); return { ...r, from: p + '-01', to: monthEnd(k) }; }
    case 'custom': return { ...r, from: r.from || k + '-01', to: r.to || monthEnd(k) };
    default: return { key: 'this_month', from: k + '-01', to: monthEnd(k) };
  }
}
state.range = resolveRange(store('range') || { key: 'this_month' });
function setRange(r) { state.range = resolveRange(r); store('range', { key: state.range.key, from: state.range.from, to: state.range.to }); window.dispatchEvent(new CustomEvent('monei:range')); }

// ---------- boot ----------
async function boot() {
  let st;
  try { st = await api.get('/api/auth/status'); } catch (e) { return renderFatal(e.message); }
  if (!st.loggedIn) return renderAuth(st.hasUser ? 'login' : 'signup');
  setCsrf(st.csrf);
  state.settings.idle_minutes = st.idleMinutes;
  await startApp();
}

function renderFatal(msg) {
  clear(root).appendChild(h('div', { class: 'auth-main' }, h('div', { class: 'auth-card' }, h('h2', null, 'Monei Finance is not reachable'), h('p', { class: 'lead' }, msg), h('button', { class: 'btn primary', onclick: () => location.reload() }, 'Try again'))));
}

// ---------- auth ----------
function authSide() {
  return h('aside', { class: 'auth-side' },
    h('div', { class: 'brand' }, brandMark(), 'Monei Finance'),
    h('div', null,
      h('h1', null, 'Your money, kept on this computer'),
      h('p', null, 'Track allowance, spending, debts and bills in one private ledger. Nothing is uploaded anywhere; the data stays in a file on this PC.')),
    h('div', { class: 'passbook', 'aria-hidden': 'true' },
      h('div', { class: 'pb-head' }, h('span', null, 'GCash · December'), h('span', null, 'Balance')),
      h('table', null,
        h('tbody', null,
          h('tr', null, h('td', null, 'Allowance'), h('td', null, '+₱2,000.00')),
          h('tr', null, h('td', null, 'Jollibee'), h('td', null, '−₱189.00')),
          h('tr', null, h('td', null, 'Load'), h('td', null, '−₱99.00')),
          h('tr', null, h('td', null, 'Grab to school'), h('td', null, '−₱164.00'))),
        h('tfoot', null, h('tr', null, h('td', null, 'Left until Friday'), h('td', null, h('span', null, '₱1,548.00')))))));
}
export function brandMark() {
  const m = h('span', { class: 'brand-mark' });
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 32 32');
  const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  p.setAttribute('d', 'M9 22V10l7 7 7-7v12'); p.setAttribute('fill', 'none'); p.setAttribute('stroke', 'currentColor'); p.setAttribute('stroke-width', '3.2'); p.setAttribute('stroke-linecap', 'round'); p.setAttribute('stroke-linejoin', 'round');
  svg.appendChild(p); m.appendChild(svg);
  return m;
}

function renderAuth(mode, notice) {
  if (cleanup) { try { cleanup(); } catch { /* ignore */ } cleanup = null; }
  const err = h('p', { class: 'form-error', role: 'alert' });
  const busy = (form, on) => form.querySelectorAll('button, input').forEach(x => { x.disabled = on; });
  let card;
  if (mode === 'signup') {
    const form = h('form', { class: 'stack', onsubmit: async (e) => {
      e.preventDefault(); err.textContent = '';
      const f = new FormData(form);
      if (f.get('password') !== f.get('password2')) { err.textContent = 'Passwords do not match'; return; }
      busy(form, true);
      try {
        const r = await api.post('/api/auth/signup', { username: f.get('username'), password: f.get('password') });
        setCsrf(r.csrf);
        showRecovery(r.recoveryCode, () => startApp());
      } catch (ex) { err.textContent = ex.message; busy(form, false); }
    } },
    field('Username', input({ name: 'username', autocomplete: 'username', required: true, minlength: 3, autofocus: true })),
    field('Password', input({ name: 'password', type: 'password', autocomplete: 'new-password', required: true, minlength: 8 }), 'At least 8 characters'),
    field('Repeat password', input({ name: 'password2', type: 'password', autocomplete: 'new-password', required: true, minlength: 8 })),
    err, h('button', { class: 'btn primary', type: 'submit' }, 'Create account'));
    card = h('div', { class: 'auth-card' }, h('h2', null, 'Create your account'), h('p', { class: 'lead' }, 'This is a one-time setup. Only one account can exist on this computer.'), form);
  } else if (mode === 'login') {
    const form = h('form', { class: 'stack', onsubmit: async (e) => {
      e.preventDefault(); err.textContent = '';
      const f = new FormData(form); busy(form, true);
      try { const r = await api.post('/api/auth/login', { username: f.get('username'), password: f.get('password') }); setCsrf(r.csrf); await startApp(); }
      catch (ex) { err.textContent = ex.message; busy(form, false); form.querySelector('[name=password]').select(); }
    } },
    field('Username', input({ name: 'username', autocomplete: 'username', required: true, autofocus: true })),
    field('Password', input({ name: 'password', type: 'password', autocomplete: 'current-password', required: true })),
    err, h('button', { class: 'btn primary', type: 'submit' }, 'Sign in'),
    h('a', { href: '#', onclick: (e) => { e.preventDefault(); renderAuth('reset'); } }, 'Forgot your password?'));
    card = h('div', { class: 'auth-card' }, h('h2', null, 'Sign in'), notice ? h('div', { class: 'callout' }, icon('lock'), notice) : null, form);
  } else {
    const form = h('form', { class: 'stack', onsubmit: async (e) => {
      e.preventDefault(); err.textContent = '';
      const f = new FormData(form);
      if (f.get('newPassword') !== f.get('newPassword2')) { err.textContent = 'Passwords do not match'; return; }
      busy(form, true);
      try {
        const r = await api.post('/api/auth/reset', { username: f.get('username'), recoveryCode: f.get('code'), newPassword: f.get('newPassword') });
        setCsrf(r.csrf);
        showRecovery(r.recoveryCode, () => startApp(), true);
      } catch (ex) { err.textContent = ex.message; busy(form, false); }
    } },
    field('Username', input({ name: 'username', autocomplete: 'username', required: true, autofocus: true })),
    field('Recovery code', input({ name: 'code', required: true, placeholder: 'XXXXX-XXXXX-XXXXX-XXXXX', autocomplete: 'off', spellcheck: 'false' }), 'The code shown when you created your account'),
    field('New password', input({ name: 'newPassword', type: 'password', autocomplete: 'new-password', required: true, minlength: 8 })),
    field('Repeat new password', input({ name: 'newPassword2', type: 'password', autocomplete: 'new-password', required: true, minlength: 8 })),
    err, h('button', { class: 'btn primary', type: 'submit' }, 'Reset password'),
    h('a', { href: '#', onclick: (e) => { e.preventDefault(); renderAuth('login'); } }, 'Back to sign in'));
    card = h('div', { class: 'auth-card' }, h('h2', null, 'Reset password'), h('p', { class: 'lead' }, 'There is no email on a local app, so your recovery code is the key. A new code is issued after the reset.'), form);
  }
  clear(root).appendChild(h('div', { class: 'auth' }, authSide(), h('main', { class: 'auth-main' }, card)));
}

function showRecovery(code, next, isReset) {
  const saved = h('input', { type: 'checkbox' });
  const btn = h('button', { class: 'btn primary', disabled: true, onclick: next }, 'Continue');
  saved.addEventListener('change', () => { btn.disabled = !saved.checked; });
  const copy = h('button', { class: 'btn', type: 'button', onclick: async () => { try { await navigator.clipboard.writeText(code); toast('Recovery code copied'); } catch { toast('Select the code and copy it', { error: true }); } } }, icon('copy'), 'Copy');
  const card = h('div', { class: 'auth-card' },
    h('h2', null, isReset ? 'Password changed' : 'Save your recovery code'),
    h('p', { class: 'lead' }, 'If you forget your password, this code is the only way back in. Write it down or keep it in a safe place. It is shown only once.'),
    h('div', { class: 'code-box', 'data-testid': 'recovery-code' }, code),
    h('div', { class: 'btn-row' }, copy, h('button', { class: 'btn', type: 'button', onclick: () => {
      const blob = new Blob([`Monei Finance recovery code\n\n${code}\n\nKeep this somewhere safe. Use it on the sign-in screen with "Forgot your password?".\n`], { type: 'text/plain' });
      const a = h('a', { href: URL.createObjectURL(blob), download: 'monei-recovery-code.txt' }); document.body.appendChild(a); a.click(); a.remove();
    } }, icon('download'), 'Save as file')),
    h('label', { class: 'check' }, saved, 'I saved my recovery code'), btn);
  clear(root).appendChild(h('div', { class: 'auth' }, authSide(), h('main', { class: 'auth-main' }, card)));
}

// ---------- app ----------
let shell, contentEl, titleEl, navLinks = {};
async function startApp() {
  try { await refreshBoot(); } catch (e) { if (e.status === 401) return renderAuth('login'); return renderFatal(e.message); }
  buildShell();
  startIdleWatch();
  if (!location.hash || location.hash === '#' || location.hash === '#/') location.hash = '#/dashboard';
  route();
}

function buildShell() {
  const nav = h('nav', { class: 'nav-wrap', 'aria-label': 'Main' });
  for (const [label, keys] of NAV) {
    nav.appendChild(h('div', { class: 'nav-label' }, label));
    const list = h('div', { class: 'nav' });
    for (const k of keys) {
      const a = h('a', { href: '#/' + k, 'data-page': k }, icon(PAGES[k].icon), h('span', null, PAGES[k].title));
      navLinks[k] = a; list.appendChild(a);
    }
    nav.appendChild(list);
  }
  const foot = h('div', { class: 'sidebar-foot' },
    h('div', { class: 'nav' },
      h('a', { href: '#/settings/history', 'data-page': 'history' }, icon('history'), h('span', null, 'History')),
      h('a', { href: '#/settings/trash', 'data-page': 'trash' }, icon('trash-2'), h('span', null, 'Trash'))),
    h('div', { class: 'who' }, h('span', { class: 'avatar' }, (state.username || '?').slice(0, 1).toUpperCase()), h('span', null, state.username),
      h('button', { class: 'btn ghost sm icon-only', style: { marginLeft: 'auto' }, title: 'Sign out', 'aria-label': 'Sign out', onclick: logout }, icon('log-out'))),
    h('div', { class: 'lock-note' }, icon('shield-check'), 'Local only · 127.0.0.1'));
  const sidebar = h('aside', { class: 'sidebar' }, h('div', { class: 'brand' }, brandMark(), 'Monei Finance'), nav, foot);

  titleEl = h('h1', null, '');
  const rangeSel = h('select', { 'aria-label': 'Date range', onchange: () => { if (rangeSel.value === 'custom') { customBox.hidden = false; setRange({ key: 'custom', from: fromI.value, to: toI.value }); } else { customBox.hidden = true; setRange({ key: rangeSel.value }); } } },
    Object.entries(RANGES).map(([k, v]) => h('option', { value: k, selected: state.range.key === k }, v)));
  const fromI = h('input', { type: 'date', value: state.range.from, 'aria-label': 'From', onchange: () => setRange({ key: 'custom', from: fromI.value, to: toI.value }) });
  const toI = h('input', { type: 'date', value: state.range.to, 'aria-label': 'To', onchange: () => setRange({ key: 'custom', from: fromI.value, to: toI.value }) });
  const customBox = h('span', { class: 'range', hidden: state.range.key !== 'custom' }, fromI, toI);
  const themeBtn = h('button', { class: 'btn ghost icon-only', 'aria-label': 'Toggle light or dark mode', title: 'Light / dark', onclick: toggleTheme }, icon(isDark() ? 'sun' : 'moon'));
  const topbar = h('header', { class: 'topbar' },
    h('button', { class: 'btn ghost icon-only menu-btn', 'aria-label': 'Open menu', onclick: () => shell.classList.toggle('nav-open') }, icon('menu')),
    titleEl, h('div', { class: 'spacer' }),
    h('div', { class: 'range' }, icon('calendar', 'muted'), rangeSel, customBox),
    h('button', { class: 'btn ghost icon-only', title: 'Add from a screenshot (or paste with Ctrl+V)', 'aria-label': 'Add from screenshot', onclick: () => openScreenshotFlow() }, icon('scan-text')),
    themeBtn,
    h('button', { class: 'btn ghost', 'aria-label': 'Ask', title: 'Chat commands', onclick: () => toggleChat() }, icon('message-square'), h('span', { class: 'label hide-sm' }, 'Ask')),
    h('button', { class: 'btn primary', onclick: () => openTxForm() }, icon('plus'), h('span', { class: 'label' }, 'Add')));
  contentEl = h('div', { class: 'content', id: 'content' });
  const main = h('main', { class: 'main' }, topbar, contentEl);
  shell = h('div', { class: 'shell' }, sidebar, main);
  shell.addEventListener('click', (e) => { if (e.target.closest('.nav a')) shell.classList.remove('nav-open'); });
  clear(root).appendChild(shell);
  mountChat(shell);
  shell.appendChild(h('button', { class: 'btn primary chat-fab', onclick: () => toggleChat() }, icon('message-square'), 'Ask'));
  const scrim = h('div', { class: 'nav-scrim', hidden: true, onclick: () => shell.classList.remove('nav-open') });
  shell.appendChild(scrim);
  new MutationObserver(() => { scrim.hidden = !shell.classList.contains('nav-open'); }).observe(shell, { attributes: true, attributeFilter: ['class'] });
  window.addEventListener('monei:theme', () => { clear(themeBtn).appendChild(icon(isDark() ? 'sun' : 'moon')); });
}

function isDark() {
  const t = document.documentElement.getAttribute('data-theme');
  return t ? t === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
}
function toggleTheme() {
  const next = isDark() ? 'light' : 'dark';
  document.documentElement.setAttribute('data-theme', next);
  store('theme', next); try { localStorage.setItem('monei.theme', next); } catch { /* ignore */ }
  window.dispatchEvent(new CustomEvent('monei:theme'));
}

async function route() {
  if (!contentEl) return;
  const [path, query = ''] = location.hash.replace(/^#\/?/, '').split('?');
  const parts = path.split('/').filter(Boolean);
  const queryParams = Object.fromEntries(new URLSearchParams(query));
  const key = PAGES[parts[0]] ? parts[0] : 'dashboard';
  const token = ++routeToken;
  for (const [k, a] of Object.entries(navLinks)) a.classList.toggle('active', k === key && !(key === 'settings' && (parts[1] === 'history' || parts[1] === 'trash')));
  document.querySelectorAll('.sidebar-foot .nav a').forEach(a => a.classList.toggle('active', key === 'settings' && a.dataset.page === parts[1]));
  if (cleanup) { try { cleanup(); } catch { /* ignore */ } cleanup = null; }
  titleEl.textContent = PAGES[key].title;
  document.title = `${PAGES[key].title} · Monei Finance`;
  let mod;
  try { mod = await PAGES[key].load(); } catch (e) { errorToast(e); return; }
  if (token !== routeToken) return;
  const view = h('div', { class: 'page-enter' });
  clear(contentEl).appendChild(view);
  try {
    const r = await mod.render(view, { params: parts.slice(1), query: queryParams, setTitle: (t) => { titleEl.textContent = t; document.title = `${t} · Monei Finance`; } });
    if (token === routeToken) cleanup = typeof r === 'function' ? r : null;
  } catch (e) {
    if (e.status === 401) return;
    view.appendChild(h('div', { class: 'callout warn' }, icon('circle-alert'), 'This page could not load: ' + e.message));
  }
  window.scrollTo(0, 0);
}
window.addEventListener('hashchange', route);
window.addEventListener('monei:changed', async () => {
  try { await refreshBoot(); } catch { /* handled elsewhere */ }
  window.dispatchEvent(new CustomEvent('monei:refresh'));
});

// ---------- idle logout ----------
let lastActivity = Date.now(), lastPing = Date.now(), idleTimer = null;
function startIdleWatch() {
  clearInterval(idleTimer);
  const mark = () => { lastActivity = Date.now(); };
  for (const ev of ['mousemove', 'mousedown', 'keydown', 'scroll', 'touchstart', 'wheel']) window.addEventListener(ev, mark, { passive: true });
  idleTimer = setInterval(async () => {
    const limit = (state.settings.idle_minutes || 30) * 60000;
    if (Date.now() - lastActivity > limit) { clearInterval(idleTimer); await logout(null, 'You were signed out after a period of inactivity.'); return; }
    if (lastActivity > lastPing && Date.now() - lastPing > 4 * 60000) { lastPing = Date.now(); api.post('/api/auth/ping').catch(() => {}); }
  }, 15000);
}
async function logout(e, notice) {
  try { await api.post('/api/auth/logout'); } catch { /* ignore */ }
  setCsrf(''); contentEl = null; navLinks = {};
  renderAuth('login', notice);
}
window.addEventListener('monei:auth-lost', () => { if (contentEl) { contentEl = null; navLinks = {}; renderAuth('login', 'Your session ended. Sign in again to continue.'); } });

// ---------- paste & drop screenshots anywhere ----------
document.addEventListener('paste', (e) => {
  if (!contentEl) return;
  const t = e.target;
  const files = [...(e.clipboardData?.files || [])].filter(f => f.type.startsWith('image/'));
  if (!files.length) return;
  if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA') && !files.length) return;
  e.preventDefault();
  openScreenshotFlow(files[0]);
});
let dragDepth = 0, overlay = null;
document.addEventListener('dragenter', (e) => {
  if (!contentEl || !e.dataTransfer?.types?.includes('Files') || document.querySelector('.drop.over') || location.hash.startsWith('#/import') || location.hash.startsWith('#/documents')) return;
  dragDepth++;
  if (!overlay) { overlay = h('div', { class: 'drop-overlay' }, h('div', null, 'Drop a receipt or screenshot to read it')); document.body.appendChild(overlay); }
});
document.addEventListener('dragleave', () => { dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth && overlay) { overlay.remove(); overlay = null; } });
document.addEventListener('dragover', (e) => { if (overlay) e.preventDefault(); });
document.addEventListener('drop', (e) => {
  if (!overlay) return;
  e.preventDefault(); dragDepth = 0; overlay.remove(); overlay = null;
  const f = [...(e.dataTransfer?.files || [])][0];
  if (!f) return;
  if (f.type.startsWith('image/')) openScreenshotFlow(f);
  else if (/.(docx|txt)$/i.test(f.name)) { location.hash = '#/documents'; toast('Drop Word documents on the Documents page'); }
  else { location.hash = '#/import'; toast('Use Import for CSV, XLSX and PDF files'); }
});

// keyboard: "n" = new transaction, "/" = chat
document.addEventListener('keydown', (e) => {
  if (!contentEl || e.ctrlKey || e.metaKey || e.altKey) return;
  const tag = (e.target.tagName || '').toLowerCase();
  if (tag === 'input' || tag === 'textarea' || tag === 'select' || e.target.isContentEditable || document.querySelector('.modal-back')) return;
  if (e.key === 'n') { e.preventDefault(); openTxForm(); }
  if (e.key === '/') { e.preventDefault(); toggleChat(true); }
});

export { addDays };
boot();
