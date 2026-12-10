'use strict';
// Split a debt balance into monthly installments (integer centavos).
const D = require('./dates');

/**
 * total: cents to split; months: count; opts.amount: owner's per-month amount (cents) or null;
 * opts.fee: fee/interest added to every month (cents); opts.first: first due date (ISO).
 * Default amounts: balance / months rounded to the centavo, the last month absorbs the rounding
 * so the months add up to the balance exactly. A custom amount is used for every month as typed;
 * `coverage` then tells how far months x amount is from the balance.
 */
function splitInstallments(total, months, { amount = null, fee = 0, first } = {}) {
  if (!Number.isInteger(total) || total <= 0) throw new Error('The balance must be more than zero');
  if (!Number.isInteger(months) || months < 1 || months > 120) throw new Error('Choose between 1 and 120 months');
  if (amount != null && (!Number.isInteger(amount) || amount <= 0)) throw new Error('The monthly amount must be more than zero');
  if (!Number.isInteger(fee) || fee < 0) throw new Error('The fee cannot be negative');
  let principal;
  if (amount == null) {
    const each = Math.round(total / months);
    principal = Array.from({ length: months }, (_, i) => (i < months - 1 ? each : total - each * (months - 1)));
  } else principal = Array(months).fill(amount);
  const anchor = first ? Number(first.slice(8, 10)) : null;
  const rows = principal.map((p, i) => ({ n: i + 1, due_date: first ? D.addMonths(first, i, anchor) : null, principal: p, fee, amount: p + fee }));
  const covered = principal.reduce((s, x) => s + x, 0);
  return { rows, total, covered, coverage: covered - total, fees: fee * months, totalToPay: covered + fee * months };
}

module.exports = { splitInstallments };
