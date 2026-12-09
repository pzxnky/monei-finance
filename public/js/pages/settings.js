import { api, qs, download } from '../api.js';
import { h, icon, state, money, fmtDate, empty, modal, field, input, toast, errorToast, changed, confirmDialog, accountOptions, categoryOptions, dot, refreshBoot } from '../ui.js';

const TABS = [['general', 'General'], ['categories', 'Categories'], ['rules', 'Auto-categorize'], ['templates', 'Templates'], ['backup', 'Backup & export'], ['phone', 'Phone access'], ['security', 'Security'], ['history', 'History'], ['trash', 'Trash']];
const ICON_CHOICES = ['utensils', 'shopping-basket', 'bus', 'receipt', 'house', 'shopping-bag', 'heart-pulse', 'graduation-cap', 'clapperboard', 'repeat', 'sparkle', 'gift', 'plane', 'badge-percent', 'handshake', 'circle-dashed', 'wallet', 'briefcase', 'store', 'percent', 'undo-2', 'coins', 'smartphone', 'tag', 'credit-card', 'piggy-bank', 'banknote', 'building-2'];

export async function render(view, { params, setTitle }) {
  const tab = TABS.find(t => t[0] === params[0]) ? params[0] : 'general';
  setTitle(tab === 'history' ? 'History' : tab === 'trash' ? 'Trash' : 'Settings');
  const tabs = h('nav', { class: 'tabs' }, TABS.map(([k, l]) => h('a', { href: `#/settings/${k}`, class: k === tab ? 'on' : '' }, l)));
  const body = h('div');
  view.append(tabs, body);
  const draw = async () => {
    try { await ({ general, categories, rules, templates, backup, phone, security, history, trash })[tab](body); }
    catch (e) { body.replaceChildren(h('div', { class: 'callout warn' }, icon('circle-alert'), e.message)); }
  };
  await draw();
  const onRefresh = () => draw();
  window.addEventListener('monei:refresh', onRefresh);
  return () => window.removeEventListener('monei:refresh', onRefresh);
}

// ---------- general ----------
async function general(body) {
  const s = await api.get('/api/settings');
  const name = input({ value: s.display_name || '', maxlength: 60, placeholder: 'Shown on statements' });
  const code = input({ value: s.currency_code, maxlength: 3 });
  const sym = input({ value: s.currency_symbol, maxlength: 4 });
  const order = h('select', { class: 'input' }, [['MDY', 'Month/Day/Year (03/15/2026)'], ['DMY', 'Day/Month/Year (15/03/2026)']].map(([k, v]) => h('option', { value: k, selected: s.date_order === k }, v)));
  const idle = input({ type: 'number', min: 5, max: 240, value: s.idle_minutes });
  const acc = h('select', { class: 'input' }, accountOptions(s.default_account_id, { blank: 'First account' }));
  const err = h('p', { class: 'form-error' });
  body.replaceChildren(h('div', { class: 'card stack', style: { maxWidth: '760px' } },
    h('div', { class: 'grid-form' }, field('Your name', name), field('Default account', acc), field('Currency code', code, 'e.g. PHP, USD'), field('Currency symbol', sym, 'e.g. ₱, $'),
      field('Dates in imports and receipts', order, 'Used when a date like 04/03/2026 is ambiguous'), field('Sign out after inactivity (minutes)', idle)),
    err, h('div', { class: 'btn-row' }, h('button', { class: 'btn primary', onclick: async () => {
      err.textContent = '';
      try { await api.put('/api/settings', { display_name: name.value, currency_code: code.value.toUpperCase(), currency_symbol: sym.value, date_order: order.value, idle_minutes: idle.value, default_account_id: acc.value }); await refreshBoot(); toast('Settings saved'); changed(); }
      catch (e) { err.textContent = e.message; }
    } }, 'Save settings'))));
}

// ---------- categories ----------
async function categories(body) {
  const cats = state.categories;
  const list = (kind) => h('div', { class: 'card flush' }, h('div', { class: 'card-head' }, h('h2', null, kind === 'expense' ? 'Spending categories' : 'Income categories'), h('div', { class: 'right' }, h('button', { class: 'btn sm', onclick: () => catForm({ kind }) }, icon('plus'), 'Add'))),
    h('div', { class: 'list', style: { padding: '0 20px 8px' } }, cats.filter(c => c.kind === kind).map(c => {
      const ic = h('span', { class: 'cat-icon' }, icon(c.icon)); ic.style.setProperty('--dot', c.color);
      return h('div', { class: 'list-row' }, ic, h('div', { class: 'grow' }, h('div', { class: 'title' }, c.name)), h('button', { class: 'btn ghost sm icon-only', 'aria-label': `Edit ${c.name}`, onclick: () => catForm(c) }, icon('pencil')));
    })));
  body.replaceChildren(h('div', { class: 'grid cols-2' }, list('expense'), list('income')));
}
function catForm(c) {
  const editing = !!c.id;
  const name = input({ value: c.name || '', maxlength: 60 });
  const color = h('input', { type: 'color', value: c.color || '#71717a', class: 'input', style: { padding: '2px', width: '64px' } });
  let ic = c.icon || 'circle-dashed';
  const grid = h('div', { class: 'row', style: { gap: '6px' } });
  const drawIcons = () => grid.replaceChildren(...ICON_CHOICES.map(n => h('button', { type: 'button', class: ['btn sm icon-only', n === ic ? 'primary' : ''], 'aria-label': n, onclick: () => { ic = n; drawIcons(); } }, icon(n))));
  drawIcons();
  const err = h('p', { class: 'form-error' });
  const m = modal({ title: editing ? `Edit ${c.name}` : `Add ${c.kind} category`,
    body: h('div', { class: 'stack' }, h('div', { class: 'grid-form' }, field('Name', name), field('Color', color)), h('div', { class: 'field' }, h('span', null, 'Icon'), grid), err),
    foot: [editing ? h('button', { class: 'btn danger left', onclick: async () => {
      if (!(await confirmDialog(`Delete ${c.name}? Its transactions move to "Other", and its rules and budgets are removed. You can undo this.`, { confirm: 'Delete', danger: true }))) return;
      try { const r = await api.del(`/api/categories/${c.id}`); m.close(); toast('Category deleted', { undo: r.batch }); changed(); } catch (e) { errorToast(e); }
    } }, icon('trash-2'), 'Delete') : null, h('button', { class: 'btn', onclick: () => m.close() }, 'Cancel'), h('button', { class: 'btn primary', onclick: async () => {
      try { const b = { name: name.value, kind: c.kind, color: color.value, icon: ic }; const r = editing ? await api.put(`/api/categories/${c.id}`, b) : await api.post('/api/categories', b); m.close(); toast('Saved', { undo: r.batch }); changed(); } catch (e) { err.textContent = e.message; }
    } }, 'Save')] });
}

// ---------- rules ----------
async function rules(body) {
  const all = await api.get('/api/rules');
  let showDefaults = false;
  const draw = () => {
    const rows = all.filter(r => showDefaults || r.source !== 'default');
    const pattern = input({ placeholder: 'Word or merchant, e.g. "kuya bens"' });
    const cat = h('select', { class: 'input' }, h('optgroup', { label: 'Expense' }, categoryOptions('expense')), h('optgroup', { label: 'Income' }, categoryOptions('income')));
    body.replaceChildren(h('div', { class: 'stack' },
      h('div', { class: 'callout' }, icon('info'), 'When a description contains a word below, that category is picked. When you change a transaction\'s category, Monei learns the merchant here automatically.'),
      h('div', { class: 'card' }, h('div', { class: 'row', style: { alignItems: 'flex-end' } }, field('Keyword', pattern), field('Category', cat), h('button', { class: 'btn primary', onclick: async () => {
        try { await api.post('/api/rules', { pattern: pattern.value, category_id: Number(cat.value) }); toast('Rule added'); const fresh = await api.get('/api/rules'); all.splice(0, all.length, ...fresh); draw(); } catch (e) { errorToast(e); }
      } }, 'Add rule'))),
      h('div', { class: 'card flush' }, h('div', { class: 'card-head' }, h('h2', null, 'Rules'), h('span', { class: 'sub' }, `${rows.length}`), h('div', { class: 'right' }, h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: showDefaults, onchange: (e) => { showDefaults = e.target.checked; draw(); } }), 'Show built-in keywords'))),
        rows.length ? h('div', { class: 'table-wrap', style: { maxHeight: '560px' } }, h('table', { class: 'table' }, h('thead', null, h('tr', null, h('th', null, 'Keyword'), h('th', null, 'Category'), h('th', null, 'Source'), h('th'))),
          h('tbody', null, rows.map(r => h('tr', null, h('td', null, h('span', { class: 'tag' }, r.pattern)), h('td', null, r.category_name), h('td', { class: 'sec' }, { learned: 'Learned from your edits', user: 'Added by you', default: 'Built in' }[r.source]),
            h('td', { class: 'r' }, h('button', { class: 'btn ghost sm icon-only', 'aria-label': 'Delete rule', onclick: async () => { try { const x = await api.del(`/api/rules/${r.id}`); all.splice(all.indexOf(r), 1); draw(); toast('Rule removed', { undo: x.batch }); } catch (e) { errorToast(e); } } }, icon('x')))))))) : h('div', { style: { padding: '0 20px 20px' } }, empty({ compact: true, title: 'No rules of your own yet', text: 'Change a transaction\'s category and Monei will remember it here.' })))));
  };
  draw();
}

// ---------- templates ----------
async function templates(body) {
  const { fields } = await api.get('/api/template-fields');
  const tpls = await api.get('/api/templates');
  body.replaceChildren(h('div', { class: 'stack' },
    h('div', { class: 'row', style: { justifyContent: 'space-between' } }, h('p', { class: 'sec', style: { maxWidth: '70ch' } }, 'A template is your own report layout: which columns, in what order, what they are called, and how dates and amounts look. Use it for exports and statements.'),
      h('button', { class: 'btn primary', onclick: () => templateEditor(fields) }, icon('plus'), 'New template')),
    tpls.length ? h('div', { class: 'grid cols-3' }, tpls.map(t => h('div', { class: 'card stack', style: { gap: '10px' } },
      h('div', { class: 'row', style: { flexWrap: 'nowrap' } }, h('div', { style: { flex: 1, fontWeight: 500 } }, t.name), h('button', { class: 'btn ghost sm icon-only', 'aria-label': `Edit ${t.name}`, onclick: () => templateEditor(fields, t) }, icon('pencil'))),
      h('div', { class: 'hint' }, t.config.columns.map(c => c.label).join(' · ')),
      h('div', { class: 'hint' }, `Dates ${t.config.date_format} · ${t.config.group_by === 'none' ? 'no grouping' : 'grouped by ' + t.config.group_by}`),
      h('div', { class: 'btn-row' }, ['xlsx', 'csv', 'pdf'].map(f => h('button', { class: 'btn sm', onclick: async () => { try { toast('Saved ' + await download('/api/export/transactions' + qs({ format: f, template_id: t.id, from: state.range.from, to: state.range.to }))); } catch (e) { errorToast(e); } } }, icon('download'), f.toUpperCase())))))) :
      empty({ title: 'No templates yet', text: 'Make one that matches the spreadsheet you already keep, then export in that exact layout.', actions: [h('button', { class: 'btn primary', onclick: () => templateEditor(fields) }, 'Create a template')] })));
}

function templateEditor(fields, t = null) {
  const cfg = t ? JSON.parse(JSON.stringify(t.config)) : { columns: ['date', 'merchant', 'category', 'account', 'amount'].map(f => ({ field: f, label: fields.find(x => x.field === f).label })), date_format: 'YYYY-MM-DD', number: { thousands: true, decimals: 2, symbol: false, negative: 'minus' }, group_by: 'none', subtotals: true, sort: 'date_asc', include_transfers: true, title: '' };
  const name = input({ value: t?.name || '', placeholder: 'e.g. My monthly sheet', maxlength: 80 });
  // all fields: enabled ones in config order, then the rest
  let cols = [...cfg.columns.map(c => ({ ...c, on: true })), ...fields.filter(f => !cfg.columns.some(c => c.field === f.field)).map(f => ({ field: f.field, label: f.label, on: false }))];
  const list = h('div', { class: 'cols-picker' });
  const drawCols = () => list.replaceChildren(...cols.map((c, i) => {
    const lab = h('input', { class: 'input', value: c.label, style: { height: '30px' }, oninput: (e) => { c.label = e.target.value; drawPreview(); } });
    return h('div', { class: ['colrow', c.on ? '' : 'off'] },
      h('input', { type: 'checkbox', checked: c.on, 'aria-label': 'Include column', onchange: (e) => { c.on = e.target.checked; drawCols(); drawPreview(); } }),
      h('span', { class: 'hint num', style: { width: '20px' } }, c.on ? String(cols.filter(x => x.on).indexOf(c) + 1) : ''),
      h('span', { class: 'sec' }, fields.find(f => f.field === c.field)?.label), lab,
      h('button', { class: 'btn ghost sm icon-only', 'aria-label': 'Move up', disabled: i === 0, onclick: () => { [cols[i - 1], cols[i]] = [cols[i], cols[i - 1]]; drawCols(); drawPreview(); } }, icon('arrow-up')),
      h('button', { class: 'btn ghost sm icon-only', 'aria-label': 'Move down', disabled: i === cols.length - 1, onclick: () => { [cols[i + 1], cols[i]] = [cols[i], cols[i + 1]]; drawCols(); drawPreview(); } }, icon('arrow-down')));
  }));
  const sel = (opts, val, on) => { const s = h('select', { class: 'input' }, opts.map(([k, v]) => h('option', { value: k, selected: String(val) === String(k) }, v))); s.addEventListener('change', () => { on(s.value); drawPreview(); }); return s; };
  const dateSel = sel([['YYYY-MM-DD', '2026-03-05'], ['MM/DD/YYYY', '03/05/2026'], ['DD/MM/YYYY', '05/03/2026'], ['MMM D, YYYY', 'Mar 5, 2026'], ['D MMM YYYY', '5 Mar 2026'], ['DD-MMM-YY', '05-Mar-26'], ['MMMM D, YYYY', 'March 5, 2026']], cfg.date_format, v => { cfg.date_format = v; });
  const thou = sel([['true', '1,234.50'], ['false', '1234.50']], cfg.number.thousands, v => { cfg.number.thousands = v === 'true'; });
  const decs = sel([['2', 'Two decimals'], ['0', 'Whole numbers']], cfg.number.decimals, v => { cfg.number.decimals = Number(v); });
  const symS = sel([['false', 'No symbol'], ['true', `With ${state.settings.currency_symbol}`]], cfg.number.symbol, v => { cfg.number.symbol = v === 'true'; });
  const negS = sel([['minus', '-250.00'], ['parens', '(250.00)']], cfg.number.negative, v => { cfg.number.negative = v; });
  const groupS = sel([['none', 'No grouping'], ['month', 'By month'], ['category', 'By category']], cfg.group_by, v => { cfg.group_by = v; });
  const sortS = sel([['date_asc', 'Oldest first'], ['date_desc', 'Newest first']], cfg.sort, v => { cfg.sort = v; });
  const sub = h('input', { type: 'checkbox', checked: cfg.subtotals, onchange: (e) => { cfg.subtotals = e.target.checked; drawPreview(); } });
  const trf = h('input', { type: 'checkbox', checked: cfg.include_transfers, onchange: (e) => { cfg.include_transfers = e.target.checked; } });
  const title = input({ value: cfg.title || '', placeholder: 'Optional title row', oninput: (e) => { cfg.title = e.target.value; } });
  const prev = h('div', { class: 'table-wrap' });
  const sample = { date: '2026-03-05', month: 'March 2026', type: 'Expense', account: 'GCash', to_account: '', category: 'Food & dining', merchant: 'Jollibee', notes: 'lunch with class', tags: 'school', amount: -25050, amount_abs: 25050, income: null, expense: 25050, money_in: null, money_out: 25050, balance: 154950, income_source: '', loan: '', source: 'manual', created_at: '2026-03-05T04:12:00Z', updated_at: '2026-03-05T04:12:00Z', id: 42 };
  const fmtD = (iso, f) => { const [y, m, d] = iso.split('-').map(Number); const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']; const MONTH = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']; return f.replace(/YYYY|YY|MMMM|MMM|MM|DD|D/g, x => ({ YYYY: y, YY: String(y).slice(2), MMMM: MONTH[m - 1], MMM: MON[m - 1], MM: String(m).padStart(2, '0'), DD: String(d).padStart(2, '0'), D: d })[x]); };
  const fmtM = (c) => { if (c == null) return ''; const n = cfg.number; const a = Math.abs(c); let s = n.decimals ? (Math.floor(a / 100) + '').replace(/\B(?=(\d{3})+(?!\d))/g, n.thousands ? ',' : '') + '.' + String(a % 100).padStart(2, '0') : String(Math.round(a / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, n.thousands ? ',' : ''); if (n.symbol) s = state.settings.currency_symbol + s; return c < 0 ? (n.negative === 'parens' ? `(${s})` : '-' + s) : s; };
  const drawPreview = () => {
    const on = cols.filter(c => c.on);
    const kind = (f) => fields.find(x => x.field === f)?.kind;
    prev.replaceChildren(h('table', { class: 'table' }, h('thead', null, h('tr', null, on.map(c => h('th', { class: kind(c.field) === 'money' ? 'r' : '' }, c.label)))),
      h('tbody', null, h('tr', null, on.map(c => h('td', { class: kind(c.field) === 'money' ? 'r money' : '' }, kind(c.field) === 'date' ? fmtD(sample[c.field], cfg.date_format) : kind(c.field) === 'money' ? fmtM(sample[c.field]) : String(sample[c.field] ?? '')))))));
  };
  drawCols(); drawPreview();
  const err = h('p', { class: 'form-error' });
  const m = modal({ title: t ? `Edit ${t.name}` : 'New template', size: 'xwide',
    body: h('div', { class: 'stack' }, h('div', { class: 'grid-form' }, field('Template name', name), field('Title row', title)),
      h('div', { class: 'grid cols-2' }, h('div', { class: 'field' }, h('span', null, 'Columns (tick, rename, reorder)'), list),
        h('div', { class: 'stack' }, h('div', { class: 'grid-form' }, field('Date format', dateSel), field('Thousands separator', thou), field('Decimals', decs), field('Currency symbol', symS), field('Negative numbers', negS), field('Group rows', groupS), field('Order', sortS)),
          h('label', { class: 'check' }, sub, 'Subtotals and a total row'), h('label', { class: 'check' }, trf, 'Include transfers'),
          h('div', { class: 'field' }, h('span', null, 'Preview'), prev))), err),
    foot: [t ? h('button', { class: 'btn danger left', onclick: async () => { if (!(await confirmDialog(`Delete template ${t.name}?`, { confirm: 'Delete', danger: true }))) return; try { const r = await api.del(`/api/templates/${t.id}`); m.close(); toast('Template deleted', { undo: r.batch }); changed(); } catch (e) { errorToast(e); } } }, icon('trash-2'), 'Delete') : null,
      h('button', { class: 'btn', onclick: () => m.close() }, 'Cancel'), h('button', { class: 'btn primary', onclick: async () => {
        cfg.columns = cols.filter(c => c.on).map(c => ({ field: c.field, label: c.label || fields.find(f => f.field === c.field).label }));
        if (!cfg.columns.length) { err.textContent = 'Choose at least one column'; return; }
        try { const r = t ? await api.put(`/api/templates/${t.id}`, { name: name.value, config: cfg }) : await api.post('/api/templates', { name: name.value, config: cfg }); m.close(); toast('Template saved', { undo: r.batch }); changed(); } catch (e) { err.textContent = e.message; }
      } }, 'Save template')] });
}

// ---------- backup ----------
async function backup(body) {
  const pw = input({ type: 'password', placeholder: 'At least 8 characters', autocomplete: 'new-password' });
  const file = h('input', { type: 'file', accept: '.json,.moneibak', class: 'input', style: { paddingTop: '6px' } });
  const rpw = input({ type: 'password', placeholder: 'Only for encrypted backups', autocomplete: 'off' });
  const confirmI = input({ placeholder: 'Type REPLACE' });
  const err = h('p', { class: 'form-error' });
  body.replaceChildren(h('div', { class: 'grid cols-2' },
    h('div', { class: 'card stack' }, h('h2', { style: { fontSize: '15px' } }, 'Back up'),
      h('p', { class: 'sec' }, 'A backup is one file with every record, setting, template and attached image. Keep a copy on a USB drive or cloud folder you trust.'),
      h('div', { class: 'btn-row' }, h('button', { class: 'btn', onclick: async () => { try { toast('Saved ' + await download('/api/backup')); } catch (e) { errorToast(e); } } }, icon('download'), 'Backup (.json)')),
      h('div', { class: 'row', style: { alignItems: 'flex-end' } }, field('Password for an encrypted backup', pw), h('button', { class: 'btn primary', onclick: async () => {
        try { toast('Saved ' + await download('/api/backup/encrypted', { method: 'POST', body: { password: pw.value } })); pw.value = ''; } catch (e) { errorToast(e); }
      } }, icon('lock'), 'Encrypted backup')),
      h('p', { class: 'hint' }, 'Encrypted backups use AES-256 with a key made from your password. Without the password the file cannot be opened, so do not lose it.')),
    h('div', { class: 'card stack' }, h('h2', { style: { fontSize: '15px' } }, 'Export'),
      h('p', { class: 'sec' }, 'Open your data in Excel or another app.'),
      h('div', { class: 'btn-row' },
        h('button', { class: 'btn', onclick: async () => { try { toast('Saved ' + await download('/api/export/everything.xlsx')); } catch (e) { errorToast(e); } } }, icon('file-spreadsheet'), 'Everything (.xlsx)'),
        h('button', { class: 'btn', onclick: async () => { try { toast('Saved ' + await download('/api/export/transactions?format=csv')); } catch (e) { errorToast(e); } } }, icon('download'), 'Transactions (.csv)'),
        h('button', { class: 'btn', onclick: async () => { try { toast('Saved ' + await download('/api/export/transactions?format=json')); } catch (e) { errorToast(e); } } }, icon('download'), 'Transactions (.json)')),
      h('p', { class: 'hint' }, 'For your own layout, use a template under Templates, or Generate statement on Reports.')),
    h('div', { class: 'card stack', style: { gridColumn: '1 / -1' } }, h('h2', { style: { fontSize: '15px' } }, 'Restore from a backup'),
      h('div', { class: 'callout warn' }, icon('circle-alert'), 'Restoring replaces all current data with the backup. A safety copy of the current data is saved first in the data/backups folder. Your login stays the same.'),
      h('div', { class: 'grid-form' }, field('Backup file', file), field('Backup password', rpw), field('Confirm', confirmI, 'Type REPLACE to confirm')), err,
      h('div', null, h('button', { class: 'btn danger solid', onclick: async () => {
        err.textContent = '';
        if (!file.files[0]) { err.textContent = 'Choose a backup file'; return; }
        const fd = new FormData(); fd.append('file', file.files[0]); fd.append('password', rpw.value); fd.append('confirm', confirmI.value.trim());
        try { const r = await api.upload('/api/backup/restore', fd); toast(`Restored ${r.counts.transactions} transactions and ${r.counts.accounts} accounts`); changed(); location.hash = '#/dashboard'; } catch (e) { err.textContent = e.message; }
      } }, icon('rotate-ccw'), 'Restore')))));
}

// ---------- security ----------
async function security(body) {
  const cur = input({ type: 'password', autocomplete: 'current-password' });
  const n1 = input({ type: 'password', autocomplete: 'new-password' }), n2 = input({ type: 'password', autocomplete: 'new-password' });
  const err = h('p', { class: 'form-error' });
  const rpw = input({ type: 'password', autocomplete: 'current-password' });
  const codeBox = h('div');
  body.replaceChildren(h('div', { class: 'grid cols-2' },
    h('div', { class: 'card stack' }, h('h2', { style: { fontSize: '15px' } }, 'Change password'),
      field('Current password', cur), field('New password', n1, 'At least 8 characters'), field('Repeat new password', n2), err,
      h('div', null, h('button', { class: 'btn primary', onclick: async () => {
        err.textContent = '';
        if (n1.value !== n2.value) { err.textContent = 'New passwords do not match'; return; }
        try { await api.post('/api/auth/password', { current: cur.value, next: n1.value }); cur.value = n1.value = n2.value = ''; toast('Password changed'); } catch (e) { err.textContent = e.message; }
      } }, 'Change password'))),
    h('div', { class: 'card stack' }, h('h2', { style: { fontSize: '15px' } }, 'Recovery code'),
      h('p', { class: 'sec' }, 'Lost your code? Make a new one. The old code stops working.'), field('Password', rpw), codeBox,
      h('div', null, h('button', { class: 'btn', onclick: async () => {
        try { const r = await api.post('/api/auth/recovery', { password: rpw.value }); rpw.value = ''; codeBox.replaceChildren(h('div', { class: 'code-box' }, r.recoveryCode), h('p', { class: 'hint', style: { marginTop: '8px' } }, 'Save this code now. It will not be shown again.')); } catch (e) { errorToast(e); }
      } }, icon('key-round'), 'New recovery code'))),
    devicesCard(),
    h('div', { class: 'card stack', style: { gridColumn: '1 / -1' } }, h('h2', { style: { fontSize: '15px' } }, 'How your data is protected'),
      h('ul', { class: 'sec', style: { margin: 0, paddingLeft: '18px', lineHeight: '24px' } },
        h('li', null, 'Monei only accepts connections from this computer, plus your home network and Tailscale when Phone access is on. Anything else is refused.'),
        h('li', null, 'Five wrong passwords from one device lock that device out for 15 minutes.'),
        h('li', null, 'Your password and recovery code are stored as scrypt hashes, never as text.'),
        h('li', null, `You are signed out after ${state.settings.idle_minutes} minutes without activity (change it under General).`),
        h('li', null, 'Receipts and screenshots are read on this computer; nothing is sent to the internet.'),
        h('li', null, 'The database file is not encrypted on disk. Protect it with your Windows login, and turn on BitLocker if this PC is shared or portable. Backups can be encrypted.')))));
}

// ---------- signed-in devices ----------
function deviceName(ua) {
  if (!ua) return 'Unknown device';
  const os = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android phone' : /Windows/.test(ua) ? 'Windows PC' : /Mac OS X/.test(ua) ? 'Mac' : /Linux/.test(ua) ? 'Linux' : 'Device';
  const br = /Edg\//.test(ua) ? 'Edge' : /CriOS|Chrome\//.test(ua) ? 'Chrome' : /FxiOS|Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : '';
  return br ? `${br} on ${os}` : os;
}
function devicesCard() {
  const list = h('div', { class: 'list' }, h('p', { class: 'hint' }, 'Loading…'));
  const card = h('div', { class: 'card stack', style: { gridColumn: '1 / -1' } },
    h('div', { class: 'card-head', style: { marginBottom: 0 } }, h('h2', null, 'Signed-in devices'),
      h('div', { class: 'right' }, h('button', { class: 'btn sm', onclick: async () => {
        if (!(await confirmDialog('Sign out every other phone and browser? This one stays signed in.', { confirm: 'Sign out others' }))) return;
        try { const r = await api.post('/api/sessions/revoke-others'); toast(`Signed out ${r.revoked} other session${r.revoked === 1 ? '' : 's'}`); load(); } catch (e) { errorToast(e); }
      } }, icon('log-out'), 'Sign out other devices'))), list);
  async function load() {
    try {
      const rows = await api.get('/api/sessions');
      list.replaceChildren(...rows.map(r => h('div', { class: 'list-row' }, h('span', { class: 'cat-icon' }, icon(/iPhone|Android|iPad/.test(r.user_agent || '') ? 'smartphone' : 'monitor')),
        h('div', { class: 'grow' }, h('div', { class: 'title' }, deviceName(r.user_agent), r.current ? h('span', { class: 'badge pos', style: { marginLeft: '8px' } }, 'This device') : null),
          h('div', { class: 'meta' }, `${r.ip || 'unknown address'} · active ${new Date(r.last_seen).toLocaleString()} · signed in ${new Date(r.created_at).toLocaleString()}`)),
        r.current ? null : h('button', { class: 'btn sm ghost', onclick: async () => { try { await api.del('/api/sessions/' + r.id); toast('Signed out'); load(); } catch (e) { errorToast(e); } } }, 'Sign out'))));
    } catch (e) { list.replaceChildren(h('p', { class: 'form-error' }, e.message)); }
  }
  load();
  return card;
}

// ---------- phone access ----------
async function phone(body) {
  const st = await api.get('/api/phone-access');
  const pending = st.enabled !== st.active;
  const toggle = h('input', { type: 'checkbox', checked: st.enabled, disabled: !st.fromThisPc, 'aria-label': 'Phone access' });
  toggle.addEventListener('change', async () => {
    toggle.disabled = true;
    try {
      const r = await api.put('/api/phone-access', { enabled: toggle.checked });
      if (r.applying) { toast(r.enabled ? 'Turning phone access on…' : 'Turning phone access off…'); await new Promise(res => setTimeout(res, 1200)); }
      else if (r.restartRequired) toast('Saved. Restart Monei Finance to apply it.');
      await phone(body);
    } catch (e) { errorToast(e); toggle.checked = !toggle.checked; toggle.disabled = false; }
  });
  const status = st.active
    ? h('span', { class: 'badge pos' }, 'On: phones on your network or Tailscale can open Monei')
    : h('span', { class: 'badge' }, 'Off: only this computer can open Monei');
  const fw = st.platform !== 'win32' ? null : h('div', { class: 'card stack' },
    h('div', { class: 'card-head', style: { marginBottom: 0 } }, h('h2', null, 'Windows Firewall'),
      h('div', { class: 'right' }, st.firewall === true ? h('span', { class: 'badge pos' }, 'Rule added') : st.firewall === false ? h('span', { class: 'badge warn' }, 'Not set up') : h('span', { class: 'badge' }, 'Unknown'))),
    h('p', { class: 'sec' }, `Windows blocks phones until a firewall rule allows port ${st.port}. The rule only covers networks marked Private (your home Wi-Fi) and Tailscale, never public Wi-Fi.`),
    st.fromThisPc ? h('div', { class: 'btn-row' },
      h('button', { class: 'btn', onclick: async () => { try { const r = await api.post('/api/phone-access/firewall', { action: 'add' }); toast(r.message); } catch (e) { errorToast(e); } } }, icon('shield-check'), st.firewall ? 'Add the rule again' : 'Add firewall rule'),
      st.firewall ? h('button', { class: 'btn ghost', onclick: async () => { try { const r = await api.post('/api/phone-access/firewall', { action: 'remove' }); toast(r.message); } catch (e) { errorToast(e); } } }, 'Remove rule') : null,
      h('button', { class: 'btn ghost', onclick: () => phone(body) }, icon('refresh-cw'), 'Check again')) : null,
    h('p', { class: 'hint' }, 'The button opens a Windows permission prompt on this computer. Or run ', h('code', null, 'scripts\\allow-phone-firewall.ps1'), ' with right-click > Run with PowerShell. To undo: ', h('code', null, 'scripts\\remove-phone-firewall.ps1'), '.'));
  const urls = h('div', { class: 'card stack' },
    h('div', { class: 'card-head', style: { marginBottom: 0 } }, h('h2', null, 'Open on your phone')),
    !st.active ? h('div', { class: 'callout' }, icon('info'), 'Turn phone access on first. These addresses work once it is on.') : null,
    st.addresses.length ? h('div', { class: 'grid cols-2 qr-grid' }, st.addresses.map(a => h('div', { class: 'qr-item' },
      h('img', { src: a.qr, alt: `QR code for ${a.url}`, width: 168, height: 168, class: 'qr' }),
      h('div', { class: 'stack', style: { gap: '6px' } },
        h('strong', null, a.kind === 'tailscale' ? 'Tailscale (works away from home)' : a.likelyVirtual ? 'Virtual adapter (probably not your Wi-Fi)' : 'Same Wi-Fi'),
        h('code', { class: 'url' }, a.url),
        h('span', { class: 'hint' }, a.interface),
        h('button', { class: 'btn sm', onclick: async () => { try { await navigator.clipboard.writeText(a.url); toast('Copied'); } catch { toast(a.url); } } }, icon('copy'), 'Copy')))))
      : h('p', { class: 'sec' }, 'No network address found. Connect this computer to Wi-Fi or install Tailscale.'),
    st.addresses.some(a => a.kind === 'tailscale') ? null : h('p', { class: 'hint' }, 'Away from home: install Tailscale on this computer and your phone (same account) and a 100.x address appears here.'),
    h('p', { class: 'hint' }, 'Scan the code with your phone camera, sign in, then use Share > Add to Home Screen (iPhone) or the menu > Add to Home screen (Android).'));
  const startup = st.platform !== 'win32' ? null : h('div', { class: 'card stack' },
    h('div', { class: 'card-head', style: { marginBottom: 0 } }, h('h2', null, 'Start with Windows'),
      h('div', { class: 'right' }, st.startup ? h('span', { class: 'badge pos' }, 'On') : h('span', { class: 'badge' }, 'Off'))),
    h('p', { class: 'sec' }, 'Runs Monei in the background when you sign in, so your phone can reach it without opening anything on the PC. Logs go to data\\logs. No administrator rights needed.'),
    st.fromThisPc ? h('div', { class: 'btn-row' }, h('button', { class: 'btn', onclick: async (e) => {
      e.currentTarget.disabled = true;
      try { const r = await api.post('/api/startup', { action: st.startup ? 'remove' : 'install' }); toast(r.installed ? 'Monei will start with Windows' : 'Monei will no longer start with Windows'); await phone(body); } catch (ex) { errorToast(ex); }
    } }, icon('power'), st.startup ? 'Turn off' : 'Turn on')) : null);
  body.replaceChildren(h('div', { class: 'stack' },
    h('div', { class: 'card stack' },
      h('div', { class: 'row', style: { justifyContent: 'space-between', flexWrap: 'nowrap', alignItems: 'flex-start' } },
        h('div', { class: 'stack', style: { gap: '6px' } }, h('h2', { style: { fontSize: '15px' } }, 'Phone access'),
          h('p', { class: 'sec' }, 'Use Monei from your phone while everything stays on this computer. Only devices on your home network or your Tailscale network are accepted; the internet cannot reach it.')),
        h('label', { class: 'switch' }, toggle, h('span', { class: 'slider' }))),
      h('div', { class: 'row' }, status, pending ? h('span', { class: 'badge warn' }, 'Restart Monei Finance to apply') : null),
      !st.fromThisPc ? h('p', { class: 'hint' }, 'This can only be changed on the computer running Monei.') : null,
      h('p', { class: 'hint' }, 'Turning it on or off takes effect right away (the app briefly reconnects). Phones use plain http on your home network; over Tailscale the link is encrypted. Never forward this port on your router.')),
    h('div', { class: 'grid cols-2' }, urls, h('div', { class: 'stack' }, fw, startup)),
    h('div', { class: 'grid cols-2' }, devicesCard())));
}

// ---------- history ----------
async function history(body) {
  let offset = 0;
  const rows = [];
  const LABEL = { transactions: 'Transaction', accounts: 'Account', categories: 'Category', loans: 'Loan', loan_payments: 'Loan payment', budgets: 'Budget', goals: 'Goal', goal_contributions: 'Goal money', recurring: 'Recurring', income_sources: 'Income source', rules: 'Rule', templates: 'Template', import_mappings: 'Import layout', settings: 'Settings', backup: 'Backup' };
  const tbody = h('tbody');
  const more = h('button', { class: 'btn', onclick: () => load() }, 'Load more');
  const fmtVal = (v) => v == null ? '∅' : typeof v === 'object' ? JSON.stringify(v) : String(v);
  const diff = (a) => {
    const before = a.before ? JSON.parse(a.before) : null, after = a.after ? JSON.parse(a.after) : null;
    if (a.action === 'update' && before && after) return Object.keys(after).filter(k => k !== 'updated_at').map(k => `${k}: ${fmtVal(before[k])} → ${fmtVal(after[k])}`).join('\n');
    const o = after || before;
    if (!o) return '';
    return ['date', 'amount', 'type', 'merchant', 'name', 'pattern', 'principal'].filter(k => o[k] != null).map(k => `${k}: ${k === 'amount' || k === 'principal' ? money(o[k]) : o[k]}`).join(' · ');
  };
  const seen = new Set();
  async function load() {
    const list = await api.get('/api/history' + qs({ limit: 100, offset }));
    offset += list.length;
    for (const a of list) {
      rows.push(a);
      const canUndo = a.batch && !a.undone && ['create', 'update', 'delete', 'restore'].includes(a.action) && !seen.has(a.batch);
      if (a.batch) seen.add(a.batch);
      tbody.appendChild(h('tr', { class: 'history-row' },
        h('td', { class: 'num sec', style: { whiteSpace: 'nowrap' } }, new Date(a.ts).toLocaleString()),
        h('td', null, h('span', { class: ['badge', a.action === 'delete' || a.action === 'purge' ? 'neg' : a.action === 'create' ? 'pos' : ''] }, a.action), a.undone ? h('span', { class: 'badge', style: { marginLeft: '4px' } }, 'undone') : null),
        h('td', null, h('div', null, `${LABEL[a.entity] || a.entity}${a.entity_id ? ' #' + a.entity_id : ''}`), a.summary ? h('div', { class: 'hint' }, a.summary) : null),
        h('td', null, h('div', { class: 'diff' }, diff(a))),
        h('td', { class: 'sec' }, a.username || ''),
        h('td', { class: 'r' }, canUndo ? h('button', { class: 'btn sm', onclick: async () => { try { await api.post('/api/undo', { batch: a.batch }); toast('Undone'); changed(); } catch (e) { errorToast(e); } } }, icon('undo-2'), 'Undo') : null)));
    }
    more.hidden = list.length < 100;
  }
  body.replaceChildren(h('div', { class: 'stack' }, h('p', { class: 'sec' }, 'Every change is recorded with what it was before and after. Undo reverts a whole action, such as an import or a bulk edit.'),
    h('div', { class: 'card flush' }, h('div', { class: 'table-wrap' }, h('table', { class: 'table' }, h('thead', null, h('tr', null, h('th', null, 'When'), h('th', null, 'Action'), h('th', null, 'Record'), h('th', null, 'Change'), h('th', null, 'By'), h('th'))), tbody))), more));
  await load();
  if (!rows.length) body.replaceChildren(empty({ title: 'No history yet', text: 'Changes you make appear here.' }));
}

// ---------- trash ----------
async function trash(body) {
  const items = await api.get('/api/trash');
  if (!items.length) { body.replaceChildren(empty({ title: 'Trash is empty', text: 'Deleted transactions, accounts, loans and other records wait here so you can restore them.' })); return; }
  body.replaceChildren(h('div', { class: 'card flush' }, h('div', { class: 'table-wrap' }, h('table', { class: 'table' },
    h('thead', null, h('tr', null, h('th', null, 'Deleted'), h('th', null, 'Type'), h('th', null, 'Item'), h('th', { class: 'r' }, 'Amount'), h('th'))),
    h('tbody', null, items.map(it => h('tr', null, h('td', { class: 'num sec' }, new Date(it.deleted_at).toLocaleString()), h('td', null, it.label), h('td', null, [it.name, it.date ? fmtDate(String(it.date).slice(0, 10), 'long') : null].filter(Boolean).join(' · ') || `#${it.id}`),
      h('td', { class: 'r money' }, it.amount != null ? money(it.amount) : ''),
      h('td', { class: 'r', style: { whiteSpace: 'nowrap' } },
        h('button', { class: 'btn sm', onclick: async () => { try { await api.post('/api/trash/restore', { entity: it.entity, id: it.id }); toast('Restored'); changed(); } catch (e) { errorToast(e); } } }, icon('rotate-ccw'), 'Restore'),
        h('button', { class: 'btn ghost sm danger', onclick: async () => { if (!(await confirmDialog('Delete this permanently? This cannot be undone.', { confirm: 'Delete forever', danger: true }))) return; try { await api.post('/api/trash/purge', { entity: it.entity, id: it.id }); toast('Deleted permanently'); changed(); } catch (e) { errorToast(e); } } }, 'Delete forever')))))))));
}
void dot;
