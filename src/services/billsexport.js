'use strict';
// Bills plan exports: XLSX with live formulas, and a PDF with the same content.
const ExcelJS = require('exceljs');
const D = require('../lib/dates');
const { centsToNumber, formatCents } = require('../lib/money');
const X = require('./exporter');

const STATUS = { paid: 'Paid', partial: 'Partly paid', unpaid: 'Unpaid' };
const statusOf = (it, today) => (it.status === 'unpaid' && it.due_date < today ? 'Overdue' : it.status === 'partial' && it.due_date < today ? 'Partly paid (overdue)' : STATUS[it.status]);
const paidOf = (it) => (it.status === 'paid' ? it.amount : it.paid_amount || 0);

async function billsXLSX(plan, { symbol = '₱' } = {}) {
  const today = plan.today;
  const wb = new ExcelJS.Workbook(); wb.creator = 'Monei Finance'; wb.created = new Date(); wb.calcProperties.fullCalcOnLoad = true;
  const peso = `"${symbol}"#,##0.00;-"${symbol}"#,##0.00`;
  const shortLeft = `"Left ${symbol}"#,##0.00;[Red]"Short ${symbol}"#,##0.00;"Even"`;
  const sum = wb.addWorksheet('Summary', { pageSetup: { orientation: 'portrait', fitToPage: true, fitToWidth: 1, fitToHeight: 0 } });
  const ws = wb.addWorksheet('Plan', { pageSetup: { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0 }, views: [{ state: 'frozen', ySplit: 1 }] });
  const lw = wb.addWorksheet('By lender', { views: [{ state: 'frozen', ySplit: 1 }], pageSetup: { orientation: 'portrait', fitToPage: true, fitToWidth: 1, fitToHeight: 0 } });
  const hw = wb.addWorksheet('Paid history', { views: [{ state: 'frozen', ySplit: 1 }], pageSetup: { orientation: 'portrait', fitToPage: true, fitToWidth: 1, fitToHeight: 0 } });
  const head = (sheet, cols) => { const r = sheet.getRow(1); cols.forEach((c, i) => { const cell = r.getCell(i + 1); cell.value = c; cell.font = { bold: true }; cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE8F0EC' } }; cell.border = { bottom: { style: 'thin' } }; }); };

  // ---------- Plan ----------
  head(ws, ['Month', 'Week', 'Date', 'Lender', 'Amount', 'Status', 'Paid', 'Week total', 'Balance', 'Carried in', 'Short / left', 'Carried out', 'Notes']);
  [16, 10, 12, 18, 13, 16, 13, 13, 13, 13, 16, 13, 60].forEach((w, i) => { ws.getColumn(i + 1).width = w; });
  let r = 2;
  let prevOut = null; // cell of the previous week's carried out
  const monthTotalRows = [];
  const breaks = [];
  for (const m of plan.months) {
    if (r > 2) breaks.push(r - 1);
    const mr = ws.getRow(r++); mr.getCell(1).value = D.monthLabel(m.month); mr.font = { bold: true, size: 12 };
    const weekTotalCells = []; const itemRows = [];
    for (const w of m.weeks) {
      const first = r;
      for (const it of w.items) {
        const row = ws.getRow(r++);
        row.getCell(1).value = D.monthLabel(m.month); row.getCell(2).value = `Week ${w.week}`;
        row.getCell(3).value = X.xlDate(it.due_date); row.getCell(3).numFmt = 'mmm d, yyyy';
        row.getCell(4).value = it.lender; row.getCell(5).value = centsToNumber(it.amount); row.getCell(6).value = statusOf(it, today); row.getCell(7).value = centsToNumber(paidOf(it));
        if (it.statement_balance) row.getCell(13).value = `Statement balance ${formatCents(it.statement_balance, { symbol })}`;
        itemRows.push(r - 1);
      }
      const last = r - 1;
      const sr = ws.getRow(r++);
      sr.getCell(2).value = `Week ${w.week} total`; sr.font = { bold: true };
      sr.getCell(8).value = w.items.length ? { formula: `SUM(E${first}:E${last})`, result: centsToNumber(w.due) } : 0;
      const n = sr.number;
      if (w.balance != null) sr.getCell(9).value = centsToNumber(w.balance);
      sr.getCell(10).value = plan.carry && prevOut ? { formula: prevOut, result: centsToNumber(w.carryIn) } : 0;
      // short (negative) or left (positive); blank when there is no money figure for the week
      sr.getCell(11).value = w.result == null ? null : { formula: `I${n}+J${n}-H${n}`, result: centsToNumber(w.result) };
      sr.getCell(12).value = plan.carry ? { formula: `IF(K${n}="",0,MAX(0,K${n}))`, result: centsToNumber(w.carryOut || 0) } : 0;
      prevOut = `L${n}`;
      const notes = [];
      if (w.balanceSource === 'allowance') notes.push('Balance from expected allowance');
      if (w.result != null && w.result < 0) notes.push('Short week: nothing carries forward');
      for (const c of w.checks) if (!c.agrees) notes.push(`Your document: ${c.label || 'this week'} ${c.doc < 0 ? 'short ' + formatCents(-c.doc, { symbol }) : 'change ' + formatCents(c.doc, { symbol })}, computed ${c.computed < 0 ? 'short ' + formatCents(-c.computed, { symbol }) : 'left ' + formatCents(c.computed, { symbol })}`);
      for (const c of w.checks) if (c.labelNote) notes.push(c.labelNote);
      if (w.notes) notes.push(...String(w.notes).split('\n'));
      if (w.weekCheck && !w.weekCheck.agrees && plan.carry) notes.push(`With carry-over Monei shows ${w.weekCheck.computed < 0 ? 'short ' + formatCents(-w.weekCheck.computed, { symbol }) : 'left ' + formatCents(w.weekCheck.computed, { symbol })}; your document's figures add up to ${w.weekCheck.doc < 0 ? 'short ' + formatCents(-w.weekCheck.doc, { symbol }) : 'left ' + formatCents(w.weekCheck.doc, { symbol })}`);
      if (notes.length) sr.getCell(13).value = notes.join(' · ');
      weekTotalCells.push(`H${sr.number}`);
    }
    const tr = ws.getRow(r++);
    tr.getCell(1).value = `${D.monthLabel(m.month)} total`; tr.font = { bold: true };
    tr.getCell(5).value = { formula: weekTotalCells.length ? `SUM(${weekTotalCells.join(',')})` : '0', result: centsToNumber(m.total) };
    tr.getCell(7).value = { formula: itemRows.length ? `SUM(${itemRows.map(x => 'G' + x).join(',')})` : '0', result: centsToNumber(m.paid) };
    tr.getCell(8).value = 'To pay'; tr.getCell(9).value = { formula: `E${tr.number}-G${tr.number}`, result: centsToNumber(m.toPay) };
    tr.getCell(5).border = tr.getCell(7).border = tr.getCell(9).border = { top: { style: 'thin' }, bottom: { style: 'double' } };
    monthTotalRows.push(tr.number);
    r++;
  }
  const lastPlan = r - 1;
  for (const c of [5, 7, 8, 9, 10, 12]) ws.getColumn(c).numFmt = peso;
  ws.getColumn(11).numFmt = shortLeft;
  ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: Math.max(2, lastPlan), column: 13 } };
  for (const b of breaks) ws.getRow(b).addPageBreak();
  ws.pageSetup.printTitlesRow = '1:1';

  // ---------- By lender ----------
  head(lw, ['Lender', 'Total', 'Paid', 'Remaining', 'Last due date', 'Payoff month', 'Overdue']);
  [20, 14, 14, 14, 14, 14, 14].forEach((w, i) => { lw.getColumn(i + 1).width = w; });
  const E = `Plan!$E$2:$E$${lastPlan}`, Dc = `Plan!$D$2:$D$${lastPlan}`, G = `Plan!$G$2:$G$${lastPlan}`;
  plan.lenders.forEach((l, i) => {
    const row = lw.getRow(i + 2);
    row.getCell(1).value = l.lender;
    row.getCell(2).value = { formula: `SUMIFS(${E},${Dc},A${i + 2})`, result: centsToNumber(l.total) };
    row.getCell(3).value = { formula: `SUMIFS(${G},${Dc},A${i + 2})`, result: centsToNumber(l.paid) };
    row.getCell(4).value = { formula: `B${i + 2}-C${i + 2}`, result: centsToNumber(l.remaining) };
    row.getCell(5).value = X.xlDate(l.lastDue); row.getCell(5).numFmt = 'mmm d, yyyy';
    row.getCell(6).value = l.payoffMonth ? D.monthLabel(l.payoffMonth) : 'Paid off';
    row.getCell(7).value = centsToNumber(l.overdue);
  });
  const ln = plan.lenders.length + 1;
  const tl = lw.getRow(ln + 1); tl.getCell(1).value = 'Total'; tl.font = { bold: true };
  ['B', 'C', 'D', 'G'].forEach((c) => { const key = { B: 'total', C: 'paid', D: 'remaining', G: 'overdue' }[c]; tl.getCell(c).value = { formula: `SUM(${c}2:${c}${ln})`, result: centsToNumber(plan.lenders.reduce((s, l) => s + l[key], 0)) }; tl.getCell(c).border = { top: { style: 'thin' }, bottom: { style: 'double' } }; });
  for (const c of [2, 3, 4, 7]) lw.getColumn(c).numFmt = peso;
  lw.autoFilter = { from: { row: 1, column: 1 }, to: { row: ln, column: 7 } };

  // ---------- Paid history ----------
  head(hw, ['Date', 'Lender', 'Amount', 'Status', 'Paid']);
  [14, 20, 14, 18, 14].forEach((w, i) => { hw.getColumn(i + 1).width = w; });
  const monthStart = today.slice(0, 7) + '-01';
  const hist = plan.months.flatMap(m => m.weeks.flatMap(w => w.items)).filter(i => i.due_date < monthStart);
  hist.forEach((it, i) => { const row = hw.getRow(i + 2); row.getCell(1).value = X.xlDate(it.due_date); row.getCell(1).numFmt = 'mmm d, yyyy'; row.getCell(2).value = it.lender; row.getCell(3).value = centsToNumber(it.amount); row.getCell(4).value = statusOf(it, today); row.getCell(5).value = centsToNumber(paidOf(it)); });
  const hn = hist.length + 1;
  const th = hw.getRow(hn + 1); th.getCell(1).value = 'Total'; th.font = { bold: true };
  th.getCell(3).value = { formula: `SUM(C2:C${hn})`, result: centsToNumber(hist.reduce((s, i) => s + i.amount, 0)) };
  th.getCell(5).value = { formula: `SUM(E2:E${hn})`, result: centsToNumber(hist.reduce((s, i) => s + paidOf(i), 0)) };
  for (const c of [3, 5]) hw.getColumn(c).numFmt = peso;
  if (hist.length) hw.autoFilter = { from: { row: 1, column: 1 }, to: { row: hn, column: 5 } };

  // ---------- Summary ----------
  sum.getColumn(1).width = 34; sum.getColumn(2).width = 22;
  sum.getCell('A1').value = 'Bills & loans plan'; sum.getCell('A1').font = { size: 16, bold: true };
  sum.getCell('A2').value = `As of ${D.formatDate(today, 'MMM D, YYYY')}`;
  const s = plan.summary;
  const rows = [
    ['Total of all bills', { formula: `'By lender'!B${ln + 1}`, result: centsToNumber(plan.lenders.reduce((a, l) => a + l.total, 0)) }],
    ['Paid so far', { formula: `'By lender'!C${ln + 1}`, result: centsToNumber(plan.lenders.reduce((a, l) => a + l.paid, 0)) }],
    ['Still owed (all lenders)', { formula: `'By lender'!D${ln + 1}`, result: centsToNumber(s.owed) }],
    ['Overdue', centsToNumber(s.overdue)], ['Due in the next 7 days', centsToNumber(s.due7)], ['Due in the next 30 days', centsToNumber(s.due30)],
    ['This week: short / left', s.thisWeek && s.thisWeek.result != null ? centsToNumber(s.thisWeek.result) : 'No balance set'],
    ['Next bill', s.nextBill ? `${s.nextBill.lender} ${formatCents(s.nextBill.amount, { symbol })} on ${D.formatDate(s.nextBill.due_date, 'MMM D, YYYY')}` : 'None'],
  ];
  rows.forEach(([k, v], i) => { const row = sum.getRow(i + 4); row.getCell(1).value = k; row.getCell(2).value = v; row.getCell(2).numFmt = k.startsWith('This week') ? shortLeft : peso; if (i === 2) row.font = { bold: true }; });
  return wb.xlsx.writeBuffer();
}

async function billsPDF(plan, { symbol = '₱' } = {}) {
  const today = plan.today;
  return X.pdfBuffer((doc, fonts) => {
    const sym = fonts.peso ? symbol : (symbol === '₱' ? 'PHP ' : symbol);
    const m = (c) => formatCents(c, { symbol: sym });
    const h = (t, size = 13) => { doc.moveDown(0.6); doc.font(fonts.bold).fontSize(size).fillColor('#18181b').text(t); doc.moveDown(0.3); };
    doc.font(fonts.bold).fontSize(20).fillColor('#18181b').text('Bills & loans plan');
    doc.font(fonts.body).fontSize(10).fillColor('#52525b').text(`As of ${D.formatDate(today, 'MMM D, YYYY')}`);
    const s = plan.summary;
    h('Summary');
    X.pdfTable(doc, fonts, [{ label: 'Item', width: 3 }, { label: 'Amount', width: 2, align: 'right' }], [
      ['Still owed (all lenders)', m(s.owed)], ['Overdue', m(s.overdue)], ['Due in the next 7 days', m(s.due7)], ['Due in the next 30 days', m(s.due30)],
      ['This week', s.thisWeek && s.thisWeek.result != null ? (s.thisWeek.result < 0 ? 'Short ' + m(-s.thisWeek.result) : 'Left ' + m(s.thisWeek.result)) : 'No balance set'],
      ['Next bill', s.nextBill ? `${s.nextBill.lender} ${m(s.nextBill.amount)}, ${D.formatDate(s.nextBill.due_date, 'MMM D')}` : 'None']], { fontSize: 10, bold: new Set([0]) });
    h('By lender');
    X.pdfTable(doc, fonts, [{ label: 'Lender', width: 2 }, { label: 'Total', width: 1.3, align: 'right' }, { label: 'Paid', width: 1.3, align: 'right' }, { label: 'Remaining', width: 1.3, align: 'right' }, { label: 'Payoff', width: 1.3 }],
      [...plan.lenders.map(l => [l.lender, m(l.total), m(l.paid), m(l.remaining), l.payoffMonth ? D.monthLabel(l.payoffMonth) : 'Paid off']),
        ['Total', m(plan.lenders.reduce((a, l) => a + l.total, 0)), m(plan.lenders.reduce((a, l) => a + l.paid, 0)), m(plan.lenders.reduce((a, l) => a + l.remaining, 0)), '']], { fontSize: 9.5, bold: new Set([plan.lenders.length]) });
    if (plan.mismatches.length) {
      h('Where your document\'s numbers differ', 11);
      X.pdfTable(doc, fonts, [{ label: 'Week', width: 2 }, { label: 'Your document', width: 1.5, align: 'right' }, { label: 'Computed', width: 1.5, align: 'right' }],
        plan.mismatches.map(x => [`${D.monthLabel(x.month)} ${x.label || 'week ' + x.week}`, x.doc < 0 ? 'Short ' + m(-x.doc) : 'Change ' + m(x.doc), x.computed < 0 ? 'Short ' + m(-x.computed) : 'Left ' + m(x.computed)]), { fontSize: 9 });
    }
    for (const mo of plan.months) {
      doc.addPage();
      doc.font(fonts.bold).fontSize(16).fillColor('#18181b').text(D.monthLabel(mo.month));
      doc.font(fonts.body).fontSize(10).fillColor('#52525b').text(`Bills ${m(mo.total)} · paid ${m(mo.paid)} · to pay ${m(mo.toPay)}`);
      const rows = []; const bold = new Set();
      for (const w of mo.weeks) {
        for (const it of w.items) rows.push([`Week ${w.week}`, D.formatDate(it.due_date, 'MMM D'), it.lender, m(it.amount), statusOf(it, today), m(paidOf(it))]);
        bold.add(rows.length);
        rows.push([`Week ${w.week} total`, '', `${w.balance != null ? 'Balance ' + m(w.balance) : 'No balance'}${w.carryIn ? ' + carried in ' + m(w.carryIn) : ''}`, m(w.due), w.result == null ? '' : w.result < 0 ? 'Short ' + m(-w.result) : 'Left ' + m(w.result), w.carryOut ? 'Carries ' + m(w.carryOut) : '']);
        for (const c of w.checks) if (!c.agrees) rows.push(['', '', `Your document: ${c.doc < 0 ? 'short ' + m(-c.doc) : 'change ' + m(c.doc)}`, '', `computed ${c.computed < 0 ? 'short ' + m(-c.computed) : 'left ' + m(c.computed)}`, '']);
      }
      doc.moveDown(0.5);
      X.pdfTable(doc, fonts, [{ label: 'Week', width: 1.3 }, { label: 'Date', width: 1 }, { label: 'Lender', width: 2 }, { label: 'Amount', width: 1.3, align: 'right' }, { label: 'Status', width: 1.6 }, { label: 'Paid', width: 1.2, align: 'right' }], rows, { fontSize: 9, bold });
    }
  }, { title: 'Bills & loans plan' });
}

module.exports = { billsXLSX, billsPDF, statusOf, paidOf };
