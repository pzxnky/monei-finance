'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ExcelJS = require('exceljs');
const JSZip = require('jszip');
const { HyperFormula } = require('hyperformula');
const { createApp } = require('../src/app');
const { tempDir } = require('./helpers');
const ST = require('../src/services/statements');
const { formatCents, centsToNumber } = require('../src/lib/money');

function seed() {
  const dir = tempDir();
  const a = createApp({ dataDir: dir });
  const ctx = { username: 'tester' };
  const cash = a.repo.create('accounts', { name: 'Cash', kind: 'cash', opening_balance: 123456 }, ctx);
  const gcash = a.repo.create('accounts', { name: 'GCash', kind: 'ewallet', opening_balance: 50000 }, ctx);
  const bank = a.repo.create('accounts', { name: 'BPI', kind: 'bank', opening_balance: 1000000 }, ctx);
  const cat = n => a.db.prepare('SELECT id FROM categories WHERE name = ?').get(n).id;
  const src = a.ledger.primaryAllowance();
  a.finance.saveIncomeSource(src.id, { expected_amount: 200000, frequency: 'weekly', start_date: '2026-10-30', account_id: gcash.id, mode: 'remind' }, ctx);
  const add = d => a.finance.createTransaction(d, ctx).row;
  // October (before the period) affects the opening balance
  add({ date: '2026-10-30', type: 'income', amount: 200000, account_id: gcash.id, income_source_id: src.id });
  add({ date: '2026-10-31', type: 'expense', amount: 33333, account_id: cash.id, merchant: 'Jollibee' });
  // November
  for (const d of ['2026-11-06', '2026-11-13', '2026-11-20', '2026-11-27']) add({ date: d, type: 'income', amount: 200000, account_id: gcash.id, income_source_id: src.id, merchant: 'Allowance' });
  add({ date: '2026-11-15', type: 'income', amount: 150000, account_id: bank.id, merchant: 'Lola', category_id: cat('Gifts received') });
  add({ date: '2026-11-02', type: 'expense', amount: 25050, account_id: cash.id, merchant: 'Jollibee' });
  add({ date: '2026-11-03', type: 'expense', amount: 18000, account_id: gcash.id, merchant: 'Grab' });
  add({ date: '2026-11-03', type: 'expense', amount: 99999, account_id: bank.id, merchant: 'Meralco' });
  add({ date: '2026-11-10', type: 'expense', amount: 1, account_id: gcash.id, merchant: 'Fee', category_id: cat('Fees & charges') });
  add({ date: '2026-11-11', type: 'transfer', amount: 50000, account_id: bank.id, to_account_id: cash.id });
  add({ date: '2026-11-12', type: 'transfer', amount: 30000, account_id: gcash.id, to_account_id: bank.id });
  add({ date: '2026-11-30', type: 'expense', amount: 450075, account_id: bank.id, merchant: 'Shopee "sale"' });
  // December (after the period) must not count
  add({ date: '2026-12-01', type: 'expense', amount: 77777, account_id: cash.id, merchant: 'Later' });
  a.finance.setBudget({ category_id: cat('Food & dining'), amount: 300000 }, ctx);
  a.finance.createLoan({ name: 'Loan from John', counterparty: 'John', direction: 'owe', principal: 1000000, interest_type: 'amortized', rate: 12, term_months: 6, start_date: '2026-10-01' }, ctx);
  return { ...a, dir, cash, gcash, bank, done: async () => { await a.close(); fs.rmSync(dir, { recursive: true, force: true }); } };
}

/** Evaluate every formula in an ExcelJS workbook with HyperFormula (independent of the cached results). */
async function evaluate(buf) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf);
  const sheets = {};
  for (const ws of wb.worksheets) {
    const rows = [];
    for (let r = 1; r <= ws.rowCount; r++) {
      const row = [];
      for (let c = 1; c <= ws.columnCount; c++) {
        const v = ws.getCell(r, c).value;
        if (v && typeof v === 'object' && v.formula) row.push('=' + v.formula);
        else if (v instanceof Date) row.push(Math.round(v.getTime() / 86400000) + 25569);
        else row.push(v == null ? null : v);
      }
      rows.push(row);
    }
    sheets[ws.name] = rows;
  }
  const hf = HyperFormula.buildFromSheets(sheets, { licenseKey: 'gpl-v3' });
  const val = (sheet, addr) => {
    const id = hf.getSheetId(sheet);
    const m = /^([A-Z]+)(\d+)$/.exec(addr);
    const col = m[1].split('').reduce((s, ch) => s * 26 + ch.charCodeAt(0) - 64, 0) - 1;
    return hf.getCellValue({ sheet: id, col, row: Number(m[2]) - 1 });
  };
  const find = (sheet, label) => {
    const rows = sheets[sheet];
    for (let i = 0; i < rows.length; i++) if (rows[i][0] === label) return i + 1;
    return null;
  };
  return { wb, sheets, val, find, hf };
}

const cents = n => Math.round(n * 100);

test('statement data reconciles with account balances', async () => {
  const a = seed();
  try {
    const d = ST.statementData(a.ledger, { from: '2026-11-01', to: '2026-11-30' });
    assert.equal(d.opening, a.ledger.balanceAt('2026-10-31'));
    assert.equal(d.closing, a.ledger.balanceAt('2026-11-30'));
    assert.equal(d.income, 950000);
    assert.equal(d.expense, 25050 + 18000 + 99999 + 1 + 450075);
    assert.equal(d.transfersIn, 0); assert.equal(d.transfersOut, 0); // all accounts: transfers are internal
    // one account: transfers cross the boundary
    const g = ST.statementData(a.ledger, { from: '2026-11-01', to: '2026-11-30', accountIds: [a.gcash.id] });
    assert.equal(g.opening, 50000 + 200000);
    assert.equal(g.transfersOut, 30000);
    assert.equal(g.closing, a.ledger.balanceAt('2026-11-30', [a.gcash.id]));
    assert.equal(g.bySource.find(s => s.name === 'Allowance').amount, 800000);
  } finally { await a.done(); }
});

test('xlsx statement: formulas recompute to the app numbers', async () => {
  const a = seed();
  try {
    for (const accountIds of [null, [a.gcash.id], [a.cash.id, a.bank.id]]) {
      const d = ST.statementData(a.ledger, { from: '2026-11-01', to: '2026-11-30', accountIds });
      const buf = await ST.statementXLSX(d, null);
      const { wb, val, find } = await evaluate(buf);
      assert.deepEqual(wb.worksheets.map(w => w.name), ['Summary', 'Transactions', 'Loans', 'Budgets']);
      const B = label => cents(val('Summary', 'B' + find('Summary', label)));
      assert.equal(B('Opening balance'), d.opening);
      assert.equal(B('Total income'), d.income);
      assert.equal(B('Total expenses'), d.expense);
      assert.equal(B('Transfers in'), d.transfersIn);
      assert.equal(B('Transfers out'), d.transfersOut);
      assert.equal(B('Net (income − expenses)'), d.net);
      assert.equal(B('Closing balance'), d.closing);
      assert.equal(B('Closing balance'), a.ledger.balanceAt('2026-11-30', accountIds));
      // per-category / per-source formulas
      const sum = wb.getWorksheet('Summary');
      for (const c of d.byCategory) {
        let row = null; sum.eachRow((r, i) => { if (r.getCell(1).value === c.name && i > find('Summary', 'Expenses by category')) row = i; });
        assert.equal(cents(val('Summary', 'B' + row)), c.amount, c.name);
      }
      for (const s of d.bySource) {
        let row = null; sum.eachRow((r, i) => { if (r.getCell(1).value === s.name && i > find('Summary', 'Income by source') && i < find('Summary', 'Expenses by category')) row = i; });
        assert.equal(cents(val('Summary', 'B' + row)), s.amount, s.name);
      }
      // running balance: last row equals closing
      const tx = wb.getWorksheet('Transactions');
      const balCol = tx.getRow(2).values.indexOf('Balance');
      const last = 2 + d.txns.length;
      if (d.txns.length) assert.equal(cents(val('Transactions', String.fromCharCode(64 + balCol) + last)), d.closing);
      assert.equal(tx.views[0].ySplit, 2); // frozen header
      if (d.txns.length) assert.ok(tx.autoFilter);
      // cached results written by the app agree with the recomputed ones
      const cached = sum.getCell('B' + find('Summary', 'Closing balance')).value.result;
      assert.equal(cents(cached), d.closing);
    }
  } finally { await a.done(); }
});

test('xlsx statement respects a custom template and loan/budget sheets', async () => {
  const a = seed();
  try {
    const d = ST.statementData(a.ledger, { from: '2026-11-01', to: '2026-11-30' });
    const tpl = { columns: [{ field: 'merchant', label: 'Payee' }, { field: 'date', label: 'Day' }, { field: 'amount', label: 'Signed' }], date_format: 'DD/MM/YYYY', number: { thousands: true, decimals: 2, symbol: false, negative: 'parens' } };
    const buf = await ST.statementXLSX(d, tpl);
    const { wb, val, find } = await evaluate(buf);
    const head = wb.getWorksheet('Transactions').getRow(2).values.slice(1);
    assert.deepEqual(head.slice(0, 3), ['Payee', 'Day', 'Signed']);
    assert.ok(head.includes('Money in') && head.includes('Balance'));
    assert.equal(wb.getWorksheet('Transactions').getCell('B3').numFmt, 'dd/mm/yyyy');
    assert.equal(cents(val('Summary', 'B' + find('Summary', 'Closing balance'))), d.closing);
    const loans = wb.getWorksheet('Loans');
    assert.equal(loans.getCell('A2').value, 'Loan from John');
    assert.equal(cents(val('Loans', 'G3')), d.loans.reduce((s, l) => s + l.balance, 0));
    const budgets = wb.getWorksheet('Budgets');
    assert.equal(budgets.getCell('B2').value, 'Food & dining');
    assert.equal(cents(val('Budgets', 'E2')), 300000 - 25050);
  } finally { await a.done(); }
});

test('docx and pdf statements contain the right totals', async () => {
  const a = seed();
  try {
    const d = ST.statementData(a.ledger, { from: '2026-11-01', to: '2026-11-30', owner: 'Owner' });
    const docBuf = await ST.statementDOCX(d, null);
    const zip = await JSZip.loadAsync(docBuf);
    const xml = await zip.file('word/document.xml').async('string');
    const text = xml.replace(/<w:tab\/>/g, '\t').replace(/<\/w:p>/g, '\n').replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&quot;/g, '"');
    const m = c => formatCents(c, { symbol: '₱' });
    for (const s of ['Statement', 'November 2026 · Owner', 'Opening balance', m(d.opening), m(d.income), m(d.expense), m(d.closing), m(d.net), 'Allowance', m(800000), 'Shopee "sale"', 'Loan from John']) assert.ok(text.includes(s), s);
    assert.ok(Object.keys(zip.files).some(f => /^word\/media\/.+\.png$/.test(f)), 'chart image embedded');
    for (const c of d.byCategory) assert.ok(text.includes(m(c.amount)), c.name);
    const pdf = await ST.statementPDF(d, null);
    assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
    assert.ok(pdf.length > 3000);
    // read the PDF text back
    const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const doc = await pdfjs.getDocument({ data: new Uint8Array(pdf), isEvalSupported: false, verbosity: 0 }).promise;
    let all = '';
    for (let p = 1; p <= doc.numPages; p++) all += (await (await doc.getPage(p)).getTextContent()).items.map(i => i.str).join(' ') + ' ';
    const sym = all.includes('₱') ? '₱' : 'PHP ';
    for (const c of [d.opening, d.income, d.expense, d.closing]) assert.ok(all.includes(formatCents(c, { symbol: sym })), formatCents(c, { symbol: sym }));
    void centsToNumber;
  } finally { await a.done(); }
});
