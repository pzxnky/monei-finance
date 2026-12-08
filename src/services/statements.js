'use strict';
// Account statements for a period: XLSX (with live formulas), DOCX and PDF.
const ExcelJS = require('exceljs');
const docx = require('docx');
const D = require('../lib/dates');
const { formatCents, centsToNumber } = require('../lib/money');
const { barChartPNG } = require('../lib/pngchart');
const X = require('./exporter');
const { bad } = require('./validate');

/**
 * Gather everything a statement needs.
 * Money in/out is from the point of view of the selected accounts: transfers between two
 * selected accounts are internal (0 in, 0 out); transfers across the boundary count as in/out.
 */
function statementData(ledger, { from, to, accountIds = null, owner = '' }) {
  if (!D.isISODate(from) || !D.isISODate(to) || from > to) throw bad('Choose a valid period');
  const accounts = ledger.accounts().filter(a => !accountIds || accountIds.includes(a.id));
  if (!accounts.length) throw bad('No accounts selected');
  const ids = accounts.map(a => a.id);
  const set = new Set(ids);
  const opening = ledger.balanceAt(D.addDays(from, -1), ids);
  const closingCheck = ledger.balanceAt(to, ids);
  const list = ledger.transactions({ from, to, limit: 10000, sort: 'date', dir: 'asc' }).rows
    .filter(t => set.has(t.account_id) || (t.to_account_id && set.has(t.to_account_id)));
  list.sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : a.id - b.id);
  let bal = opening;
  let income = 0, expense = 0, tIn = 0, tOut = 0;
  for (const t of list) {
    let inn = 0, out = 0;
    if (t.type === 'income' && set.has(t.account_id)) { inn = t.amount; income += inn; }
    else if (t.type === 'expense' && set.has(t.account_id)) { out = t.amount; expense += out; }
    else if (t.type === 'transfer') {
      const f = set.has(t.account_id), tt = set.has(t.to_account_id);
      if (f && !tt) { out = t.amount; tOut += out; } else if (!f && tt) { inn = t.amount; tIn += inn; }
    }
    bal += inn - out;
    t._in = inn; t._out = out; t._balance = bal;
  }
  const closing = opening + income - expense + tIn - tOut;
  if (closing !== closingCheck || bal !== closing) throw new Error(`Statement does not reconcile: ${closing} vs ${closingCheck}`);
  const cats = new Map(); const srcs = new Map();
  for (const t of list) {
    if (t.type === 'expense' && t._out) { const k = t.category_name || 'Uncategorized'; const c = cats.get(k) || { name: k, color: t.category_color, amount: 0 }; c.amount += t._out; cats.set(k, c); }
    if (t.type === 'income' && t._in) { const k = t.income_source_name || 'No source'; srcs.set(k, (srcs.get(k) || 0) + t._in); }
  }
  const byCategory = [...cats.values()].sort((a, b) => b.amount - a.amount);
  const bySource = [...srcs.entries()].map(([name, amount]) => ({ name, amount })).sort((a, b) => b.amount - a.amount);
  const loans = ledger.loans({ today: to, asOf: to }).map(l => ({ name: l.name, counterparty: l.counterparty, direction: l.direction, principal: l.principal, paid: l.status.totalPaid, interest_paid: l.status.interestPaid, balance: l.status.balance, next_due: l.status.nextDueDate }));
  const budgets = [];
  for (const k of D.monthsBetween(from.slice(0, 7), to.slice(0, 7))) for (const b of ledger.budgets(k).rows) budgets.push({ month: k, category: b.category_name, amount: b.amount, spent: b.spent, remaining: b.remaining });
  const label = periodLabel(from, to);
  return { from, to, label, owner, generated: D.todayISO(), accounts: accounts.map(a => ({ id: a.id, name: a.name, kind: a.kind })), opening, closing, income, expense, transfersIn: tIn, transfersOut: tOut, net: income - expense, byCategory, bySource, txns: list, loans, budgets, symbol: ledger.settings().currency_symbol || '₱' };
}

function periodLabel(from, to) {
  if (from.slice(0, 7) === to.slice(0, 7) && from.endsWith('-01') && to === D.monthEnd(from)) return D.monthLabel(from.slice(0, 7));
  if (from.endsWith('-01-01') && to.endsWith('-12-31') && from.slice(0, 4) === to.slice(0, 4)) return from.slice(0, 4);
  return `${D.formatDate(from, 'MMM D, YYYY')} – ${D.formatDate(to, 'MMM D, YYYY')}`;
}

/** Columns for the statement's transaction list: the template's, plus calc columns the formulas need. */
function statementTemplate(cfg) {
  const base = cfg ? X.normalizeTemplate(cfg) : X.normalizeTemplate({ columns: ['date', 'type', 'account', 'category', 'income_source', 'merchant', 'notes', 'money_in', 'money_out', 'balance'].map(f => ({ field: f, label: X.FIELDS[f].label })) });
  base.group_by = 'none'; base.sort = 'date_asc'; base.include_transfers = true; base.subtotals = false; base.title = '';
  return base;
}

// ---------- XLSX ----------

async function statementXLSX(data, tplCfg) {
  const tpl = statementTemplate(tplCfg);
  const cols = [...tpl.columns];
  for (const f of ['type', 'category', 'income_source', 'money_in', 'money_out', 'balance']) if (!cols.some(c => c.field === f)) cols.push({ field: f, label: X.FIELDS[f].label });
  const idx = f => cols.findIndex(c => c.field === f) + 1;
  const sym = data.symbol;
  const moneyFmt = X.excelMoneyFmt({ ...tpl.number, symbol: true }, sym);
  const plainMoney = X.excelMoneyFmt(tpl.number, sym);
  const wb = new ExcelJS.Workbook(); wb.creator = 'Monei Finance'; wb.created = new Date(); wb.calcProperties.fullCalcOnLoad = true;

  // Transactions sheet first so Summary formulas can reference it
  const sum = wb.addWorksheet('Summary');
  const tx = wb.addWorksheet('Transactions');
  const n = data.txns.length;
  const first = 3, last = first + Math.max(n, 1) - 1;
  tx.getCell('A1').value = `Opening balance`; tx.getCell('A1').font = { bold: true };
  const balCol = X.colLetter(idx('balance')), inCol = X.colLetter(idx('money_in')), outCol = X.colLetter(idx('money_out'));
  tx.getCell(1, idx('balance')).value = centsToNumber(data.opening); tx.getCell(1, idx('balance')).numFmt = plainMoney;
  cols.forEach((c, i) => { const cell = tx.getCell(2, i + 1); cell.value = c.label; cell.font = { bold: true }; cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF4F4F5' } }; cell.border = { bottom: { style: 'thin' } }; });
  data.txns.forEach((t, k) => {
    const r = first + k;
    cols.forEach((c, i) => {
      const f = X.FIELDS[c.field]; const cell = tx.getCell(r, i + 1);
      if (c.field === 'type') { cell.value = t.type; return; }
      if (c.field === 'income_source' && t.type === 'income' && t._in && !t.income_source_name) { cell.value = 'No source'; return; }
      if (c.field === 'balance') {
        const prev = r === first ? `${balCol}1` : `${balCol}${r - 1}`;
        cell.value = { formula: `${prev}+${inCol}${r}-${outCol}${r}`, result: centsToNumber(t._balance) }; cell.numFmt = plainMoney; return;
      }
      if (c.field === 'money_in' || c.field === 'money_out') { cell.value = centsToNumber(c.field === 'money_in' ? t._in : t._out); cell.numFmt = plainMoney; return; }
      const v = f.get(t);
      if (f.kind === 'date') { cell.value = v ? X.xlDate(v) : null; cell.numFmt = X.excelDateFmt(tpl.date_format); }
      else if (f.kind === 'money') { cell.value = v == null ? null : centsToNumber(v); cell.numFmt = plainMoney; }
      else cell.value = v === '' || v == null ? null : v;
    });
  });
  if (n) tx.autoFilter = { from: { row: 2, column: 1 }, to: { row: last, column: cols.length } };
  tx.views = [{ state: 'frozen', ySplit: 2 }];
  cols.forEach((c, i) => { tx.getColumn(i + 1).width = X.FIELDS[c.field].kind === 'text' ? 22 : 14; });
  const R = (col) => `Transactions!$${col}$${first}:$${col}$${last}`;
  const typeR = R(X.colLetter(idx('type'))), catR = R(X.colLetter(idx('category'))), srcR = R(X.colLetter(idx('income_source')));
  const inR = R(inCol), outR = R(outCol);

  // Summary sheet
  sum.getColumn(1).width = 34; sum.getColumn(2).width = 18; sum.getColumn(3).width = 12;
  sum.getCell('A1').value = 'Statement'; sum.getCell('A1').font = { size: 16, bold: true };
  sum.getCell('A2').value = `${data.label}${data.owner ? ' · ' + data.owner : ''}`;
  sum.getCell('A3').value = `Accounts: ${data.accounts.map(a => a.name).join(', ')}`;
  sum.getCell('A4').value = `Generated ${D.formatDate(data.generated, 'MMM D, YYYY')}`;
  let r = 6;
  const put = (label, value, { bold = false, border } = {}) => {
    sum.getCell(r, 1).value = label; const c = sum.getCell(r, 2); c.value = value; c.numFmt = moneyFmt;
    if (bold) { sum.getCell(r, 1).font = { bold: true }; c.font = { bold: true }; }
    if (border) c.border = border;
    return r++;
  };
  const rOpen = put('Opening balance', centsToNumber(data.opening));
  const rInc = put('Total income', { formula: `SUMIFS(${inR},${typeR},"income")`, result: centsToNumber(data.income) });
  const rExp = put('Total expenses', { formula: `SUMIFS(${outR},${typeR},"expense")`, result: centsToNumber(data.expense) });
  const rTin = put('Transfers in', { formula: `SUMIFS(${inR},${typeR},"transfer")`, result: centsToNumber(data.transfersIn) });
  const rTout = put('Transfers out', { formula: `SUMIFS(${outR},${typeR},"transfer")`, result: centsToNumber(data.transfersOut) });
  const rNet = put('Net (income − expenses)', { formula: `B${rInc}-B${rExp}`, result: centsToNumber(data.net) }, { bold: true });
  put('Closing balance', { formula: `B${rOpen}+B${rInc}-B${rExp}+B${rTin}-B${rTout}`, result: centsToNumber(data.closing) }, { bold: true, border: { top: { style: 'thin' }, bottom: { style: 'double' } } });
  void rNet;
  r++;
  sum.getCell(r, 1).value = 'Income by source'; sum.getCell(r, 1).font = { bold: true, size: 12 }; r++;
  const srcStart = r;
  for (const s of data.bySource) put(s.name, { formula: `SUMIFS(${inR},${srcR},"${xlStr(s.name)}",${typeR},"income")`, result: centsToNumber(s.amount) });
  put('Total', { formula: data.bySource.length ? `SUM(B${srcStart}:B${r - 1})` : '0', result: centsToNumber(data.income) }, { bold: true, border: { top: { style: 'thin' } } });
  r++;
  sum.getCell(r, 1).value = 'Expenses by category'; sum.getCell(r, 1).font = { bold: true, size: 12 }; r++;
  const catStart = r;
  for (const c of data.byCategory) {
    const rr = put(c.name, { formula: `SUMIFS(${outR},${catR},"${xlStr(c.name)}",${typeR},"expense")`, result: centsToNumber(c.amount) });
    sum.getCell(rr, 3).value = { formula: `IF(B$${catStart + data.byCategory.length}=0,0,B${rr}/B$${catStart + data.byCategory.length})`, result: data.expense ? c.amount / data.expense : 0 };
    sum.getCell(rr, 3).numFmt = '0.0%';
  }
  put('Total', { formula: data.byCategory.length ? `SUM(B${catStart}:B${r - 1})` : '0', result: centsToNumber(data.expense) }, { bold: true, border: { top: { style: 'thin' } } });

  // Loans
  const ls = wb.addWorksheet('Loans');
  ls.addRow(['Loan', 'With', 'Direction', 'Principal', 'Paid', 'Interest paid', 'Balance', 'Next due']).font = { bold: true };
  for (const l of data.loans) ls.addRow([l.name, l.counterparty, l.direction === 'owe' ? 'I owe' : 'Owed to me', centsToNumber(l.principal), centsToNumber(l.paid), centsToNumber(l.interest_paid), centsToNumber(l.balance), l.next_due ? X.xlDate(l.next_due) : null]);
  if (data.loans.length) {
    const lr = data.loans.length + 1;
    const tr = ls.addRow(['Total', '', '', { formula: `SUM(D2:D${lr})` }, { formula: `SUM(E2:E${lr})` }, { formula: `SUM(F2:F${lr})` }, { formula: `SUM(G2:G${lr})` }]);
    tr.font = { bold: true };
    ['D', 'E', 'F', 'G'].forEach((c, i) => { tr.getCell(4 + i).value = { formula: `SUM(${c}2:${c}${lr})`, result: centsToNumber(data.loans.reduce((s, l) => s + [l.principal, l.paid, l.interest_paid, l.balance][i], 0)) }; });
  }
  [4, 5, 6, 7].forEach(c => { ls.getColumn(c).numFmt = plainMoney; ls.getColumn(c).width = 14; });
  ls.getColumn(1).width = 26; ls.getColumn(2).width = 18; ls.getColumn(3).width = 12; ls.getColumn(8).numFmt = 'yyyy-mm-dd'; ls.getColumn(8).width = 12;
  ls.views = [{ state: 'frozen', ySplit: 1 }];

  // Budgets
  const bs = wb.addWorksheet('Budgets');
  bs.addRow(['Month', 'Category', 'Budget', 'Spent', 'Remaining']).font = { bold: true };
  data.budgets.forEach((b, i) => {
    const row = bs.addRow([D.monthLabel(b.month), b.category, centsToNumber(b.amount), centsToNumber(b.spent), null]);
    row.getCell(5).value = { formula: `C${i + 2}-D${i + 2}`, result: centsToNumber(b.remaining) };
  });
  [3, 4, 5].forEach(c => { bs.getColumn(c).numFmt = plainMoney; bs.getColumn(c).width = 14; });
  bs.getColumn(1).width = 16; bs.getColumn(2).width = 24;
  bs.views = [{ state: 'frozen', ySplit: 1 }];
  return wb.xlsx.writeBuffer();
}
function xlStr(s) { return String(s).replace(/"/g, '""'); }

// ---------- DOCX ----------

async function statementDOCX(data, tplCfg) {
  const tpl = statementTemplate(tplCfg);
  const m = c => formatCents(c, { symbol: data.symbol });
  const { Document, Packer, Paragraph, TextRun, Table, TableRow, TableCell, WidthType, AlignmentType, ImageRun, HeadingLevel, BorderStyle, ShadingType, PageOrientation } = docx;
  const font = 'Segoe UI';
  const p = (text, o = {}) => new Paragraph({ spacing: { after: o.after ?? 80 }, alignment: o.align, children: [new TextRun({ text, bold: o.bold, size: o.size || 20, color: o.color || '18181B', font })] });
  const cell = (text, o = {}) => new TableCell({
    width: o.width ? { size: o.width, type: WidthType.PERCENTAGE } : undefined,
    shading: o.fill ? { type: ShadingType.CLEAR, color: 'auto', fill: o.fill } : undefined,
    margins: { top: 40, bottom: 40, left: 80, right: 80 },
    children: [new Paragraph({ alignment: o.right ? AlignmentType.RIGHT : AlignmentType.LEFT, children: [new TextRun({ text: String(text ?? ''), bold: o.bold, size: o.size || 18, font, color: o.color })] })],
  });
  const thin = { style: BorderStyle.SINGLE, size: 4, color: 'D4D4D8' };
  const borders = { top: thin, bottom: thin, left: { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' }, right: { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' }, insideHorizontal: thin, insideVertical: { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' } };
  const table = (rows, widths) => new Table({ width: { size: 100, type: WidthType.PERCENTAGE }, borders, rows: rows.map((r, i) => new TableRow({ tableHeader: i === 0, children: r.map((c, j) => cell(c.text ?? c, { ...c, width: widths && widths[j], fill: i === 0 ? 'F4F4F5' : c.fill, bold: i === 0 || c.bold })) })) });

  const summaryRows = [
    ['Item', { text: 'Amount', right: true }],
    ['Opening balance', { text: m(data.opening), right: true }],
    ['Total income', { text: m(data.income), right: true }],
    ['Total expenses', { text: m(data.expense), right: true }],
    ['Transfers in', { text: m(data.transfersIn), right: true }],
    ['Transfers out', { text: m(data.transfersOut), right: true }],
    [{ text: 'Net (income − expenses)', bold: true }, { text: m(data.net), right: true, bold: true }],
    [{ text: 'Closing balance', bold: true }, { text: m(data.closing), right: true, bold: true }],
  ];
  const catRows = [['', 'Category', { text: 'Amount', right: true }, { text: 'Share', right: true }],
    ...data.byCategory.map(c => [{ text: '', fill: (c.color || '#71717a').replace('#', '').toUpperCase() }, c.name, { text: m(c.amount), right: true }, { text: pct(c.amount, data.expense), right: true }]),
    ['', { text: 'Total', bold: true }, { text: m(data.expense), right: true, bold: true }, { text: data.expense ? '100%' : '0%', right: true }]];
  const srcRows = [['Source', { text: 'Amount', right: true }], ...data.bySource.map(s => [s.name, { text: m(s.amount), right: true }]), [{ text: 'Total', bold: true }, { text: m(data.income), right: true, bold: true }]];
  const children = [
    new Paragraph({ heading: HeadingLevel.TITLE, spacing: { after: 60 }, children: [new TextRun({ text: 'Statement', bold: true, size: 40, font })] }),
    p(`${data.label}${data.owner ? ' · ' + data.owner : ''}`, { size: 24, color: '3F3F46' }),
    p(`Accounts: ${data.accounts.map(a => a.name).join(', ')}`, { color: '52525B' }),
    p(`Generated ${D.formatDate(data.generated, 'MMM D, YYYY')}`, { color: '52525B', after: 240 }),
    p('Summary', { bold: true, size: 26, after: 120 }), table(summaryRows, [70, 30]), p('', { after: 200 }),
    p('Income by source', { bold: true, size: 26, after: 120 }), table(srcRows, [70, 30]), p('', { after: 200 }),
    p('Expenses by category', { bold: true, size: 26, after: 120 }),
  ];
  if (data.byCategory.length) {
    const top = data.byCategory.slice(0, 10);
    const png = barChartPNG(top.map(c => ({ value: c.amount, color: c.color })), { width: 1200 });
    const h = Math.round(600 * (png.readUInt32BE(20) / png.readUInt32BE(16)));
    children.push(new Paragraph({ spacing: { after: 120 }, children: [new ImageRun({ type: 'png', data: png, transformation: { width: 600, height: h }, altText: { title: 'Expenses by category', description: 'Bar chart of the top categories, in the same order as the table below', name: 'chart' } })] }));
  }
  children.push(table(catRows, [4, 56, 25, 15]), p('', { after: 200 }));
  // transactions with the template columns
  children.push(p('Transactions', { bold: true, size: 26, after: 120 }));
  const tcols = tpl.columns;
  const head = tcols.map(c => (X.FIELDS[c.field].kind === 'money' ? { text: c.label, right: true } : c.label));
  const body = data.txns.map(t => tcols.map(c => {
    const f = X.FIELDS[c.field]; const v = f.get(t);
    if (f.kind === 'date') return D.formatDate(v, tpl.date_format);
    if (f.kind === 'money') return { text: v == null ? '' : X.fmtMoney(v, tpl.number, data.symbol), right: true };
    return v == null ? '' : String(v);
  }));
  children.push(table([head, ...body], null));
  if (!data.txns.length) children.push(p('No transactions in this period.', { color: '52525B' }));
  if (data.loans.length) {
    children.push(p('', { after: 200 }), p('Loans', { bold: true, size: 26, after: 120 }));
    children.push(table([['Loan', 'Direction', { text: 'Principal', right: true }, { text: 'Paid', right: true }, { text: 'Balance', right: true }],
      ...data.loans.map(l => [l.name, l.direction === 'owe' ? 'I owe' : 'Owed to me', { text: m(l.principal), right: true }, { text: m(l.paid), right: true }, { text: m(l.balance), right: true }])]));
  }
  const doc = new Document({
    creator: 'Monei Finance', title: `Statement ${data.label}`,
    styles: { default: { document: { run: { font, size: 20 } } } },
    sections: [{ properties: { page: { size: { orientation: tcols.length > 7 ? PageOrientation.LANDSCAPE : PageOrientation.PORTRAIT }, margin: { top: 900, bottom: 900, left: 900, right: 900 } } }, children }],
  });
  return Packer.toBuffer(doc);
}
function pct(a, total) { return total ? (a / total * 100).toFixed(1) + '%' : '0%'; }

// ---------- PDF ----------

async function statementPDF(data, tplCfg) {
  const tpl = statementTemplate(tplCfg);
  return X.pdfBuffer((doc, fonts) => {
    const sym = fonts.peso ? data.symbol : (data.symbol === '₱' ? 'PHP ' : data.symbol);
    const m = c => formatCents(c, { symbol: sym });
    doc.font(fonts.bold).fontSize(20).fillColor('#18181b').text('Statement');
    doc.font(fonts.body).fontSize(11).fillColor('#3f3f46').text(`${data.label}${data.owner ? ' · ' + data.owner : ''}`);
    doc.fontSize(9).fillColor('#52525b').text(`Accounts: ${data.accounts.map(a => a.name).join(', ')}`).text(`Generated ${D.formatDate(data.generated, 'MMM D, YYYY')}`).moveDown(1);
    const h = (t) => { doc.moveDown(0.6); doc.font(fonts.bold).fontSize(12).fillColor('#18181b').text(t); doc.moveDown(0.3); };
    h('Summary');
    X.pdfTable(doc, fonts, [{ label: 'Item', width: 3 }, { label: 'Amount', width: 1.4, align: 'right' }], [
      ['Opening balance', m(data.opening)], ['Total income', m(data.income)], ['Total expenses', m(data.expense)], ['Transfers in', m(data.transfersIn)],
      ['Transfers out', m(data.transfersOut)], ['Net (income − expenses)', m(data.net)], ['Closing balance', m(data.closing)]], { bold: new Set([5, 6]), fontSize: 9.5 });
    h('Income by source');
    X.pdfTable(doc, fonts, [{ label: 'Source', width: 3 }, { label: 'Amount', width: 1.4, align: 'right' }], [...data.bySource.map(s => [s.name, m(s.amount)]), ['Total', m(data.income)]], { bold: new Set([data.bySource.length]), fontSize: 9.5 });
    h('Expenses by category');
    // vector bar chart
    const top = data.byCategory.slice(0, 10);
    if (top.length) {
      const x0 = doc.page.margins.left, w = doc.page.width - x0 - doc.page.margins.right;
      const max = Math.max(...top.map(c => c.amount));
      if (doc.y + top.length * 18 + 10 > doc.page.height - doc.page.margins.bottom) doc.addPage();
      let y = doc.y + 4;
      for (const c of top) {
        doc.font(fonts.body).fontSize(8.5).fillColor('#3f3f46').text(c.name, x0, y + 2, { width: 130, lineBreak: false, ellipsis: true });
        const bw = Math.max(2, (w - 230) * c.amount / max);
        doc.roundedRect(x0 + 135, y + 1, bw, 11, 3).fillColor(c.color || '#71717a').fill();
        doc.fillColor('#18181b').text(m(c.amount), x0 + 140 + bw, y + 2, { width: 90, lineBreak: false });
        y += 17;
      }
      doc.y = y + 6; doc.x = x0;
    }
    X.pdfTable(doc, fonts, [{ label: 'Category', width: 3 }, { label: 'Amount', width: 1.4, align: 'right' }, { label: 'Share', width: 0.8, align: 'right' }],
      [...data.byCategory.map(c => [c.name, m(c.amount), pct(c.amount, data.expense)]), ['Total', m(data.expense), data.expense ? '100%' : '0%']], { bold: new Set([data.byCategory.length]), fontSize: 9.5 });
    h('Transactions');
    const cols = tpl.columns.map(c => ({ label: c.label, width: X.FIELDS[c.field].kind === 'text' ? 2 : 1.2, align: X.FIELDS[c.field].kind === 'money' ? 'right' : 'left' }));
    const rows = data.txns.map(t => tpl.columns.map(c => {
      const f = X.FIELDS[c.field]; const v = f.get(t);
      if (f.kind === 'date') return D.formatDate(v, tpl.date_format);
      if (f.kind === 'money') return v == null ? '' : X.fmtMoney(v, tpl.number, sym);
      return v == null ? '' : String(v);
    }));
    if (rows.length) X.pdfTable(doc, fonts, cols, rows, { fontSize: 7.5 });
    else doc.font(fonts.body).fontSize(9).text('No transactions in this period.');
    if (data.loans.length) {
      h('Loans');
      X.pdfTable(doc, fonts, [{ label: 'Loan', width: 2.5 }, { label: 'Direction', width: 1.2 }, { label: 'Principal', width: 1.3, align: 'right' }, { label: 'Paid', width: 1.3, align: 'right' }, { label: 'Balance', width: 1.3, align: 'right' }],
        data.loans.map(l => [l.name, l.direction === 'owe' ? 'I owe' : 'Owed to me', m(l.principal), m(l.paid), m(l.balance)]), { fontSize: 8.5 });
    }
  }, { landscape: tpl.columns.length > 7, title: `Statement ${data.label}` });
}

module.exports = { statementData, statementXLSX, statementDOCX, statementPDF, periodLabel };
