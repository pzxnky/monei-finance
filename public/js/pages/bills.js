import { api, download } from '../api.js';
import { h, icon, state, money, fmtDate, relDay, empty, modal, field, input, toast, errorToast, changed, confirmDialog, accountOptions, centsToInput, parseMoneyInput, store } from '../ui.js';

const STATUS = { paid: ['Paid', 'pos'], partial: ['Part paid', 'warn'], unpaid: ['Unpaid', ''], overdue: ['Overdue', 'neg'] };
const statusOf = (it, today) => (it.status !== 'paid' && it.due_date < today ? 'overdue' : it.status);
const left = (it) => (it.status === 'paid' ? 0 : it.amount - (it.paid_amount || 0));
const monthName = (m) => fmtDate(m + '-01', 'month');
const resultText = (r) => (r == null ? '—' : r < 0 ? `Short ${money(-r)}` : `Left ${money(r)}`);

export async function render(view, ctx) {
  let alive = true;
  let showHistory = !!store('billsHistory');
  let p = null;

  const load = async () => {
    try { p = await api.get('/api/bills'); } catch (e) { errorToast(e); return; }
    if (!alive) return;
    draw();
  };

  function draw() {
    const today = p.today;
    const carry = h('input', { type: 'checkbox', checked: p.carry, 'aria-label': 'Carry leftovers into the next week' });
    carry.addEventListener('change', async () => { try { await api.put('/api/bills/settings', { carry: carry.checked }); load(); } catch (e) { errorToast(e); } });
    const srcDoc = p.months.length ? null : null; void srcDoc;
    const head = h('div', { class: 'page-head' }, h('div', { class: 'title' }, h('h2', null, 'Bills plan'), h('p', null, 'Every loan and pay-later bill by week: what is due, the money you have, and whether you are short.')),
      h('div', { class: 'actions' },
        h('label', { class: 'check', title: 'Leftover money in a week adds to the next week' }, h('span', { class: 'switch' }, carry, h('span', { class: 'slider' })), 'Carry leftovers'),
        h('button', { class: 'btn', onclick: () => addBill() }, icon('plus'), 'Add bill'),
        h('button', { class: 'btn', onclick: async () => { try { toast('Saved ' + await download('/api/bills/export?format=xlsx')); } catch (e) { errorToast(e); } } }, icon('file-spreadsheet'), 'Spreadsheet'),
        h('button', { class: 'btn', onclick: async () => { try { toast('Saved ' + await download('/api/bills/export?format=pdf')); } catch (e) { errorToast(e); } } }, icon('download'), 'PDF')));
    const importBox = h('div');
    if (ctx.query.import) showImport(importBox, Number(ctx.query.import));
    if (!p.months.length) {
      view.replaceChildren(head, importBox, empty({ title: 'No bills yet', text: 'Upload your bills document (the one with months, weeks and lines like "3952 Atome Loan (PAID)") under Documents. Monei reads it and shows a review before anything is saved.', actions: [h('a', { class: 'btn primary', href: '#/documents' }, icon('folder'), 'Go to Documents')] }));
      return;
    }
    const s = p.summary;
    const tw = s.thisWeek;
    const stats = h('div', { class: 'grid cols-4' },
      h('div', { class: 'card stat' }, h('span', { class: 'label' }, 'Still owed, all lenders'), h('span', { class: 'figure' }, h('span', { class: 'ledger-total' }, money(s.owed))), h('span', { class: 'delta' }, `${p.lenders.filter(l => l.remaining).length} lenders`)),
      h('div', { class: 'card stat' }, h('span', { class: 'label' }, 'This week'), h('span', { class: ['figure', tw && tw.result < 0 ? 'neg' : ''] }, tw && tw.result != null ? resultText(tw.result) : tw && tw.empty ? 'No bills' : '—'),
        h('span', { class: 'delta' }, tw ? `${monthName(tw.month).split(' ')[0]} week ${tw.week}${tw.due ? ' · bills ' + money(tw.due) : ''}` : '')),
      h('div', { class: 'card stat' }, h('span', { class: 'label' }, 'Due in 7 days · 30 days'), h('span', { class: 'figure' }, money(s.due7)), h('span', { class: 'delta' }, `${money(s.due30)} in the next 30 days`)),
      h('div', { class: 'card stat' }, h('span', { class: 'label' }, 'Overdue'), h('span', { class: ['figure', s.overdue ? 'neg' : ''] }, money(s.overdue)),
        h('span', { class: 'delta' }, s.nextBill ? `Next: ${s.nextBill.lender} ${money(s.nextBill.amount)} ${relDay(s.nextBill.due_date)}` : 'Nothing else due')));

    const lenders = h('div', { class: 'card flush' }, h('div', { class: 'card-head' }, h('h2', null, 'By lender'), h('span', { class: 'sub' }, 'Remaining in the plan and when each one finishes')),
      h('div', { class: 'table-wrap' }, h('table', { class: 'table' },
        h('thead', null, h('tr', null, h('th', null, 'Lender'), h('th', { class: 'r' }, 'Total'), h('th', { class: 'r' }, 'Paid'), h('th', { class: 'r' }, 'Remaining'), h('th', { class: 'r hide-sm' }, 'Current balance'), h('th', { class: 'hide-sm' }, 'Last bill'), h('th'))),
        h('tbody', null, p.debts.filter(d => d.total || d.current_balance != null).sort((a, b) => b.remaining - a.remaining).map(d => h('tr', null,
          h('td', null, d.lender), h('td', { class: 'r money' }, money(d.total)), h('td', { class: 'r money sec' }, money(d.paid)), h('td', { class: ['r money', d.overdue ? 'neg' : ''] }, money(d.remaining)),
          h('td', { class: 'r money hide-sm' }, d.current_balance != null ? money(d.current_balance) : h('span', { class: 'muted' }, '—')),
          h('td', { class: 'hide-sm sec' }, d.lastDue ? (d.remaining ? `Done ${monthName(d.lastDue.slice(0, 7))}` : 'Paid off') : ''),
          h('td', { class: 'r', style: { whiteSpace: 'nowrap' } },
            h('button', { class: 'btn sm ghost', onclick: () => setBalance(d) }, 'Set balance'),
            h('button', { class: 'btn sm', onclick: () => splitDialog(d) }, 'Split into months'))))))));

    const open = p.flags.filter(f => !f.resolved);
    const flags = open.length || p.mismatches.length ? h('div', { class: 'card stack' },
      h('div', { class: 'card-head', style: { marginBottom: 0 } }, h('h2', null, 'Check these'), h('span', { class: 'sub' }, `${open.length} item${open.length === 1 ? '' : 's'} from your document need a look`)),
      h('div', { class: 'list bills-flags' }, open.map(f => h('div', { class: 'list-row' }, h('span', { class: ['badge', f.kind === 'math' ? 'warn' : ''] }, { math: 'Numbers', date: 'Date', status: 'Status', amount: 'Amount', duplicate: 'Twice', heading: 'Heading' }[f.kind] || f.kind),
        h('div', { class: 'grow' }, h('div', { style: { whiteSpace: 'normal' } }, f.message)),
        h('button', { class: 'btn sm ghost', title: 'Keep the default and hide this', onclick: async () => { try { const r = await api.post(`/api/bills/flags/${f.id}`, { resolved: true }); toast('Marked as checked', { undo: r.batch }); load(); } catch (e) { errorToast(e); } } }, icon('check'), 'OK'))))) : null;

    const notes = p.notes.filter(n => n.kind === 'income' || n.kind === 'note');
    const months = p.months.filter(m => showHistory || m.month >= today.slice(0, 7) || m.weeks.some(w => w.items.some(i => left(i) > 0)));
    const hiddenCount = p.months.length - months.length;
    const body = h('div', { class: 'stack' }, ...months.map(m => monthCard(m, today, notes.filter(n => n.month === m.month))));
    const histBtn = hiddenCount || showHistory ? h('button', { class: 'btn ghost', onclick: () => { showHistory = !showHistory; store('billsHistory', showHistory); draw(); } }, showHistory ? 'Hide paid months' : `Show ${hiddenCount} fully paid month${hiddenCount === 1 ? '' : 's'}`) : null;
    view.replaceChildren(head, h('div', { class: 'stack' }, importBox, stats, h('div', { class: 'grid cols-main' }, lenders, flags || h('div')), histBtn, body));
  }

  function monthCard(m, today, notes) {
    return h('section', { class: 'card flush bills-month' },
      h('div', { class: 'card-head' }, h('h2', null, monthName(m.month)), h('span', { class: 'sub' }, `${m.count} bill${m.count === 1 ? '' : 's'}`),
        h('div', { class: 'right money sec' }, `Bills ${money(m.total)} · paid ${money(m.paid)} · `, h('strong', { class: m.toPay ? '' : 'pos' }, `to pay ${money(m.toPay)}`))),
      notes.length ? h('div', { class: 'hint', style: { padding: '0 20px 8px' } }, notes.map(n => n.text).join(' · ')) : null,
      ...m.weeks.map(w => weekBlock(w, today)));
  }

  function weekBlock(w, today) {
    const bal = h('input', { class: 'input money-input bal-input', inputmode: 'decimal', value: w.balance != null && w.balanceSource !== 'allowance' ? centsToInput(w.balance) : '', placeholder: w.balanceSource === 'allowance' ? centsToInput(w.balance) : 'Money', 'aria-label': `Money available ${monthName(w.month)} week ${w.week}` });
    bal.addEventListener('change', async () => {
      const v = bal.value.trim();
      if (v && parseMoneyInput(v) == null) { bal.classList.add('invalid'); return; }
      try { const r = await api.put('/api/bills/weeks', { month: w.month, week: w.week, balance: v || null }); toast('Saved', { undo: r.batch }); load(); } catch (e) { errorToast(e); }
    });
    const srcLabel = { doc: 'from your document', owner: 'set by you', allowance: 'expected allowance' }[w.balanceSource] || '';
    const checks = [...w.checks.filter(c => !c.agrees).map(c => `Your document (${c.label || 'this week'}) says ${c.doc < 0 ? 'short ' + money(-c.doc) : 'change ' + money(c.doc)}; bills ${money(c.total)} − ${money(c.balance)} = ${c.computed < 0 ? 'short ' + money(-c.computed) : 'left ' + money(c.computed)}`),
      ...(p.carry && w.weekCheck && !w.weekCheck.agrees && !w.checks.some(c => !c.agrees) ? [`With carry-over: ${resultText(w.weekCheck.computed)}; your document's figures: ${resultText(w.weekCheck.doc)}`] : []),
      ...w.checks.filter(c => c.labelNote).map(c => c.labelNote)];
    return h('div', { class: ['bills-week', w.current ? 'current' : ''] },
      h('div', { class: 'bills-week-head' }, h('strong', null, `Week ${w.week}`), h('span', { class: 'hint' }, `${fmtDate(w.from, 'short')}–${fmtDate(w.to, 'short')}`), w.current ? h('span', { class: 'badge pos' }, 'This week') : null),
      h('div', { class: 'list' }, w.items.map(it => itemRow(it, today))),
      h('div', { class: 'bills-week-foot' },
        h('div', null, h('div', { class: 'hint' }, 'Bills'), h('div', { class: 'money' }, money(w.due))),
        h('div', null, h('div', { class: 'hint' }, 'Money available', srcLabel ? ` · ${srcLabel}` : ''), bal),
        p.carry ? h('div', null, h('div', { class: 'hint' }, 'Carried in'), h('div', { class: 'money sec' }, money(w.carryIn))) : null,
        h('div', null, h('div', { class: 'hint' }, 'Short / left'), h('div', { class: ['money', 'result', w.result < 0 ? 'neg' : w.result > 0 ? 'pos' : ''] }, resultText(w.result))),
        p.carry ? h('div', null, h('div', { class: 'hint' }, 'Carried out'), h('div', { class: 'money sec' }, money(w.carryOut))) : null),
      checks.length ? h('div', { class: 'bills-checks' }, checks.map(c => h('div', { class: 'callout warn' }, icon('circle-alert'), c))) : null,
      w.notes ? h('div', { class: 'hint bills-notes' }, 'Notes: ', w.notes.split('\n').join(' · ')) : null);
  }

  function itemRow(it, today) {
    const st = statusOf(it, today);
    const [label, cls] = STATUS[st];
    const flags = it.flags ? JSON.parse(it.flags) : [];
    return h('div', { class: 'list-row bill-row' },
      h('span', { class: 'num sec bill-date' }, fmtDate(it.due_date, 'short')),
      h('div', { class: 'grow' }, h('div', { class: 'title' }, it.lender), h('div', { class: 'meta' }, [it.statement_balance ? `Statement balance ${money(it.statement_balance)}` : null, it.status === 'partial' ? `Paid ${money(it.paid_amount)}, ${money(left(it))} left` : null, it.note, flags.length ? flags[0].replace(/^"[^"]*"[:;]?\s*/, '') : null].filter(Boolean).join(' · '))),
      h('span', { class: 'amount' }, money(it.amount)),
      h('span', { class: ['badge', cls] }, label),
      it.status === 'paid'
        ? h('button', { class: 'btn sm ghost', title: 'Mark unpaid', onclick: async () => { if (!(await confirmDialog(`Mark ${it.lender} ${money(it.amount)} as unpaid? Payments recorded in Monei for it are removed.`, { confirm: 'Mark unpaid' }))) return; try { const r = await api.post(`/api/bills/items/${it.id}/unpay`, {}); toast('Marked unpaid', { undo: r.batch }); changed(); load(); } catch (e) { errorToast(e); } } }, 'Undo paid')
        : h('button', { class: 'btn sm primary', onclick: () => payDialog(it) }, icon('check'), 'Pay'),
      h('button', { class: 'btn sm ghost icon-only', 'aria-label': `Edit ${it.lender} bill`, onclick: () => editBill(it) }, icon('pencil')));
  }

  function payDialog(it) {
    const amt = input({ inputmode: 'decimal', money: true, value: centsToInput(left(it)) });
    const date = input({ type: 'date', value: p.today });
    const acc = h('select', { class: 'input' }, accountOptions(state.settings.default_account_id));
    const err = h('p', { class: 'form-error' });
    const m = modal({ title: `Pay ${it.lender}`, body: h('div', { class: 'stack' }, h('p', { class: 'sec' }, `Due ${fmtDate(it.due_date, 'long')} · ${money(left(it))} to pay. The payment is recorded as spending in the Loans category.`),
      h('div', { class: 'grid-form' }, field('Amount paid', amt), field('Date paid', date), field('From account', acc, null, 'full')), err),
      foot: [h('button', { class: 'btn', onclick: () => m.close() }, 'Cancel'), h('button', { class: 'btn primary', onclick: async () => {
        try { const r = await api.post(`/api/bills/items/${it.id}/pay`, { amount: amt.value, date: date.value, account_id: Number(acc.value) }); m.close(); toast(r.row.status === 'paid' ? `${it.lender} paid` : `Partly paid: ${money(left(r.row))} left`, { undo: r.batch }); changed(); load(); } catch (e) { err.textContent = e.message; }
      } }, 'Save payment')] });
  }

  function editBill(it) {
    const lender = input({ value: it.lender }); const date = input({ type: 'date', value: it.due_date }); const amt = input({ inputmode: 'decimal', money: true, value: centsToInput(it.amount) });
    const note = input({ value: it.note || '' });
    const err = h('p', { class: 'form-error' });
    const m = modal({ title: 'Edit bill', body: h('div', { class: 'stack' }, h('div', { class: 'grid-form' }, field('Lender', lender), field('Due date', date), field('Amount', amt), field('Note', note)), err),
      foot: [h('button', { class: 'btn danger left', onclick: async () => { try { const r = await api.del(`/api/bills/items/${it.id}`); m.close(); toast('Bill deleted', { undo: r.batch }); load(); } catch (e) { errorToast(e); } } }, icon('trash-2'), 'Delete'),
        h('button', { class: 'btn', onclick: () => m.close() }, 'Cancel'), h('button', { class: 'btn primary', onclick: async () => {
          try { const r = await api.put(`/api/bills/items/${it.id}`, { lender: lender.value, due_date: date.value, amount: amt.value, note: note.value }); m.close(); toast('Saved', { undo: r.batch }); load(); } catch (e) { err.textContent = e.message; }
        } }, 'Save')] });
  }

  function addBill() {
    const lender = input({ placeholder: 'e.g. Atome Loan' }); const date = input({ type: 'date', value: p.today }); const amt = input({ inputmode: 'decimal', money: true });
    const err = h('p', { class: 'form-error' });
    const m = modal({ title: 'Add bill', body: h('div', { class: 'stack' }, h('div', { class: 'grid-form' }, field('Lender', lender), field('Due date', date), field('Amount', amt)), err),
      foot: [h('button', { class: 'btn', onclick: () => m.close() }, 'Cancel'), h('button', { class: 'btn primary', onclick: async () => {
        try { const r = await api.post('/api/bills/items', { lender: lender.value, due_date: date.value, amount: amt.value }); m.close(); toast('Bill added', { undo: r.batch }); load(); } catch (e) { err.textContent = e.message; }
      } }, 'Add')] });
  }

  function setBalance(d) {
    const amt = input({ inputmode: 'decimal', money: true, value: d.current_balance != null ? centsToInput(d.current_balance) : '' });
    const err = h('p', { class: 'form-error' });
    const m = modal({ title: `${d.lender}: current balance`, body: h('div', { class: 'stack' }, h('p', { class: 'sec' }, 'What the app or statement says you owe now. The change is kept in History with the old and new amount.'), field('Current balance', amt), err),
      foot: [h('button', { class: 'btn', onclick: () => m.close() }, 'Cancel'), h('button', { class: 'btn primary', onclick: async () => {
        try { const r = await api.put('/api/bills/debts', { lender: d.lender, balance: amt.value }); m.close(); toast('Balance saved', { undo: r.batch }); load(); } catch (e) { err.textContent = e.message; }
      } }, 'Save')] });
  }

  function splitDialog(d) {
    const bal = input({ inputmode: 'decimal', money: true, value: d.current_balance != null ? centsToInput(d.current_balance) : centsToInput(d.remaining) });
    const months = input({ type: 'number', min: 1, max: 120, value: 3 });
    const amt = input({ inputmode: 'decimal', money: true, placeholder: 'Automatic' });
    const first = input({ type: 'date' });
    const fee = input({ inputmode: 'decimal', money: true, placeholder: '0.00' });
    const out = h('div', { class: 'stack' });
    let last = null;
    const body = () => ({ lender: d.lender, balance: bal.value, months: Number(months.value), amount: amt.value || null, first: first.value || null, fee: fee.value || null });
    const preview = async () => {
      try {
        last = await api.post('/api/bills/split/preview', body());
        if (!first.value) first.value = last.first;
        if (!amt.value) amt.placeholder = centsToInput(last.rows[0].principal);
        const cov = last.coverage;
        out.replaceChildren(
          cov !== 0 ? h('div', { class: 'callout warn' }, icon('circle-alert'), cov < 0 ? `${last.months} × ${money(last.rows[0].principal)} leaves ${money(-cov)} of the balance uncovered.` : `${last.months} × ${money(last.rows[0].principal)} is ${money(cov)} more than the balance.`) : h('div', { class: 'callout' }, icon('check'), `The ${last.months} months add up to ${money(last.balance)} exactly${last.fees ? `, plus ${money(last.fees)} in fees` : ''}.`),
          h('div', { class: 'table-wrap' }, h('table', { class: 'table' }, h('tbody', null, last.rows.map(r => h('tr', null, h('td', null, `${r.n}.`), h('td', null, fmtDate(r.due_date, 'long')), h('td', { class: 'r money' }, money(r.amount)), r.fee ? h('td', { class: 'hint' }, `incl. ${money(r.fee)} fee`) : h('td')))))),
          last.replaces.length ? h('p', { class: 'hint' }, `Replaces ${last.replaces.length} unpaid ${d.lender} bill${last.replaces.length === 1 ? '' : 's'} from ${fmtDate(last.first, 'long')} on (${last.replaces.map(x => money(x.amount)).join(', ')}). Paid bills stay.`) : null);
      } catch (e) { out.replaceChildren(h('p', { class: 'form-error' }, e.message)); last = null; }
    };
    for (const el of [bal, months, amt, first, fee]) el.addEventListener('change', preview);
    const m = modal({ title: `Split ${d.lender} into monthly bills`, size: 'wide', body: h('div', { class: 'stack' },
      h('div', { class: 'grid-form' }, field('Balance to split', bal), field('Number of months', months), field('Monthly amount', amt, 'Leave empty: balance ÷ months, the last month evens it out'), field('First due date', first), field('Fee or interest per month', fee)), out),
      foot: [h('button', { class: 'btn', onclick: () => m.close() }, 'Cancel'), h('button', { class: 'btn primary', onclick: async () => {
        if (!last) return;
        try { const r = await api.post('/api/bills/split', body()); m.close(); toast(`Split into ${r.months} bills`, { undo: r.batch }); load(); } catch (e) { errorToast(e); }
      } }, 'Create the bills')] });
    preview();
  }

  async function showImport(box, docId) {
    box.replaceChildren(h('div', { class: 'card' }, h('p', { class: 'sec' }, 'Reading your document…')));
    let r;
    try { r = await api.post('/api/bills/import/preview', { document_id: docId }); } catch (e) { box.replaceChildren(h('div', { class: 'callout warn' }, icon('circle-alert'), e.message)); return; }
    const byChange = { new: 'New', amount: 'Amount changed', status: 'Status changed', same: 'No change' };
    box.replaceChildren(h('div', { class: 'card stack' },
      h('div', { class: 'card-head', style: { marginBottom: 0 } }, h('h2', null, `Import bills from ${r.document.title}`), h('span', { class: 'sub' }, `${r.counts.total} bills · ${r.counts.new} new · ${r.counts.updated} changed · ${r.counts.same} unchanged`)),
      h('p', { class: 'sec' }, `Months ${monthName(r.months[0])} to ${monthName(r.months[r.months.length - 1])}. Nothing is saved until you press Import. Importing the same document again only updates what changed.`),
      r.flags.length ? h('details', { open: true }, h('summary', null, `${r.flags.length} things Monei decided for you (you can change them after importing)`), h('ul', { class: 'change-list' }, r.flags.map(f => h('li', null, f.message)))) : null,
      r.mismatches.length ? h('details', null, h('summary', null, `${r.mismatches.length} weeks where your document's short/change differs`), h('ul', { class: 'change-list' }, r.mismatches.map(x => h('li', null, `${monthName(x.month)} ${x.label || 'week ' + x.week}: document ${resultText(x.doc)}, computed ${resultText(x.computed)}`)))) : null,
      h('div', { class: 'table-wrap', style: { maxHeight: '360px' } }, h('table', { class: 'table' }, h('thead', null, h('tr', null, h('th', null, 'Due'), h('th', null, 'Lender'), h('th', { class: 'r' }, 'Amount'), h('th', null, 'Status'), h('th', null, 'Change'))),
        h('tbody', null, r.rows.map(x => h('tr', null, h('td', { class: 'num' }, fmtDate(x.due_date, 'long')), h('td', null, x.lender), h('td', { class: 'r money' }, money(x.amount)), h('td', null, x.status === 'partial' ? `Part paid (${money(x.paid_amount)})` : x.status === 'paid' ? 'Paid' : 'Unpaid'), h('td', { class: x.change === 'same' ? 'muted' : '' }, byChange[x.change])))))),
      h('div', { class: 'btn-row' }, h('button', { class: 'btn primary', onclick: async () => {
        try { const c = await api.post('/api/bills/import', { document_id: docId }); toast(`Imported: ${c.created} new, ${c.updated} updated`, { undo: c.batch }); location.hash = '#/bills'; changed(); } catch (e) { errorToast(e); }
      } }, icon('check'), 'Import into Bills plan'), h('a', { class: 'btn', href: '#/bills' }, 'Cancel'))));
  }

  await load();
  const onRefresh = () => load();
  window.addEventListener('monei:refresh', onRefresh);
  return () => { alive = false; window.removeEventListener('monei:refresh', onRefresh); };
}
