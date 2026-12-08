'use strict';
// Repeating schedules (recurring bills, salary, allowance).
// frequency: daily | weekly | biweekly | monthly | yearly | custom (every `interval` days) | none
// interval: repeat every N units (custom = N days). anchor_day keeps month-end dates stable (31 -> Feb 28 -> Mar 31).

const D = require('./dates');

function step(rule, iso, k) {
  const n = Math.max(1, rule.interval || 1);
  const anchor = rule.anchor_day || +rule.start_date.slice(8, 10);
  switch (rule.frequency) {
    case 'daily': return D.addDays(rule.start_date, k * n);
    case 'weekly': return D.addDays(rule.start_date, k * 7 * n);
    case 'biweekly': return D.addDays(rule.start_date, k * 14 * n);
    case 'custom': return D.addDays(rule.start_date, k * n);
    case 'monthly': return D.addMonths(rule.start_date, k * n, anchor);
    case 'yearly': return D.addMonths(rule.start_date, k * 12 * n, anchor);
    default: return k === 0 ? rule.start_date : null;
  }
}

/** Approximate period length in days (used for tolerance windows). */
function periodDays(rule) {
  const n = Math.max(1, rule.interval || 1);
  switch (rule.frequency) {
    case 'daily': case 'custom': return n;
    case 'weekly': return 7 * n;
    case 'biweekly': return 14 * n;
    case 'monthly': return 30 * n;
    case 'yearly': return 365 * n;
    default: return 0;
  }
}

/** The k-th occurrence (0-based) computed from start, so dates never drift. */
function nth(rule, k) { return step(rule, rule.start_date, k); }

/** Index of the last occurrence on or before iso (-1 if none). */
function indexAtOrBefore(rule, iso) {
  if (!rule.start_date || iso < rule.start_date) return -1;
  if (!rule.frequency || rule.frequency === 'none') return 0;
  const pd = periodDays(rule);
  let k = Math.max(0, Math.floor(D.diffDays(rule.start_date, iso) / pd) - 2);
  while (nth(rule, k + 1) && nth(rule, k + 1) <= iso) k++;
  while (k > 0 && nth(rule, k) > iso) k--;
  return k;
}

/** All occurrences in [from, to], respecting end_date. */
function occurrences(rule, from, to, limit = 2000) {
  const out = [];
  if (!rule.start_date) return out;
  const end = rule.end_date && rule.end_date < to ? rule.end_date : to;
  let k = Math.max(0, indexAtOrBefore(rule, from));
  for (let i = 0; i < limit; i++, k++) {
    const d = nth(rule, k);
    if (!d || d > end) break;
    if (d >= from) out.push(d);
    if (!rule.frequency || rule.frequency === 'none') break;
  }
  return out;
}

/** First occurrence strictly after iso (or null). */
function nextAfter(rule, iso) {
  if (!rule.start_date) return null;
  if (iso < rule.start_date) return rule.start_date;
  if (!rule.frequency || rule.frequency === 'none') return null;
  const k = indexAtOrBefore(rule, iso);
  const d = nth(rule, k + 1);
  if (rule.end_date && d > rule.end_date) return null;
  return d;
}

/** Last occurrence on or before iso (or null). */
function lastOnOrBefore(rule, iso) {
  const k = indexAtOrBefore(rule, iso);
  if (k < 0) return null;
  const d = nth(rule, k);
  if (rule.end_date && d > rule.end_date) return null;
  return d;
}

// ---------- income sources / allowance ----------

/** Days of grace before an expected date in which an early payment still counts for it. */
function leadDays(rule) { const p = periodDays(rule); return p <= 1 ? 0 : Math.min(2, Math.floor(p / 3)); }

/**
 * Expected vs received per occurrence in [from, to].
 * txns: income transactions linked to this source [{date, amount}].
 * Each occurrence owns the window [occ - lead, nextOcc - lead): a payment up to `lead` days early
 * counts for the coming date; a later one counts for the next date (use "Mark received" for a late one).
 * status: received (>= expected) | partial | pending (future, nothing yet) | missed (past, nothing)
 */
function expectedVsReceived(source, txns, from, to, today) {
  const rule = source;
  const lead = leadDays(rule);
  const occ = occurrences(rule, from, to);
  const rows = occ.map(date => {
    const next = nextAfter(rule, date);
    const wStart = D.addDays(date, -lead);
    const wEnd = next ? D.addDays(next, -lead) : '9999-12-31'; // exclusive
    const got = txns.filter(t => t.date >= wStart && t.date < wEnd).reduce((s, t) => s + t.amount, 0);
    const expected = source.expected_amount || 0;
    let st;
    if (expected > 0 ? got >= expected : got > 0) st = 'received';
    else if (got > 0) st = 'partial';
    else st = date > today ? 'pending' : (date === today ? 'due' : 'missed');
    return { date, expected, received: got, status: st };
  });
  const expectedTotal = rows.reduce((s, r) => s + r.expected, 0);
  // received in range counts every linked transaction actually dated inside [from, to]
  const receivedTotal = txns.filter(t => t.date >= from && t.date <= to).reduce((s, t) => s + t.amount, 0);
  const expectedToDate = rows.filter(r => r.date <= today).reduce((s, r) => s + r.expected, 0);
  return { occurrences: rows, expectedTotal, expectedToDate, receivedTotal, outstanding: Math.max(0, expectedToDate - receivedTotal) };
}

/**
 * Allowance left until the next allowance.
 * incomeTxns: this source's income [{date, amount}]; expenseTxns: all spending [{date, amount}].
 * Cycle = [current occurrence, next occurrence). Left = received this cycle - spent this cycle.
 * daysLeft counts today through the day before the next allowance. safeDaily = floor(left / daysLeft).
 */
function allowanceCycle(source, incomeTxns, expenseTxns, today) {
  if (!source.start_date || !source.frequency || source.frequency === 'none') return null;
  const next = nextAfter(source, today);
  const cur = lastOnOrBefore(source, today);
  const lead = leadDays(source);
  let cycleStart = cur || today;
  let windowStart = cur ? D.addDays(cur, -lead) : today;
  // an early payment for the *next* occurrence belongs to the next cycle
  const nextWindowStart = next ? D.addDays(next, -lead) : '9999-12-31';
  const inCycle = incomeTxns.filter(t => t.date >= windowStart && t.date <= today && t.date < nextWindowStart);
  // also count the early arrival of the next allowance if it already arrived (it is real money)
  const early = incomeTxns.filter(t => t.date >= nextWindowStart && t.date <= today);
  const received = inCycle.reduce((s, t) => s + t.amount, 0) + early.reduce((s, t) => s + t.amount, 0);
  const firstIncome = inCycle.reduce((m, t) => (t.date < m ? t.date : m), cycleStart);
  cycleStart = firstIncome < cycleStart ? firstIncome : cycleStart;
  const spent = expenseTxns.filter(t => t.date >= cycleStart && t.date <= today).reduce((s, t) => s + t.amount, 0);
  const left = received - spent;
  const daysLeft = next ? Math.max(1, D.diffDays(today, next)) : null;
  const safeDaily = daysLeft && left > 0 ? Math.floor(left / daysLeft) : 0;
  return { cycleStart, currentDate: cur, nextDate: next, received, spent, left, daysLeft, safeDaily, expected: source.expected_amount || 0 };
}

module.exports = { nth, occurrences, nextAfter, lastOnOrBefore, indexAtOrBefore, periodDays, leadDays, expectedVsReceived, allowanceCycle };
