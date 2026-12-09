import { api } from '../api.js';
import { h, icon, state, money, fmtDate, relDay, empty, modal, field, input, toast, errorToast, changed, confirmDialog, centsToInput, accountOptions, categoryOptions, FREQ_LABELS, today } from '../ui.js';

export async function render(view) {
  let alive = true;
  const load = async () => {
    const list = await api.get('/api/recurring');
    if (!alive) return;
    const head = h('div', { class: 'page-head' }, h('div', { class: 'title' }, h('h2', null, 'Bills & recurring'), h('p', null, 'Subscriptions, rent, load and anything that repeats. Choose to be reminded or to record it automatically.')),
      h('div', { class: 'actions' }, h('button', { class: 'btn primary', onclick: () => recurringForm() }, icon('plus'), 'Add recurring')));
    if (!list.length) {
      view.replaceChildren(head, empty({ title: 'Nothing recurring yet', text: 'Add bills like Netflix, Meralco or rent so they show under Coming up on the dashboard. Allowance and salary schedules live under Income.', actions: [h('button', { class: 'btn primary', onclick: () => recurringForm() }, 'Add a bill')] }));
      return;
    }
    const active = list.filter(r => r.active), done = list.filter(r => !r.active);
    const monthly = active.reduce((s, r) => s + (r.type === 'expense' ? perMonth(r) : 0), 0);
    const rows = (arr) => h('div', { class: 'card flush' }, h('div', { class: 'table-wrap' }, h('table', { class: 'table' },
      h('thead', null, h('tr', null, h('th', null, 'Name'), h('th', { class: 'r' }, 'Amount'), h('th', null, 'Repeats'), h('th', null, 'Next'), h('th', { class: 'hide-sm' }, 'Account'), h('th', { class: 'r' }))),
      h('tbody', null, arr.map(r => h('tr', null,
        h('td', null, h('div', { class: 'desc' }, h('span', { class: 't' }, r.name), h('span', { class: 'm' }, [r.category_name, r.mode === 'auto' ? 'records automatically' : 'reminder'].filter(Boolean).join(' · ')))),
        h('td', { class: ['r money', r.type === 'income' ? 'pos' : ''] }, (r.type === 'income' ? '+' : r.type === 'expense' ? '−' : '') + money(r.amount)),
        h('td', { class: 'sec' }, freqLabel(r)),
        h('td', null, r.active ? h('span', { class: r.next_date < state.today ? 'neg' : '' }, relDay(r.next_date), r.next_date < state.today ? ' · overdue' : '') : h('span', { class: 'muted' }, 'Ended')),
        h('td', { class: 'hide-sm sec' }, r.account_name || ''),
        h('td', { class: 'r', style: { whiteSpace: 'nowrap' } },
          r.active && r.mode === 'remind' ? h('button', { class: 'btn sm', onclick: () => act(r, 'record') }, icon('check'), 'Record') : null,
          r.active ? h('button', { class: 'btn ghost sm', onclick: () => act(r, 'skip') }, 'Skip') : null,
          h('button', { class: 'btn ghost sm icon-only', 'aria-label': `Edit ${r.name}`, onclick: () => recurringForm(r) }, icon('pencil')))))))));
    view.replaceChildren(head, h('div', { class: 'stack' },
      h('div', { class: 'grid cols-3' }, h('div', { class: 'card stat' }, h('span', { class: 'label' }, 'Recurring spending per month'), h('span', { class: 'figure' }, money(monthly)), h('span', { class: 'delta' }, 'Yearly and weekly items converted to a month'))),
      rows(active), done.length ? h('h3', { class: 'section-title sec' }, 'Ended') : null, done.length ? rows(done) : null));
  };
  const act = async (r, what) => {
    try { const res = await api.post(`/api/recurring/${r.id}/${what}`, {}); toast(what === 'record' ? `Recorded ${r.name} for ${fmtDate(r.next_date, 'long')}` : `Skipped ${fmtDate(r.next_date, 'long')}`, { undo: res.batch }); changed(); } catch (e) { errorToast(e); }
  };
  await load();
  const onRefresh = () => load().catch(errorToast);
  window.addEventListener('monei:refresh', onRefresh);
  return () => { alive = false; window.removeEventListener('monei:refresh', onRefresh); };
}

function perMonth(r) {
  const n = r.interval || 1;
  switch (r.frequency) {
    case 'daily': return Math.round(r.amount * 365 / 12 / n);
    case 'weekly': return Math.round(r.amount * 52 / 12 / n);
    case 'biweekly': return Math.round(r.amount * 26 / 12 / n);
    case 'monthly': return Math.round(r.amount / n);
    case 'yearly': return Math.round(r.amount / 12 / n);
    case 'custom': return Math.round(r.amount * 365 / 12 / n);
  }
  return 0;
}
function freqLabel(r) {
  if (r.frequency === 'custom') return `Every ${r.interval} days`;
  if ((r.interval || 1) > 1) return `Every ${r.interval} ${({ daily: 'days', weekly: 'weeks', biweekly: 'fortnights', monthly: 'months', yearly: 'years' })[r.frequency]}`;
  return FREQ_LABELS[r.frequency];
}

export function recurringForm(r = {}) {
  const editing = !!r.id;
  let type = r.type || 'expense';
  const name = input({ value: r.name || '', placeholder: 'e.g. Netflix, Rent, Meralco', maxlength: 80 });
  const typeSel = h('select', { class: 'input' }, [['expense', 'Expense'], ['income', 'Income'], ['transfer', 'Transfer']].map(([k, v]) => h('option', { value: k, selected: type === k }, v)));
  const amount = input({ inputmode: 'decimal', money: true, value: r.amount ? centsToInput(r.amount) : '' });
  const acc = h('select', { class: 'input' }, accountOptions(r.account_id || state.settings.default_account_id));
  const to = h('select', { class: 'input' }, accountOptions(r.to_account_id));
  const cat = h('select', { class: 'input' });
  const freq = h('select', { class: 'input' }, Object.entries(FREQ_LABELS).filter(([k]) => k !== 'none').map(([k, v]) => h('option', { value: k, selected: (r.frequency || 'monthly') === k }, v)));
  const interval = input({ type: 'number', min: 1, max: 365, value: r.interval || 1 });
  const start = input({ type: 'date', value: r.start_date || today() });
  const next = input({ type: 'date', value: r.next_date || '' });
  const end = input({ type: 'date', value: r.end_date || '' });
  const mode = h('select', { class: 'input' }, [['remind', 'Remind me'], ['auto', 'Record automatically']].map(([k, v]) => h('option', { value: k, selected: (r.mode || 'remind') === k }, v)));
  const active = h('input', { type: 'checkbox', checked: r.active !== 0 });
  const err = h('p', { class: 'form-error' });
  const sync = () => {
    type = typeSel.value;
    cat.replaceChildren(...categoryOptions(type === 'income' ? 'income' : 'expense', r.category_id));
    to.closest('.field').hidden = type !== 'transfer'; cat.closest('.field').hidden = type === 'transfer';
  };
  typeSel.addEventListener('change', sync);
  const m = modal({
    title: editing ? `Edit ${r.name}` : 'Add recurring item', size: 'wide',
    body: h('div', { class: 'stack' }, h('div', { class: 'grid-form' }, field('Name', name), field('Type', typeSel), field('Amount', amount), field('Account', acc), field('To account', to), field('Category', cat),
      field('Repeats', freq), field('Every', interval, 'Number of days for "Every N days", otherwise 1 = every period'), field('Starts', start), editing ? field('Next date', next) : null, field('Ends (optional)', end), field('When due', mode)),
      editing ? h('label', { class: 'check' }, active, 'Active') : null, err),
    foot: [editing ? h('button', { class: 'btn danger left', onclick: async () => {
      if (!(await confirmDialog(`Delete ${r.name}? Transactions it already recorded stay.`, { confirm: 'Delete', danger: true }))) return;
      try { const res = await api.del(`/api/recurring/${r.id}`); m.close(); toast('Moved to Trash', { undo: res.batch }); changed(); } catch (e) { errorToast(e); }
    } }, icon('trash-2'), 'Delete') : null, h('button', { class: 'btn', onclick: () => m.close() }, 'Cancel'), h('button', { class: 'btn primary', onclick: async () => {
      const b = { name: name.value, type, amount: amount.value, account_id: Number(acc.value), to_account_id: type === 'transfer' ? Number(to.value) : null, category_id: type === 'transfer' ? null : Number(cat.value) || null,
        merchant: name.value, frequency: freq.value, interval: Number(interval.value) || 1, start_date: start.value, end_date: end.value || null, mode: mode.value };
      if (editing) { b.next_date = next.value || undefined; b.active = active.checked; }
      try { const res = editing ? await api.put(`/api/recurring/${r.id}`, b) : await api.post('/api/recurring', b); m.close(); toast('Saved', { undo: res.batch }); changed(); } catch (e) { err.textContent = e.message; }
    } }, 'Save')],
  });
  sync();
}
