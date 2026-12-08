import { api, qs, download } from '../api.js';
import { h, icon, state, money, txAmount, fmtDate, empty, catIcon, toast, errorToast, changed, accountOptions, categoryOptions, confirmDialog, debounce, store, modal, field, input, centsToInput } from '../ui.js';
import { openTxForm, quickAddBar, openScreenshotFlow } from '../txform.js';

export async function render(view, { query }) {
  const saved = store('txFilters') || {};
  const f = {
    q: '', type: '', account_id: query.account || '', category_id: query.category || '', tag: query.tag || '', min: '', max: '',
    from: state.range.from, to: state.range.to, sort: 'date', dir: 'desc', limit: 100, offset: 0,
    ...(query.account || query.category || query.tag ? {} : pick(saved, ['type', 'sort', 'dir'])),
  };
  if (query.all) { f.from = ''; f.to = ''; }
  let data = null;
  const selected = new Set();
  let alive = true;

  const tableBox = h('div');
  const summary = h('div', { class: 'row hint' });
  const bulk = h('div', { class: 'bulkbar', hidden: true });

  // filters
  const qI = input({ type: 'search', placeholder: 'Merchant, notes, tag, amount', value: f.q, 'aria-label': 'Search' });
  const fromI = input({ type: 'date', value: f.from }), toI = input({ type: 'date', value: f.to });
  const typeS = h('select', { class: 'input' }, h('option', { value: '' }, 'All types'), ['expense', 'income', 'transfer'].map(t => h('option', { value: t, selected: f.type === t }, t[0].toUpperCase() + t.slice(1))));
  const accS = h('select', { class: 'input' }, accountOptions(f.account_id, { includeArchived: true, blank: 'All accounts' }));
  const catS = h('select', { class: 'input' }, h('option', { value: '' }, 'All categories'), h('option', { value: 'none', selected: f.category_id === 'none' }, 'Uncategorized'),
    h('optgroup', { label: 'Expense' }, categoryOptions('expense', f.category_id)), h('optgroup', { label: 'Income' }, categoryOptions('income', f.category_id)));
  const minI = input({ inputmode: 'decimal', placeholder: 'Min', value: f.min, money: true }), maxI = input({ inputmode: 'decimal', placeholder: 'Max', value: f.max, money: true });
  const tagS = h('select', { class: 'input' }, h('option', { value: '' }, 'Any tag'), state.tags.map(t => h('option', { value: t.tag, selected: f.tag === t.tag }, `${t.tag} (${t.count})`)));
  const apply = () => {
    Object.assign(f, { q: qI.value.trim(), from: fromI.value, to: toI.value, type: typeS.value, account_id: accS.value, category_id: catS.value, min: minI.value, max: maxI.value, tag: tagS.value, offset: 0 });
    store('txFilters', pick(f, ['type', 'sort', 'dir']));
    selected.clear(); load();
  };
  const debApply = debounce(apply, 250);
  qI.addEventListener('input', debApply);
  for (const el of [fromI, toI, typeS, accS, catS, tagS]) el.addEventListener('change', apply);
  for (const el of [minI, maxI]) el.addEventListener('input', debApply);
  const resetBtn = h('button', { class: 'btn ghost sm', type: 'button', onclick: () => {
    qI.value = ''; typeS.value = ''; accS.value = ''; catS.value = ''; minI.value = ''; maxI.value = ''; tagS.value = ''; fromI.value = state.range.from; toI.value = state.range.to; apply();
  } }, 'Reset');
  const allTime = h('button', { class: 'btn ghost sm', type: 'button', onclick: () => { fromI.value = ''; toI.value = ''; apply(); } }, 'All dates');

  const filters = h('div', { class: 'filters' },
    h('label', { class: 'field wide' }, h('span', null, 'Search'), qI),
    h('label', { class: 'field' }, h('span', null, 'From'), fromI), h('label', { class: 'field' }, h('span', null, 'To'), toI),
    h('label', { class: 'field narrow' }, h('span', null, 'Type'), typeS), h('label', { class: 'field' }, h('span', null, 'Account'), accS),
    h('label', { class: 'field' }, h('span', null, 'Category'), catS), h('label', { class: 'field narrow' }, h('span', null, 'Min'), minI),
    h('label', { class: 'field narrow' }, h('span', null, 'Max'), maxI), h('label', { class: 'field narrow' }, h('span', null, 'Tag'), tagS),
    h('div', { class: 'btn-row' }, allTime, resetBtn));

  const exportBtn = h('button', { class: 'btn', onclick: () => exportDialog(f) }, icon('download'), 'Export');
  const head = h('div', { class: 'page-head' }, h('div', { class: 'title' }, h('h2', null, 'Transactions'), h('p', null, 'Click a cell to edit it in place. Select rows to change or delete several at once.')),
    h('div', { class: 'actions' }, h('button', { class: 'btn', onclick: () => openScreenshotFlow() }, icon('scan-text'), 'From screenshot'), exportBtn, h('button', { class: 'btn primary', onclick: () => openTxForm() }, icon('plus'), 'Add')));

  view.append(head, h('div', { class: 'stack' }, quickAddBar(), h('div', { class: 'card flush' }, filters, bulk, tableBox, h('div', { class: 'pager' }, summary, h('div', { class: 'btn-row', id: 'pager-btns' })))));

  async function load() {
    const params = { ...f };
    try { data = await api.get('/api/transactions' + qs(params)); } catch (e) { errorToast(e); return; }
    if (!alive) return;
    renderTable(); renderBulk(); renderPager();
  }

  function sortHead(label, key, cls) {
    const on = f.sort === key;
    return h('th', { class: ['sortable', cls], onclick: () => { if (f.sort === key) f.dir = f.dir === 'asc' ? 'desc' : 'asc'; else { f.sort = key; f.dir = key === 'date' || key === 'amount' ? 'desc' : 'asc'; } store('txFilters', pick(f, ['type', 'sort', 'dir'])); load(); }, 'aria-sort': on ? (f.dir === 'asc' ? 'ascending' : 'descending') : 'none' },
      label, on ? icon(f.dir === 'asc' ? 'arrow-up' : 'arrow-down') : null);
  }

  function renderTable() {
    if (!data.rows.length) {
      const any = state.accounts.length;
      tableBox.replaceChildren(h('div', { style: { padding: '20px' } }, empty({
        title: any ? 'No transactions match' : 'No accounts yet',
        text: any ? 'Change the filters or dates, or add a transaction.' : 'Add an account first, then record transactions.',
        actions: any ? [h('button', { class: 'btn sm', onclick: () => openTxForm() }, 'Add transaction'), allTime.cloneNode(true)] : [h('a', { class: 'btn sm primary', href: '#/accounts' }, 'Add an account')],
      })));
      tableBox.querySelector('.empty .btn:nth-child(2)')?.addEventListener('click', () => { fromI.value = ''; toI.value = ''; apply(); });
      return;
    }
    const showRun = !!f.account_id;
    const all = h('input', { type: 'checkbox', 'aria-label': 'Select all', checked: data.rows.every(r => selected.has(r.id)), onchange: (e) => { for (const r of data.rows) e.target.checked ? selected.add(r.id) : selected.delete(r.id); renderTable(); renderBulk(); } });
    const tbody = h('tbody');
    for (const t of data.rows) tbody.appendChild(row(t, showRun));
    tableBox.replaceChildren(h('div', { class: 'table-wrap' }, h('table', { class: 'table' },
      h('thead', null, h('tr', null, h('th', { style: { width: '36px' } }, all), sortHead('Date', 'date'), sortHead('Description', 'merchant'), sortHead('Category', 'category'), sortHead('Account', 'account', 'hide-sm'),
        sortHead('Amount', 'amount', 'r'), showRun ? h('th', { class: 'r hide-sm' }, 'Balance') : null, h('th', { style: { width: '72px' } }))),
      tbody)));
  }

  function row(t, showRun) {
    const tr = h('tr', { class: selected.has(t.id) ? 'selected' : '' });
    const cb = h('input', { type: 'checkbox', 'aria-label': 'Select', checked: selected.has(t.id), onchange: (e) => { e.target.checked ? selected.add(t.id) : selected.delete(t.id); tr.classList.toggle('selected', e.target.checked); renderBulk(); } });
    const desc = h('div', { class: 'desc' }, h('span', { class: 't cell-edit', title: 'Click to edit', onclick: (e) => inlineText(e, t, 'merchant') }, t.merchant || h('span', { class: 'muted' }, '—')),
      h('span', { class: 'm' }, [t.notes, t.tags ? t.tags.split(',').map(x => '#' + x).join(' ') : null, t.loan_name ? 'Loan: ' + t.loan_name : null, t.income_source_name ? t.income_source_name : null].filter(Boolean).join(' · ')));
    const catCell = t.type === 'transfer'
      ? h('span', { class: 'row', style: { gap: '8px', flexWrap: 'nowrap' } }, h('span', { class: 'cat-icon', style: { width: '24px', height: '24px' } }, icon('arrow-left-right')), h('span', { class: 'sec' }, 'Transfer'))
      : h('span', { class: 'row cell-edit', style: { gap: '8px', flexWrap: 'nowrap' }, title: 'Click to change category', onclick: (e) => inlineCategory(e, t) }, catIcon({ icon: t.category_icon, color: t.category_color }, 24), h('span', null, t.category_name || 'Uncategorized'));
    tr.append(
      h('td', null, cb),
      h('td', { class: 'num', style: { whiteSpace: 'nowrap' } }, h('span', { class: 'cell-edit', title: 'Click to edit', onclick: (e) => inlineDate(e, t) }, fmtDate(t.date, t.date.slice(0, 4) === state.today.slice(0, 4) ? 'short' : 'long'))),
      h('td', null, desc),
      h('td', null, catCell),
      h('td', { class: 'hide-sm sec', style: { whiteSpace: 'nowrap' } }, t.type === 'transfer' ? `${t.account_name} → ${t.to_account_name}` : t.account_name),
      h('td', { class: 'r money' }, h('span', { class: 'cell-edit', title: 'Click to edit', onclick: (e) => inlineAmount(e, t) }, txAmount(t))),
      showRun ? h('td', { class: 'r money hide-sm sec' }, t.running_balance != null ? money(t.running_balance) : '') : null,
      h('td', { class: 'r', style: { whiteSpace: 'nowrap' } },
        t.attachment_id ? h('a', { class: 'btn ghost sm icon-only', href: `/api/attachments/${t.attachment_id}`, target: '_blank', rel: 'noopener', title: 'View attachment', 'aria-label': 'View attachment' }, icon('image')) : null,
        h('button', { class: 'btn ghost sm icon-only', title: 'Edit', 'aria-label': 'Edit', onclick: () => openTxForm(t) }, icon('pencil'))));
    return tr;
  }

  async function savePatch(t, patch) {
    try { const r = await api.put(`/api/transactions/${t.id}`, patch); toast('Saved', { undo: r.batch }); changed(); }
    catch (e) { errorToast(e); load(); }
  }
  function inlineInput(e, value, attrs, onDone) {
    const cell = e.currentTarget; const old = cell.cloneNode(true);
    const inp = h('input', { class: 'inline', value, ...attrs });
    cell.replaceWith(inp); inp.focus(); inp.select?.();
    let done = false;
    const finish = (save) => { if (done) return; done = true; if (save && inp.value !== value) onDone(inp.value); else inp.replaceWith(old); };
    inp.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') finish(true); if (ev.key === 'Escape') finish(false); });
    inp.addEventListener('blur', () => finish(true));
  }
  function inlineText(e, t, key) { inlineInput(e, t[key] || '', { maxlength: 120 }, (v) => savePatch(t, { [key]: v })); }
  function inlineAmount(e, t) { inlineInput(e, centsToInput(t.amount), { inputmode: 'decimal', style: { textAlign: 'right', width: '110px' } }, (v) => savePatch(t, { amount: v })); }
  function inlineDate(e, t) { inlineInput(e, t.date, { type: 'date' }, (v) => savePatch(t, { date: v })); }
  function inlineCategory(e, t) {
    const cell = e.currentTarget;
    const sel = h('select', { class: 'inline' }, categoryOptions(t.type === 'income' ? 'income' : 'expense', t.category_id));
    const old = cell.cloneNode(true);
    cell.replaceWith(sel); sel.focus();
    let done = false;
    sel.addEventListener('change', () => { done = true; savePatch(t, { category_id: Number(sel.value) }); });
    sel.addEventListener('blur', () => { if (!done) sel.replaceWith(old); });
    sel.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') { done = true; sel.replaceWith(old); } });
    old.addEventListener('click', (ev) => inlineCategory(ev, t));
  }

  function renderBulk() {
    bulk.hidden = selected.size === 0;
    if (!selected.size) return;
    const catSel = h('select', { class: 'input', style: { width: '180px', height: '30px' } }, h('option', { value: '' }, 'Set category…'), h('optgroup', { label: 'Expense' }, categoryOptions('expense')), h('optgroup', { label: 'Income' }, categoryOptions('income')));
    const accSel = h('select', { class: 'input', style: { width: '160px', height: '30px' } }, accountOptions(null, { blank: 'Move to account…' }));
    const tagI = h('input', { class: 'input', placeholder: 'Set tags', style: { width: '140px', height: '30px' } });
    const run = async (action, patch) => {
      try { const r = await api.post('/api/transactions/bulk', { ids: [...selected], action, patch }); toast(`${action === 'delete' ? 'Deleted' : 'Updated'} ${r.count} transactions`, { undo: r.batch }); selected.clear(); changed(); }
      catch (e) { errorToast(e); }
    };
    catSel.addEventListener('change', () => { if (catSel.value) run('update', { category_id: Number(catSel.value) }); });
    accSel.addEventListener('change', () => { if (accSel.value) run('update', { account_id: Number(accSel.value) }); });
    tagI.addEventListener('keydown', (e) => { if (e.key === 'Enter') run('update', { tags: tagI.value }); });
    bulk.replaceChildren(h('strong', null, `${selected.size} selected`), catSel, accSel, tagI,
      h('button', { class: 'btn sm danger', onclick: async () => { if (await confirmDialog(`Move ${selected.size} transactions to the Trash?`, { confirm: 'Delete', danger: true })) run('delete'); } }, icon('trash-2'), 'Delete'),
      h('button', { class: 'btn sm ghost', onclick: () => { selected.clear(); renderTable(); renderBulk(); } }, 'Clear selection'));
  }

  function renderPager() {
    const { total, sums } = data;
    summary.replaceChildren(h('span', null, `${total} transaction${total === 1 ? '' : 's'}`), h('span', null, '·'), h('span', null, 'In ', h('span', { class: 'money pos' }, money(sums.income))), h('span', null, 'Out ', h('span', { class: 'money' }, money(sums.expense))), h('span', null, 'Net ', h('span', { class: ['money', sums.net < 0 ? 'neg' : ''] }, money(sums.net, { sign: true }))));
    const btns = view.querySelector('#pager-btns');
    const pages = Math.ceil(total / f.limit);
    const page = Math.floor(f.offset / f.limit) + 1;
    btns.replaceChildren(pages > 1 ? h('span', null, `Page ${page} of ${pages}`) : null,
      pages > 1 ? h('button', { class: 'btn sm', disabled: page <= 1, onclick: () => { f.offset -= f.limit; load(); } }, icon('chevron-left'), 'Previous') : null,
      pages > 1 ? h('button', { class: 'btn sm', disabled: page >= pages, onclick: () => { f.offset += f.limit; load(); } }, 'Next', icon('chevron-right')) : null);
  }

  await load();
  const refresh = () => load();
  const onRange = () => { fromI.value = state.range.from; toI.value = state.range.to; apply(); };
  window.addEventListener('monei:refresh', refresh);
  window.addEventListener('monei:range', onRange);
  return () => { alive = false; window.removeEventListener('monei:refresh', refresh); window.removeEventListener('monei:range', onRange); };
}

function pick(o, keys) { const r = {}; for (const k of keys) if (o[k] !== undefined) r[k] = o[k]; return r; }

export function exportDialog(f) {
  const tplSel = h('select', { class: 'input' }, h('option', { value: '' }, 'Standard columns'), state.templates.map(t => h('option', { value: t.id }, t.name)));
  const fmt = h('select', { class: 'input' }, [['xlsx', 'Excel (.xlsx)'], ['csv', 'CSV'], ['pdf', 'PDF'], ['json', 'JSON']].map(([v, l]) => h('option', { value: v }, l)));
  const m = modal({
    title: 'Export transactions',
    body: h('div', { class: 'stack' }, h('p', { class: 'sec' }, 'Exports the transactions that match the current filters.'), h('div', { class: 'grid-form' }, field('Format', fmt), field('Template', tplSel, h('span', null, 'Make your own layout in ', h('a', { href: '#/settings/templates' }, 'Settings → Templates'))))),
    foot: [h('button', { class: 'btn', onclick: () => m.close() }, 'Cancel'), h('button', { class: 'btn primary', onclick: async () => {
      const p = { ...f, format: fmt.value, template_id: tplSel.value || undefined }; delete p.limit; delete p.offset;
      try { const n = await download('/api/export/transactions' + qs(p)); toast('Saved ' + n); m.close(); } catch (e) { errorToast(e); }
    } }, icon('download'), 'Export')],
  });
}
