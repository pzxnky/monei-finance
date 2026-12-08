// DOM helpers, formatting, modals, toasts and shared app state.
import { ICONS } from './icons.js';
import { api } from './api.js';

export const state = {
  settings: { currency_symbol: '₱', currency_code: 'PHP', date_order: 'MDY', idle_minutes: 30 },
  accounts: [], categories: [], sources: [], loans: [], tags: [], templates: [], today: '', username: '',
  range: null,
};

export async function refreshBoot() {
  const b = await api.get('/api/bootstrap');
  Object.assign(state, { settings: b.settings, accounts: b.accounts, categories: b.categories, sources: b.sources, loans: b.loans, tags: b.tags, templates: b.templates, today: b.today, username: b.username });
  return b;
}

// ---------- DOM ----------
// Element.append / replaceChildren / prepend turn null into the text "null"; skip empty values instead
// so optional children can be written inline as `cond ? node : null`.
for (const proto of [Element.prototype, DocumentFragment.prototype]) {
  for (const name of ['append', 'prepend', 'replaceChildren']) {
    const orig = proto[name];
    proto[name] = function (...nodes) { return orig.apply(this, nodes.filter(n => n != null && n !== false && n !== true)); };
  }
}
export function h(tag, attrs, ...children) {
  const el = tag === 'frag' ? document.createDocumentFragment() : document.createElement(tag);
  if (attrs && tag !== 'frag') {
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === 'class') el.className = Array.isArray(v) ? v.filter(Boolean).join(' ') : v;
      else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
      else if (k === 'dataset') Object.assign(el.dataset, v);
      else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
      else if (k === 'value' && 'value' in el) el.value = v;
      else if (k === 'checked' || k === 'selected' || k === 'disabled' || k === 'hidden' || k === 'required' || k === 'multiple' || k === 'autofocus') el[k] = !!v;
      else if (v === true) el.setAttribute(k, '');
      else el.setAttribute(k, v);
    }
  }
  append(el, children);
  return el;
}
function append(el, children) {
  for (const c of children) {
    if (c == null || c === false || c === true) continue;
    if (Array.isArray(c)) append(el, c);
    else el.appendChild(c instanceof Node ? c : document.createTextNode(String(c)));
  }
}
export function clear(el) { while (el.firstChild) el.removeChild(el.firstChild); return el; }

const SVGNS = 'http://www.w3.org/2000/svg';
export function icon(name, cls = '') {
  const svg = document.createElementNS(SVGNS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('fill', 'none'); svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.5'); svg.setAttribute('stroke-linecap', 'round'); svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true'); svg.setAttribute('class', 'icon ' + cls);
  // icon markup is generated server-side from the bundled lucide set (trusted, static)
  const tmp = document.createElementNS(SVGNS, 'svg');
  tmp.innerHTML = ICONS[name] || ICONS['circle-dashed'] || '';
  while (tmp.firstChild) svg.appendChild(tmp.firstChild);
  return svg;
}

// ---------- formatting ----------
export function money(cents, { sign = false, plain = false, abs = false } = {}) {
  if (cents == null || Number.isNaN(cents)) return '—';
  const sym = plain ? '' : (state.settings.currency_symbol || '₱');
  let c = abs ? Math.abs(cents) : cents;
  const neg = c < 0; c = Math.abs(c);
  const units = Math.floor(c / 100).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const s = sym + units + '.' + String(c % 100).padStart(2, '0');
  if (neg) return '−' + s;
  if (sign && c > 0) return '+' + s;
  return s;
}
export function moneyEl(cents, opts = {}) {
  const cls = ['money', opts.cls];
  if (opts.color && cents < 0) cls.push('neg');
  if (opts.color && cents > 0 && opts.posColor) cls.push('pos');
  return h('span', { class: cls }, money(cents, opts));
}
export function txAmount(t) {
  const s = t.type === 'expense' ? -t.amount : t.amount;
  return h('span', { class: ['money', t.type === 'income' ? 'pos' : ''] }, t.type === 'transfer' ? money(t.amount) : money(s, { sign: true }));
}
/** Parse a money string in the browser (mirrors the server; the server re-validates). */
export function parseMoneyInput(s) {
  if (s == null) return null;
  let t = String(s).trim().toLowerCase().replace(/^(php|₱|p)\s*/, '').replace(/,/g, '');
  let mult = 1;
  if (/k$/.test(t)) { mult = 1000; t = t.slice(0, -1); } else if (/m$/.test(t)) { mult = 1000000; t = t.slice(0, -1); }
  if (!/^-?\d*(\.\d*)?$/.test(t) || t === '' || t === '-' || t === '.') return null;
  const [i, f = ''] = t.replace('-', '').split('.');
  const scaled = (i || '0') + (f + '000000').slice(0, Math.log10(mult)); // shift digits for k / m
  const frac = (f + '000000').slice(Math.log10(mult));
  let cents = Number(scaled) * 100 + Number((frac + '00').slice(0, 2));
  if (frac[2] && frac[2] >= '5') cents += 1;
  return t.startsWith('-') ? -cents : cents;
}
export function centsToInput(c) { if (c == null) return ''; const n = Math.abs(c); return (c < 0 ? '-' : '') + Math.floor(n / 100) + '.' + String(n % 100).padStart(2, '0'); }

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
export function fmtDate(iso, style = 'short') {
  if (!iso) return '—';
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
  const wd = WD[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
  if (style === 'short') return `${MON[m - 1]} ${d}`;
  if (style === 'day') return `${wd}, ${MON[m - 1]} ${d}`;
  if (style === 'month') return `${MONTHS[m - 1]} ${y}`;
  if (style === 'mon') return `${MON[m - 1]} ${String(y).slice(2)}`;
  return `${MON[m - 1]} ${d}, ${y}`;
}
export function relDay(iso) {
  const t = today();
  const diff = daysBetween(t, iso);
  if (diff === 0) return 'today';
  if (diff === 1) return 'tomorrow';
  if (diff === -1) return 'yesterday';
  if (diff > 1 && diff < 7) return `in ${diff} days`;
  if (diff < -1 && diff > -7) return `${-diff} days ago`;
  return fmtDate(iso, iso.slice(0, 4) === t.slice(0, 4) ? 'short' : 'long');
}
export function today() {
  const n = new Date();
  return `${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, '0')}-${String(n.getDate()).padStart(2, '0')}`;
}
export function daysBetween(a, b) {
  const A = Date.UTC(...a.split('-').map((x, i) => i === 1 ? x - 1 : +x)), B = Date.UTC(...b.split('-').map((x, i) => i === 1 ? x - 1 : +x));
  return Math.round((B - A) / 86400000);
}
export function addDays(iso, n) { const [y, m, d] = iso.split('-').map(Number); const t = new Date(Date.UTC(y, m - 1, d + n)); return t.toISOString().slice(0, 10); }
export function monthKey(iso) { return iso.slice(0, 7); }
export function monthEnd(key) { const [y, m] = key.split('-').map(Number); return `${key}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, '0')}`; }
export function addMonthsKey(key, n) { const [y, m] = key.split('-').map(Number); const i = y * 12 + m - 1 + n; return `${Math.floor(i / 12)}-${String(i % 12 + 1).padStart(2, '0')}`; }
export function pct(x, digits = 0) { return (x * 100).toFixed(digits) + '%'; }

// ---------- lookups ----------
export const byId = (list, id) => list.find(x => x.id === Number(id));
export function catOf(id) { return byId(state.categories, id); }
export function accOf(id) { return byId(state.accounts, id); }
export function catIcon(c, size = 32) {
  const el = h('span', { class: 'cat-icon', style: { width: size + 'px', height: size + 'px' } }, icon(c?.icon || 'circle-dashed'));
  el.style.setProperty('--dot', c?.color || 'var(--muted)');
  return el;
}
export function dot(color) { const d = h('span', { class: 'dot' }); d.style.setProperty('--dot', color || 'var(--muted)'); return d; }

export function accountOptions(selected, { includeArchived = false, blank } = {}) {
  const opts = [];
  if (blank !== undefined) opts.push(h('option', { value: '' }, blank));
  for (const a of state.accounts) if (includeArchived || !a.archived || a.id === Number(selected)) opts.push(h('option', { value: a.id, selected: a.id === Number(selected) }, a.name));
  return opts;
}
export function categoryOptions(kind, selected, { blank } = {}) {
  const opts = [];
  if (blank !== undefined) opts.push(h('option', { value: '' }, blank));
  for (const c of state.categories.filter(c => !kind || c.kind === kind)) opts.push(h('option', { value: c.id, selected: c.id === Number(selected) }, c.name));
  return opts;
}
export const ACCOUNT_KINDS = { cash: 'Cash', bank: 'Bank', ewallet: 'E-wallet', credit: 'Credit card', savings: 'Savings', other: 'Other' };
export const ACCOUNT_ICONS = { cash: 'banknote', bank: 'building-2', ewallet: 'smartphone', credit: 'credit-card', savings: 'piggy-bank', other: 'wallet' };
export const FREQ_LABELS = { none: 'No schedule', daily: 'Daily', weekly: 'Weekly', biweekly: 'Every 2 weeks', monthly: 'Monthly', yearly: 'Yearly', custom: 'Every N days' };

// ---------- forms ----------
export function field(label, control, hint, cls) {
  return h('label', { class: ['field', cls] }, h('span', null, label), control, hint ? h('small', null, hint) : null);
}
export function input(attrs = {}) { return h('input', { class: ['input', attrs.money ? 'money-input' : '', attrs.class], ...attrs, money: null }); }
export function selectEl(attrs, options) { return h('select', { class: 'input', ...attrs }, options); }
export function formData(form) {
  const o = {};
  for (const el of form.querySelectorAll('[name]')) {
    if (el.type === 'checkbox') o[el.name] = el.checked;
    else if (el.type === 'radio') { if (el.checked) o[el.name] = el.value; }
    else o[el.name] = el.value;
  }
  return o;
}

// ---------- modal ----------
let modalStack = [];
export function modal({ title, body, foot, size, onClose } = {}) {
  const prevFocus = document.activeElement;
  const close = () => {
    back.remove(); modalStack = modalStack.filter(m => m !== api2);
    document.removeEventListener('keydown', onKey);
    if (onClose) onClose();
    if (prevFocus && prevFocus.focus) prevFocus.focus();
  };
  const onKey = (e) => { if (e.key === 'Escape' && modalStack[modalStack.length - 1] === api2) { e.preventDefault(); close(); } };
  const dlg = h('div', { class: ['modal', size], role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
    h('div', { class: 'modal-head' }, h('h2', null, title), h('button', { class: 'btn ghost sm icon-only x', type: 'button', 'aria-label': 'Close', onclick: close }, icon('x'))),
    h('div', { class: 'modal-body' }, body),
    foot ? h('div', { class: 'modal-foot' }, foot) : null);
  const back = h('div', { class: 'modal-back', onmousedown: (e) => { if (e.target === back) close(); } }, dlg);
  document.body.appendChild(back);
  document.addEventListener('keydown', onKey);
  const api2 = { el: dlg, close, body: dlg.querySelector('.modal-body'), foot: dlg.querySelector('.modal-foot') };
  modalStack.push(api2);
  setTimeout(() => { const f = dlg.querySelector('[autofocus], input:not([type=hidden]):not([type=checkbox]), select, textarea, .modal-foot .btn.primary'); if (f) f.focus(); }, 30);
  return api2;
}

export function confirmDialog(text, { title = 'Are you sure?', confirm = 'Confirm', danger = false, detail } = {}) {
  return new Promise(resolve => {
    let done = false;
    const m = modal({
      title, size: '',
      body: h('div', { class: 'stack' }, h('p', null, text), detail ? h('p', { class: 'hint' }, detail) : null),
      foot: [h('button', { class: 'btn', type: 'button', onclick: () => { done = true; m.close(); resolve(false); } }, 'Cancel'),
        h('button', { class: ['btn', danger ? 'danger solid' : 'primary'], type: 'button', onclick: () => { done = true; m.close(); resolve(true); } }, confirm)],
      onClose: () => { if (!done) resolve(false); },
    });
  });
}

// ---------- toasts ----------
export function toast(message, { undo, error = false, timeout } = {}) {
  const box = document.getElementById('toasts');
  const t = h('div', { class: ['toast', error ? 'error' : ''], role: error ? 'alert' : 'status' }, h('span', null, message));
  let timer;
  const remove = () => { clearTimeout(timer); t.remove(); };
  if (undo) {
    t.appendChild(h('button', { class: 'btn sm', type: 'button', onclick: async () => {
      remove();
      try { await api.post('/api/undo', { batch: undo }); toast('Undone'); window.dispatchEvent(new CustomEvent('monei:changed')); }
      catch (e) { toast(e.message, { error: true }); }
    } }, icon('undo-2'), 'Undo'));
  }
  t.appendChild(h('button', { class: 'btn sm icon-only', type: 'button', 'aria-label': 'Dismiss', onclick: remove }, icon('x')));
  box.appendChild(t);
  while (box.children.length > 3) box.firstChild.remove();
  timer = setTimeout(remove, timeout || (undo ? 8000 : error ? 7000 : 3500));
}
export function errorToast(e) { toast(e && e.message ? e.message : String(e), { error: true }); }
/** Notify pages that data changed (they re-render). */
export function changed() { window.dispatchEvent(new CustomEvent('monei:changed')); }

// ---------- empty states ----------
export function empty({ title, text, actions, steps, compact }) {
  return h('div', { class: ['empty', compact ? 'compact' : ''] }, h('h3', null, title), text ? h('p', null, text) : null,
    steps ? h('ol', { class: 'steps' }, steps.map(s => h('li', { class: s.done ? 'done' : '' }, s.text))) : null,
    actions ? h('div', { class: 'btn-row' }, actions) : null);
}

export function debounce(fn, ms = 250) { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; }
export function store(key, val) {
  try { if (val === undefined) { const v = localStorage.getItem('monei.' + key); return v == null ? null : JSON.parse(v); } localStorage.setItem('monei.' + key, JSON.stringify(val)); } catch { return null; }
  return val;
}
export function progressBar(fraction, { warnAt = 0.85, neutral = false } = {}) {
  const f = Math.max(0, fraction);
  const bar = h('div', { class: ['bar', neutral ? 'neutral' : f > 1 ? 'over' : f >= warnAt ? 'warn' : ''], role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': String(Math.round(f * 100)) }, h('i'));
  bar.firstChild.style.width = Math.min(100, f * 100) + '%';
  return bar;
}
