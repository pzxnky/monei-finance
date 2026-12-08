'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { parseCSV, toCSV } = require('../src/lib/csv');
const I = require('../src/services/importer');
const { findDuplicates, dupKey } = require('../src/lib/rules');

const env = (existing = []) => ({
  categories: [{ id: 1, name: 'Food & dining', kind: 'expense' }, { id: 2, name: 'Salary', kind: 'income' }, { id: 3, name: 'Other', kind: 'expense' }, { id: 4, name: 'Other income', kind: 'income' }],
  accounts: [{ id: 10, name: 'BPI Savings' }, { id: 11, name: 'GCash' }],
  rules: [], dateOrder: 'MDY', existing,
  categorize: (text, kind) => (/jollibee|lunch/i.test(text) ? 1 : kind === 'income' ? 4 : 3),
});

test('CSV parsing: quotes, embedded commas/newlines, BOM, semicolons', () => {
  const rows = parseCSV('﻿Date,Description,Amount\r\n2026-03-01,"Jollibee, SM North",-250.00\r\n2026-03-02,"Line1\nLine2","1,000.00"\r\n');
  assert.deepEqual(rows, [['Date', 'Description', 'Amount'], ['2026-03-01', 'Jollibee, SM North', '-250.00'], ['2026-03-02', 'Line1\nLine2', '1,000.00']]);
  assert.deepEqual(parseCSV('a;b\n1;2\n'), [['a', 'b'], ['1', '2']]);
  assert.deepEqual(parseCSV('a,"say ""hi"""\n'), [['a', 'say "hi"']]);
  const out = toCSV([['x', '=SUM(A1)', 'a,b', -5]]);
  assert.ok(out.includes("'=SUM(A1)") && out.includes('"a,b"') && out.includes(',-5'));
});

test('mapping a signed-amount CSV', () => {
  const table = { rows: parseCSV('Date,Description,Amount,Category\n03/01/2026,Jollibee,-250.00,\n03/02/2026,Payroll,"30,000.00",Salary\n03/03/2026,Mystery,abc,\n13/45/2026,Bad date,-1.00,\n') };
  const hr = I.guessHeaderRow(table.rows);
  assert.equal(hr, 0);
  const headers = I.headersOf(table, hr);
  const cfg = { ...I.guessMapping(headers), header_row: hr, default_account_id: 10 };
  assert.equal(cfg.amount_mode, 'signed');
  assert.equal(cfg.columns.date, 0); assert.equal(cfg.columns.description, 1); assert.equal(cfg.columns.amount, 2); assert.equal(cfg.columns.category, 3);
  const rows = I.applyMapping(table, cfg, env());
  assert.equal(rows.length, 4);
  assert.deepEqual([rows[0].date, rows[0].type, rows[0].amount, rows[0].category_id, rows[0].account_id], ['2026-03-01', 'expense', 25000, 1, 10]);
  assert.deepEqual([rows[1].type, rows[1].amount, rows[1].category_id], ['income', 3000000, 2]);
  assert.ok(rows[2].errors.some(e => /amount/.test(e)));
  assert.ok(rows[3].errors.some(e => /date/i.test(e)));
});

test('mapping debit/credit columns, DMY dates, account column, positive = expense', () => {
  const table = { rows: parseCSV('Posting Date,Particulars,Debit,Credit,Account\n05/03/2026,Grab,180.00,,GCash\n06/03/2026,Refund,,99.50,Unknown\n') };
  const cfg = { ...I.guessMapping(I.headersOf(table, 0)), header_row: 0, default_account_id: 10, date_format: 'DD/MM/YYYY' };
  assert.equal(cfg.amount_mode, 'split');
  const rows = I.applyMapping(table, cfg, env());
  assert.deepEqual([rows[0].date, rows[0].type, rows[0].amount, rows[0].account_id], ['2026-03-05', 'expense', 18000, 11]);
  assert.deepEqual([rows[1].date, rows[1].type, rows[1].amount, rows[1].account_id], ['2026-03-06', 'income', 9950, 10]);
  assert.ok(rows[1].warning);
  const t2 = { rows: [['Date', 'What', 'Amount'], ['2026-03-01', 'Card purchase', '500.00'], ['2026-03-02', 'Payment', '-1,000.00']] };
  const r2 = I.applyMapping(t2, { header_row: 0, columns: { date: 0, description: 1, amount: 2 }, amount_mode: 'signed', expense_sign: 'positive', default_account_id: 10 }, env());
  assert.deepEqual(r2.map(r => [r.type, r.amount]), [['expense', 50000], ['income', 100000]]);
});

test('duplicate detection against existing data and within the file', () => {
  const existing = [{ id: 7, date: '2026-03-01', amount: 25000, type: 'expense', merchant: 'JOLLIBEE' }];
  const table = { rows: [['Date', 'Desc', 'Amount'], ['2026-03-01', 'Jollibee', '-250'], ['2026-03-01', 'Jollibee', '-250'], ['2026-03-01', 'Jollibee', '-251'], ['2026-03-02', 'Coffee', '-120'], ['2026-03-02', 'coffee', '-120.00']] };
  const rows = I.applyMapping(table, { header_row: 0, columns: { date: 0, description: 1, amount: 2 }, amount_mode: 'signed', default_account_id: 10 }, env(existing));
  assert.deepEqual(rows.map(r => r.duplicate), [true, true, false, false, true]);
  assert.equal(rows[0].duplicate_of.id, 7);
  assert.equal(rows[4].duplicate_of.index, 3);
  assert.equal(dupKey({ date: '2026-01-01', amount: 100, type: 'expense', merchant: "McDonald's" }), dupKey({ date: '2026-01-01', amount: 100, type: 'expense', merchant: 'mcdonalds' }));
  assert.deepEqual(findDuplicates([{ date: 'a', amount: 1, merchant: 'x' }], []), [{ duplicate: false }]);
});

test('PDF statement lines become rows (with continuation lines)', () => {
  const rows = I.pdfToTable([
    ['Statement of Account'], ['Date', 'Description', 'Debit', 'Credit', 'Balance'],
    ['03/01/2026', 'POS JOLLIBEE', '250.00', '9,750.00'], ['SM NORTH EDSA'], ['03/02/2026 PAYROLL', '30,000.00', '39,750.00'], ['Page 1 of 1'],
  ]);
  assert.deepEqual(rows, [['03/01/2026', 'POS JOLLIBEE SM NORTH EDSA', '250.00', '9,750.00', ''], ['03/02/2026', 'PAYROLL', '30,000.00', '39,750.00', '']]);
});
