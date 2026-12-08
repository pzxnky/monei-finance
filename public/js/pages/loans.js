import { api } from '../api.js';
import { h, icon, state, money, fmtDate, relDay, empty, modal, field, input, toast, errorToast, changed, confirmDialog, centsToInput, accountOptions, progressBar, today, debounce } from '../ui.js';

const TYPES = { none: 'No interest', simple: 'Simple (flat) interest', amortized: 'Amortized monthly' };

export async function render(view, { params, setTitle }) {
  if (params[0]) return detail(view, Number(params[0]), setTitle);
  let alive = true;
  const load = async () => {
    const loans = await api.get('/api/loans');
    if (!alive) return;
    const head = h('div', { class: 'page-head' }, h('div', { class: 'title' }, h('h2', null, 'Loans'), h('p', null, 'Money you borrowed and money you lent, with interest, payments and schedules.')),
      h('div', { class: 'actions' }, h('button', { class: 'btn primary', onclick: () => loanForm() }, icon('plus'), 'Add loan')));
    if (!loans.length) {
      view.replaceChildren(head, empty({ title: 'No loans yet', text: 'Record a debt (money you owe) or money someone owes you. Payments reduce the balance and Monei works out interest and the next due date.', actions: [h('button', { class: 'btn primary', onclick: () => loanForm({ direction: 'owe' }) }, 'I borrowed money'), h('button', { class: 'btn', onclick: () => loanForm({ direction: 'owed' }) }, 'I lent money')] }));
      return;
    }
    const owe = loans.filter(l => l.direction === 'owe'), owed = loans.filter(l => l.direction === 'owed');
    const sum = (arr, k) => arr.reduce((s, l) => s + l.status[k], 0);
    const stats = h('div', { class: 'grid cols-3' },
      h('div', { class: 'card stat' }, h('span', { class: 'label' }, 'You owe'), h('span', { class: ['figure', sum(owe, 'balance') ? 'neg' : ''] }, money(sum(owe, 'balance'))), h('span', { class: 'delta' }, `${owe.filter(l => l.status.balance > 0).length} open`)),
      h('div', { class: 'card stat' }, h('span', { class: 'label' }, 'Owed to you'), h('span', { class: 'figure' }, money(sum(owed, 'balance'))), h('span', { class: 'delta' }, `${owed.filter(l => l.status.balance > 0).length} open`)),
      h('div', { class: 'card stat' }, h('span', { class: 'label' }, 'Interest paid so far'), h('span', { class: 'figure' }, money(sum(owe, 'interestPaid'))), h('span', { class: 'delta' }, 'On money you borrowed')));
    const group = (title, arr) => arr.length ? h('div', null, h('h3', { class: 'section-title' }, title), h('div', { class: 'grid cols-2' }, arr.map(loanCard))) : null;
    view.replaceChildren(head, h('div', { class: 'stack' }, stats, group('Money I owe', owe), group('Money owed to me', owed)));
  };
  await load();
  const onRefresh = () => load().catch(errorToast);
  window.addEventListener('monei:refresh', onRefresh);
  return () => { alive = false; window.removeEventListener('monei:refresh', onRefresh); };
}

function loanCard(l) {
  const st = l.status;
  const total = st.totalPaid + st.balance;
  return h('a', { class: 'card stack', href: `#/loans/${l.id}`, style: { gap: '12px', color: 'inherit', textDecoration: 'none' } },
    h('div', { class: 'row', style: { flexWrap: 'nowrap' } }, h('div', { style: { flex: 1, minWidth: 0 } }, h('div', { style: { fontWeight: 500 } }, l.name), h('div', { class: 'hint' }, `${l.direction === 'owe' ? 'From' : 'To'} ${l.counterparty} · ${TYPES[l.interest_type]}${l.rate ? ` ${l.rate}%` : ''}`)),
      st.paidOff ? h('span', { class: 'badge pos' }, 'Paid off') : st.overdueAmount ? h('span', { class: 'badge neg' }, 'Overdue') : null),
    h('div', { class: 'row', style: { justifyContent: 'space-between', alignItems: 'flex-end' } }, h('div', null, h('div', { class: 'hint' }, 'Remaining'), h('div', { class: 'money', style: { fontSize: '24px', marginTop: '4px' } }, money(st.balance))),
      h('div', { style: { textAlign: 'right' } }, h('div', { class: 'hint' }, 'Paid'), h('div', { class: 'money sec' }, money(st.totalPaid)))),
    progressBar(total ? st.totalPaid / total : 0, { warnAt: 2 }),
    h('div', { class: 'hint' }, st.balance > 0 ? [st.nextDueDate ? `Next due ${relDay(st.nextDueDate)}: ${money(st.nextDueAmount)}` : 'No due date', st.payoffDate ? ` · paid off by ${fmtDate(st.payoffDate, 'long')}` : ''] : `Finished ${st.payoffDate ? fmtDate(st.payoffDate, 'long') : ''}`));
}

async function detail(view, id, setTitle) {
  let alive = true;
  const load = async () => {
    let l;
    try { l = await api.get(`/api/loans/${id}`); } catch (e) { view.replaceChildren(empty({ title: 'Loan not found', text: e.message, actions: [h('a', { class: 'btn', href: '#/loans' }, 'Back to loans')] })); return; }
    if (!alive) return;
    setTitle(l.name);
    const st = l.status;
    const head = h('div', { class: 'page-head' }, h('div', { class: 'title' }, h('a', { href: '#/loans', class: 'hint' }, icon('chevron-left'), 'Loans'), h('h2', { style: { marginTop: '8px' } }, l.name),
      h('p', null, `${l.direction === 'owe' ? 'Borrowed from' : 'Lent to'} ${l.counterparty} on ${fmtDate(l.start_date, 'long')} · ${TYPES[l.interest_type]}${l.rate ? ` at ${l.rate}% a year` : ''}${l.term_months ? ` · ${l.term_months} months` : ''}${l.due_date && !l.term_months ? ` · due ${fmtDate(l.due_date, 'long')}` : ''}`)),
      h('div', { class: 'actions' }, h('button', { class: 'btn', onclick: () => loanForm(l) }, icon('pencil'), 'Edit'), st.balance > 0 ? h('button', { class: 'btn primary', onclick: () => paymentForm(l) }, icon('plus'), l.direction === 'owe' ? 'Record payment' : 'Record repayment') : null));
    const stats = h('div', { class: 'grid cols-4' },
      h('div', { class: 'card stat' }, h('span', { class: 'label' }, 'Remaining balance'), h('span', { class: 'figure' }, h('span', { class: 'ledger-total' }, money(st.balance))), h('span', { class: 'delta' }, st.accruedInterestUnpaid ? `Includes ${money(st.accruedInterestUnpaid)} unpaid interest` : `Principal ${money(st.principalRemaining)}`)),
      h('div', { class: 'card stat' }, h('span', { class: 'label' }, 'Paid so far'), h('span', { class: 'figure' }, money(st.totalPaid)), h('span', { class: 'delta' }, `Interest ${money(st.interestPaid)} · principal ${money(st.principalPaid)}`)),
      h('div', { class: 'card stat' }, h('span', { class: 'label' }, 'Next due'), h('span', { class: 'figure' }, st.nextDueDate ? money(st.nextDueAmount) : '—'), h('span', { class: ['delta', st.overdueAmount ? 'neg' : ''] }, st.nextDueDate ? `${fmtDate(st.nextDueDate, 'long')}${st.overdueAmount ? ` · ${money(st.overdueAmount)} overdue` : ''}` : st.paidOff ? 'Paid off' : 'No schedule')),
      h('div', { class: 'card stat' }, h('span', { class: 'label' }, st.paidOff ? 'Paid off on' : 'Payoff date'), h('span', { class: 'figure', style: { fontSize: '20px', whiteSpace: 'nowrap' } }, st.payoffDate ? fmtDate(st.payoffDate, 'long') : '—'), h('span', { class: 'delta' }, st.totalInterest != null ? `Total interest ${money(st.totalInterest)}` : 'Payments do not cover the interest')));
    const pays = h('div', { class: 'card flush' }, h('div', { class: 'card-head' }, h('h2', null, 'Payments'), h('span', { class: 'sub' }, `${l.payments.length}`)),
      l.payments.length ? h('div', { class: 'table-wrap' }, h('table', { class: 'table' },
        h('thead', null, h('tr', null, h('th', null, 'Date'), h('th', { class: 'r' }, 'Amount'), h('th', { class: 'r' }, 'Interest'), h('th', { class: 'r' }, 'Principal'), h('th', { class: 'r hide-sm' }, 'Balance after'), h('th', { class: 'hide-sm' }, 'Account'), h('th'))),
        h('tbody', null, l.payments.map(p => h('tr', null, h('td', { class: 'num' }, fmtDate(p.date, 'long')), h('td', { class: 'r money' }, money(p.amount)), h('td', { class: 'r money sec' }, money(p.interest)), h('td', { class: 'r money sec' }, money(p.principal)),
          h('td', { class: 'r money hide-sm' }, money(p.balance_after)), h('td', { class: 'hide-sm sec' }, state.accounts.find(a => a.id === p.account_id)?.name || 'Not linked'),
          h('td', { class: 'r' }, h('button', { class: 'btn ghost sm icon-only', 'aria-label': 'Edit payment', onclick: () => paymentForm(l, p) }, icon('pencil'))))))))
        : h('div', { style: { padding: '0 20px 20px' } }, empty({ compact: true, title: 'No payments yet', text: 'Record each payment; Monei splits it into interest and principal.' })));
    const sched = l.schedule;
    let cum = 0;
    const schedCard = sched.length ? h('div', { class: 'card flush' }, h('div', { class: 'card-head' }, h('h2', null, 'Schedule'), h('span', { class: 'sub' }, l.interest_type === 'amortized' ? 'Amortization' : 'Installments'),
      h('div', { class: 'right' }, h('button', { class: 'btn sm ghost no-print', onclick: () => window.print() }, icon('printer'), 'Print'))),
      h('div', { class: 'table-wrap', style: { maxHeight: '520px' } }, h('table', { class: 'table' },
        h('thead', null, h('tr', null, h('th', null, '#'), h('th', null, 'Due'), h('th', { class: 'r' }, 'Payment'), h('th', { class: 'r' }, 'Interest'), h('th', { class: 'r' }, 'Principal'), h('th', { class: 'r' }, 'Balance'), h('th', null, 'Status'))),
        h('tbody', null, sched.map(r => {
          cum += r.payment;
          const paid = st.totalPaid >= cum; const part = !paid && st.totalPaid > cum - r.payment;
          const status = paid ? h('span', { class: 'badge pos' }, 'Paid') : part ? h('span', { class: 'badge warn' }, 'Partly paid') : r.due_date < state.today ? h('span', { class: 'badge neg' }, 'Overdue') : h('span', { class: 'badge' }, 'Upcoming');
          return h('tr', null, h('td', { class: 'num muted' }, r.n), h('td', { class: 'num' }, fmtDate(r.due_date, 'long')), h('td', { class: 'r money' }, money(r.payment)), h('td', { class: 'r money sec' }, money(r.interest)), h('td', { class: 'r money sec' }, money(r.principal)), h('td', { class: 'r money' }, money(r.balance)), h('td', null, status));
        })),
        h('tfoot', null, h('tr', null, h('td'), h('td', null, 'Total'), h('td', { class: 'r money' }, h('span', { class: 'total-cell' }, money(sched.reduce((s, r) => s + r.payment, 0)))), h('td', { class: 'r money' }, money(sched.reduce((s, r) => s + r.interest, 0))), h('td', { class: 'r money' }, money(sched.reduce((s, r) => s + r.principal, 0))), h('td'), h('td')))))) : null;
    view.replaceChildren(head, h('div', { class: 'stack' }, stats, l.notes ? h('div', { class: 'callout' }, icon('info'), l.notes) : null, pays, schedCard,
      l.interest_type === 'amortized' ? h('p', { class: 'hint' }, 'Interest accrues on the unpaid principal at each monthly due date. Payments cover accrued interest first, then principal; paying extra early lowers future interest.') : l.interest_type === 'simple' ? h('p', { class: 'hint' }, 'Flat interest is fixed at the start. Each payment is split between interest and principal in the same proportion.') : null));
  };
  await load();
  const onRefresh = () => load().catch(errorToast);
  window.addEventListener('monei:refresh', onRefresh);
  return () => { alive = false; window.removeEventListener('monei:refresh', onRefresh); };
}

export function loanForm(l = {}) {
  const editing = !!l.id;
  const dir = h('select', { class: 'input' }, [['owe', 'I borrowed (I owe)'], ['owed', 'I lent (they owe me)']].map(([k, v]) => h('option', { value: k, selected: (l.direction || 'owe') === k }, v)));
  const who = input({ value: l.counterparty || '', placeholder: 'Person or lender', maxlength: 80 });
  const name = input({ value: l.name || '', placeholder: 'e.g. Loan from John', maxlength: 80 });
  const principal = input({ inputmode: 'decimal', money: true, value: l.principal ? centsToInput(l.principal) : '' });
  const itype = h('select', { class: 'input' }, Object.entries(TYPES).map(([k, v]) => h('option', { value: k, selected: (l.interest_type || 'none') === k }, v)));
  const rate = input({ type: 'number', step: '0.01', min: 0, value: l.rate || '', placeholder: 'e.g. 12' });
  const start = input({ type: 'date', value: l.start_date || today() });
  const term = input({ type: 'number', min: 1, max: 600, value: l.term_months || '', placeholder: 'Leave empty for one payment' });
  const firstDue = input({ type: 'date', value: l.first_due_date || '' });
  const due = input({ type: 'date', value: l.due_date || '' });
  const acc = h('select', { class: 'input' }, accountOptions(l.account_id, { blank: 'None' }));
  const notes = h('textarea', { class: 'input', rows: 2 }, l.notes || '');
  const disb = h('input', { type: 'checkbox' });
  const disbRow = h('label', { class: 'check full' }, disb, h('span', null, 'Also record the money moving in or out of the account above'));
  const preview = h('div', { class: 'callout' }, 'Fill in the amount and terms to see the payment.');
  const err = h('p', { class: 'form-error' });
  let nameTouched = !!name.value;
  name.addEventListener('input', () => { nameTouched = true; });
  const autoName = () => { if (!nameTouched && who.value) name.value = (dir.value === 'owe' ? 'Loan from ' : 'Lent to ') + who.value; };
  who.addEventListener('input', autoName); dir.addEventListener('change', autoName);
  const sync = () => {
    rate.closest('.field').hidden = itype.value === 'none';
    due.closest('.field').hidden = !!term.value;
    firstDue.closest('.field').hidden = !term.value;
    disbRow.hidden = editing || !acc.value;
    doPreview();
  };
  const body = () => ({ direction: dir.value, counterparty: who.value, name: name.value || `${dir.value === 'owe' ? 'Loan from' : 'Lent to'} ${who.value}`, principal: principal.value, interest_type: itype.value, rate: itype.value === 'none' ? 0 : rate.value || 0,
    start_date: start.value, term_months: term.value || null, first_due_date: term.value ? firstDue.value || null : null, due_date: term.value ? null : due.value || null, account_id: acc.value || null, notes: notes.value });
  const doPreview = debounce(async () => {
    if (!principal.value || !start.value) return;
    try {
      const r = await api.post('/api/loans/preview', body());
      if (!r.schedule.length) { preview.replaceChildren(icon('info'), 'No schedule: add a term or a due date to get payment reminders.'); return; }
      preview.replaceChildren(icon('info'), h('span', null, r.schedule.length > 1 ? `${r.schedule.length} monthly payments of about ` : 'One payment of ', h('strong', { class: 'money' }, money(r.payment)), `, total ${money(r.totalPaid)} including ${money(r.totalInterest)} interest. First due ${fmtDate(r.schedule[0].due_date, 'long')}.`));
    } catch (e) { preview.replaceChildren(icon('circle-alert'), e.message); }
  }, 300);
  for (const el of [dir, principal, itype, rate, start, term, firstDue, due, acc]) { el.addEventListener('input', sync); el.addEventListener('change', sync); }
  const save = async () => {
    err.textContent = '';
    try {
      const b = body();
      if (!editing && disb.checked) { b.record_disbursement = true; b.disbursement_account_id = acc.value; }
      const r = editing ? await api.put(`/api/loans/${l.id}`, b) : await api.post('/api/loans', b);
      m.close(); toast('Loan saved', { undo: r.batch }); changed();
      if (!editing) location.hash = `#/loans/${r.row.id}`;
    } catch (e) { err.textContent = e.message; }
  };
  const m = modal({
    title: editing ? 'Edit loan' : 'Add loan', size: 'wide',
    body: h('div', { class: 'stack' }, h('div', { class: 'grid-form' }, field('Direction', dir), field('With', who), field('Name', name), field('Amount (principal)', principal),
      field('Interest', itype), field('Annual rate %', rate), field('Start date', start), field('Term in months', term, 'Monthly payments; leave empty for a single due date'),
      field('First due date', firstDue, 'Defaults to one month after the start'), field('Due date', due), field('Account', acc, 'Default account for payments'), disbRow, field('Notes', notes, null, 'full')), preview, err),
    foot: [editing ? h('button', { class: 'btn danger left', onclick: async () => {
      if (!(await confirmDialog(`Delete ${l.name}? It moves to the Trash with its payments; transactions already recorded stay.`, { confirm: 'Delete', danger: true }))) return;
      try { const r = await api.del(`/api/loans/${l.id}`); m.close(); toast('Loan moved to Trash', { undo: r.batch }); changed(); location.hash = '#/loans'; } catch (e) { errorToast(e); }
    } }, icon('trash-2'), 'Delete') : null, h('button', { class: 'btn', onclick: () => m.close() }, 'Cancel'), h('button', { class: 'btn primary', onclick: save }, 'Save')],
  });
  sync();
}

export function paymentForm(l, p = null) {
  const amount = input({ inputmode: 'decimal', money: true, value: p ? centsToInput(p.amount) : l.status.nextDueAmount ? centsToInput(l.status.nextDueAmount) : '' });
  const date = input({ type: 'date', value: p ? p.date : today() });
  const acc = h('select', { class: 'input' }, accountOptions(p ? p.account_id : l.account_id || state.settings.default_account_id, { blank: 'Do not link to an account' }));
  const notes = input({ value: p?.notes || '' });
  const err = h('p', { class: 'form-error' });
  const m = modal({
    title: p ? 'Edit payment' : l.direction === 'owe' ? 'Record payment' : 'Record repayment received',
    body: h('div', { class: 'stack' }, h('div', { class: 'grid-form' }, field('Amount', amount, `Remaining ${money(l.status.balance)}`), field('Date', date), field(l.direction === 'owe' ? 'Paid from' : 'Received into', acc, 'Linking creates a matching transaction so the account balance stays right'), field('Notes', notes)), err),
    foot: [p ? h('button', { class: 'btn danger left', onclick: async () => {
      if (!(await confirmDialog('Delete this payment? Its linked transaction is removed too.', { confirm: 'Delete', danger: true }))) return;
      try { const r = await api.del(`/api/loan-payments/${p.id}`); m.close(); toast('Payment deleted', { undo: r.batch }); changed(); } catch (e) { errorToast(e); }
    } }, icon('trash-2'), 'Delete') : null, h('button', { class: 'btn', onclick: () => m.close() }, 'Cancel'), h('button', { class: 'btn primary', onclick: async () => {
      try {
        const b = { amount: amount.value, date: date.value, account_id: acc.value || null, notes: notes.value };
        const r = p ? await api.put(`/api/loan-payments/${p.id}`, b) : await api.post(`/api/loans/${l.id}/payments`, b);
        m.close(); toast('Payment saved', { undo: r.batch }); changed();
      } catch (e) { err.textContent = e.message; }
    } }, 'Save')],
  });
}
