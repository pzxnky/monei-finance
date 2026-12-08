import { api, qs } from '../api.js';
import { h, icon, state, money, fmtDate, empty, modal, field, input, toast, errorToast, changed, confirmDialog, centsToInput, categoryOptions, progressBar, dot, addMonthsKey, pct } from '../ui.js';

export async function render(view) {
  let month = state.range.from.slice(0, 7);
  let alive = true;
  const load = async () => {
    const b = await api.get('/api/budgets' + qs({ month }));
    if (!alive) return;
    const nav = h('div', { class: 'row' },
      h('button', { class: 'btn sm icon-only', 'aria-label': 'Previous month', onclick: () => { month = addMonthsKey(month, -1); load(); } }, icon('chevron-left')),
      h('strong', { style: { minWidth: '130px', textAlign: 'center' } }, fmtDate(month + '-01', 'month')),
      h('button', { class: 'btn sm icon-only', 'aria-label': 'Next month', onclick: () => { month = addMonthsKey(month, 1); load(); } }, icon('chevron-right')));
    const head = h('div', { class: 'page-head' }, h('div', { class: 'title' }, h('h2', null, 'Budgets'), h('p', null, 'Monthly limits per category. A budget repeats every month unless you set one for a specific month.')),
      h('div', { class: 'actions' }, nav, h('button', { class: 'btn primary', onclick: () => budgetForm(null, month) }, icon('plus'), 'Set budget')));
    if (!b.rows.length) {
      view.replaceChildren(head, empty({ title: 'No budgets yet', text: 'Pick the categories you want to keep an eye on, like Food & dining or Transport, and give each a monthly limit. You can also type "set food budget 5000" in Ask.', actions: [h('button', { class: 'btn primary', onclick: () => budgetForm(null, month) }, 'Set a budget')] }));
      return;
    }
    const left = b.remaining;
    const stats = h('div', { class: 'grid cols-3' },
      h('div', { class: 'card stat' }, h('span', { class: 'label' }, 'Budgeted'), h('span', { class: 'figure' }, money(b.total)), h('span', { class: 'delta' }, `${b.rows.length} categor${b.rows.length === 1 ? 'y' : 'ies'}`)),
      h('div', { class: 'card stat' }, h('span', { class: 'label' }, 'Spent in budgeted categories'), h('span', { class: 'figure' }, money(b.spent)), h('span', { class: 'delta' }, b.total ? `${pct(b.spent / b.total)} of budget` : '')),
      h('div', { class: 'card stat' }, h('span', { class: 'label' }, left >= 0 ? 'Left to spend' : 'Over budget'), h('span', { class: ['figure', left < 0 ? 'neg' : ''] }, h('span', { class: 'ledger-total' }, money(Math.abs(left)))), h('span', { class: 'delta' }, b.unbudgetedSpent ? `Plus ${money(b.unbudgetedSpent)} spent outside budgets` : 'All spending is budgeted')));
    const table = h('div', { class: 'card flush' }, h('div', { class: 'table-wrap' }, h('table', { class: 'table' },
      h('thead', null, h('tr', null, h('th', null, 'Category'), h('th', { class: 'r' }, 'Budget'), h('th', { class: 'r' }, 'Spent'), h('th', { class: 'r' }, 'Left'), h('th', { style: { width: '28%' }, class: 'hide-sm' }, 'Progress'), h('th'))),
      h('tbody', null, b.rows.map(r => h('tr', null,
        h('td', null, h('span', { class: 'row', style: { gap: '8px', flexWrap: 'nowrap' } }, dot(r.color), h('a', { href: `#/transactions?category=${r.category_id}`, style: { color: 'inherit' } }, r.category_name), r.repeats ? null : h('span', { class: 'badge' }, 'This month only'))),
        h('td', { class: 'r money' }, money(r.amount)), h('td', { class: 'r money' }, money(r.spent)),
        h('td', { class: ['r money', r.remaining < 0 ? 'neg' : ''] }, money(r.remaining)),
        h('td', { class: 'hide-sm' }, progressBar(r.pct)),
        h('td', { class: 'r' }, h('button', { class: 'btn ghost sm icon-only', 'aria-label': `Edit ${r.category_name} budget`, onclick: () => budgetForm(r, month) }, icon('pencil')))))),
      h('tfoot', null, h('tr', null, h('td', null, 'Total'), h('td', { class: 'r money' }, money(b.total)), h('td', { class: 'r money' }, money(b.spent)), h('td', { class: ['r money', left < 0 ? 'neg' : ''] }, h('span', { class: 'total-cell' }, money(left))), h('td', { class: 'hide-sm' }), h('td'))))));
    view.replaceChildren(head, h('div', { class: 'stack' }, stats, table));
  };
  await load();
  const onRefresh = () => load().catch(errorToast);
  window.addEventListener('monei:refresh', onRefresh);
  return () => { alive = false; window.removeEventListener('monei:refresh', onRefresh); };
}

function budgetForm(row, month) {
  const cat = h('select', { class: 'input', disabled: !!row }, categoryOptions('expense', row?.category_id));
  const amount = input({ inputmode: 'decimal', money: true, value: row ? centsToInput(row.amount) : '' });
  const every = h('input', { type: 'checkbox', checked: row ? row.repeats : true });
  const err = h('p', { class: 'form-error' });
  const m = modal({
    title: row ? `${row.category_name} budget` : 'Set budget',
    body: h('div', { class: 'stack' }, h('div', { class: 'grid-form' }, field('Category', cat), field('Monthly amount', amount)),
      h('label', { class: 'check' }, every, `Repeat every month (otherwise only ${fmtDate(month + '-01', 'month')})`), err),
    foot: [row ? h('button', { class: 'btn danger left', onclick: async () => {
      if (!(await confirmDialog(`Remove the ${row.category_name} budget${row.repeats ? '' : ' for this month'}?`, { confirm: 'Remove', danger: true }))) return;
      try { const r = await api.del(`/api/budgets/${row.id}`); m.close(); toast('Budget removed', { undo: r.batch }); changed(); } catch (e) { errorToast(e); }
    } }, icon('trash-2'), 'Remove') : null, h('button', { class: 'btn', onclick: () => m.close() }, 'Cancel'), h('button', { class: 'btn primary', onclick: async () => {
      try {
        const r = await api.put('/api/budgets', { category_id: Number(cat.value), month: every.checked ? null : month, amount: amount.value });
        m.close(); toast('Budget saved', { undo: r.batch }); changed();
      } catch (e) { err.textContent = e.message; }
    } }, 'Save')],
  });
}
