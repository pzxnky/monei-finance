import { api } from '../api.js';
import { h, icon, state, money, moneyEl, empty, modal, field, input, toast, errorToast, changed, confirmDialog, centsToInput, ACCOUNT_KINDS, ACCOUNT_ICONS, today } from '../ui.js';

export async function render(view) {
  const draw = () => {
    const accs = state.accounts;
    const active = accs.filter(a => !a.archived), archived = accs.filter(a => a.archived);
    const total = accs.reduce((s, a) => s + a.balance, 0);
    const assets = accs.filter(a => a.balance > 0).reduce((s, a) => s + a.balance, 0);
    const debt = accs.filter(a => a.balance < 0).reduce((s, a) => s - a.balance, 0);
    const head = h('div', { class: 'page-head' }, h('div', { class: 'title' }, h('h2', null, 'Accounts'), h('p', null, 'Where your money lives. Balances are calculated from the opening balance and every transaction.')),
      h('div', { class: 'actions' }, h('button', { class: 'btn primary', onclick: () => accountForm() }, icon('plus'), 'Add account')));
    if (!accs.length) {
      view.replaceChildren(head, empty({ title: 'No accounts yet', text: 'Add each place you keep money: cash in your wallet, GCash or Maya, a bank account. Enter what is in it today as the opening balance.', actions: [h('button', { class: 'btn primary', onclick: () => accountForm({ name: 'Cash', kind: 'cash' }) }, 'Add Cash'), h('button', { class: 'btn', onclick: () => accountForm({ name: 'GCash', kind: 'ewallet' }) }, 'Add GCash'), h('button', { class: 'btn', onclick: () => accountForm() }, 'Other account')] }));
      return;
    }
    const stats = h('div', { class: 'grid cols-3' },
      h('div', { class: 'card stat' }, h('span', { class: 'label' }, 'Total across accounts'), h('span', { class: 'figure' }, h('span', { class: 'ledger-total' }, money(total)))),
      h('div', { class: 'card stat' }, h('span', { class: 'label' }, 'Money you have'), h('span', { class: 'figure' }, money(assets))),
      h('div', { class: 'card stat' }, h('span', { class: 'label' }, 'Card and account debt'), h('span', { class: ['figure', debt ? 'neg' : ''] }, money(debt))));
    const card = (a) => h('div', { class: 'card stack', style: { gap: '12px' } },
      h('div', { class: 'row', style: { flexWrap: 'nowrap' } }, h('span', { class: 'cat-icon' }, icon(ACCOUNT_ICONS[a.kind])),
        h('div', { style: { minWidth: 0, flex: 1 } }, h('div', { style: { fontWeight: 500 } }, a.name), h('div', { class: 'hint' }, ACCOUNT_KINDS[a.kind], a.id === state.settings.default_account_id ? ' · default' : '', a.archived ? ' · archived' : '')),
        h('button', { class: 'btn ghost sm icon-only', 'aria-label': `Edit ${a.name}`, onclick: () => accountForm(a) }, icon('pencil'))),
      h('div', { class: 'figure', style: { font: '500 26px/1 var(--mono)' } }, moneyEl(a.balance, { color: true })),
      h('div', { class: 'row hint', style: { justifyContent: 'space-between' } }, h('span', null, `${a.tx_count} transaction${a.tx_count === 1 ? '' : 's'}`), h('a', { href: `#/transactions?account=${a.id}&all=1` }, 'View history')));
    view.replaceChildren(head, h('div', { class: 'stack' }, stats, h('div', { class: 'grid cols-3' }, active.map(card)),
      archived.length ? h('div', null, h('h3', { class: 'section-title sec' }, 'Archived'), h('div', { class: 'grid cols-3' }, archived.map(card))) : null));
  };
  draw();
  const onRefresh = () => draw();
  window.addEventListener('monei:refresh', onRefresh);
  return () => window.removeEventListener('monei:refresh', onRefresh);
}

export function accountForm(a = {}) {
  const editing = !!a.id;
  const isCredit = () => kind.value === 'credit';
  const name = input({ name: 'name', value: a.name || '', required: true, maxlength: 60, placeholder: 'e.g. GCash, BPI Savings' });
  const kind = h('select', { class: 'input', name: 'kind' }, Object.entries(ACCOUNT_KINDS).map(([k, v]) => h('option', { value: k, selected: (a.kind || 'cash') === k }, v)));
  const open = input({ name: 'opening_balance', inputmode: 'decimal', money: true, value: a.opening_balance != null ? centsToInput(a.kind === 'credit' ? -a.opening_balance : a.opening_balance) : '0.00' });
  const openLabel = h('span', null, 'Opening balance');
  const openDate = input({ name: 'opening_date', type: 'date', value: a.opening_date || today() });
  const notes = h('textarea', { class: 'input', name: 'notes', rows: 2 }, a.notes || '');
  const archived = h('input', { type: 'checkbox', checked: !!a.archived });
  const isDefault = h('input', { type: 'checkbox', checked: a.id && a.id === state.settings.default_account_id });
  const syncLabel = () => { openLabel.textContent = isCredit() ? 'Amount owed on the card today' : 'Balance today (opening balance)'; };
  kind.addEventListener('change', syncLabel); syncLabel();
  const err = h('p', { class: 'form-error' });
  const save = async () => {
    err.textContent = '';
    let ob = open.value.trim() || '0';
    if (isCredit()) ob = ob.startsWith('-') ? ob.slice(1) : '-' + ob;
    const body = { name: name.value, kind: kind.value, opening_balance: ob, opening_date: openDate.value || null, notes: notes.value, archived: archived.checked };
    try {
      const r = editing ? await api.put(`/api/accounts/${a.id}`, body) : await api.post('/api/accounts', body);
      if (isDefault.checked && state.settings.default_account_id !== r.row.id) await api.put('/api/settings', { default_account_id: String(r.row.id) });
      if (!isDefault.checked && editing && state.settings.default_account_id === a.id) await api.put('/api/settings', { default_account_id: '' });
      m.close(); toast(editing ? 'Account saved' : `Added ${r.row.name}`, { undo: r.batch }); changed();
    } catch (e) { err.textContent = e.message; }
  };
  const m = modal({
    title: editing ? `Edit ${a.name}` : 'Add account',
    body: h('form', { class: 'stack', onsubmit: (e) => { e.preventDefault(); save(); } },
      h('div', { class: 'grid-form' }, field('Name', name), field('Type', kind), h('label', { class: 'field' }, openLabel, open, h('small', null, 'Use a minus sign for an overdrawn account')), field('As of', openDate), field('Notes', notes, null, 'full')),
      h('div', { class: 'row' }, h('label', { class: 'check' }, isDefault, 'Default account for new entries'), editing ? h('label', { class: 'check' }, archived, 'Archived (hidden from forms)') : null), err,
      h('button', { type: 'submit', hidden: true })),
    foot: [
      editing ? h('button', { class: 'btn danger left', onclick: async () => {
        if (!(await confirmDialog(`Delete ${a.name}? Only accounts without transactions can be deleted; others can be archived.`, { confirm: 'Delete', danger: true }))) return;
        try { const r = await api.del(`/api/accounts/${a.id}`); m.close(); toast('Account moved to Trash', { undo: r.batch }); changed(); } catch (e) { errorToast(e); }
      } }, icon('trash-2'), 'Delete') : null,
      h('button', { class: 'btn', onclick: () => m.close() }, 'Cancel'), h('button', { class: 'btn primary', onclick: save }, 'Save')],
  });
}
