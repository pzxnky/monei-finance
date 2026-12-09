'use strict';
// Exports: custom templates (CSV / XLSX / PDF), full backups (JSON, encrypted), statements (XLSX / DOCX / PDF).
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const ExcelJS = require('exceljs');
const PDFDocument = require('pdfkit');
const { toCSV } = require('../lib/csv');
const { formatCents, centsToNumber } = require('../lib/money');
const D = require('../lib/dates');
const R = require('../lib/rollups');
const { barChartPNG } = require('../lib/pngchart');
const { bad } = require('./validate');

// ---------- template fields ----------

const FIELDS = {
  date: { label: 'Date', kind: 'date', get: t => t.date },
  month: { label: 'Month', kind: 'text', get: t => D.monthLabel(t.date.slice(0, 7)) },
  type: { label: 'Type', kind: 'text', get: t => t.type.charAt(0).toUpperCase() + t.type.slice(1) },
  account: { label: 'Account', kind: 'text', get: t => t.account_name || '' },
  to_account: { label: 'To account', kind: 'text', get: t => t.to_account_name || '' },
  category: { label: 'Category', kind: 'text', get: t => t.type === 'transfer' ? 'Transfer' : (t.category_name || 'Uncategorized') },
  merchant: { label: 'Description', kind: 'text', get: t => t.merchant || '' },
  notes: { label: 'Notes', kind: 'text', get: t => t.notes || '' },
  tags: { label: 'Tags', kind: 'text', get: t => (t.tags || '').split(',').filter(Boolean).join(', ') },
  amount: { label: 'Amount', kind: 'money', get: t => t.type === 'expense' ? -t.amount : t.amount },
  amount_abs: { label: 'Amount (unsigned)', kind: 'money', get: t => t.amount },
  income: { label: 'Income', kind: 'money', get: t => t.type === 'income' ? t.amount : null },
  expense: { label: 'Expense', kind: 'money', get: t => t.type === 'expense' ? t.amount : null },
  money_in: { label: 'Money in', kind: 'money', get: t => t._in ?? (t.type === 'income' ? t.amount : null) },
  money_out: { label: 'Money out', kind: 'money', get: t => t._out ?? (t.type === 'expense' ? t.amount : null) },
  balance: { label: 'Balance', kind: 'money', get: t => t._balance ?? t.running_balance ?? null },
  income_source: { label: 'Income source', kind: 'text', get: t => t.income_source_name || '' },
  loan: { label: 'Loan', kind: 'text', get: t => t.loan_name || '' },
  source: { label: 'Entered via', kind: 'text', get: t => t.source },
  created_at: { label: 'Created', kind: 'text', get: t => t.created_at },
  updated_at: { label: 'Updated', kind: 'text', get: t => t.updated_at },
  id: { label: 'ID', kind: 'int', get: t => t.id },
};

const DEFAULT_TEMPLATE = {
  columns: ['date', 'type', 'account', 'category', 'merchant', 'notes', 'tags', 'amount'].map(f => ({ field: f, label: FIELDS[f].label })),
  date_format: 'YYYY-MM-DD', number: { thousands: true, decimals: 2, symbol: false, negative: 'minus' },
  group_by: 'none', subtotals: true, sort: 'date_asc', include_transfers: true, title: '',
};

function normalizeTemplate(cfg) {
  const c = { ...DEFAULT_TEMPLATE, ...(cfg || {}) };
  c.number = { ...DEFAULT_TEMPLATE.number, ...(cfg && cfg.number) };
  c.columns = (Array.isArray(c.columns) && c.columns.length ? c.columns : DEFAULT_TEMPLATE.columns)
    .filter(col => col && FIELDS[col.field]).map(col => ({ field: col.field, label: String(col.label || FIELDS[col.field].label).slice(0, 60) }));
  if (!c.columns.length) throw bad('Choose at least one column');
  if (!['none', 'month', 'category'].includes(c.group_by)) c.group_by = 'none';
  if (!/^[YMDd\s,./-]+$/.test(c.date_format) || !/YY/.test(c.date_format)) c.date_format = 'YYYY-MM-DD';
  return c;
}

function fmtMoney(cents, num, symbol) {
  if (cents == null) return '';
  return formatCents(cents, { symbol: num.symbol ? symbol : '', thousands: num.thousands, decimals: num.decimals, negative: num.negative });
}

function excelDateFmt(f) { return f.replace(/YYYY/g, 'yyyy').replace(/YY/g, 'yy').replace(/DD/g, 'dd').replace(/(?<![dD])D(?![dD])/g, 'd').replace(/MMMM/g, 'mmmm').replace(/MMM/g, 'mmm').replace(/MM/g, 'mm').replace(/(?<![mM])M(?![mM])/g, 'm'); }
function excelMoneyFmt(num, symbol) {
  let f = (num.thousands ? '#,##0' : '0') + (num.decimals ? '.00' : '');
  if (num.symbol) f = `"${symbol}"` + f;
  return num.negative === 'parens' ? `${f};(${f})` : `${f};-${f}`;
}
function xlDate(iso) { const [y, m, d] = iso.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d)); }

/** Sort + group rows according to a template. Returns [{key, label, rows}] */
function groupRows(txns, tpl) {
  let rows = tpl.include_transfers ? [...txns] : txns.filter(t => t.type !== 'transfer');
  rows.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.id - b.id) * (tpl.sort === 'date_desc' ? -1 : 1));
  if (tpl.group_by === 'none') return [{ key: 'all', label: null, rows }];
  const map = new Map();
  for (const t of rows) {
    const key = tpl.group_by === 'month' ? t.date.slice(0, 7) : (t.type === 'transfer' ? 'Transfer' : t.category_name || 'Uncategorized');
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(t);
  }
  const groups = [...map.entries()].map(([key, rows]) => ({ key, label: tpl.group_by === 'month' ? D.monthLabel(key) : key, rows }));
  if (tpl.group_by === 'category') groups.sort((a, b) => a.label.localeCompare(b.label));
  else if (tpl.sort === 'date_desc') groups.sort((a, b) => b.key.localeCompare(a.key));
  return groups;
}

function cellValue(t, col, tpl, symbol) {
  const f = FIELDS[col.field];
  const v = f.get(t);
  if (f.kind === 'date') return v ? D.formatDate(v, tpl.date_format) : '';
  if (f.kind === 'money') return fmtMoney(v, tpl.number, symbol);
  return v == null ? '' : v;
}

function templateCSV(txns, cfg, symbol) {
  const tpl = normalizeTemplate(cfg);
  const out = [];
  if (tpl.title) out.push([tpl.title]);
  out.push(tpl.columns.map(c => c.label));
  for (const g of groupRows(txns, tpl)) {
    if (g.label) out.push([g.label]);
    for (const t of g.rows) out.push(tpl.columns.map(c => cellValue(t, c, tpl, symbol)));
    if (g.label && tpl.subtotals) out.push(subtotalRow(g.rows, tpl, symbol, `Subtotal ${g.label}`));
  }
  if (tpl.subtotals) out.push(subtotalRow(groupRows(txns, tpl).flatMap(g => g.rows), tpl, symbol, 'Total'));
  return toCSV(out);
}

function subtotalRow(rows, tpl, symbol, label) {
  return tpl.columns.map((c, i) => {
    const f = FIELDS[c.field];
    if (f.kind === 'money' && c.field !== 'balance') return fmtMoney(rows.reduce((s, t) => s + (f.get(t) || 0), 0), tpl.number, symbol);
    return i === 0 ? label : '';
  });
}

async function templateXLSX(txns, cfg, symbol, sheetName = 'Transactions') {
  const tpl = normalizeTemplate(cfg);
  const wb = new ExcelJS.Workbook(); wb.creator = 'Monei Finance'; wb.created = new Date();
  const ws = wb.addWorksheet(sheetName.slice(0, 31));
  writeTemplateSheet(ws, txns, tpl, symbol);
  return wb.xlsx.writeBuffer();
}

/** Write template rows into a worksheet, numbers as numbers, subtotals as SUM formulas. */
function writeTemplateSheet(ws, txns, tpl, symbol, { startRow = 1 } = {}) {
  let r = startRow;
  if (tpl.title) { ws.getCell(r, 1).value = tpl.title; ws.getCell(r, 1).font = { size: 14, bold: true }; r += 2; }
  const headerRow = r;
  tpl.columns.forEach((c, i) => { const cell = ws.getCell(r, i + 1); cell.value = c.label; cell.font = { bold: true }; cell.border = { bottom: { style: 'thin' } }; });
  r++;
  const moneyFmt = excelMoneyFmt(tpl.number, symbol);
  const dateFmt = excelDateFmt(tpl.date_format);
  const subtotalRefs = [];
  for (const g of groupRows(txns, tpl)) {
    if (g.label) { ws.getCell(r, 1).value = g.label; ws.getCell(r, 1).font = { bold: true }; r++; }
    const first = r;
    for (const t of g.rows) {
      tpl.columns.forEach((c, i) => {
        const f = FIELDS[c.field]; const v = f.get(t); const cell = ws.getCell(r, i + 1);
        if (f.kind === 'date') { cell.value = v ? xlDate(v) : null; cell.numFmt = dateFmt; }
        else if (f.kind === 'money') { cell.value = v == null ? null : centsToNumber(v); cell.numFmt = moneyFmt; }
        else cell.value = v == null || v === '' ? null : v;
      });
      r++;
    }
    const last = r - 1;
    if (g.label && tpl.subtotals && last >= first) {
      ws.getCell(r, 1).value = `Subtotal ${g.label}`; ws.getCell(r, 1).font = { italic: false, bold: true };
      tpl.columns.forEach((c, i) => {
        if (FIELDS[c.field].kind === 'money' && c.field !== 'balance') {
          const col = colLetter(i + 1);
          const val = g.rows.reduce((s, t) => s + (FIELDS[c.field].get(t) || 0), 0);
          ws.getCell(r, i + 1).value = { formula: `SUM(${col}${first}:${col}${last})`, result: centsToNumber(val) };
          ws.getCell(r, i + 1).numFmt = moneyFmt; ws.getCell(r, i + 1).font = { bold: true };
        }
      });
      subtotalRefs.push(r); r++;
    }
  }
  if (tpl.subtotals) {
    ws.getCell(r, 1).value = 'Total'; ws.getCell(r, 1).font = { bold: true };
    const all = groupRows(txns, tpl).flatMap(g => g.rows);
    tpl.columns.forEach((c, i) => {
      if (FIELDS[c.field].kind === 'money' && c.field !== 'balance') {
        const col = colLetter(i + 1);
        const formula = subtotalRefs.length ? `SUM(${subtotalRefs.map(x => col + x).join(',')})` : `SUM(${col}${headerRow + 1}:${col}${Math.max(headerRow + 1, r - 1)})`;
        ws.getCell(r, i + 1).value = { formula, result: centsToNumber(all.reduce((s, t) => s + (FIELDS[c.field].get(t) || 0), 0)) };
        ws.getCell(r, i + 1).numFmt = moneyFmt; ws.getCell(r, i + 1).font = { bold: true };
        ws.getCell(r, i + 1).border = { top: { style: 'thin' }, bottom: { style: 'double' } };
      }
    });
  }
  tpl.columns.forEach((c, i) => { ws.getColumn(i + 1).width = Math.max(10, Math.min(40, c.label.length + 4, FIELDS[c.field].kind === 'text' ? 28 : 16)); });
  ws.views = [{ state: 'frozen', ySplit: headerRow }];
  return { headerRow, lastRow: r };
}

function colLetter(n) { let s = ''; while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); } return s; }

// ---------- PDF helpers ----------

function pdfFonts(doc) {
  const reg = 'C:/Windows/Fonts/segoeui.ttf', bold = 'C:/Windows/Fonts/segoeuib.ttf';
  try {
    if (fs.existsSync(reg) && fs.existsSync(bold)) { doc.registerFont('body', reg); doc.registerFont('bold', bold); return { body: 'body', bold: 'bold', peso: true }; }
  } catch { /* fall through */ }
  return { body: 'Helvetica', bold: 'Helvetica-Bold', peso: false };
}

function pdfBuffer(build, opts = {}) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 40, layout: opts.landscape ? 'landscape' : 'portrait', info: { Title: opts.title || 'Monei Finance', Producer: 'Monei Finance' } });
    const bufs = [];
    doc.on('data', b => bufs.push(b)); doc.on('end', () => resolve(Buffer.concat(bufs))); doc.on('error', reject);
    const fonts = pdfFonts(doc);
    try { build(doc, fonts); doc.end(); } catch (e) { reject(e); }
  });
}

/** Simple table renderer with page breaks. cols: [{label, width, align}] rows: [[text]] */
function pdfTable(doc, fonts, cols, rows, { bold = new Set(), fontSize = 8.5, zebra = true } = {}) {
  const x0 = doc.page.margins.left;
  const pageW = doc.page.width - doc.page.margins.left - doc.page.margins.right;
  const totalW = cols.reduce((s, c) => s + (c.width || 1), 0);
  const widths = cols.map(c => (c.width || 1) / totalW * pageW);
  const rowH = fontSize + 7;
  const header = () => {
    doc.font(fonts.bold).fontSize(fontSize).fillColor('#3f3f46');
    let x = x0; const y = doc.y;
    cols.forEach((c, i) => { doc.text(c.label, x + 3, y + 3, { width: widths[i] - 6, align: c.align || 'left', lineBreak: false, ellipsis: true }); x += widths[i]; });
    doc.moveTo(x0, y + rowH).lineTo(x0 + pageW, y + rowH).lineWidth(0.6).strokeColor('#a1a1aa').stroke();
    doc.y = y + rowH + 1;
  };
  header();
  rows.forEach((r, ri) => {
    if (doc.y + rowH > doc.page.height - doc.page.margins.bottom) { doc.addPage(); header(); }
    const y = doc.y;
    if (zebra && ri % 2 === 1) doc.rect(x0, y, pageW, rowH).fillColor('#f4f4f5').fill();
    doc.font(bold.has(ri) ? fonts.bold : fonts.body).fontSize(fontSize).fillColor('#18181b');
    let x = x0;
    cols.forEach((c, i) => { doc.text(String(r[i] ?? ''), x + 3, y + 3, { width: widths[i] - 6, align: c.align || 'left', lineBreak: false, ellipsis: true }); x += widths[i]; });
    doc.y = y + rowH;
  });
  doc.x = x0;
}

async function templatePDF(txns, cfg, symbol, title) {
  const tpl = normalizeTemplate(cfg);
  return pdfBuffer((doc, fonts) => {
    const sym = fonts.peso ? symbol : (symbol === '₱' ? 'PHP ' : symbol);
    doc.font(fonts.bold).fontSize(16).fillColor('#18181b').text(tpl.title || title || 'Transactions');
    doc.font(fonts.body).fontSize(9).fillColor('#52525b').text(`Generated ${D.formatDate(D.todayISO(), 'MMM D, YYYY')}`).moveDown(0.8);
    const cols = tpl.columns.map(c => ({ label: c.label, width: FIELDS[c.field].kind === 'text' ? 2 : 1.2, align: FIELDS[c.field].kind === 'money' ? 'right' : 'left' }));
    const rows = []; const bold = new Set();
    for (const g of groupRows(txns, tpl)) {
      if (g.label) { bold.add(rows.length); rows.push([g.label]); }
      for (const t of g.rows) rows.push(tpl.columns.map(c => cellValue(t, c, tpl, sym)));
      if (g.label && tpl.subtotals) { bold.add(rows.length); rows.push(subtotalRow(g.rows, tpl, sym, `Subtotal ${g.label}`)); }
    }
    if (tpl.subtotals) { bold.add(rows.length); rows.push(subtotalRow(groupRows(txns, tpl).flatMap(g => g.rows), tpl, sym, 'Total')); }
    pdfTable(doc, fonts, cols, rows, { bold });
  }, { landscape: tpl.columns.length > 6, title: tpl.title || title });
}

// ---------- full backup ----------

const BACKUP_TABLES = ['settings', 'accounts', 'categories', 'attachments', 'income_sources', 'loans', 'loan_payments', 'recurring', 'transactions', 'rules', 'budgets', 'goals', 'goal_contributions', 'templates', 'import_mappings', 'documents', 'document_versions', 'doc_rules', 'audit'];

function exportAll(db, dataDir, { includeFiles = true } = {}) {
  const tables = {};
  for (const t of BACKUP_TABLES) tables[t] = db.prepare(`SELECT * FROM ${t}`).all().map(r => ({ ...r }));
  const files = {};
  if (includeFiles) for (const a of tables.attachments) {
    const p = path.join(dataDir, 'uploads', a.stored_name);
    if (fs.existsSync(p)) files[a.stored_name] = fs.readFileSync(p).toString('base64');
  }
  if (includeFiles) for (const v of tables.document_versions || []) {
    const p = path.join(dataDir, 'documents', v.stored_name);
    if (fs.existsSync(p)) files['documents/' + v.stored_name] = fs.readFileSync(p).toString('base64');
  }
  return { app: 'monei-finance', format: 1, schema_version: db.prepare('PRAGMA user_version').get().user_version, exported_at: new Date().toISOString(), tables, files };
}

function importAll(db, dataDir, data) {
  if (!data || data.app !== 'monei-finance' || !data.tables) throw bad('This is not a Monei Finance backup file');
  for (const t of BACKUP_TABLES) if (t !== 'audit' && !Array.isArray(data.tables[t])) throw bad(`Backup is missing the "${t}" table`);
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec('PRAGMA defer_foreign_keys = ON');
    for (const t of [...BACKUP_TABLES].reverse()) db.exec(`DELETE FROM ${t}`);
    for (const t of BACKUP_TABLES) {
      const rows = data.tables[t] || [];
      if (!rows.length) continue;
      const cols = db.prepare(`PRAGMA table_info(${t})`).all().map(c => c.name);
      for (const row of rows) {
        const keys = Object.keys(row).filter(k => cols.includes(k));
        db.prepare(`INSERT INTO ${t} (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`).run(...keys.map(k => row[k]));
      }
    }
    const fk = db.prepare('PRAGMA foreign_key_check').all();
    if (fk.length) throw bad(`Backup has ${fk.length} broken references`);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  fs.mkdirSync(path.join(dataDir, 'documents'), { recursive: true });
  for (const [name, b64] of Object.entries(data.files || {})) {
    if (/^documents\/[a-f0-9]{32}\.(docx|xlsx|csv|pdf|txt)$/.test(name)) { fs.writeFileSync(path.join(dataDir, name), Buffer.from(b64, 'base64')); continue; }
    if (!/^[a-f0-9]{32}\.[a-z0-9]{2,5}$/.test(name)) continue;
    fs.writeFileSync(path.join(dataDir, 'uploads', name), Buffer.from(b64, 'base64'));
  }
  return Object.fromEntries(BACKUP_TABLES.map(t => [t, (data.tables[t] || []).length]));
}

function encryptBackup(obj, password) {
  if (!password || password.length < 8) throw bad('Backup password must be at least 8 characters');
  const salt = crypto.randomBytes(16), iv = crypto.randomBytes(12);
  const key = crypto.scryptSync(password, salt, 32, { N: 1 << 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  const data = Buffer.concat([c.update(Buffer.from(JSON.stringify(obj), 'utf8')), c.final()]);
  return Buffer.from(JSON.stringify({ format: 'monei-encrypted-backup', v: 1, kdf: 'scrypt', N: 1 << 15, r: 8, p: 1, salt: salt.toString('base64'), iv: iv.toString('base64'), tag: c.getAuthTag().toString('base64'), data: data.toString('base64') }));
}

function decryptBackup(buf, password) {
  let env;
  try { env = JSON.parse(buf.toString('utf8')); } catch { throw bad('Backup file is not readable'); }
  if (env.format !== 'monei-encrypted-backup') return env; // plain JSON backup
  if (!password) throw bad('This backup is encrypted. Enter its password.');
  const key = crypto.scryptSync(password, Buffer.from(env.salt, 'base64'), 32, { N: env.N, r: env.r, p: env.p, maxmem: 64 * 1024 * 1024 });
  try {
    const d = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(env.iv, 'base64'));
    d.setAuthTag(Buffer.from(env.tag, 'base64'));
    const out = Buffer.concat([d.update(Buffer.from(env.data, 'base64')), d.final()]);
    return JSON.parse(out.toString('utf8'));
  } catch { throw bad('Wrong password, or the backup file is damaged'); }
}

/** Everything as one workbook (one sheet per table). */
async function everythingXLSX(db) {
  const wb = new ExcelJS.Workbook(); wb.creator = 'Monei Finance';
  const money = new Set(['opening_balance', 'amount', 'principal', 'target', 'expected_amount']);
  for (const t of BACKUP_TABLES.filter(t => !['audit', 'settings'].includes(t))) {
    const rows = db.prepare(`SELECT * FROM ${t} WHERE ${t === 'attachments' ? '1=1' : 'deleted_at IS NULL'}`).all();
    const ws = wb.addWorksheet(t.slice(0, 31));
    const cols = db.prepare(`PRAGMA table_info(${t})`).all().map(c => c.name).filter(c => c !== 'deleted_at' && c !== 'ocr_text');
    ws.addRow(cols).font = { bold: true };
    for (const r of rows) ws.addRow(cols.map(c => money.has(c) && r[c] != null ? centsToNumber(r[c]) : r[c]));
    cols.forEach((c, i) => { if (money.has(c)) ws.getColumn(i + 1).numFmt = '#,##0.00;-#,##0.00'; ws.getColumn(i + 1).width = 16; });
    ws.views = [{ state: 'frozen', ySplit: 1 }];
  }
  return wb.xlsx.writeBuffer();
}

module.exports = {
  FIELDS, DEFAULT_TEMPLATE, normalizeTemplate, groupRows, templateCSV, templateXLSX, templatePDF, writeTemplateSheet, excelMoneyFmt, excelDateFmt,
  xlDate, colLetter, pdfBuffer, pdfTable, exportAll, importAll, encryptBackup, decryptBackup, everythingXLSX, fmtMoney, barChartPNG, R,
};
