'use strict';
// Weekly bills plan math (pure). Money in integer centavos.
// Week of month: days 1-7 = 1, 8-14 = 2, 15-21 = 3, 22-28 = 4, 29+ = 5.
const D = require('./dates');
const { weekOf } = require('./billsdoc');

const remaining = (it) => (it.status === 'paid' ? 0 : Math.max(0, it.amount - (it.paid_amount || 0)));
const weekRange = (month, w) => {
  const from = `${month}-${D.pad((w - 1) * 7 + 1)}`;
  const last = D.daysInMonth(Number(month.slice(0, 4)), Number(month.slice(5, 7)));
  const to = `${month}-${D.pad(w === 5 ? last : Math.min(w * 7, last))}`;
  return { from, to };
};

/**
 * Build the plan.
 * items: bill items; weeks: [{month, week, balance, balance_source, doc_info}] stored balances;
 * opts: { carry: bool, today, allowanceFor(from, to) -> cents|null }
 */
function buildPlan(items, weeks = [], { carry = false, today = D.todayISO(), allowanceFor = null } = {}) {
  const live = items.filter(i => !i.deleted_at);
  const wmap = new Map(weeks.map(w => [`${w.month}|${w.week}`, w]));
  const monthsSet = new Set(live.map(i => i.due_date.slice(0, 7)));
  for (const w of weeks) monthsSet.add(w.month);
  const months = [...monthsSet].sort();
  let carryIn = 0;
  const out = [];
  for (const month of months) {
    const mItems = live.filter(i => i.due_date.startsWith(month)).sort((a, b) => a.due_date.localeCompare(b.due_date) || a.id - b.id);
    const weekNos = [...new Set([...mItems.map(i => weekOf(i.due_date)), ...weeks.filter(w => w.month === month).map(w => w.week)])].sort((a, b) => a - b);
    const mWeeks = weekNos.map(n => {
      const its = mItems.filter(i => weekOf(i.due_date) === n);
      const stored = wmap.get(`${month}|${n}`) || null;
      const range = weekRange(month, n);
      let balance = stored && stored.balance != null ? stored.balance : null;
      let source = stored && stored.balance != null ? stored.balance_source : null;
      if (balance == null && allowanceFor) { const a = allowanceFor(range.from, range.to); if (a) { balance = a; source = 'allowance'; } }
      const due = its.reduce((s, i) => s + i.amount, 0);
      const paid = its.reduce((s, i) => s + (i.status === 'paid' ? i.amount : i.paid_amount || 0), 0);
      // carry-over: last week's leftover adds to this week's money; a shortfall never carries
      const inNow = carry ? carryIn : 0;
      const available = balance == null ? (inNow > 0 ? inNow : null) : balance + inNow;
      const result = available == null ? null : available - due; // negative = short, positive = left over
      const carryOut = carry && result != null && result > 0 ? result : 0;
      const docInfo = stored && stored.doc_info ? JSON.parse(stored.doc_info) : [];
      const checks = docInfo.map(b => docCheck(b, its));
      // the document's own net figure for this calendar week vs. the plan's (with carry-over if on)
      const figs = docInfo.filter(b => b.balance != null && (b.docShort != null || b.docChange != null));
      const docNet = figs.length ? figs.reduce((s, b) => s + (b.docShort != null ? -b.docShort : b.docChange), 0) : null;
      const weekCheck = docNet == null || result == null ? null : { doc: docNet, computed: result, agrees: docNet === result };
      const w = { month, week: n, from: range.from, to: range.to, items: its, due, paid, remaining: due - paid, balance, balanceSource: source, carryIn: inNow, available, result, carryOut,
        short: result != null && result < 0 ? -result : 0, left: result != null && result > 0 ? result : 0, doc: docInfo, checks, weekCheck, notes: stored && stored.notes ? stored.notes : null,
        current: today >= range.from && today <= range.to };
      carryIn = carryOut;
      return w;
    });
    const total = mItems.reduce((s, i) => s + i.amount, 0);
    const paid = mItems.reduce((s, i) => s + (i.status === 'paid' ? i.amount : i.paid_amount || 0), 0);
    out.push({ month, weeks: mWeeks, total, paid, toPay: total - paid, count: mItems.length });
  }
  return { months: out, lenders: lenderTotals(live, today), summary: summary(live, out, today) };
}

/** Compare the document's own Short/Change figure for one of its week blocks with the computed one. */
function docCheck(block, weekItems) {
  const keys = new Set(block.items || []);
  const its = weekItems.filter(i => keys.has(itemKey(i)));
  const total = (block.amounts || []).length ? block.amounts.reduce((s, a) => s + a, 0) : its.reduce((s, i) => s + i.amount, 0);
  if (block.balance == null) return { label: block.label, total, balance: null, computed: null, doc: null, agrees: true };
  const computed = block.balance - total; // negative = short
  let doc = null;
  if (block.docShort != null) doc = -block.docShort;
  else if (block.docChange != null) doc = block.docChange;
  return { label: block.label, labelNote: block.labelNote || null, total, balance: block.balance, computed, doc, agrees: doc == null || doc === computed };
}
const itemKey = (i) => `${i.lender}|${i.due_date}|${i.amount}|${i.occurrence || 1}`;

function lenderTotals(items, today) {
  const map = new Map();
  for (const i of items) {
    const l = map.get(i.lender) || { lender: i.lender, provider: i.provider, total: 0, paid: 0, remaining: 0, count: 0, lastDue: null, nextDue: null, overdue: 0 };
    l.total += i.amount; l.paid += i.status === 'paid' ? i.amount : i.paid_amount || 0; l.remaining += remaining(i); l.count++;
    if (!l.lastDue || i.due_date > l.lastDue) l.lastDue = i.due_date;
    if (remaining(i) > 0 && i.due_date >= today && (!l.nextDue || i.due_date < l.nextDue)) l.nextDue = i.due_date;
    if (remaining(i) > 0 && i.due_date < today) l.overdue += remaining(i);
    map.set(i.lender, l);
  }
  return [...map.values()].map(l => ({ ...l, payoffMonth: l.remaining > 0 ? l.lastDue.slice(0, 7) : null })).sort((a, b) => b.remaining - a.remaining || a.lender.localeCompare(b.lender));
}

function summary(items, months, today) {
  const sumRem = (f) => items.filter(f).reduce((s, i) => s + remaining(i), 0);
  const in7 = D.addDays(today, 6), in30 = D.addDays(today, 29);
  const next = items.filter(i => remaining(i) > 0 && i.due_date >= today).sort((a, b) => a.due_date.localeCompare(b.due_date))[0] || null;
  const all = months.flatMap(m => m.weeks);
  let thisWeek = all.find(w => w.current) || null;
  if (!thisWeek) {
    // no bills this week: show the week anyway, with what carried in from the last week before it
    const week = Math.min(5, Math.ceil(Number(today.slice(8, 10)) / 7));
    const before = all.filter(w => w.to < today).pop();
    const carried = before ? before.carryOut || 0 : 0;
    thisWeek = { month: today.slice(0, 7), week, due: 0, remaining: 0, balance: null, result: carried ? carried : null, empty: true };
  }
  return {
    owed: sumRem(() => true), overdue: sumRem(i => i.due_date < today), overdueCount: items.filter(i => remaining(i) > 0 && i.due_date < today).length,
    due7: sumRem(i => i.due_date >= today && i.due_date <= in7), due30: sumRem(i => i.due_date >= today && i.due_date <= in30),
    nextBill: next ? { id: next.id, lender: next.lender, amount: remaining(next), due_date: next.due_date } : null,
    thisWeek: { month: thisWeek.month, week: thisWeek.week, due: thisWeek.due, remaining: thisWeek.remaining, balance: thisWeek.balance, result: thisWeek.result, empty: !!thisWeek.empty },
  };
}

/** Calendar week blocks from the parser's doc weeks: balances of doc blocks in the same calendar week are added. */
function weeksFromDoc(docWeeks) {
  const map = new Map();
  for (const b of docWeeks) {
    const first = b.items[0];
    if (!first && b.balance == null && !b.notes.length) continue;
    const month = first ? first.due_date.slice(0, 7) : b.month;
    const week = first ? weekOf(first.due_date) : Number((/\d/.exec(b.label || '') || [1])[0]);
    const k = `${month}|${week}`;
    const w = map.get(k) || { month, week, balance: null, doc_info: [], notes: [] };
    if (b.balance != null) w.balance = (w.balance || 0) + b.balance;
    w.doc_info.push({ label: b.label, balance: b.balance, docShort: b.docShort, docChange: b.docChange, labelNote: b.labelNote || null, items: b.items.map(itemKey), amounts: b.items.map(i => i.amount), notes: b.notes });
    w.notes.push(...b.notes);
    map.set(k, w);
  }
  return [...map.values()];
}

module.exports = { buildPlan, docCheck, lenderTotals, weeksFromDoc, remaining, itemKey, weekRange };
