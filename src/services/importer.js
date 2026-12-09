'use strict';
// File import: CSV / XLSX / text PDF -> table -> column mapping -> normalized rows -> preview -> import.
const crypto = require('node:crypto');
const ExcelJS = require('exceljs');
const { parseCSV } = require('../lib/csv');
const { parseMoney } = require('../lib/money');
const { parseDate } = require('../lib/dates');
const { norm, findDuplicates } = require('../lib/rules');
const { bad } = require('./validate');

// ---------- file -> table ----------

function cellText(v) {
  if (v == null) return '';
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === 'object') {
    if (v.result !== undefined) return cellText(v.result);
    if (v.richText) return v.richText.map(r => r.text).join('');
    if (v.text !== undefined) return String(v.text);
    if (v.error) return '';
  }
  return String(v);
}

async function readXlsx(buffer, sheetIndex = 0) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buffer);
  const sheets = wb.worksheets.map(w => w.name);
  const ws = wb.worksheets[Math.min(sheetIndex, wb.worksheets.length - 1)];
  if (!ws) throw bad('The workbook has no sheets');
  const rows = [];
  ws.eachRow({ includeEmpty: false }, (row) => {
    const vals = [];
    for (let c = 1; c <= ws.columnCount; c++) vals.push(cellText(row.getCell(c).value).trim());
    if (vals.some(Boolean)) rows.push(vals);
  });
  return { sheets, rows };
}

async function pdfLines(buffer) {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const doc = await pdfjs.getDocument({ data: new Uint8Array(buffer), isEvalSupported: false, disableFontFace: true, useSystemFonts: false, verbosity: 0 }).promise;
  const lines = [];
  for (let p = 1; p <= Math.min(doc.numPages, 200); p++) {
    const page = await doc.getPage(p);
    const tc = await page.getTextContent();
    const items = tc.items.filter(i => i.str && i.str.trim()).map(i => ({ x: i.transform[4], y: Math.round(i.transform[5]), w: i.width, s: i.str }));
    const byY = [];
    for (const it of items) {
      let g = byY.find(g => Math.abs(g.y - it.y) <= 2);
      if (!g) { g = { y: it.y, items: [] }; byY.push(g); }
      g.items.push(it);
    }
    byY.sort((a, b) => b.y - a.y);
    for (const g of byY) {
      g.items.sort((a, b) => a.x - b.x);
      const cells = []; let cur = null;
      for (const it of g.items) {
        if (cur && it.x - (cur.x + cur.w) < 6) { cur.s += (it.x - (cur.x + cur.w) > 1.5 ? ' ' : '') + it.s; cur.w = it.x + it.w - cur.x; }
        else { cur = { ...it }; cells.push(cur); }
      }
      lines.push(cells.map(c => c.s.trim()));
    }
  }
  return lines;
}

const DATE_START = /^(\d{4}-\d{1,2}-\d{1,2}|\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}|\d{1,2}[\s-][A-Za-z]{3,9}[\s-]\d{2,4}|[A-Za-z]{3,9}\.? \d{1,2},? \d{4}|\d{1,2}[/-]\d{1,2}|[A-Za-z]{3} \d{1,2})\b/;
const MONEYISH = /^\(?-?(₱|PHP ?)?\d{1,3}(,\d{3})*(\.\d{2})\)?( ?(CR|DR))?-?$|^\(?-?(₱|PHP ?)?\d+\.\d{2}\)?( ?(CR|DR))?-?$/i;

/** Turn statement lines into rows: Date | Description | Amount 1..3 */
function pdfToTable(lines) {
  const rows = [];
  for (const cells of lines) {
    const text = cells.join('  ');
    const dm = DATE_START.exec(text);
    const amounts = [];
    const rest = [...cells];
    while (rest.length && MONEYISH.test(rest[rest.length - 1].replace(/\s/g, ''))) amounts.unshift(rest.pop());
    if (dm && amounts.length) {
      let desc = rest.join(' ').slice(dm[0].length).trim();
      if (rest.length && rest[0].startsWith(dm[0]) && rest[0].length > dm[0].length) desc = (rest[0].slice(dm[0].length) + ' ' + rest.slice(1).join(' ')).trim();
      rows.push([dm[0], desc.replace(/\s+/g, ' '), amounts[0] || '', amounts[1] || '', amounts[2] || '']);
    } else if (rows.length && !dm && !amounts.length && text.length < 80 && rows[rows.length - 1][1].length < 120
      && !/^(page\s*\d+|\d+\s*(of|\/)\s*\d+$)|statement|continued|forward|total|balance|account (no|number)|printed|generated|\bdate\b.*\bdescription\b/i.test(text.trim())) {
      rows[rows.length - 1][1] += ' ' + text.trim(); // continuation line of the description
    }
  }
  return rows;
}

/** Parse an uploaded file into a table of strings. */
async function parseFile(buffer, filename, { sheet = 0 } = {}) {
  const ext = String(filename || '').toLowerCase().split('.').pop();
  if (ext === 'csv' || ext === 'txt' || ext === 'tsv') {
    const text = buffer.toString('utf8');
    const rows = parseCSV(text);
    return { kind: 'csv', rows, headerRow: guessHeaderRow(rows) };
  }
  if (ext === 'xlsx' || ext === 'xlsm') {
    const { sheets, rows } = await readXlsx(buffer, sheet);
    return { kind: 'xlsx', sheets, sheet, rows, headerRow: guessHeaderRow(rows) };
  }
  if (ext === 'pdf') {
    const lines = await pdfLines(buffer);
    const rows = pdfToTable(lines);
    if (!rows.length) throw bad('No transaction lines were found in this PDF. If it is a scanned statement, upload screenshots of it instead (they go through OCR).');
    return { kind: 'pdf', rows: [['Date', 'Description', 'Amount 1', 'Amount 2', 'Amount 3'], ...rows], headerRow: 0 };
  }
  throw bad('Unsupported file type. Use CSV, XLSX or PDF.');
}

function guessHeaderRow(rows) {
  for (let i = 0; i < Math.min(rows.length, 15); i++) {
    const r = rows[i].filter(c => String(c).trim());
    if (r.length >= 2 && r.every(c => parseMoney(c) == null && !parseDate(c)) && rows[i + 1]) return i;
  }
  return -1;
}

function headersOf(table, headerRow) {
  const width = Math.max(...table.rows.map(r => r.length), 0);
  const h = headerRow >= 0 ? table.rows[headerRow] : [];
  return Array.from({ length: width }, (_, i) => (h[i] && String(h[i]).trim()) || `Column ${i + 1}`);
}
function signature(headers) { return headers.map(h => norm(h)).join('|'); }

/** Guess a mapping from header names. */
function guessMapping(headers) {
  const find = (...res) => { const i = headers.findIndex(h => res.some(re => re.test(norm(h)))); return i >= 0 ? i : null; };
  const m = {
    date: find(/^(transaction |posting |value |txn )?date/, /date/, /^(when|day)$/),
    description: find(/description|details|particulars|narrative|memo|payee|merchant|remarks|transaction$/, /^(what|item|name|for)$/),
    amount: find(/^amount|^amt|^value$|^total/),
    debit: find(/debit|withdrawal|money out|paid out|^out$|spent|expense/),
    credit: find(/credit|deposit|money in|paid in|^in$|received|income/),
    type: find(/^type$|^(transaction )?type|^dr ?\/ ?cr$/),
    category: find(/category/),
    account: find(/^account|wallet/),
    notes: find(/^notes?$|comment/),
    tags: find(/^tags?$|label/),
  };
  const amount_mode = m.debit != null && m.credit != null ? 'split' : m.type != null && m.amount != null ? 'type_column' : 'signed';
  return { columns: m, amount_mode, expense_sign: 'negative', date_format: 'auto', decimal_comma: false };
}

// ---------- mapping -> rows ----------

function applyMapping(table, config, env) {
  const { categories, accounts, rules, categorize, existing, dateOrder = 'MDY' } = env;
  const cols = config.columns || {};
  const hr = Number.isInteger(config.header_row) ? config.header_row : -1;
  const catByName = new Map(categories.map(c => [norm(c.name) + '|' + c.kind, c]));
  const accByName = new Map(accounts.map(a => [norm(a.name), a]));
  const get = (r, k) => (cols[k] != null && cols[k] !== '' ? String(r[Number(cols[k])] ?? '').trim() : '');
  const money = (s) => { if (!s) return null; return parseMoney(s, { decimalComma: !!config.decimal_comma }); };
  const out = [];
  table.rows.forEach((r, i) => {
    if (i <= hr) return;
    const row = { index: i, errors: [] };
    const ds = get(r, 'date');
    row.date = parseDate(ds, { format: config.date_format || 'auto', order: dateOrder });
    if (!row.date) row.errors.push(ds ? `Unrecognised date "${ds}"` : 'Missing date');
    let signed = null;
    if (config.amount_mode === 'split') {
      const d = money(get(r, 'debit')), c = money(get(r, 'credit'));
      if (d) signed = -Math.abs(d); else if (c) signed = Math.abs(c); else if (d === 0 || c === 0) signed = 0;
    } else if (config.amount_mode === 'type_column') {
      const a = money(get(r, 'amount'));
      const t = norm(get(r, 'type'));
      if (a != null) signed = /^(income|credit|cr|deposit|in|received|inflow|refund)/.test(t) ? Math.abs(a) : /^(transfer)/.test(t) ? null : -Math.abs(a);
      if (/^transfer/.test(t)) row.errors.push('Transfers cannot be imported from a single-account file; edit the type after import');
    } else {
      const a = money(get(r, 'amount'));
      if (a != null) signed = config.expense_sign === 'positive' ? -a : a;
    }
    if (signed == null) row.errors.push('Missing or invalid amount');
    else if (signed === 0) row.errors.push('Amount is zero');
    row.type = signed != null && signed > 0 ? 'income' : 'expense';
    row.amount = signed != null ? Math.abs(signed) : null;
    row.merchant = get(r, 'description').slice(0, 120) || null;
    row.notes = get(r, 'notes').slice(0, 4000) || null;
    row.tags = get(r, 'tags') || null;
    const an = get(r, 'account');
    const acc = an ? accByName.get(norm(an)) : null;
    row.account_id = acc ? acc.id : (Number(config.default_account_id) || null);
    if (an && !acc) row.warning = `Account "${an}" not found; using the default`;
    if (!row.account_id) row.errors.push('No account (choose a default account)');
    const cn = get(r, 'category');
    const cat = cn ? catByName.get(norm(cn) + '|' + row.type) : null;
    row.category_id = cat ? cat.id : categorize([row.merchant, row.notes, cn].filter(Boolean).join(' '), row.type);
    out.push(row);
  });
  const valid = out.filter(r => !r.errors.length);
  const flags = findDuplicates(valid, existing);
  valid.forEach((r, i) => { r.duplicate = flags[i].duplicate; r.duplicate_of = flags[i].of || null; });
  return out;
}

// short-lived store of parsed uploads, keyed by random id
class UploadStore {
  constructor() { this.map = new Map(); }
  put(v) { const id = crypto.randomBytes(12).toString('hex'); this.map.set(id, { v, t: Date.now() }); this.gc(); return id; }
  get(id) { const e = this.map.get(id); if (!e) throw bad('The upload expired. Please upload the file again.'); return e.v; }
  drop(id) { this.map.delete(id); }
  gc() { const now = Date.now(); for (const [k, e] of this.map) if (now - e.t > 3600 * 1000) this.map.delete(k); }
}

module.exports = { pdfLines, parseFile, pdfToTable, guessHeaderRow, headersOf, signature, guessMapping, applyMapping, UploadStore, readXlsx };
