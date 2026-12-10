import { api, qs } from '../api.js';
import { h, icon, state, money, moneyEl, txAmount, fmtDate, relDay, empty, catIcon, dot, progressBar, pct, toast, errorToast, changed, ACCOUNT_ICONS } from '../ui.js';
import { cashflowChart, donutChart, lineChart, destroyAll } from '../charts.js';
import { openTxForm, quickAddBar, openScreenshotFlow } from '../txform.js';

function rangeLabel(r) {
  if (r.from.slice(0, 7) === r.to.slice(0, 7) && r.from.endsWith('-01')) return fmtDate(r.from, 'month');
  return `${fmtDate(r.from, 'long')} – ${fmtDate(r.to, 'long')}`;
}
function delta(cur, prev, { invert = false } = {}) {
  if (!prev && !cur) return h('span', null, 'No activity in the previous period');
  const d = cur - prev;
  const good = invert ? d <= 0 : d >= 0;
  return h('span', null, h('span', { class: d === 0 ? '' : good ? 'pos' : 'neg' }, (d > 0 ? '+' : d < 0 ? '−' : '') + money(Math.abs(d))), ' vs previous period');
}

export async function render(view) {
  let alive = true;
  const load = async () => {
    const d = await api.get('/api/dashboard' + qs({ from: state.range.from, to: state.range.to }));
    if (!alive) return;
    destroyAll();
    view.replaceChildren(build(d));
    requestAnimationFrame(() => drawCharts(view, d));
  };
  await load();
  const onRefresh = () => load().catch(errorToast);
  window.addEventListener('monei:refresh', onRefresh);
  window.addEventListener('monei:range', onRefresh);
  window.addEventListener('monei:theme', onRefresh);
  return () => { alive = false; destroyAll(); window.removeEventListener('monei:refresh', onRefresh); window.removeEventListener('monei:range', onRefresh); window.removeEventListener('monei:theme', onRefresh); };
}

function build(d) {
  const r = state.range;
  const s = d.summary;
  const hasAccounts = d.accounts.length > 0;
  const head = h('div', { class: 'page-head' }, h('div', { class: 'title' }, h('h2', null, rangeLabel(r)), h('p', null, hasAccounts ? `${s.count} transaction${s.count === 1 ? '' : 's'} in this period` : 'Start by adding the places your money lives')));
  if (!hasAccounts) {
    return h('div', { class: 'stack' }, head, empty({
      title: 'Set up Monei in three steps',
      text: 'Everything stays on this computer. You can change any of it later.',
      steps: [{ text: 'Add your accounts: cash on hand, GCash or Maya, and any bank account, with what is in them today' }, { text: 'Tell Monei about your allowance: how much and how often, under Income' }, { text: 'Record spending as it happens: type it, paste a screenshot, or import a statement' }],
      actions: [h('a', { class: 'btn primary', href: '#/accounts' }, icon('plus'), 'Add an account'), h('a', { class: 'btn', href: '#/import' }, icon('file-up'), 'Import a file')],
    }));
  }
  const nw = d.netWorth;
  const stats = h('div', { class: 'grid cols-4' },
    h('div', { class: 'card stat' }, h('span', { class: 'label' }, 'Net worth'), h('span', { class: 'figure big' }, h('span', { class: 'ledger-total' }, money(nw.netWorth))),
      h('span', { class: 'delta' }, `Accounts ${money(nw.accountsTotal)}`, nw.payable ? ` · owe ${money(nw.payable)}` : '', nw.receivable ? ` · owed ${money(nw.receivable)}` : '')),
    h('div', { class: 'card stat' }, h('span', { class: 'label' }, 'Income'), h('span', { class: 'figure' }, money(s.income)), h('span', { class: 'delta' }, delta(s.income, d.previous.income))),
    h('div', { class: 'card stat' }, h('span', { class: 'label' }, 'Spending'), h('span', { class: 'figure' }, money(s.expense)), h('span', { class: 'delta' }, delta(s.expense, d.previous.expense, { invert: true }))),
    h('div', { class: 'card stat' }, h('span', { class: 'label' }, 'Cash flow'), h('span', { class: ['figure', s.net < 0 ? 'neg' : ''] }, money(s.net, { sign: true })), h('span', { class: 'delta' }, s.income ? `Kept ${pct(Math.max(0, s.net) / s.income)} of income` : 'Income minus spending')));

  const flow = h('div', { class: 'card' },
    h('div', { class: 'card-head' }, h('h2', null, 'Cash flow'), h('span', { class: 'sub' }, 'Last 12 months'),
      h('div', { class: 'right' }, h('span', { class: 'row hint' }, dot('var(--accent)'), 'Income'), h('span', { class: 'row hint' }, dot('var(--chart-neutral-2)'), 'Spending'))),
    h('div', { class: 'chart-box' }, h('canvas', { id: 'c-flow', 'aria-label': 'Income and spending per month', role: 'img' })));

  const row2 = h('div', { class: 'grid cols-main' }, flow, allowanceCard(d));

  // spending by category
  const cats = s.byCategory;
  const catCard = h('div', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', null, 'Spending by category'), h('div', { class: 'right' }, h('a', { href: '#/reports', class: 'hint' }, 'Reports'))),
    cats.length ? h('div', { class: 'split' },
      h('div', { class: 'chart-box sm' }, h('canvas', { id: 'c-donut', role: 'img', 'aria-label': 'Spending by category' })),
      h('div', { class: 'legend' }, cats.slice(0, 7).map(c => h('a', { class: 'legend-row', href: `#/transactions?category=${c.category_id || 'none'}`, style: { color: 'inherit', textDecoration: 'none' } }, dot(c.color), h('span', null, c.name), h('span', { class: 'pct' }, pct(c.share)), h('span', { class: 'amt' }, money(c.amount)))),
        cats.length > 7 ? h('div', { class: 'hint' }, `+ ${cats.length - 7} more`) : null))
      : empty({ compact: true, title: 'No spending in this period', text: 'Spending shows here by category once you record it.' }));

  const b = d.budgets;
  const budgetCard = h('div', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', null, 'Budgets'), h('span', { class: 'sub' }, fmtDate(b.month + '-01', 'month')), h('div', { class: 'right' }, h('a', { href: '#/budgets', class: 'hint' }, 'Manage'))),
    b.rows.length ? h('div', { class: 'stack', style: { gap: '14px' } },
      b.rows.slice(0, 6).map(x => h('div', null,
        h('div', { class: 'row', style: { justifyContent: 'space-between', marginBottom: '6px', flexWrap: 'nowrap' } }, h('span', { class: 'row', style: { gap: '8px', flexWrap: 'nowrap', minWidth: 0 } }, dot(x.color), h('span', null, x.category_name)),
          h('span', { class: 'money sec' }, money(x.spent), h('span', { class: 'muted' }, ' / ' + money(x.amount)))),
        progressBar(x.pct))),
      h('div', { class: 'row hint', style: { justifyContent: 'space-between' } }, h('span', null, 'Total'), h('span', { class: 'money' }, `${money(b.spent)} of ${money(b.total)}`)))
      : empty({ compact: true, title: 'No budgets yet', text: 'Set a monthly limit for the categories you want to watch.', actions: [h('a', { class: 'btn sm', href: '#/budgets' }, 'Set a budget')] }));

  const up = d.upcoming;
  const upcomingCard = h('div', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', null, 'Coming up'), h('span', { class: 'sub' }, 'Next 30 days'), h('div', { class: 'right' }, h('a', { href: '#/recurring', class: 'hint' }, 'Bills'))),
    up.length ? h('div', { class: 'list' }, up.slice(0, 7).map(u => h('div', { class: 'list-row' },
      h('span', { class: 'cat-icon' }, icon(u.kind === 'loan' ? 'handshake' : u.kind === 'income' ? 'wallet' : 'calendar-clock')),
      h('div', { class: 'grow' }, h('div', { class: 'title' }, u.name), h('div', { class: 'meta' }, relDay(u.date), u.overdue ? ' · ' : '', u.overdue ? h('span', { class: 'neg' }, 'overdue') : null, u.kind === 'income' && u.status === 'partial' ? ' · partly received' : '')),
      h('span', { class: ['amount', u.type === 'income' ? 'pos' : ''] }, (u.type === 'income' ? '+' : '') + money(u.amount)))))
      : empty({ compact: true, title: 'Nothing due', text: 'Bills, loan payments and expected allowance appear here.' }));

  const recentCard = h('div', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', null, 'Recent'), h('div', { class: 'right' }, h('a', { href: '#/transactions', class: 'hint' }, 'All transactions'))),
    d.recent.length ? h('div', { class: 'list' }, d.recent.map(t => h('div', { class: 'list-row', style: { cursor: 'pointer' }, onclick: () => openTxForm(t) },
      t.type === 'transfer' ? h('span', { class: 'cat-icon' }, icon('arrow-left-right')) : catIcon({ icon: t.category_icon, color: t.category_color }),
      h('div', { class: 'grow' }, h('div', { class: 'title' }, t.merchant || t.category_name || (t.type === 'transfer' ? 'Transfer' : '—')),
        h('div', { class: 'meta' }, fmtDate(t.date, 'short'), ' · ', t.type === 'transfer' ? `${t.account_name} → ${t.to_account_name}` : `${t.category_name || ''} · ${t.account_name}`)),
      h('span', { class: 'amount' }, txAmount(t)))))
      : empty({ compact: true, title: 'No transactions yet', text: 'Use Quick add above, paste a screenshot, or press N.', actions: [h('button', { class: 'btn sm', onclick: () => openTxForm() }, 'Add transaction'), h('button', { class: 'btn sm', onclick: () => openScreenshotFlow() }, 'From screenshot')] }));

  const loans = d.loans.filter(l => l.balance > 0);
  const owe = loans.filter(l => l.direction === 'owe').reduce((x, l) => x + l.balance, 0);
  const owed = loans.filter(l => l.direction === 'owed').reduce((x, l) => x + l.balance, 0);
  const loanCard = h('div', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', null, 'Loans'), h('div', { class: 'right' }, h('a', { href: '#/loans', class: 'hint' }, 'All loans'))),
    d.loans.length ? h('div', { class: 'stack', style: { gap: '12px' } },
      h('dl', { class: 'kv' }, h('dt', null, 'You owe'), h('dd', { class: owe ? 'neg' : '' }, money(owe)), h('dt', null, 'Owed to you'), h('dd', null, money(owed))),
      h('div', { class: 'list' }, loans.slice(0, 4).map(l => h('a', { class: 'list-row', href: `#/loans/${l.id}`, style: { color: 'inherit', textDecoration: 'none' } },
        h('div', { class: 'grow' }, h('div', { class: 'title' }, l.name), h('div', { class: 'meta' }, l.nextDueDate ? `Next ${relDay(l.nextDueDate)} · ${money(l.nextDueAmount)}` : 'No schedule', l.overdueAmount ? h('span', { class: 'neg' }, ' · overdue') : null)),
        h('span', { class: 'amount' }, money(l.balance))))))
      : empty({ compact: true, title: 'No loans', text: 'Track money you borrowed or lent, with interest and payments.', actions: [h('a', { class: 'btn sm', href: '#/loans' }, 'Add a loan')] }));

  const accCard = h('div', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', null, 'Accounts'), h('div', { class: 'right' }, h('a', { href: '#/accounts', class: 'hint' }, 'Manage'))),
    h('div', { class: 'list' }, d.accounts.filter(a => !a.archived).map(a => h('a', { class: 'list-row', href: `#/transactions?account=${a.id}`, style: { color: 'inherit', textDecoration: 'none' } },
      h('span', { class: 'cat-icon' }, icon(ACCOUNT_ICONS[a.kind])), h('div', { class: 'grow' }, h('div', { class: 'title' }, a.name)), moneyEl(a.balance, { color: true, cls: 'amount' })))),
    h('div', { class: 'chart-box sm', style: { height: '120px', marginTop: '12px' } }, h('canvas', { id: 'c-nw', role: 'img', 'aria-label': 'Net worth over 12 months' })),
    h('div', { class: 'hint' }, 'Net worth, last 12 months'));

  const inc = d.income.filter(x => x.receivedTotal || x.expectedTotal);
  const incomeCard = h('div', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', null, 'Income by source'), h('div', { class: 'right' }, h('a', { href: '#/income', class: 'hint' }, 'Income'))),
    inc.length ? h('div', { class: 'list' }, inc.map(x => h('div', { class: 'list-row' }, h('div', { class: 'grow' }, h('div', { class: 'title' }, x.name), h('div', { class: 'meta' }, x.expectedTotal ? `Expected ${money(x.expectedTotal)}` : 'No schedule')),
      h('span', { class: 'amount' }, money(x.receivedTotal)))),
    s.bySource.find(x => !x.income_source_id) ? h('div', { class: 'list-row' }, h('div', { class: 'grow' }, h('div', { class: 'title sec' }, 'No source')), h('span', { class: 'amount' }, money(s.bySource.find(x => !x.income_source_id).amount))) : null)
      : empty({ compact: true, title: 'No income in this period', text: 'Record allowance or salary to see it here.' }));

  return h('div', { class: 'stack' }, head, quickAddBar(), stats, row2,
    h('div', { class: 'grid cols-2' }, catCard, budgetCard),
    h('div', { class: 'grid cols-3' }, upcomingCard, recentCard, h('div', { class: 'stack' }, loanCard)),
    d.bills ? billsCard(d.bills) : null,
    h('div', { class: 'grid cols-2' }, accCard, incomeCard));
}

function billsCard(b) {
  const s = b.summary, tw = s.thisWeek;
  const res = tw && tw.result != null ? (tw.result < 0 ? `Short ${money(-tw.result)}` : `Left ${money(tw.result)}`) : tw && tw.empty ? 'No bills' : 'No money set';
  return h('div', { class: 'grid cols-3' },
    h('div', { class: 'card stack', style: { gap: '12px' } }, h('div', { class: 'card-head', style: { marginBottom: 0 } }, h('h2', null, 'This week\'s bills'), h('div', { class: 'right' }, h('a', { href: '#/bills', class: 'hint' }, 'Bills plan'))),
      h('div', { class: ['big-figure', tw && tw.result < 0 ? 'neg' : ''], style: { fontSize: '28px' } }, res),
      h('dl', { class: 'kv' }, h('dt', null, 'Bills this week'), h('dd', null, money(tw ? tw.due : 0)), h('dt', null, 'Overdue'), h('dd', { class: s.overdue ? 'neg' : '' }, money(s.overdue)), h('dt', null, 'Still owed'), h('dd', null, money(s.owed)))),
    h('div', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', null, 'Upcoming bills')),
      b.upcoming.length ? h('div', { class: 'list' }, b.upcoming.map(i => h('div', { class: 'list-row' }, h('div', { class: 'grow' }, h('div', { class: 'title' }, i.lender), h('div', { class: 'meta' }, relDay(i.due_date))), h('span', { class: 'amount' }, money(i.amount - (i.paid_amount || 0)))))) : empty({ compact: true, title: 'Nothing coming up' })),
    h('div', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', null, 'Left to pay by lender')),
      h('div', { class: 'list' }, b.lenders.map(l => h('div', { class: 'list-row' }, h('div', { class: 'grow' }, h('div', { class: 'title' }, l.lender), h('div', { class: 'meta' }, l.payoffMonth ? 'Done ' + fmtDate(l.payoffMonth + '-01', 'month') : '')), h('span', { class: 'amount' }, money(l.remaining)))))));
}

function allowanceCard(d) {
  const a = d.allowance;
  if (!a) return h('div', { class: 'card' }, empty({ compact: true, title: 'Allowance', text: 'Add an income source called Allowance to track it.' }));
  if (a.frequency === 'none' || !a.start_date) {
    return h('div', { class: 'card allowance-card' }, h('div', { class: 'card-head' }, h('h2', null, 'Allowance')),
      empty({ compact: true, title: 'Set your allowance schedule', text: 'Tell Monei how much you get and how often. It will show what is left until the next one and a safe amount to spend per day.', actions: [h('a', { class: 'btn sm primary', href: '#/income' }, 'Set schedule')] }));
  }
  const c = a.cycle;
  const meter = h('div', { class: 'meter', title: 'This month: received vs expected' }, a.occurrences.map(o => h('i', { class: o.status === 'received' ? 'on' : o.status === 'partial' ? 'part' : o.status === 'missed' ? 'miss' : '' })));
  const receive = async () => {
    try { const r = await api.post(`/api/income/${a.id}/receive`, {}); toast(`Recorded allowance of ${money(r.row.amount)}`, { undo: r.batch }); changed(); } catch (e) { errorToast(e); }
  };
  const dueNow = a.occurrences.find(o => (o.status === 'due' || o.status === 'missed') && o.date <= state.today);
  return h('div', { class: 'card allowance-card stack', style: { gap: '16px' } },
    h('div', { class: 'card-head', style: { marginBottom: 0 } }, h('h2', null, 'Allowance'), h('span', { class: 'sub' }, c && c.nextDate ? `Next ${relDay(c.nextDate)}` : ''), h('div', { class: 'right' }, h('a', { href: '#/income', class: 'hint' }, 'Details'))),
    h('div', null, h('div', { class: 'hint' }, 'Left until next allowance'),
      h('div', { class: ['big-figure', c && c.left < 0 ? 'neg' : ''], style: { marginTop: '6px' } }, money(c ? c.left : 0))),
    h('dl', { class: 'kv' },
      h('dt', null, 'Safe to spend per day'), h('dd', null, c ? money(c.safeDaily) : '—'),
      h('dt', null, 'Days left'), h('dd', null, c && c.daysLeft != null ? String(c.daysLeft) : '—'),
      h('dt', null, 'Spent this period'), h('dd', null, c ? money(c.spent) : '—')),
    h('div', null, h('div', { class: 'row', style: { justifyContent: 'space-between', marginBottom: '6px' } }, h('span', { class: 'hint' }, 'This month'), h('span', { class: 'money sec' }, `${money(a.receivedTotal)} of ${money(a.expectedTotal)}`)), meter),
    dueNow ? h('button', { class: 'btn accent', onclick: receive }, icon('check'), `Mark ${fmtDate(dueNow.date, 'short')} allowance received`) : null);
}

function drawCharts(view, d) {
  const f = view.querySelector('#c-flow');
  if (f) cashflowChart(f, d.monthly, d.monthly.map(m => fmtDate(m.month + '-01', 'mon')));
  const dn = view.querySelector('#c-donut');
  if (dn) donutChart(dn, d.summary.byCategory);
  const nw = view.querySelector('#c-nw');
  if (nw) { const c = lineChart(nw, d.netWorthSeries.map(x => fmtDate(x.month + '-01', 'mon')), d.netWorthSeries.map(x => x.net_worth)); if (c) { c.options.scales.y.display = false; c.options.scales.x.display = false; c.update('none'); } }
}
