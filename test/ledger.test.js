'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createApp } = require('../src/app');
const { tempDir } = require('./helpers');
const R = require('../src/lib/rollups');

function fresh() {
  const dir = tempDir();
  const a = createApp({ dataDir: dir });
  const ctx = { username: 'tester' };
  const cash = a.repo.create('accounts', { name: 'Cash', kind: 'cash', opening_balance: 500000 }, ctx);
  const gcash = a.repo.create('accounts', { name: 'GCash', kind: 'ewallet', opening_balance: 100000 }, ctx);
  const card = a.repo.create('accounts', { name: 'Credit card', kind: 'credit', opening_balance: -250000 }, ctx);
  const cat = name => a.db.prepare('SELECT id FROM categories WHERE name = ?').get(name).id;
  return { ...a, dir, ctx, cash, gcash, card, cat, done: async () => { await a.close(); fs.rmSync(dir, { recursive: true, force: true }); } };
}

test('balances with income, expense and transfers', async () => {
  const t = fresh();
  try {
    const add = d => t.finance.createTransaction(d, t.ctx).row;
    add({ date: '2026-03-01', type: 'income', amount: '30,000', account_id: t.cash.id, merchant: 'Salary' });
    add({ date: '2026-03-02', type: 'expense', amount: '250.50', account_id: t.cash.id, merchant: 'Jollibee' });
    add({ date: '2026-03-03', type: 'transfer', amount: '1,000', account_id: t.cash.id, to_account_id: t.gcash.id });
    add({ date: '2026-03-04', type: 'expense', amount: '99.99', account_id: t.gcash.id, merchant: 'Load' });
    add({ date: '2026-03-05', type: 'transfer', amount: '500', account_id: t.gcash.id, to_account_id: t.card.id }); // paying the card
    add({ date: '2026-03-06', type: 'expense', amount: '1,200', account_id: t.card.id, merchant: 'Shopee' });
    const b = Object.fromEntries(t.ledger.accounts().map(a => [a.name, a.balance]));
    assert.equal(b.Cash, 500000 + 3000000 - 25050 - 100000); // 3,374,950
    assert.equal(b.GCash, 100000 + 100000 - 9999 - 50000);
    assert.equal(b['Credit card'], -250000 + 50000 - 120000);
    const total = Object.values(b).reduce((s, x) => s + x, 0);
    // transfers never change the total: total = openings + income - expenses
    assert.equal(total, (500000 + 100000 - 250000) + 3000000 - (25050 + 9999 + 120000));
    const nw = t.ledger.netWorth('2026-03-31');
    assert.equal(nw.netWorth, total);
    assert.equal(nw.liabilities, 320000);
    // balance as of a date
    assert.equal(t.ledger.balanceAt('2026-03-02', [t.cash.id]), 500000 + 3000000 - 25050);
    // running balance column for the cash account
    const list = t.ledger.transactions({ account_id: t.cash.id, sort: 'date', dir: 'asc' }).rows;
    assert.deepEqual(list.map(r => r.running_balance), [3500000, 3474950, 3374950]);
    // search: words match text only; an amount matches that exact amount
    assert.deepEqual(t.ledger.transactions({ q: 'jolli' }).rows.map(r => r.merchant), ['Jollibee']);
    assert.equal(t.ledger.transactions({ q: 'nothing like this' }).total, 0);
    assert.deepEqual(t.ledger.transactions({ q: '250.50' }).rows.map(r => r.merchant), ['Jollibee']);
    assert.deepEqual(t.ledger.transactions({ q: '1,200' }).rows.map(r => r.merchant), ['Shopee']);
    // transfers validation
    assert.throws(() => add({ date: '2026-03-07', type: 'transfer', amount: 1, account_id: t.cash.id, to_account_id: t.cash.id }), /different/);
    assert.throws(() => add({ date: '2026-03-07', type: 'transfer', amount: 1, account_id: t.cash.id }), /"to" account/);
    assert.throws(() => add({ date: '2026-03-07', type: 'expense', amount: 0, account_id: t.cash.id }), /at least/);
    assert.throws(() => add({ date: '2026-02-30', type: 'expense', amount: 1, account_id: t.cash.id }), /date/);
    assert.throws(() => add({ date: '2026-03-07', type: 'expense', amount: '1.2.3', account_id: t.cash.id }), /valid amount/);
  } finally { await t.done(); }
});

test('monthly rollups and category totals', async () => {
  const t = fresh();
  try {
    const add = d => t.finance.createTransaction(d, t.ctx).row;
    add({ date: '2026-01-31', type: 'expense', amount: 10000, account_id: t.cash.id, merchant: 'lunch' });
    add({ date: '2026-02-01', type: 'expense', amount: 20000, account_id: t.cash.id, merchant: 'grab' });
    add({ date: '2026-02-15', type: 'income', amount: 500000, account_id: t.cash.id, merchant: 'allowance' });
    add({ date: '2026-02-28', type: 'transfer', amount: 40000, account_id: t.cash.id, to_account_id: t.gcash.id });
    add({ date: '2026-03-01', type: 'expense', amount: 5000, account_id: t.gcash.id, merchant: 'coffee' });
    const m = t.ledger.monthly({ fromKey: '2025-12', toKey: '2026-03' });
    assert.deepEqual(m.map(x => [x.month, x.income, x.expense, x.net]), [['2025-12', 0, 0, 0], ['2026-01', 0, 10000, -10000], ['2026-02', 500000, 20000, 480000], ['2026-03', 0, 5000, -5000]]);
    const s = t.ledger.summary({ from: '2026-01-01', to: '2026-03-31' });
    assert.equal(s.income, 500000); assert.equal(s.expense, 35000); assert.equal(s.net, 465000);
    assert.equal(s.byCategory.find(c => c.name === 'Food & dining').amount, 15000);
    assert.equal(s.byCategory.reduce((x, c) => x + c.amount, 0), s.expense);
    assert.equal(s.bySource.reduce((x, c) => x + c.amount, 0), s.income);
    // pure totals with an account subset count transfers across the boundary
    const tt = R.totals(t.ledger.rawTransactions({}), [t.gcash.id]);
    assert.equal(tt.transfersIn, 40000); assert.equal(tt.expense, 5000);
  } finally { await t.done(); }
});

test('budgets: per-month override, default every month, totals', async () => {
  const t = fresh();
  try {
    const food = t.cat('Food & dining'), transport = t.cat('Transport');
    t.finance.setBudget({ category_id: food, amount: '5,000' }, t.ctx);
    t.finance.setBudget({ category_id: transport, amount: 200000 }, t.ctx);
    t.finance.setBudget({ category_id: food, month: '2026-03', amount: 600000 }, t.ctx);
    t.finance.setBudget({ category_id: food, amount: 550000 }, t.ctx); // update default, not a duplicate
    assert.equal(t.db.prepare('SELECT COUNT(*) n FROM budgets WHERE deleted_at IS NULL').get().n, 3);
    const add = d => t.finance.createTransaction(d, t.ctx).row;
    add({ date: '2026-03-02', type: 'expense', amount: 123456, account_id: t.cash.id, category_id: food });
    add({ date: '2026-03-03', type: 'expense', amount: 250000, account_id: t.cash.id, category_id: transport });
    add({ date: '2026-03-04', type: 'expense', amount: 1000, account_id: t.cash.id, category_id: t.cat('Health') });
    add({ date: '2026-04-01', type: 'expense', amount: 7777, account_id: t.cash.id, category_id: food });
    const mar = t.ledger.budgets('2026-03');
    const f = mar.rows.find(r => r.category_id === food), tr = mar.rows.find(r => r.category_id === transport);
    assert.equal(f.amount, 600000); assert.equal(f.spent, 123456); assert.equal(f.remaining, 476544);
    assert.equal(tr.remaining, -50000);
    assert.equal(mar.total, 800000); assert.equal(mar.spent, 373456); assert.equal(mar.unbudgetedSpent, 1000);
    const apr = t.ledger.budgets('2026-04');
    assert.equal(apr.rows.find(r => r.category_id === food).amount, 550000);
    assert.equal(apr.rows.find(r => r.category_id === food).spent, 7777);
    assert.throws(() => t.finance.setBudget({ category_id: t.cat('Salary'), amount: 1 }, t.ctx), /expense/);
  } finally { await t.done(); }
});

test('audit log, soft delete, restore and undo', async () => {
  const t = fresh();
  try {
    const r = t.finance.createTransaction({ date: '2026-03-01', type: 'expense', amount: 1000, account_id: t.cash.id, merchant: 'A' }, t.ctx);
    const u = t.finance.updateTransaction(r.row.id, { amount: 2000 }, t.ctx);
    assert.equal(u.row.amount, 2000);
    const audits = t.db.prepare("SELECT * FROM audit WHERE entity = 'transactions' AND entity_id = ? ORDER BY id").all(r.row.id);
    assert.deepEqual(audits.map(a => a.action), ['create', 'update']);
    assert.equal(JSON.parse(audits[1].before).amount, 1000);
    assert.equal(JSON.parse(audits[1].after).amount, 2000);
    assert.equal(audits[0].username, 'tester');
    t.repo.undoBatch(u.batch, t.ctx);
    assert.equal(t.repo.get('transactions', r.row.id).amount, 1000);
    const d = t.finance.deleteTransaction(r.row.id, t.ctx);
    assert.equal(t.repo.get('transactions', r.row.id), null);
    assert.equal(t.ledger.trash().filter(x => x.entity === 'transactions').length, 1);
    t.repo.undoBatch(d.batch, t.ctx);
    assert.ok(t.repo.get('transactions', r.row.id));
    t.finance.deleteTransaction(r.row.id, t.ctx);
    t.repo.restore('transactions', r.row.id, t.ctx);
    assert.ok(t.repo.get('transactions', r.row.id));
    // undoLast walks back the stack
    t.finance.createTransaction({ date: '2026-03-02', type: 'expense', amount: 5, account_id: t.cash.id }, t.ctx);
    const before = t.ledger.accounts().find(a => a.id === t.cash.id).balance;
    t.repo.undoLast(t.ctx);
    assert.equal(t.ledger.accounts().find(a => a.id === t.cash.id).balance, before + 5);
    // account with transactions cannot be deleted
    assert.throws(() => t.finance.deleteAccount(t.cash.id, t.ctx), /Archive/);
    // purge only from trash
    assert.throws(() => t.repo.purge('transactions', r.row.id, t.ctx), /trash/);
  } finally { await t.done(); }
});

test('auto-categorization learns from corrections', async () => {
  const t = fresh();
  try {
    const a = t.finance.createTransaction({ date: '2026-03-01', type: 'expense', amount: 1000, account_id: t.cash.id, merchant: 'Kuya Bens Carinderia' }, t.ctx).row;
    assert.equal(a.category_id, t.cat('Other'));
    t.finance.updateTransaction(a.id, { category_id: t.cat('Food & dining') }, t.ctx);
    const b = t.finance.createTransaction({ date: '2026-03-02', type: 'expense', amount: 900, account_id: t.cash.id, merchant: 'Kuya Bens Carinderia' }, t.ctx).row;
    assert.equal(b.category_id, t.cat('Food & dining'));
    const rule = t.db.prepare("SELECT * FROM rules WHERE source = 'learned'").get();
    assert.equal(rule.pattern, 'kuya bens carinderia');
    // learned rule beats a default keyword rule
    const c = t.finance.createTransaction({ date: '2026-03-02', type: 'expense', amount: 900, account_id: t.cash.id, merchant: 'Shell' }, t.ctx).row;
    assert.equal(c.category_id, t.cat('Transport'));
    t.finance.updateTransaction(c.id, { category_id: t.cat('Shopping') }, t.ctx);
    const d = t.finance.createTransaction({ date: '2026-03-03', type: 'expense', amount: 100, account_id: t.cash.id, merchant: 'Shell' }, t.ctx).row;
    assert.equal(d.category_id, t.cat('Shopping'));
    // duplicate warning
    const dup = t.finance.createTransaction({ date: '2026-03-03', type: 'expense', amount: 100, account_id: t.cash.id, merchant: 'shell' }, t.ctx);
    assert.equal(dup.duplicates.length, 1);
    // income category must match type
    assert.throws(() => t.finance.createTransaction({ date: '2026-03-03', type: 'income', amount: 100, account_id: t.cash.id, category_id: t.cat('Transport') }, t.ctx), /for expense/);
  } finally { await t.done(); }
});

test('loans with linked transactions keep balances consistent', async () => {
  const t = fresh();
  try {
    const loan = t.finance.createLoan({ name: 'Loan from John', counterparty: 'John', direction: 'owe', principal: '12,000', interest_type: 'simple', rate: 10, term_months: 12, start_date: '2026-01-15', record_disbursement: true, disbursement_account_id: t.gcash.id }, t.ctx).row;
    const nw0 = t.ledger.netWorth('2026-01-20');
    assert.equal(t.ledger.accounts().find(a => a.id === t.gcash.id).balance, 100000 + 1200000);
    assert.equal(nw0.payable, 1320000); // principal + flat interest
    const p = t.finance.recordLoanPayment(loan.id, { date: '2026-02-15', amount: 110000, account_id: t.gcash.id }, t.ctx);
    assert.ok(p.transaction);
    const l = t.ledger.loan(loan.id, '2026-02-20');
    assert.equal(l.status.balance, 1210000);
    assert.equal(l.status.interestPaid, 10000);
    assert.equal(t.ledger.accounts().find(a => a.id === t.gcash.id).balance, 100000 + 1200000 - 110000);
    // editing the linked transaction updates the payment
    t.finance.updateTransaction(p.transaction.id, { amount: 220000 }, t.ctx);
    assert.equal(t.ledger.loan(loan.id).payments[0].amount, 220000);
    // deleting the payment removes its transaction
    t.finance.deleteLoanPayment(p.row.id, t.ctx);
    assert.equal(t.repo.get('transactions', p.transaction.id), null);
    assert.equal(t.ledger.loan(loan.id).status.balance, 1320000);
    // lent money
    const lent = t.finance.createLoan({ name: 'Lent to Ana', counterparty: 'Ana', direction: 'owed', principal: 50000, start_date: '2026-03-01', due_date: '2026-04-01', record_disbursement: true, disbursement_account_id: t.cash.id }, t.ctx).row;
    t.finance.recordLoanPayment(lent.id, { date: '2026-03-10', amount: 20000, account_id: t.cash.id }, t.ctx);
    const nw = t.ledger.netWorth('2026-03-11');
    assert.equal(nw.receivable, 30000);
    assert.throws(() => t.finance.createLoan({ name: 'x', counterparty: 'y', direction: 'owe', principal: 100, interest_type: 'amortized', rate: 5, start_date: '2026-01-01' }, t.ctx), /term/);
    assert.throws(() => t.finance.recordLoanPayment(lent.id, { date: '2026-02-01', amount: 1 }, t.ctx), /before the loan/);
  } finally { await t.done(); }
});

test('recurring items and auto income generate entries idempotently', async () => {
  const t = fresh();
  try {
    const rec = t.finance.createRecurring({ name: 'Netflix', type: 'expense', amount: 54900, account_id: t.gcash.id, category_id: t.cat('Subscriptions'), frequency: 'monthly', start_date: '2026-01-31', mode: 'auto' }, t.ctx).row;
    assert.equal(t.finance.processDue('2026-04-15', t.ctx), 3); // Jan 31, Feb 28, Mar 31
    assert.equal(t.finance.processDue('2026-04-15', t.ctx), 0);
    assert.equal(t.repo.get('recurring', rec.id).next_date, '2026-04-30');
    const dates = t.ledger.transactions({ source: 'recurring', sort: 'date', dir: 'asc' }).rows.map(r => r.date);
    assert.deepEqual(dates, ['2026-01-31', '2026-02-28', '2026-03-31']);
    const rem = t.finance.createRecurring({ name: 'Rent', type: 'expense', amount: 800000, account_id: t.cash.id, frequency: 'monthly', start_date: '2026-04-05' }, t.ctx).row;
    t.finance.processDue('2026-04-20', t.ctx);
    assert.equal(t.ledger.upcoming('2026-04-20').filter(u => u.kind === 'recurring' && u.id === rem.id && u.overdue).length, 1);
    t.finance.recordRecurring(rem.id, {}, t.ctx);
    assert.equal(t.repo.get('recurring', rem.id).next_date, '2026-05-05');
    t.finance.skipRecurring(rem.id, t.ctx);
    assert.equal(t.repo.get('recurring', rem.id).next_date, '2026-06-05');
    // allowance auto mode
    const src = t.ledger.primaryAllowance();
    t.finance.saveIncomeSource(src.id, { expected_amount: 150000, frequency: 'weekly', start_date: '2026-04-03', account_id: t.gcash.id, mode: 'auto' }, t.ctx);
    // one received manually already for Apr 3 -> not generated again
    t.finance.receiveIncome(src.id, { date: '2026-04-03' }, t.ctx);
    t.finance.processDue('2026-04-17', t.ctx);
    const got = t.ledger.sourceIncome(src.id).map(x => x.date);
    assert.deepEqual(got, ['2026-04-03', '2026-04-10', '2026-04-17']);
    t.finance.processDue('2026-04-17', t.ctx);
    assert.equal(t.ledger.sourceIncome(src.id).length, 3);
  } finally { await t.done(); }
});
