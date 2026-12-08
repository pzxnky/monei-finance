'use strict';
// Pure aggregations over transaction rows ({date, type, amount, account_id, to_account_id, category_id}).
const { monthKey, monthsBetween } = require('./dates');

/** Monthly income / expense / net. Transfers move money between accounts and are not income or expense. */
function monthly(txns, fromKey, toKey) {
  const map = new Map();
  if (fromKey && toKey) for (const k of monthsBetween(fromKey, toKey)) map.set(k, { month: k, income: 0, expense: 0, net: 0, count: 0 });
  for (const t of txns) {
    if (t.type === 'transfer') continue;
    const k = monthKey(t.date);
    if (!map.has(k)) { if (fromKey && toKey) continue; map.set(k, { month: k, income: 0, expense: 0, net: 0, count: 0 }); }
    const m = map.get(k);
    if (t.type === 'income') m.income += t.amount; else m.expense += t.amount;
    m.count++;
  }
  const out = [...map.values()].sort((a, b) => a.month.localeCompare(b.month));
  for (const m of out) m.net = m.income - m.expense;
  return out;
}

/** Totals for a set of transactions. When accountIds is given, transfers in/out of that set are counted. */
function totals(txns, accountIds) {
  const set = accountIds ? new Set(accountIds) : null;
  let income = 0, expense = 0, transfersIn = 0, transfersOut = 0;
  for (const t of txns) {
    if (t.type === 'transfer') {
      if (!set) continue;
      const fromIn = set.has(t.account_id), toIn = set.has(t.to_account_id);
      if (fromIn && !toIn) transfersOut += t.amount;
      else if (!fromIn && toIn) transfersIn += t.amount;
      continue;
    }
    if (set && !set.has(t.account_id)) continue;
    if (t.type === 'income') income += t.amount; else expense += t.amount;
  }
  return { income, expense, net: income - expense, transfersIn, transfersOut };
}

/** Sum by category for one kind ('expense' | 'income'), sorted descending. */
function byCategory(txns, kind = 'expense') {
  const map = new Map();
  for (const t of txns) {
    if (t.type !== kind) continue;
    const k = t.category_id ?? 0;
    map.set(k, (map.get(k) || 0) + t.amount);
  }
  const total = [...map.values()].reduce((s, v) => s + v, 0);
  return [...map.entries()].map(([category_id, amount]) => ({ category_id: category_id || null, amount, share: total ? amount / total : 0 }))
    .sort((a, b) => b.amount - a.amount);
}

/** Running balance for one account. txns must include all of the account's transactions. */
function runningBalance(txns, accountId, opening = 0) {
  const sorted = [...txns].sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : a.id - b.id);
  let bal = opening; const out = new Map();
  for (const t of sorted) {
    bal += effect(t, accountId);
    out.set(t.id, bal);
  }
  return out;
}

/** Signed effect of a transaction on an account's balance. */
function effect(t, accountId) {
  if (t.type === 'income') return t.account_id === accountId ? t.amount : 0;
  if (t.type === 'expense') return t.account_id === accountId ? -t.amount : 0;
  if (t.type === 'transfer') return (t.to_account_id === accountId ? t.amount : 0) - (t.account_id === accountId ? t.amount : 0);
  return 0;
}

module.exports = { monthly, totals, byCategory, runningBalance, effect };
