import { api, qs, download } from '../api.js';
import { h, icon, state, money, fmtDate, empty, modal, field, toast, errorToast, dot, pct, addMonthsKey } from '../ui.js';
import { barsChart, destroyAll } from '../charts.js';

export async function render(view) {
  let period = 'month';
  let key = state.range.from.slice(0, 7);
  let custom = { from: state.range.from, to: state.range.to };
  let alive = true;
  const load = async () => {
    const p = period === 'custom' ? { period, from: custom.from, to: custom.to } : { period, key };
    const r = await api.get('/api/reports' + qs(p));
    if (!alive) return;
    destroyAll();
    draw(r, p);
  };
  const draw = (r, p) => {
    const periodSeg = h('div', { class: 'seg' }, [['month', 'Month'], ['year', 'Year'], ['custom', 'Custom']].map(([k, l]) => h('button', { class: period === k ? 'on' : '', onclick: () => { period = k; if (k === 'year') key = key.slice(0, 4); else if (k === 'month') key = (key.length === 4 ? key + '-' + state.today.slice(5, 7) : key); load(); } }, l)));
    const stepper = period === 'custom'
      ? h('div', { class: 'range' }, h('input', { type: 'date', value: custom.from, onchange: (e) => { custom.from = e.target.value; load(); } }), h('input', { type: 'date', value: custom.to, onchange: (e) => { custom.to = e.target.value; load(); } }))
      : h('div', { class: 'row' }, h('button', { class: 'btn sm icon-only', 'aria-label': 'Previous', onclick: () => { key = period === 'year' ? String(+key - 1) : addMonthsKey(key, -1); load(); } }, icon('chevron-left')),
        h('strong', { style: { minWidth: '120px', textAlign: 'center' } }, r.label), h('button', { class: 'btn sm icon-only', 'aria-label': 'Next', onclick: () => { key = period === 'year' ? String(+key + 1) : addMonthsKey(key, 1); load(); } }, icon('chevron-right')));
    const head = h('div', { class: 'page-head' }, h('div', { class: 'title' }, h('h2', null, `${period === 'year' ? 'Yearly' : period === 'month' ? 'Monthly' : ''} report`.trim().replace(/^r/, 'R')), h('p', null, r.label)),
      h('div', { class: 'actions no-print' }, periodSeg, stepper,
        h('button', { class: 'btn', onclick: () => window.print() }, icon('printer'), 'Print'),
        h('button', { class: 'btn', onclick: async () => { try { toast('Saved ' + await download('/api/reports/pdf' + qs(p))); } catch (e) { errorToast(e); } } }, icon('download'), 'PDF'),
        h('button', { class: 'btn', onclick: async () => { try { toast('Saved ' + await download('/api/bills/export?format=xlsx')); } catch (e) { errorToast(e); } } }, icon('receipt'), 'Bills plan (.xlsx)'),
        h('button', { class: 'btn', onclick: async () => { try { toast('Saved ' + await download('/api/bills/export?format=pdf')); } catch (e) { errorToast(e); } } }, icon('receipt'), 'Bills plan (PDF)'),
        h('button', { class: 'btn primary', onclick: () => statementDialog(r) }, icon('file-spreadsheet'), 'Generate statement')));
    const s = r.summary;
    const prev = r.previous;
    const cmp = (cur, old, invert) => {
      if (!prev) return '';
      const d = cur - old; if (!d) return 'Same as the previous period';
      return h('span', null, h('span', { class: (invert ? d < 0 : d > 0) ? 'pos' : 'neg' }, (d > 0 ? '+' : '−') + money(Math.abs(d))), ' vs previous');
    };
    const stats = h('div', { class: 'grid cols-4' },
      h('div', { class: 'card stat' }, h('span', { class: 'label' }, 'Income'), h('span', { class: 'figure' }, money(s.income)), h('span', { class: 'delta' }, cmp(s.income, prev?.income))),
      h('div', { class: 'card stat' }, h('span', { class: 'label' }, 'Spending'), h('span', { class: 'figure' }, money(s.expense)), h('span', { class: 'delta' }, cmp(s.expense, prev?.expense, true))),
      h('div', { class: 'card stat' }, h('span', { class: 'label' }, 'Net'), h('span', { class: ['figure', s.net < 0 ? 'neg' : ''] }, h('span', { class: 'ledger-total' }, money(s.net, { sign: true }))), h('span', { class: 'delta' }, s.income ? `Saved ${pct(Math.max(0, s.net) / s.income)} of income` : '')),
      h('div', { class: 'card stat' }, h('span', { class: 'label' }, 'Balance at end'), h('span', { class: 'figure' }, money(r.closing)), h('span', { class: 'delta' }, `Started at ${money(r.opening)}`)));
    const prevCat = new Map((prev?.byCategory || []).map(c => [c.category_id, c.amount]));
    const catTable = h('div', { class: 'card flush' }, h('div', { class: 'card-head' }, h('h2', null, 'Spending by category')),
      s.byCategory.length ? h('div', { class: 'table-wrap' }, h('table', { class: 'table' }, h('thead', null, h('tr', null, h('th', null, 'Category'), h('th', { class: 'r' }, 'Amount'), h('th', { class: 'r' }, 'Share'), prev ? h('th', { class: 'r hide-sm' }, 'Previous') : null)),
        h('tbody', null, s.byCategory.map(c => h('tr', null, h('td', null, h('span', { class: 'row', style: { gap: '8px', flexWrap: 'nowrap' } }, dot(c.color), c.name)), h('td', { class: 'r money' }, money(c.amount)), h('td', { class: 'r num sec' }, pct(c.share, 1)), prev ? h('td', { class: 'r money sec hide-sm' }, money(prevCat.get(c.category_id) || 0)) : null))),
        h('tfoot', null, h('tr', null, h('td', null, 'Total'), h('td', { class: 'r money' }, h('span', { class: 'total-cell' }, money(s.expense))), h('td', { class: 'r num' }, '100%'), prev ? h('td', { class: 'r money hide-sm' }, money(prev.expense)) : null)))) : h('div', { style: { padding: '0 20px 20px' } }, empty({ compact: true, title: 'No spending in this period' })));
    const incTable = h('div', { class: 'card flush' }, h('div', { class: 'card-head' }, h('h2', null, 'Income by source')),
      s.bySource.length ? h('div', { class: 'table-wrap' }, h('table', { class: 'table' }, h('tbody', null, s.bySource.map(x => h('tr', null, h('td', null, x.name), h('td', { class: 'r money' }, money(x.amount))))),
        h('tfoot', null, h('tr', null, h('td', null, 'Total'), h('td', { class: 'r money' }, h('span', { class: 'total-cell' }, money(s.income))))))) : h('div', { style: { padding: '0 20px 20px' } }, empty({ compact: true, title: 'No income in this period' })));
    const monthsCard = r.months.length > 1 ? h('div', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', null, 'Month by month'), h('div', { class: 'right' }, h('span', { class: 'row hint' }, dot('var(--accent)'), 'Income'), h('span', { class: 'row hint' }, dot('var(--chart-neutral-2)'), 'Spending'))),
      h('div', { class: 'chart-box' }, h('canvas', { id: 'c-months', role: 'img', 'aria-label': 'Income and spending per month' })),
      h('div', { class: 'table-wrap', style: { marginTop: '16px' } }, h('table', { class: 'table' }, h('thead', null, h('tr', null, h('th', null, 'Month'), h('th', { class: 'r' }, 'Income'), h('th', { class: 'r' }, 'Spending'), h('th', { class: 'r' }, 'Net'))),
        h('tbody', null, r.months.map(m => h('tr', null, h('td', null, fmtDate(m.month + '-01', 'month')), h('td', { class: 'r money' }, money(m.income)), h('td', { class: 'r money' }, money(m.expense)), h('td', { class: ['r money', m.net < 0 ? 'neg' : ''] }, money(m.net))))),
        h('tfoot', null, h('tr', null, h('td', null, 'Total'), h('td', { class: 'r money' }, money(s.income)), h('td', { class: 'r money' }, money(s.expense)), h('td', { class: 'r money' }, h('span', { class: 'total-cell' }, money(s.net)))))))) : null;
    const merchants = h('div', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', null, 'Top places')),
      r.topMerchants.length ? h('div', { class: 'list' }, r.topMerchants.map(m => h('div', { class: 'list-row' }, h('div', { class: 'grow' }, h('div', { class: 'title' }, m.merchant), h('div', { class: 'meta' }, `${m.n} time${m.n === 1 ? '' : 's'}`)), h('span', { class: 'amount' }, money(m.total))))) : empty({ compact: true, title: 'Nothing yet' }));
    const budgets = r.budgets && r.budgets.rows.length ? h('div', { class: 'card flush' }, h('div', { class: 'card-head' }, h('h2', null, 'Budgets')), h('div', { class: 'table-wrap' }, h('table', { class: 'table' },
      h('thead', null, h('tr', null, h('th', null, 'Category'), h('th', { class: 'r' }, 'Budget'), h('th', { class: 'r' }, 'Spent'), h('th', { class: 'r' }, 'Left'))),
      h('tbody', null, r.budgets.rows.map(b => h('tr', null, h('td', null, b.category_name), h('td', { class: 'r money' }, money(b.amount)), h('td', { class: 'r money' }, money(b.spent)), h('td', { class: ['r money', b.remaining < 0 ? 'neg' : ''] }, money(b.remaining)))))))) : null;
    view.replaceChildren(h('div', { class: 'print-only' }, h('h1', null, 'Monei Finance report'), h('p', null, r.label)), head,
      h('div', { class: 'stack' }, stats, monthsCard, h('div', { class: 'grid cols-2' }, catTable, h('div', { class: 'stack' }, incTable, merchants)), budgets));
    const c = view.querySelector('#c-months');
    if (c) requestAnimationFrame(() => barsChart(c, r.months.map(m => fmtDate(m.month + '-01', 'mon')), [{ label: 'Income', data: r.months.map(m => m.income) }, { label: 'Spending', data: r.months.map(m => m.expense) }]));
  };
  await load();
  const onRefresh = () => load().catch(errorToast);
  window.addEventListener('monei:refresh', onRefresh); window.addEventListener('monei:theme', onRefresh);
  return () => { alive = false; destroyAll(); window.removeEventListener('monei:refresh', onRefresh); window.removeEventListener('monei:theme', onRefresh); };
}

export function statementDialog(r) {
  const fmt = h('div', { class: 'seg' });
  let format = 'xlsx';
  for (const [k, l] of [['xlsx', 'Spreadsheet (.xlsx)'], ['docx', 'Document (.docx)'], ['pdf', 'PDF']]) fmt.appendChild(h('button', { type: 'button', class: k === format ? 'on' : '', onclick: (e) => { format = k; for (const b of fmt.children) b.classList.toggle('on', b === e.currentTarget); } }, l));
  const from = h('input', { class: 'input', type: 'date', value: r ? r.from : state.range.from });
  const to = h('input', { class: 'input', type: 'date', value: r ? r.to : state.range.to });
  const accBoxes = state.accounts.map(a => h('label', { class: 'check' }, h('input', { type: 'checkbox', value: a.id, checked: !a.archived }), a.name));
  const tpl = h('select', { class: 'input' }, h('option', { value: '' }, 'Standard statement columns'), state.templates.map(t => h('option', { value: t.id }, t.name)));
  const err = h('p', { class: 'form-error' });
  const m = modal({ title: 'Generate statement', size: 'wide',
    body: h('div', { class: 'stack' }, h('div', { class: 'field' }, h('span', null, 'Format'), fmt),
      h('div', { class: 'grid-form' }, field('From', from), field('To', to), field('Transaction columns', tpl, 'Your saved templates set the columns, names and formats')),
      h('div', { class: 'field' }, h('span', null, 'Accounts'), h('div', { class: 'row' }, accBoxes)),
      h('p', { class: 'hint' }, 'The spreadsheet has Summary, Transactions, Loans and Budgets sheets. Totals are live formulas, so they stay correct if you edit a row.'), err),
    foot: [h('button', { class: 'btn', onclick: () => m.close() }, 'Cancel'), h('button', { class: 'btn primary', onclick: async () => {
      err.textContent = '';
      const accounts = accBoxes.map(l => l.querySelector('input')).filter(i => i.checked).map(i => i.value);
      if (!accounts.length) { err.textContent = 'Choose at least one account'; return; }
      try { const n = await download('/api/statements/generate' + qs({ format, from: from.value, to: to.value, accounts: accounts.length === state.accounts.length ? '' : accounts.join(','), template_id: tpl.value })); m.close(); toast('Saved ' + n); }
      catch (e) { err.textContent = e.message; }
    } }, icon('download'), 'Generate')] });
}
