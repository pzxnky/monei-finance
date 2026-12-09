'use strict';
// Classify documents by type and period, and file them into folders.
// Owner corrections become rules (filename/title pattern -> type), like auto-categorize rules.
const D = require('./dates');
const { findDates } = require('./ocrparse');
const { norm } = require('./rules');

const CLASSES = {
  statement: 'Statements', receipt: 'Receipts', budget: 'Budget plans', loan: 'Loans & IOUs', allowance: 'Allowance records', notes: 'Notes', other: 'Other',
};

const SIGNALS = {
  statement: [[/\bstatement of account\b|\bbank statement\b|\bstatement\b/, 6], [/\bopening balance\b|\bclosing balance\b|\bbeginning balance\b|\bending balance\b/, 5], [/\baccount (no|number)\b/, 4],
    [/\b(bpi|bdo|metrobank|unionbank|landbank|security bank|rcbc|pnb|chinabank|gcash|maya)\b/, 2], [/\bdebit\b.*\bcredit\b|\bwithdrawals?\b|\bdeposits?\b/, 3], [/\bbalance\b/, 1],
    [/\b(expenses|spending|gastos|transactions|history)\b/, 3]],
  receipt: [[/\bofficial receipt\b|\bsales invoice\b|\breceipt\b/, 6], [/\btotal due\b|\bamount due\b|\bchange\b|\bcash tendered\b|\bvat(able)?\b/, 4], [/\bqty\b|\bunit price\b/, 2], [/\bthank you\b/, 1]],
  budget: [[/\bbudget\b/, 6], [/\bplan(ned)?\b|\ballocation\b|\btarget\b|\blimit\b/, 3], [/\bactual\b.*\bvariance\b|\bvariance\b|\bremaining\b/, 3], [/\bmonthly (expenses|spending)\b/, 2]],
  loan: [[/\bloan\b|\b(i\.?o\.?u)\b|\bpromissory\b|\butang\b/, 6], [/\bborrow(ed|er)?\b|\blend(er)?\b|\blent\b|\bowe[sd]?\b/, 4], [/\binstall?ments?\b|\binterest\b|\bdue date\b|\brepay(ment)?\b/, 3]],
  allowance: [[/\ballowance\b|\bbaon\b/, 7], [/\bweekly\b|\bfrom (mom|dad|mama|papa|parents)\b/, 2], [/\breceived\b/, 1]],
  notes: [[/\bnotes?\b|\bto do\b|\breminders?\b|\bideas?\b|\bmeeting\b/, 3]],
};

/** A filename/title reduced to its stable part: "BPI_Statement_Nov-2026 (2).docx" -> "bpi statement" */
function fileKey(name) {
  let s = String(name || '').toLowerCase().replace(/\.[a-z0-9]{2,5}$/, '');
  s = s.replace(/[_\-.()[\]]+/g, ' ');
  s = s.replace(new RegExp('\\b(' + D.MONTHS.join('|') + '|' + D.MONTH_ABBR.join('|') + '|sept)\\b', 'g'), ' ');
  s = s.replace(/\b(19|20)\d{2}\b|\d+/g, ' ').replace(/\b(copy|final|v|version|new|draft)\b/g, ' ');
  return norm(s).replace(/\s+/g, ' ').trim();
}

/**
 * Classify. doc: {filename, title, text, tables:[[[cell]]], moneyRows}
 * rules: [{pattern, class}] learned from the owner (checked first).
 * Returns {class, confidence, scores, rule}
 */
function classify(doc, rules = []) {
  const key = fileKey(doc.filename || doc.title);
  const titleKey = fileKey(doc.title || '');
  for (const r of [...rules].sort((a, b) => b.pattern.length - a.pattern.length)) {
    const p = norm(r.pattern);
    if (p && (key === p || key.includes(p) || titleKey.includes(p))) return { class: r.class, confidence: 1, scores: {}, rule: r };
  }
  const text = norm((doc.filename || '') + ' ' + (doc.title || '') + ' ' + (doc.text || '').slice(0, 20000));
  const head = norm((doc.filename || '') + ' ' + (doc.title || '') + ' ' + (doc.text || '').slice(0, 400));
  const scores = {};
  for (const [cls, sigs] of Object.entries(SIGNALS)) {
    let s = 0;
    for (const [re, w] of sigs) { if (re.test(text)) s += w; if (re.test(head)) s += w; } // words near the top count twice
    scores[cls] = s;
  }
  // structure: many dated money rows look like a statement or log; prose without money looks like notes
  const moneyRows = doc.moneyRows || 0;
  if (moneyRows === 0) scores.notes += 4; else scores.notes = Math.max(0, scores.notes - 4);
  if (moneyRows >= 8) scores.statement += 1;
  const best = Object.entries(scores).sort((a, b) => b[1] - a[1])[0];
  if (!best || best[1] < 3) return { class: moneyRows ? 'other' : 'notes', confidence: 0.3, scores };
  const total = Object.values(scores).reduce((a, b) => a + b, 0);
  return { class: best[0], confidence: Math.min(0.99, best[1] / Math.max(1, total)), scores };
}

/** Period: the month most dates fall in (YYYY-MM), a year (YYYY) when they spread out, or a month named in the title. */
function detectPeriod({ filename, title, text }, { today = D.todayISO(), order = 'MDY' } = {}) {
  const named = new RegExp('\\b(' + D.MONTHS.join('|') + '|' + D.MONTH_ABBR.join('|') + '|sept)\\.?[\\s_\\-]*(\\d{4})\\b', 'i');
  for (const src of [title, filename]) {
    const m = named.exec(String(src || '').replace(/_/g, ' '));
    if (m) return `${m[2]}-${D.pad(D.monthIndexFromName(m[1]))}`;
  }
  const dates = findDates(String(text || '').slice(0, 50000), { today: D.addDays(today, 366 * 5), order }).map(d => d.date);
  const all = [];
  const re = /\b(\d{4}-\d{1,2}-\d{1,2}|\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}|[a-z]{3,9}\.? \d{1,2},? \d{4}|\d{1,2} [a-z]{3,9}\.? \d{4})\b/gi;
  let m; const t = String(text || '').slice(0, 50000);
  while ((m = re.exec(t))) { const d = D.parseDate(m[1], { order }); if (d) all.push(d); }
  const ds = all.length ? all : dates;
  if (!ds.length) {
    const mm = named.exec(String(text || '').slice(0, 2000));
    if (mm) return `${mm[2]}-${D.pad(D.monthIndexFromName(mm[1]))}`;
    const y = /\b(20\d{2})\b/.exec(String(title || filename || ''));
    return y ? y[1] : null;
  }
  const counts = new Map();
  for (const d of ds) counts.set(d.slice(0, 7), (counts.get(d.slice(0, 7)) || 0) + 1);
  const [topMonth, n] = [...counts.entries()].sort((a, b) => b[1] - a[1] || b[0].localeCompare(a[0]))[0];
  if (n / ds.length >= 0.6 || counts.size <= 2) return topMonth;
  const years = new Set(ds.map(d => d.slice(0, 4)));
  return years.size === 1 ? [...years][0] : topMonth;
}

function folderFor(cls, period) {
  return `${CLASSES[cls] || 'Other'}/${period ? (period.length === 7 ? period : period) : 'No date'}`;
}
function periodLabel(p) { return !p ? 'No date' : p.length === 7 ? D.monthLabel(p) : p; }

/** Automatic tags: class, period, and money words that appear. */
function autoTags(cls, period, text) {
  const t = norm(text || '');
  const tags = new Set([cls]);
  if (period) tags.add(period.slice(0, 4));
  for (const [tag, re] of [['gcash', /\bgcash\b/], ['maya', /\bmaya\b/], ['bank', /\b(bpi|bdo|metrobank|bank)\b/], ['school', /\b(school|tuition|class)\b/], ['food', /\b(food|lunch|dinner|jollibee|grocer)/]]) if (re.test(t)) tags.add(tag);
  return [...tags];
}

module.exports = { CLASSES, classify, detectPeriod, folderFor, periodLabel, fileKey, autoTags };
