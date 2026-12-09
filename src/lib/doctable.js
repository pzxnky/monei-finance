'use strict';
// Understanding and rearranging money tables found in documents (pure functions on string matrices).
// A "plan" is a list of rows: {from: original row index | null, values: [...], kind, bold}.
const { parseMoney, formatCents } = require('./money');
const D = require('./dates');

const TOTAL_RE = /^(grand\s+)?totals?\b|^sub-?\s*totals?\b|^kabuuan\b|^overall\b|^sum\b/i;

function cleanMoneyText(s) {
  return String(s || '').replace(/[−–]/g, '-').replace(/\s+/g, ' ').trim().replace(/^(php|₱|p)\s*/i, (m) => m.trim()).replace(/\s*(php)$/i, '');
}
/** Money in a cell -> cents, or null. Accepts ₱1,234.50, PHP 1,000, (250.00), -50, 1,000.00 DR. Plain years/ids are not money. */
function cellMoney(text) {
  const s = cleanMoneyText(text);
  if (!s || !/\d/.test(s)) return null;
  if (/^\d{4}$/.test(s) && !/[₱]/.test(s)) return null; // a year
  if (/[a-z]{3,}/i.test(s.replace(/^(php)|\b(dr|cr)\b\.?$/gi, ''))) return null; // words
  if (/\d[/-]\d/.test(s)) return null; // dates / ranges
  return parseMoney(s);
}
function cellDate(text, { order = 'MDY', today } = {}) {
  const s = String(text || '').trim();
  if (!s || s.length > 40) return null;
  return D.parseDate(s, { order, today });
}

const ROLE_RES = [
  ['date', /\b(date|when|day|petsa|araw|posted)\b/i],
  ['type', /^(type|in\s*\/\s*out|dr\s*\/\s*cr|income\s*\/\s*expense)$/i],
  ['balance', /\b(balance|running|remaining|left|natitira)\b/i],
  ['debit', /\b(debit|withdrawals?|money out|spent|expenses?|paid out|gastos|out)\b/i],
  ['credit', /\b(credit|deposits?|money in|received|income|in)\b/i],
  ['category', /\b(categor(y|ies)|kind|group|klase)\b/i],
  ['account', /\b(account|wallet|paid with|via|source)\b/i],
  ['notes', /\b(notes?|memo|comments?|remarks)\b/i],
  ['amount', /\b(amount|amt|cost|price|php|value|budget(ed)?|planned|actual|total|sum|halaga)\b|₱/i],
  ['description', /\b(desc(ription)?|details?|particulars?|items?|what|merchant|payee|name|transaction|purpose|for|expense item)\b/i],
];

/** Classify rows and columns of a table. */
function analyze(rows, { order = 'MDY', today } = {}) {
  const width = Math.max(0, ...rows.map(r => r.length));
  const isValueRow = (r) => r.some(c => cellMoney(c) != null || cellDate(c, { order, today }));
  // header rows: leading rows (max 3) before the first row with a money or date value
  let header = 0;
  while (header < Math.min(3, rows.length - 1) && !isValueRow(rows[header]) && rows[header].some(c => String(c).trim())) header++;
  if (header > 0 && !rows.slice(header).some(isValueRow)) header = 0;
  const kinds = rows.map((r, i) => {
    if (i < header) return 'header';
    if (!r.some(c => String(c).trim())) return 'empty';
    const label = r.slice(0, 2).map(c => String(c).trim()).find(Boolean) || '';
    if (TOTAL_RE.test(label)) return /sub/i.test(label) ? 'subtotal' : 'total';
    return 'data';
  });
  // several "Total ..." rows: all but the last are subtotals
  const totals = kinds.map((k, i) => (k === 'total' ? i : -1)).filter(i => i >= 0);
  if (totals.length > 1) for (const i of totals.slice(0, -1)) kinds[i] = 'subtotal';
  const headRow = header ? rows[header - 1] : [];
  const data = rows.filter((_, i) => kinds[i] === 'data');
  const roles = [];
  for (let c = 0; c < width; c++) {
    const h = String(headRow[c] || '').trim();
    let role = null;
    for (const [r, re] of ROLE_RES) if (h && re.test(h)) { role = r; break; }
    const vals = data.map(r => r[c]).filter(v => String(v || '').trim());
    const nMoney = vals.filter(v => cellMoney(v) != null).length;
    const nDate = vals.filter(v => cellDate(v, { order, today })).length;
    if (role && ['amount', 'debit', 'credit', 'balance'].includes(role) && vals.length && nMoney / vals.length < 0.5) role = h && /date/i.test(h) ? 'date' : 'text';
    if (role === 'date' && vals.length && nDate / vals.length < 0.5) role = 'text';
    if (!role) role = vals.length && nDate / vals.length >= 0.6 ? 'date' : vals.length && nMoney / vals.length >= 0.6 ? 'number' : 'text';
    roles.push(role);
  }
  // the first plain text column is the description
  if (!roles.includes('description')) { const i = roles.indexOf('text'); if (i >= 0) roles[i] = 'description'; }
  const money = roles.map((r, i) => (['amount', 'debit', 'credit', 'number'].includes(r) ? i : -1)).filter(i => i >= 0);
  return {
    width, header, kinds, roles, money,
    date: roles.indexOf('date'), description: roles.indexOf('description'), category: roles.indexOf('category'), type: roles.indexOf('type'),
    amount: roles.indexOf('amount') >= 0 ? roles.indexOf('amount') : roles.indexOf('number'), debit: roles.indexOf('debit'), credit: roles.indexOf('credit'),
    balance: roles.indexOf('balance'), notes: roles.indexOf('notes'), account: roles.indexOf('account'),
    moneyStyle: Object.fromEntries([...money, roles.indexOf('balance')].filter(i => i >= 0).map(i => [i, moneyStyle(data.map(r => r[i]))])),
  };
}

/** How a column writes money: symbol, thousands separator, decimals, negative style. */
function moneyStyle(texts) {
  const vals = texts.map(t => String(t || '').trim()).filter(t => cellMoney(t) != null);
  const sym = vals.map(v => /₱|PHP|^P(?=\s?\d)/i.exec(v)).find(Boolean);
  return {
    symbol: sym ? (/php/i.test(sym[0]) ? 'PHP ' : sym[0] === 'P' ? 'P' : '₱') : '',
    thousands: vals.some(v => /\d,\d{3}/.test(v)) || !vals.some(v => /\d{4,}/.test(v.replace(/\.\d+$/, ''))),
    decimals: vals.length && vals.every(v => !/\.\d/.test(v)) ? 0 : 2,
    negative: vals.some(v => /^\(.*\)$/.test(v)) ? 'parens' : 'minus',
  };
}
function fmtMoney(cents, style) {
  const st = style || { symbol: '', thousands: true, decimals: 2, negative: 'minus' };
  return formatCents(cents, { symbol: st.symbol, thousands: st.thousands, decimals: st.decimals, negative: st.negative });
}

/** Signed value of a data row: amount, credit − debit, or the first money column. */
function rowValue(row, a) {
  if (a.amount >= 0 && cellMoney(row[a.amount]) != null) {
    let v = cellMoney(row[a.amount]);
    if (a.type >= 0 && /expense|debit|out|dr|gastos/i.test(row[a.type] || '') && v > 0) v = -v;
    return v;
  }
  if (a.debit >= 0 || a.credit >= 0) return (cellMoney(row[a.credit]) || 0) - Math.abs(cellMoney(row[a.debit]) || 0);
  return a.money.length ? cellMoney(row[a.money[0]]) || 0 : 0;
}

function dataTemplate(a) { const i = a.kinds.indexOf('data'); return i >= 0 ? i : Math.max(0, a.header - 1); }
function totalTemplate(a) {
  for (const k of ['total', 'subtotal']) { const i = a.kinds.lastIndexOf(k); if (i >= 0) return { index: i, bold: null }; }
  return { index: dataTemplate(a), bold: true };
}

/** Sum each money column over rows. */
function sums(rows, a) {
  const out = {};
  for (const c of a.money) out[c] = rows.reduce((s, r) => s + (cellMoney(r[c]) || 0), 0);
  return out;
}

function totalRowValues(label, total, a, width) {
  const v = Array(width).fill('');
  const labelCol = a.description >= 0 && a.description < (a.money[0] ?? width) ? a.description : 0;
  v[labelCol === a.date ? 0 : labelCol] = label;
  for (const c of a.money) v[c] = fmtMoney(total[c], a.moneyStyle[c]);
  if (a.date >= 0 && v[a.date] === '' && labelCol !== a.date) v[a.date] = '';
  return v;
}

/** Recalculate subtotal and total rows; add a Total row if there is none. Returns {plan, changes}. */
function recalcTotals(rows, opts = {}) {
  const a = opts.analysis || analyze(rows, opts);
  const plan = []; const changes = [];
  let group = []; const all = [];
  rows.forEach((r, i) => {
    const k = a.kinds[i];
    if (k === 'data') { group.push(r); all.push(r); plan.push({ from: i, kind: k }); return; }
    if (k === 'subtotal' || k === 'total') {
      const want = sums(k === 'subtotal' ? group : all, a);
      const values = [...r];
      for (const c of a.money) {
        const before = cellMoney(r[c]);
        if (before !== want[c]) { values[c] = fmtMoney(want[c], a.moneyStyle[c]); changes.push({ row: i, col: c, label: r[0] || r[1], before: r[c] || '', after: values[c], beforeCents: before, afterCents: want[c] }); }
      }
      plan.push({ from: i, kind: k, values });
      if (k === 'subtotal') group = [];
      return;
    }
    plan.push({ from: i, kind: k });
    if (k === 'header') group = [];
  });
  if (!a.kinds.includes('total') && a.money.length && all.length) {
    const t = totalTemplate(a);
    const values = totalRowValues('Total', sums(all, a), a, a.width);
    plan.push({ from: null, template: t.index, kind: 'total', values, bold: t.bold });
    changes.push({ row: rows.length, added: true, label: 'Total', after: a.money.map(c => values[c]).join(' / '), afterCents: sums(all, a)[a.money[0]] });
  }
  return { plan, changes, analysis: a };
}

function sortKey(r, by, a, opts) {
  if (by === 'date') return a.date >= 0 ? (cellDate(r[a.date], opts) || '9999') : '';
  if (by === 'amount') return rowValue(r, a);
  if (by === 'category') return String(a.category >= 0 ? r[a.category] : r[a.description] || '').toLowerCase();
  return String(r[a.description >= 0 ? a.description : 0] || '').toLowerCase();
}

/** Sort data rows (within each subtotal group); headers stay on top and totals at the bottom. */
function sortTable(rows, { by = 'date', dir = 'asc', order, today, analysis } = {}) {
  const a = analysis || analyze(rows, { order, today });
  if (by === 'date' && a.date < 0) throw new Error('This table has no date column');
  if (by === 'amount' && !a.money.length) throw new Error('This table has no amount column');
  const mul = dir === 'desc' ? -1 : 1;
  const cmp = (x, y) => {
    const kx = sortKey(rows[x], by, a, { order, today }), ky = sortKey(rows[y], by, a, { order, today });
    return (kx < ky ? -1 : kx > ky ? 1 : 0) * mul || x - y;
  };
  const plan = []; let group = [];
  const flush = () => { group.sort(cmp).forEach(i => plan.push({ from: i, kind: 'data' })); group = []; };
  rows.forEach((r, i) => {
    const k = a.kinds[i];
    if (k === 'data') group.push(i);
    else if (k === 'empty') { /* empty rows are dropped */ }
    else { flush(); plan.push({ from: i, kind: k }); }
  });
  flush();
  return { plan, analysis: a, moved: plan.filter((p, i) => p.from !== i).length };
}

/** Group data rows by month or category with a subtotal after each group and a total at the end. */
function groupTable(rows, { by = 'month', order, today, analysis, categorize } = {}) {
  const a = analysis || analyze(rows, { order, today });
  if (by === 'month' && a.date < 0) throw new Error('This table has no date column to group by month');
  const dataIdx = rows.map((_, i) => i).filter(i => a.kinds[i] === 'data');
  const keyOf = (i) => {
    const r = rows[i];
    if (by === 'month') { const d = cellDate(r[a.date], { order, today }); return d ? d.slice(0, 7) : 'zzzz'; }
    const c = a.category >= 0 ? String(r[a.category] || '').trim() : (categorize ? categorize(r[a.description] || '') : '');
    return c || 'Uncategorized';
  };
  const groups = new Map();
  for (const i of dataIdx) { const k = keyOf(i); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(i); }
  const keys = [...groups.keys()].sort((x, y) => (by === 'month' ? x.localeCompare(y) : x.toLowerCase().localeCompare(y.toLowerCase())));
  const t = totalTemplate(a);
  const plan = [];
  rows.forEach((r, i) => { if (a.kinds[i] === 'header') plan.push({ from: i, kind: 'header' }); });
  for (const k of keys) {
    const idx = groups.get(k).sort((x, y) => (a.date >= 0 ? String(cellDate(rows[x][a.date], { order, today }) || '').localeCompare(String(cellDate(rows[y][a.date], { order, today }) || '')) : 0) || x - y);
    idx.forEach(i => plan.push({ from: i, kind: 'data' }));
    const label = by === 'month' ? (k === 'zzzz' ? 'Subtotal (no date)' : `Subtotal ${D.monthLabel(k)}`) : `Subtotal ${k}`;
    plan.push({ from: null, template: t.index, kind: 'subtotal', values: totalRowValues(label, sums(idx.map(i => rows[i]), a), a, a.width), bold: t.bold ?? true });
  }
  plan.push({ from: null, template: t.index, kind: 'total', values: totalRowValues('Total', sums(dataIdx.map(i => rows[i]), a), a, a.width), bold: t.bold ?? true });
  return { plan, analysis: a, groups: keys.length };
}

/** Rewrite dates and money in the owner's format. */
function formatTable(rows, { dateFormat = 'MM/DD/YYYY', symbol = '₱', order, today, analysis } = {}) {
  const a = analysis || analyze(rows, { order, today });
  const changes = []; const plan = [];
  const style = (c) => ({ ...(a.moneyStyle[c] || {}), symbol, thousands: true, decimals: 2, negative: (a.moneyStyle[c] || {}).negative || 'minus' });
  rows.forEach((r, i) => {
    const k = a.kinds[i];
    if (k === 'empty') return;
    if (k === 'header') { plan.push({ from: i, kind: k }); return; }
    const values = r.map(v => String(v || '').replace(/\s+/g, ' ').trim());
    if (a.date >= 0 && k === 'data') { const d = cellDate(r[a.date], { order, today }); if (d) values[a.date] = D.formatDate(d, dateFormat); }
    for (const c of [...a.money, a.balance].filter(x => x >= 0)) { const m = cellMoney(r[c]); if (m != null) values[c] = fmtMoney(m, style(c)); }
    values.forEach((v, c) => { if (v !== (r[c] || '')) changes.push({ row: i, col: c, before: r[c] || '', after: v }); });
    plan.push({ from: i, kind: k, values });
  });
  return { plan, changes, analysis: a };
}

/** Values in plan order: what the table will look like. */
function planRows(rows, plan) { return plan.map(p => (p.values ? p.values : rows[p.from] || [])); }

module.exports = { analyze, cellMoney, cellDate, moneyStyle, fmtMoney, rowValue, recalcTotals, sortTable, groupTable, formatTable, planRows, sums, totalTemplate, dataTemplate, totalRowValues, TOTAL_RE };
