'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { parseCommand, extractAmount, extractDate } = require('../src/lib/chatparse');
const { makeCtx } = require('./helpers-ctx');

const ctx = makeCtx('2026-12-09'); // a Wednesday
const P = (t) => parseCommand(t, ctx);
const K = ctx.byKey;

function like(t, expected) {
  const r = P(t);
  for (const [k, v] of Object.entries(expected)) assert.deepEqual(r[k], v, `${t} -> ${k}: got ${JSON.stringify(r[k])} (full: ${JSON.stringify(r)})`);
  return r;
}

test('amount parsing variants', () => {
  for (const [t, c] of [['250', 25000], ['₱1,234.50', 123450], ['1.5k', 150000], ['2k', 200000], ['php 300', 30000], ['p300', 30000], ['300 pesos', 30000], ['12.75', 1275]]) {
    assert.equal(extractAmount(`lunch ${t}`).amount, c, t);
  }
  assert.equal(extractAmount('7-eleven snacks').amount, null);
});

test('relative dates', () => {
  const t = ctx.today;
  assert.equal(extractDate('lunch yesterday', t).date, '2026-12-08');
  assert.equal(extractDate('lunch today', t).date, t);
  assert.equal(extractDate('3 days ago', t).date, '2026-12-06');
  assert.equal(extractDate('last friday', t).date, '2026-12-04');
  assert.equal(extractDate('on monday', t).date, '2026-12-07');
  assert.equal(extractDate('wednesday', t).date, '2026-12-09');
  assert.equal(extractDate('last wednesday', t).date, '2026-12-02');
  assert.equal(extractDate('dec 1', t).date, '2026-12-01');
  assert.equal(extractDate('on 25 november', t).date, '2026-11-25');
  assert.equal(extractDate('on the 15th', t).date, '2026-11-15');
  assert.equal(extractDate('2026-10-05', t).date, '2026-10-05');
  assert.equal(extractDate('12/1', t).date, '2026-12-01');
});

test('expenses', () => {
  like('add 250 lunch yesterday from GCash', { intent: 'add_transaction', type: 'expense', amount: 25000, date: '2026-12-08', account_id: 2, category_id: K.food, merchant: 'Lunch' });
  like('lunch 250 food', { type: 'expense', amount: 25000, category_id: K.food, merchant: 'Lunch', account_id: 1 });
  like('spent 1.5k on groceries at puregold using bpi', { type: 'expense', amount: 150000, category_id: K.groceries, account_id: 3, merchant: 'Puregold' });
  like('grab 180', { amount: 18000, category_id: K.transport, merchant: 'Grab' });
  like('₱1,234.50 jollibee', { amount: 123450, category_id: K.food, merchant: 'Jollibee' });
  like('netflix 549 via maya', { amount: 54900, category_id: K.subscriptions, account_id: 4 });
  like('coffee 120 on monday', { amount: 12000, date: '2026-12-07', category_id: K.food });
  like('meralco bill 2,345.60 paid with bpi', { amount: 234560, category_id: K.bills, account_id: 3 });
  like('bought shoes 2500', { amount: 250000, category_id: K.shopping });
  like('paid 300 for haircut', { amount: 30000, category_id: K.personal, type: 'expense' });
  like('random thing 99', { amount: 9900, category_id: K.other, merchant: 'Random Thing' });
  like('gcsh 100 snacks', { account_id: 2 }); // fuzzy account match
});

test('income', () => {
  like('I got paid 30000 salary', { intent: 'add_transaction', type: 'income', amount: 3000000, category_id: K.salary, income_source_id: 2, account_id: 3 });
  like('salary 30000', { type: 'income', amount: 3000000, income_source_id: 2 });
  like('received 2000 allowance', { type: 'income', amount: 200000, income_source_id: 1, category_id: K.allowance, account_id: 2 });
  like('got my allowance', { type: 'income', amount: 200000, income_source_id: 1, note: 'expected amount' });
  like('allowance 1500 to cash', { type: 'income', amount: 150000, account_id: 1, income_source_id: 1 });
  like('received 500 from mom', { type: 'income', amount: 50000, merchant: 'Mom' });
  like('+1000 refund', { type: 'income', amount: 100000, category_id: K.refunds });
});

test('transfers', () => {
  like('transfer 1000 from BPI to GCash', { intent: 'transfer', amount: 100000, account_id: 3, to_account_id: 2 });
  like('move 500 to maya', { intent: 'transfer', account_id: 1, to_account_id: 4 });
  like('sent 2k from gcash to bpi savings yesterday', { intent: 'transfer', amount: 200000, account_id: 2, to_account_id: 3, date: '2026-12-08' });
  like('transfer 100 from gcash to gcash', { intent: 'clarify' });
});

test('loans', () => {
  like("paid 2000 to John's loan", { intent: 'loan_payment', loan_id: 1, amount: 200000, direction: 'owe' });
  like('paid john 1500 from gcash', { intent: 'loan_payment', loan_id: 1, amount: 150000, account_id: 2 });
  like('Ana paid me 500', { intent: 'loan_payment', loan_id: 2, amount: 50000, direction: 'owed' });
  like('received 300 from ana', { intent: 'loan_payment', loan_id: 2, amount: 30000 });
  like('how much do I still owe John?', { intent: 'loan_balance', loan_id: 1 });
  like('how much does ana owe me', { intent: 'loan_balance', loan_id: 2 });
  like('show loans', { intent: 'show_loans', direction: null });
  like('who owes me?', { intent: 'show_loans', direction: 'owed' });
  like('my debts', { intent: 'show_loans' });
});

test('budgets', () => {
  like('set food budget 5000', { intent: 'set_budget', category_id: K.food, amount: 500000, month: null });
  like('budget 3000 for transport', { intent: 'set_budget', category_id: K.transport, amount: 300000 });
  like('set groceries budget to 4k for january 2027', { intent: 'set_budget', category_id: K.groceries, amount: 400000, month: '2027-01' });
  like("how's my food budget?", { intent: 'budget_status', category_id: K.food, month: '2026-12' });
  like('budget status', { intent: 'budget_status', category_id: null });
});

test('queries', () => {
  like('how much did I spend on food this month?', { intent: 'query_spend', category_id: K.food, range: { from: '2026-12-01', to: '2026-12-31', label: 'this month' } });
  like('how much did i spend at jollibee last week', { intent: 'query_spend', merchant: 'jollibee', range: { from: '2026-11-30', to: '2026-12-06', label: 'last week' } });
  like('how much did I spend in november', { intent: 'query_spend', range: { from: '2026-11-01', to: '2026-11-30', label: 'November 2026' } });
  like('what did i spend last 7 days', { intent: 'query_spend', range: { from: '2026-12-03', to: '2026-12-09', label: 'the last 7 days' } });
  like("what's my balance?", { intent: 'query_balance', account_id: null });
  like('gcash balance', { intent: 'query_balance', account_id: 2 });
  like('balance of bpi', { intent: 'query_balance', account_id: 3 });
  like('net worth', { intent: 'net_worth' });
  like('how much did I earn this year', { intent: 'query_income', range: { from: '2026-01-01', to: '2026-12-31', label: 'this year' } });
  like('show recent transactions', { intent: 'recent', limit: 5 });
  like('show last 10 transactions', { intent: 'recent', limit: 10 });
  like('upcoming bills', { intent: 'upcoming' });
});

test('allowance questions', () => {
  like('how much allowance is left?', { intent: 'allowance_left' });
  like('allowance left', { intent: 'allowance_left' });
  like('when is my next allowance?', { intent: 'next_allowance' });
  like('how much allowance did i get this month', { intent: 'allowance_status' });
});

test('statements', () => {
  like('make my November statement as a spreadsheet', { intent: 'statement', format: 'xlsx', range: { from: '2026-11-01', to: '2026-11-30', label: 'November 2026' } });
  like('make my november statement as a doc', { intent: 'statement', format: 'docx' });
  like('generate statement for this year as pdf', { intent: 'statement', format: 'pdf', range: { from: '2026-01-01', to: '2026-12-31', label: 'this year' } });
  like('export last month report as excel', { intent: 'statement', format: 'xlsx', range: { from: '2026-11-01', to: '2026-11-30', label: 'last month' } });
});

test('undo, delete, help, unknown', () => {
  like('undo', { intent: 'undo' });
  like('undo that', { intent: 'undo' });
  like('delete last transaction', { intent: 'delete_last' });
  like('remove the last entry', { intent: 'delete_last' });
  like('help', { intent: 'help' });
  const u = P('blah blah');
  assert.equal(u.intent, 'unknown');
  assert.ok(u.examples.length >= 5);
  assert.equal(P('').intent, 'empty');
});

test('document commands', () => {
  like('sort my November doc by date', { intent: 'doc_edit', action: 'sort', by: 'date', dir: 'asc', ref: { period: '2026-11' } });
  like('sort the november expenses doc by amount, biggest first', { intent: 'doc_edit', action: 'sort', by: 'amount', dir: 'desc' });
  like('fix the totals in budget.docx', { intent: 'doc_edit', action: 'totals' });
  like('recalculate the subtotals in my budget doc', { intent: 'doc_edit', action: 'totals', ref: { class: 'budget' } });
  like('group my statement doc by category', { intent: 'doc_edit', action: 'group', by: 'category', ref: { class: 'statement' } });
  like('organize the allowance log by month', { intent: 'doc_edit', action: 'group', by: 'month', ref: { class: 'allowance' } });
  like('clean up Allowance log.docx', { intent: 'doc_edit', action: 'clean' });
  like('format the dates in my november doc', { intent: 'doc_edit', action: 'format' });
  like('update my allowance log with this week', { intent: 'doc_edit', action: 'update', mode: 'append', ref: { class: 'allowance' }, range: { from: '2026-12-07', to: '2026-12-13', label: 'this week' } });
  like('import the expenses from the doc I just uploaded', { intent: 'doc_import', type: 'expense', ref: { latest: true } });
  like('import my november statement doc', { intent: 'doc_import', type: null, ref: { class: 'statement', period: '2026-11' } });
  like('file my documents', { intent: 'doc_file' });
  like('organize my documents', { intent: 'doc_file' });
  // money commands are not mistaken for document commands
  like('make my November statement as a spreadsheet', { intent: 'statement' });
  like('set food budget 5000', { intent: 'set_budget' });
  like('load 99 via gcash', { intent: 'add_transaction', amount: 9900 });
});
