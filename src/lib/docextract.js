'use strict';
// Turn document content into importable rows for the import review screen.
// Tables keep their own columns (the owner maps them), plus two detected columns:
// "Detected type" (income / expense) and "Detected category" (Loans, Allowance...).
// Paragraph lists ("Nov 3 - Jollibee lunch ₱250") become Date | Description | Amount | Type | Category rows.
const T = require('./doctable');
const D = require('./dates');
const { extractDate, extractAmount } = require('./chatparse');

const INCOME_RE = /\b(allowance|baon|salary|sahod|payroll|received|receive|income|deposit(ed)?|refund|cash ?back|got paid|bonus|credited|from (mom|dad|mama|papa|lola|lolo|tita|tito)|gift from|sold)\b/i;
const LOAN_RE = /\b(loan|utang|iou|borrow(ed)?|lent|repay(ment)?|installment|paid back|pay back)\b/i;
const ALLOWANCE_RE = /\b(allowance|baon)\b/i;
// lines that mention money but are not transactions
const SKIP_RE = /\b(opening|closing|beginning|ending|available|running|previous|current)\s+balance\b|\baccount\s+(no|number)\b|^\s*(grand\s+)?total\b|\bpage\s+\d+/i;

function detectCategory(text, type) {
  if (LOAN_RE.test(text)) return type === 'income' ? 'Loan money' : 'Loans';
  if (ALLOWANCE_RE.test(text) && type === 'income') return 'Allowance';
  return '';
}

/** One table -> {rows (header + data), refs, skipped} or null when it holds no money. */
function tableSource(matrix, { tableIndex = 0, order, today } = {}) {
  const a = T.analyze(matrix, { order, today });
  if (!a.money.length) return null;
  const dataIdx = matrix.map((_, i) => i).filter(i => a.kinds[i] === 'data');
  if (!dataIdx.length) return null;
  const amountCol = a.amount;
  const anyNegative = amountCol >= 0 && dataIdx.some(i => (T.cellMoney(matrix[i][amountCol]) ?? 0) < 0);
  const header = a.header ? [...matrix[a.header - 1]] : matrix[0].map((_, c) => `Column ${c + 1}`);
  while (header.length < a.width) header.push(`Column ${header.length + 1}`);
  const rows = [[...header, 'Detected type', 'Detected category']];
  const refs = [null];
  for (const i of dataIdx) {
    const r = [...matrix[i]]; while (r.length < a.width) r.push('');
    const text = r.join(' ');
    let type;
    if (a.type >= 0 && /income|credit|in\b|cr\b|deposit|received/i.test(r[a.type] || '')) type = 'income';
    else if (a.type >= 0 && /expense|debit|out\b|dr\b|spent|paid/i.test(r[a.type] || '')) type = 'expense';
    else if (a.debit >= 0 || a.credit >= 0) type = T.cellMoney(r[a.credit]) ? 'income' : 'expense';
    else if (anyNegative) type = (T.cellMoney(r[amountCol]) ?? 0) < 0 ? 'expense' : 'income';
    else type = INCOME_RE.test(text) ? 'income' : 'expense';
    rows.push([...r, type, detectCategory(text, type)]);
    refs.push(`Table ${tableIndex + 1}, row ${i + 1}`);
  }
  return {
    kind: 'table', label: `Table ${tableIndex + 1} (${dataIdx.length} row${dataIdx.length === 1 ? '' : 's'})`, rows, refs, analysis: a,
    skipped: matrix.map((_, i) => i).filter(i => a.kinds[i] === 'subtotal' || a.kinds[i] === 'total').length,
    config: tableConfig(a, rows[0]),
  };
}

/** Suggested mapping for a table source (indexes into the source rows). */
function tableConfig(a, header) {
  const typeCol = header.length - 2, catCol = header.length - 1;
  const columns = { date: a.date >= 0 ? a.date : null, description: a.description >= 0 ? a.description : null, category: a.category >= 0 ? a.category : catCol, notes: a.notes >= 0 ? a.notes : null, account: a.account >= 0 ? a.account : null };
  if (a.debit >= 0 || a.credit >= 0) return { columns: { ...columns, debit: a.debit >= 0 ? a.debit : null, credit: a.credit >= 0 ? a.credit : null }, amount_mode: 'split', header_row: 0, date_format: 'auto', decimal_comma: false, expense_sign: 'negative' };
  return { columns: { ...columns, amount: a.amount, type: typeCol }, amount_mode: 'type_column', header_row: 0, date_format: 'auto', decimal_comma: false, expense_sign: 'negative' };
}

/**
 * Paragraph lines with an amount -> rows. A date found on its own (a heading like "November 3")
 * is carried forward to the lines below it. Years are inferred from the document period.
 * paragraphs: [{id, text, heading}]
 */
function paragraphSource(paragraphs, { period, today = D.todayISO() } = {}) {
  const ref = period ? (period.length === 7 ? D.monthEnd(period + '-01') : period + '-12-31') : today;
  const rows = [['Date', 'Description', 'Amount', 'Detected type', 'Detected category']];
  const refs = [null];
  let carryDate = null;
  for (const p of paragraphs) {
    const lines = String(p.text || '').split('\n');
    lines.forEach((line, li) => {
      const raw = line.replace(/^[\s•\-–—*·>]+|\s+$/g, '');
      if (!raw || SKIP_RE.test(raw)) return;
      let s = raw.toLowerCase().replace(/[“”]/g, '"');
      const d = extractDate(s, ref);
      if (d.date) s = d.rest;
      // a money amount: symbol, decimals or a plain number not glued to letters
      const neg = /\(\s*(₱|php|p)?\s*[\d,]+(\.\d+)?\s*\)|(^|\s)[-−]\s*(₱|php|p)?\s*\d/.test(s);
      const a = extractAmount(s.replace(/[()]/g, ' '));
      if (a.amount == null || p.heading) { if (d.date && !a.amount) carryDate = d.date; return; }
      const date = d.date || carryDate;
      let desc = a.rest.replace(/[()]/g, ' ').replace(/(^|\s)[-−–—:]+(\s|$)/g, ' ').replace(/^[\s\-–—:,.]+|[\s\-–—:,]+$/g, '').replace(/\s+/g, ' ').trim();
      desc = desc.replace(/^(spent|paid|bought|for|on|at)\s+/i, '');
      const type = neg ? 'expense' : INCOME_RE.test(raw) ? 'income' : 'expense';
      rows.push([date || '', desc ? desc.replace(/\b[a-z]/g, c => c.toUpperCase()) : raw, (neg ? '-' : '') + (a.amount / 100).toFixed(2), type, detectCategory(raw, type)]);
      refs.push(`Paragraph ${p.id + 1}${lines.length > 1 ? `, line ${li + 1}` : ''}`);
    });
  }
  if (rows.length === 1) return null;
  return {
    kind: 'paragraphs', label: `Lines with amounts (${rows.length - 1})`, rows, refs,
    config: { columns: { date: 0, description: 1, amount: 2, type: 3, category: 4 }, amount_mode: 'type_column', header_row: 0, date_format: 'YYYY-MM-DD', decimal_comma: false, expense_sign: 'negative' },
  };
}

/** All money sources of a parsed document. content: {blocks?, tables, paragraphs} */
function sources(content, opts = {}) {
  const out = [];
  (content.tables || []).forEach((m, i) => { const s = tableSource(m, { ...opts, tableIndex: i }); if (s) out.push({ id: `table:${i}`, ...s }); });
  const ps = paragraphSource(content.paragraphs || [], opts);
  if (ps) out.push({ id: 'paragraphs', ...ps });
  return out;
}

module.exports = { tableSource, paragraphSource, sources, INCOME_RE, LOAN_RE, ALLOWANCE_RE, detectCategory };
