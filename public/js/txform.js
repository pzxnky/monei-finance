// Transaction form (add / edit), quick-add bar and the screenshot -> OCR -> review flow.
import { api } from './api.js';
import { h, icon, modal, state, field, input, toast, errorToast, changed, accountOptions, categoryOptions, money, centsToInput, today, confirmDialog, debounce, fmtDate, catOf, accOf } from './ui.js';

function seg(options, value, onChange) {
  const wrap = h('div', { class: 'seg', role: 'tablist' });
  const set = (v) => { value = v; for (const b of wrap.children) { b.classList.toggle('on', b.dataset.v === v); b.setAttribute('aria-selected', b.dataset.v === v); } onChange(v); };
  for (const [v, label] of options) wrap.appendChild(h('button', { type: 'button', role: 'tab', 'data-v': v, class: v === value ? 'on' : '', onclick: () => set(v) }, label));
  wrap.set = set;
  return wrap;
}

/**
 * Open the add/edit form. existing: a transaction row (edit). prefill: values for a new one.
 * opts.attachment: {id} to attach; opts.title
 */
export function openTxForm(existing = null, prefill = {}, opts = {}) {
  if (!state.accounts.length) {
    const m = modal({ title: 'Add an account first', body: h('p', null, 'Transactions belong to an account such as Cash, GCash or your bank. Create one, then add transactions.'), foot: [h('button', { class: 'btn primary', onclick: () => { m.close(); location.hash = '#/accounts'; } }, 'Go to accounts')] });
    return;
  }
  const v = { type: 'expense', date: today(), account_id: state.settings.default_account_id || state.accounts.find(a => !a.archived)?.id, ...(existing || {}), ...prefill };
  let type = v.type;
  let userPickedCategory = !!(existing || prefill.category_id);
  const err = h('p', { class: 'form-error', role: 'alert' });

  const amount = input({ name: 'amount', inputmode: 'decimal', money: true, required: true, placeholder: '0.00', value: v.amount != null ? centsToInput(v.amount) : '', autocomplete: 'off', 'aria-label': 'Amount' });
  const date = input({ name: 'date', type: 'date', required: true, value: v.date });
  const account = h('select', { class: 'input', name: 'account_id' }, accountOptions(v.account_id));
  const toAccount = h('select', { class: 'input', name: 'to_account_id' }, accountOptions(v.to_account_id || state.accounts.find(a => a.id !== Number(v.account_id))?.id));
  const category = h('select', { class: 'input', name: 'category_id', onchange: () => { userPickedCategory = true; } });
  const merchant = input({ name: 'merchant', value: v.merchant || '', placeholder: 'e.g. Jollibee, Grab, Meralco', autocomplete: 'off', maxlength: 120 });
  const source = h('select', { class: 'input', name: 'income_source_id' }, h('option', { value: '' }, 'None'), state.sources.map(s => h('option', { value: s.id, selected: s.id === Number(v.income_source_id) }, s.name)));
  const notes = h('textarea', { class: 'input', name: 'notes', rows: 2, maxlength: 4000 }, v.notes || '');
  const tags = input({ name: 'tags', value: (v.tags || '').split(',').filter(Boolean).join(', '), placeholder: 'comma separated', list: 'tag-list' });
  const tagList = h('datalist', { id: 'tag-list' }, state.tags.map(t => h('option', { value: t.tag })));
  let attachmentId = opts.attachment?.id ?? v.attachment_id ?? null;
  const attachBox = h('div', { class: 'row' });
  const renderAttach = () => {
    attachBox.replaceChildren(
      attachmentId ? h('a', { href: `/api/attachments/${attachmentId}`, target: '_blank', rel: 'noopener', class: 'btn sm' }, icon('image'), 'View attachment') : null,
      attachmentId ? h('button', { type: 'button', class: 'btn sm ghost', onclick: () => { attachmentId = null; renderAttach(); } }, 'Remove') : null,
      h('label', { class: 'btn sm' }, icon('upload'), attachmentId ? 'Replace' : 'Attach a file', h('input', { type: 'file', accept: 'image/*,application/pdf', hidden: true, onchange: async (e) => {
        const f = e.target.files[0]; if (!f) return;
        const fd = new FormData(); fd.append('file', f);
        try { const r = await api.upload('/api/attachments', fd); attachmentId = r.id; renderAttach(); } catch (ex) { errorToast(ex); }
      } })));
  };
  renderAttach();

  const fillCategories = () => {
    const kind = type === 'income' ? 'income' : 'expense';
    const cur = Number(category.value) || Number(v.category_id);
    category.replaceChildren(...categoryOptions(kind, cur));
    if (catOf(cur)?.kind !== kind) category.value = category.options[0]?.value || '';
  };
  const suggest = debounce(async () => {
    if (userPickedCategory || type === 'transfer' || !merchant.value.trim()) return;
    try { const r = await api.post('/api/categorize', { text: merchant.value + ' ' + notes.value, kind: type }); if (r.category_id && !userPickedCategory) category.value = r.category_id; } catch { /* ignore */ }
  }, 250);
  merchant.addEventListener('input', suggest);

  const rows = {};
  const typeSeg = seg([['expense', 'Expense'], ['income', 'Income'], ['transfer', 'Transfer']], type, (t) => {
    type = t; fillCategories();
    rows.to.hidden = t !== 'transfer'; rows.cat.hidden = t === 'transfer'; rows.src.hidden = t !== 'income';
    rows.acc.querySelector('span').textContent = t === 'transfer' ? 'From account' : t === 'income' ? 'To account' : 'Account';
    rows.merch.querySelector('span').textContent = t === 'income' ? 'From / description' : t === 'transfer' ? 'Description' : 'Merchant / description';
    suggest();
  });

  // quick-add line inside the form: "lunch 250 yesterday gcash" fills the fields
  const quick = input({ placeholder: 'Type it: "lunch 250 yesterday from gcash"', 'aria-label': 'Quick fill', autocomplete: 'off' });
  quick.addEventListener('keydown', async (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    try {
      const r = await api.post('/api/chat', { text: quick.value });
      const a = r.action;
      if (!a || (a.intent !== 'add_transaction' && a.intent !== 'transfer')) { toast(r.text || 'Could not read that as a transaction', { error: true }); return; }
      typeSeg.set(a.intent === 'transfer' ? 'transfer' : a.type);
      amount.value = centsToInput(a.amount); date.value = a.date; if (a.account_id) account.value = a.account_id;
      if (a.to_account_id) toAccount.value = a.to_account_id;
      if (a.category_id) { category.value = a.category_id; userPickedCategory = true; }
      if (a.merchant) merchant.value = a.merchant;
      if (a.income_source_id) source.value = a.income_source_id;
      quick.value = ''; amount.focus();
    } catch (ex) { errorToast(ex); }
  });

  rows.acc = field('Account', account);
  rows.to = field('To account', toAccount);
  rows.cat = field('Category', category);
  rows.merch = field('Merchant / description', merchant);
  rows.src = field('Income source', source, 'Links this money to Allowance, Salary and so on');
  const form = h('form', { class: 'stack', novalidate: true, onsubmit: (e) => { e.preventDefault(); save(); } },
    existing ? null : quick,
    h('div', { class: 'row' }, typeSeg),
    h('div', { class: 'grid-form' },
      field('Amount', amount), field('Date', date), rows.acc, rows.to, rows.cat, rows.src, h('div', { class: 'full' }, rows.merch),
      field('Notes', notes, null, 'full'), field('Tags', tags), h('div', { class: 'field' }, h('span', null, 'Attachment'), attachBox)),
    tagList, err);
  typeSeg.set(type);

  async function save(force = false) {
    err.textContent = '';
    const body = {
      type, amount: amount.value, date: date.value, account_id: account.value, merchant: merchant.value, notes: notes.value, tags: tags.value,
      attachment_id: attachmentId,
    };
    if (type === 'transfer') body.to_account_id = toAccount.value; else { body.category_id = category.value; body.to_account_id = null; }
    body.income_source_id = type === 'income' ? (source.value || null) : null;
    if (opts.source) body.source = opts.source;
    if (!body.amount) { err.textContent = 'Enter an amount'; amount.focus(); return; }
    try {
      if (!force && !existing) {
        const d = await api.post('/api/transactions/check-duplicate', { date: body.date, amount: body.amount, type, merchant: body.merchant });
        if (d.duplicates.length) {
          const ok = await confirmDialog(`A ${type} of ${money(d.duplicates[0].amount)} on ${fmtDate(d.duplicates[0].date, 'long')}${d.duplicates[0].merchant ? ' at ' + d.duplicates[0].merchant : ''} already exists.`, { title: 'Possible duplicate', confirm: 'Save anyway' });
          if (!ok) return;
        }
      }
      const r = existing ? await api.put(`/api/transactions/${existing.id}`, body) : await api.post('/api/transactions', body);
      m.close();
      toast(existing ? 'Transaction updated' : `Saved ${type} of ${money(r.row.amount)}`, { undo: r.batch });
      changed();
      if (opts.onSaved) opts.onSaved(r.row);
    } catch (ex) { err.textContent = ex.message; }
  }

  const foot = [
    existing ? h('button', { class: 'btn danger left', type: 'button', onclick: async () => {
      if (!(await confirmDialog('Move this transaction to the Trash? You can restore it later.', { confirm: 'Delete', danger: true }))) return;
      try { const r = await api.del(`/api/transactions/${existing.id}`); m.close(); toast('Moved to Trash', { undo: r.batch }); changed(); } catch (ex) { errorToast(ex); }
    } }, icon('trash-2'), 'Delete') : h('span', { class: 'hint left hide-sm' }, h('kbd', null, 'Enter'), ' to save'),
    h('button', { class: 'btn', type: 'button', onclick: () => m.close() }, 'Cancel'),
    h('button', { class: 'btn primary', type: 'button', onclick: () => save() }, existing ? 'Save changes' : 'Save'),
  ];
  const m = modal({ title: opts.title || (existing ? 'Edit transaction' : 'Add transaction'), body: form, foot, size: 'wide' });
  form.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.tagName === 'INPUT' && e.target !== quick) { e.preventDefault(); save(); } });
  setTimeout(() => (existing ? amount : quick).focus(), 40);
  return m;
}

/** Quick-add bar used on the dashboard and transactions page: parse -> preview -> save with undo. */
export function quickAddBar() {
  const preview = h('div', { class: 'row', hidden: true });
  const inp = input({ placeholder: 'Quick add: "lunch 250 food", "salary 30000", "grab 180 yesterday gcash"', 'aria-label': 'Quick add', autocomplete: 'off' });
  let pending = null;
  const reset = () => { pending = null; preview.hidden = true; preview.replaceChildren(); };
  inp.addEventListener('input', reset);
  inp.addEventListener('keydown', async (e) => {
    if (e.key === 'Escape') { reset(); return; }
    if (e.key !== 'Enter' || !inp.value.trim()) return;
    e.preventDefault();
    if (pending) { commit(); return; }
    try {
      const r = await api.post('/api/chat', { text: inp.value });
      if (r.kind !== 'confirm' || !['add_transaction', 'transfer'].includes(r.action.intent)) {
        preview.hidden = false;
        preview.replaceChildren(h('span', { class: 'hint' }, r.kind === 'confirm' ? 'That is a command, not a transaction. Use the Ask panel for it.' : (r.text || 'Could not read that') + ' Try "lunch 250" or "salary 30000".'));
        return;
      }
      pending = r.action;
      const a = r.action;
      preview.hidden = false;
      preview.replaceChildren(
        h('span', { class: 'badge' }, a.intent === 'transfer' ? 'Transfer' : a.type === 'income' ? 'Income' : 'Expense'),
        h('span', { class: 'money' }, money(a.amount)),
        h('span', { class: 'sec' }, [a.merchant, a.category_id ? catOf(a.category_id)?.name : null, accOf(a.account_id)?.name + (a.to_account_id ? ' → ' + accOf(a.to_account_id)?.name : ''), fmtDate(a.date, 'day')].filter(Boolean).join(' · ')),
        r.warning ? h('span', { class: 'badge warn' }, 'Possible duplicate') : null,
        h('span', { style: { marginLeft: 'auto' }, class: 'btn-row' },
          h('button', { class: 'btn sm', type: 'button', onclick: () => { const p = pending; reset(); inp.value = ''; openTxForm(null, { type: p.intent === 'transfer' ? 'transfer' : p.type, amount: p.amount, date: p.date, account_id: p.account_id, to_account_id: p.to_account_id, category_id: p.category_id, merchant: p.merchant, income_source_id: p.income_source_id }); } }, 'Edit'),
          h('button', { class: 'btn sm primary', type: 'button', onclick: commit }, 'Save')));
    } catch (ex) { errorToast(ex); }
  });
  async function commit() {
    if (!pending) return;
    try { const r = await api.post('/api/chat/execute', { action: pending }); toast(r.text, { undo: r.batch }); inp.value = ''; reset(); changed(); } catch (ex) { errorToast(ex); }
  }
  return h('div', { class: 'card', style: { padding: '12px 16px' } }, h('div', { class: 'row', style: { flexWrap: 'nowrap' } }, icon('plus', 'muted'), inp, h('span', { class: 'hint hide-sm', style: { whiteSpace: 'nowrap' } }, h('kbd', null, 'Enter'))), preview);
}

// ---------- screenshots ----------

/** Pick / paste / drop an image, OCR it locally, then show the review screen. */
export function openScreenshotFlow(file) {
  if (file) return runOcr(file);
  const picker = h('input', { type: 'file', accept: 'image/*', hidden: true, onchange: (e) => { const f = e.target.files[0]; if (f) { m.close(); runOcr(f); } } });
  const drop = h('div', { class: 'drop', tabindex: '0', role: 'button', onclick: () => picker.click(), onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') picker.click(); } },
    icon('image'), h('strong', null, 'Choose a receipt or screenshot'), h('span', { class: 'hint' }, 'or drop it here, or press Ctrl+V to paste'), picker);
  drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('over'); const f = e.dataTransfer.files[0]; if (f) { m.close(); runOcr(f); } });
  const onPaste = (e) => { const f = [...(e.clipboardData?.files || [])].find(x => x.type.startsWith('image/')); if (f) { e.preventDefault(); e.stopPropagation(); m.close(); runOcr(f); } };
  document.addEventListener('paste', onPaste, true);
  // on phones: one button opens the camera, the other the photo gallery
  const camera = h('input', { type: 'file', accept: 'image/*', capture: 'environment', hidden: true, onchange: (e) => { const f = e.target.files[0]; if (f) { m.close(); runOcr(f); } } });
  const phoneButtons = h('div', { class: 'btn-row phone-only' },
    h('label', { class: 'btn primary grow-btn' }, icon('camera'), 'Take a photo', camera),
    h('button', { class: 'btn grow-btn', type: 'button', onclick: () => picker.click() }, icon('image'), 'Choose from gallery'));
  const m = modal({ title: 'Add from a screenshot', body: h('div', { class: 'stack' }, phoneButtons, drop, h('p', { class: 'hint' }, 'Works with receipts and GCash, Maya or bank app screenshots. Text is read on your computer; you review everything before it is saved.')), onClose: () => document.removeEventListener('paste', onPaste, true) });
}

async function runOcr(file) {
  if (!file.type.startsWith('image/')) { toast('That is not an image. For statements use Import.', { error: true }); return; }
  const status = h('p', { class: 'sec' }, 'Reading the image on this computer… the first time takes a few seconds.');
  const wait = modal({ title: 'Reading screenshot', body: h('div', { class: 'stack' }, status, h('div', { class: 'bar' }, h('i', { style: { width: '35%' } }))) });
  const fd = new FormData(); fd.append('file', file, file.name || 'screenshot.png');
  let r;
  try { r = await api.upload('/api/ocr', fd); } catch (ex) { wait.close(); errorToast(ex); return; }
  wait.close();
  openReview(r);
}

function openReview(r) {
  const s = r.suggestion;
  const img = h('img', { src: `/api/attachments/${r.attachment_id}`, alt: 'Uploaded screenshot' });
  const chips = h('div', { class: 'amount-chips' });
  const amountI = () => m.el.querySelector('[name=amount]');
  const dateI = () => m.el.querySelector('[name=date]');
  const renderChips = () => {
    chips.replaceChildren(...(s.amounts || []).map(a => h('button', { type: 'button', class: ['chip', amountI() && Number((amountI().value || '').replace(/,/g, '')) * 100 === a.cents ? 'on' : ''], title: a.label, onclick: () => { amountI().value = centsToInput(a.cents); renderChips(); } }, money(a.cents))));
  };
  const dateChips = h('div', { class: 'amount-chips' }, (s.dates || []).map(d => h('button', { type: 'button', class: 'chip', onclick: () => { dateI().value = d; } }, fmtDate(d, 'long'))));
  const textBox = h('details', null, h('summary', { class: 'hint' }, 'Show the text that was read'), h('div', { class: 'ocr-text' }, r.text || '(no text found)'));
  const left = h('div', { class: 'stack' }, h('div', { class: 'shot' }, img), textBox);
  const notes = [s.reference ? `Ref ${s.reference}` : null].filter(Boolean).join(' ');
  // reuse the full form inside a review layout
  const m = openTxForm(null, { type: s.type || 'expense', amount: s.amount, date: s.date, account_id: s.account_id || undefined, category_id: s.category_id, merchant: s.merchant, notes }, { attachment: { id: r.attachment_id }, title: 'Review before saving', source: 'ocr' });
  if (!m) return;
  m.el.classList.add('xwide');
  const body = m.body;
  const form = body.firstChild;
  const right = h('div', { class: 'stack' },
    h('div', { class: 'callout' }, icon('info'), (s.amount ? 'Check the amount, date and description. Nothing is saved until you press Save.' : 'No amount was found. Type it in, or pick one below.')),
    (s.amounts || []).length ? h('div', { class: 'field' }, h('span', null, 'Amounts found'), chips) : null,
    (s.dates || []).length > 1 ? h('div', { class: 'field' }, h('span', null, 'Dates found'), dateChips) : null,
    form);
  body.replaceChildren(h('div', { class: 'review' }, left, right));
  renderChips();
  amountI().addEventListener('input', renderChips);
}
