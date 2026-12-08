'use strict';
// Loan math. All amounts in integer cents; interest rates are annual percentages.
//
// interest_type:
//   none       principal only. With a term it is split into equal monthly installments.
//   simple     flat (add-on) interest: I = P * rate * months/12 (or days/365 for a single due date).
//              Each payment is split between interest and principal in proportion I : P.
//   amortized  standard monthly amortization: payment = P*r / (1 - (1+r)^-n), r = rate/12.
//              Interest accrues on the outstanding principal on each monthly due date; payments
//              pay accrued interest first, then principal. Extra payments reduce the principal.

const { roundCents, allocate } = require('./money');
const { addMonths, diffDays, parts } = (() => {
  const d = require('./dates');
  return { addMonths: d.addMonths, diffDays: d.diffDays, parts: (iso) => { const [y, m, dd] = iso.split('-').map(Number); return { y, m, d: dd }; } };
})();

function firstDue(loan) {
  if (loan.first_due_date) return loan.first_due_date;
  if (loan.term_months) return addMonths(loan.start_date, 1);
  return loan.due_date || null;
}

function anchorOf(loan) { const f = firstDue(loan); return f ? parts(f).d : undefined; }

function dueDateN(loan, k) { // k = 1-based installment number
  const f = firstDue(loan);
  if (!f) return null;
  return addMonths(f, k - 1, anchorOf(loan));
}

/** Level monthly payment for an amortized loan, rounded to the cent. */
function amortizedPayment(principal, annualRatePct, n) {
  if (n <= 0) throw new Error('Term must be at least 1 month');
  const r = annualRatePct / 1200;
  if (r === 0) return Math.ceil(principal / n);
  return roundCents(principal * r / (1 - Math.pow(1 + r, -n)));
}

/** Total flat interest for a simple-interest loan. */
function simpleInterestTotal(loan) {
  const rate = Number(loan.rate) || 0;
  if (!rate) return 0;
  if (loan.term_months) return roundCents(loan.principal * rate / 100 * loan.term_months / 12);
  if (loan.due_date) {
    const days = Math.max(0, diffDays(loan.start_date, loan.due_date));
    return roundCents(loan.principal * rate / 100 * days / 365);
  }
  return 0;
}

/**
 * Planned schedule: [{n, due_date, payment, interest, principal, balance}]
 * Returned rows sum exactly: sum(principal) === loan.principal.
 */
function schedule(loan) {
  const P = loan.principal;
  const type = loan.interest_type || 'none';
  const n = loan.term_months || 0;
  const rows = [];
  if (!n) {
    // single payment on the due date (or open-ended if none)
    if (!loan.due_date) return rows;
    const I = type === 'none' ? 0 : simpleInterestTotal(loan);
    rows.push({ n: 1, due_date: loan.due_date, payment: P + I, interest: I, principal: P, balance: 0 });
    return rows;
  }
  if (type === 'amortized' && Number(loan.rate) > 0) {
    const r = Number(loan.rate) / 1200;
    const pmt = amortizedPayment(P, Number(loan.rate), n);
    let B = P;
    for (let k = 1; k <= n; k++) {
      const interest = roundCents(B * r);
      let principal = pmt - interest;
      if (k === n || principal > B) principal = B;
      B -= principal;
      rows.push({ n: k, due_date: dueDateN(loan, k), payment: principal + interest, interest, principal, balance: B });
    }
    return rows;
  }
  const I = type === 'simple' ? simpleInterestTotal(loan) : 0;
  const pays = allocate(P + I, n);
  const ints = allocate(I, n);
  let B = P + I;
  for (let k = 1; k <= n; k++) {
    B -= pays[k - 1];
    rows.push({ n: k, due_date: dueDateN(loan, k), payment: pays[k - 1], interest: ints[k - 1], principal: pays[k - 1] - ints[k - 1], balance: B });
  }
  return rows;
}

/**
 * Current status of a loan given its recorded payments.
 * payments: [{id, date, amount}] (amount > 0). today: ISO date.
 */
function status(loan, payments, today) {
  const P = loan.principal;
  const type = loan.interest_type || 'none';
  const sched = schedule(loan);
  const pays = [...payments].filter(p => p.amount > 0).sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : (a.id || 0) - (b.id || 0));
  const totalPaid = pays.reduce((s, p) => s + p.amount, 0);
  const split = []; // per payment {id, interest, principal, overpaid}
  let amortNextAccrual = null;
  let interestPaid = 0, principalPaid = 0, overpaid = 0, balance, principalRemaining, accruedUnpaid = 0, paidOffDate = null, interestCharged = 0;

  if (type === 'amortized' && Number(loan.rate) > 0 && firstDue(loan)) {
    const r = Number(loan.rate) / 1200;
    let B = P;
    const lastPayDate = pays.length ? pays[pays.length - 1].date : today;
    const horizon = lastPayDate > today ? lastPayDate : today;
    let k = 1; let due = dueDateN(loan, k);
    let pi = 0;
    // walk events in date order; accruals before payments on the same date
    while (true) {
      const nextPay = pi < pays.length ? pays[pi] : null;
      const accrueNext = due && due <= horizon && (!nextPay || due <= nextPay.date) && (B > 0 || accruedUnpaid > 0) && k <= 1200;
      if (accrueNext) {
        const i = roundCents(B * r);
        accruedUnpaid += i; interestCharged += i;
        k++; due = dueDateN(loan, k);
        continue;
      }
      if (!nextPay) break;
      let amt = nextPay.amount;
      const toInt = Math.min(amt, accruedUnpaid); accruedUnpaid -= toInt; amt -= toInt;
      const toPrin = Math.min(amt, B); B -= toPrin; amt -= toPrin;
      interestPaid += toInt; principalPaid += toPrin; overpaid += amt;
      split.push({ id: nextPay.id, date: nextPay.date, amount: nextPay.amount, interest: toInt, principal: toPrin, overpaid: amt, balance_after: B + accruedUnpaid });
      if (B === 0 && accruedUnpaid === 0 && !paidOffDate) paidOffDate = nextPay.date;
      pi++;
    }
    principalRemaining = B;
    balance = B + accruedUnpaid;
    amortNextAccrual = due;
  } else {
    const I = type === 'simple' ? simpleInterestTotal(loan) : 0;
    const T = P + I;
    interestCharged = I;
    let cum = 0, prevInt = 0;
    for (const p of pays) {
      const before = Math.min(cum, T);
      cum += p.amount;
      const applied = Math.min(cum, T) - before;
      const cumInt = T ? roundCents(Math.min(cum, T) * I / T) : 0;
      const iPart = cumInt - prevInt; prevInt = cumInt;
      split.push({ id: p.id, date: p.date, amount: p.amount, interest: iPart, principal: applied - iPart, overpaid: p.amount - applied, balance_after: T - Math.min(cum, T) });
      if (cum >= T && !paidOffDate) paidOffDate = p.date;
    }
    interestPaid = prevInt;
    principalPaid = Math.min(totalPaid, T) - interestPaid;
    overpaid = Math.max(0, totalPaid - T);
    balance = T - Math.min(totalPaid, T);
    principalRemaining = P - principalPaid;
    accruedUnpaid = 0;
  }

  // next due & overdue against the planned schedule
  let nextDueDate = null, nextDueAmount = 0, overdueAmount = 0, installmentsCovered = balance === 0 ? sched.length : 0;
  if (balance > 0) {
    if (sched.length) {
      let cumS = 0; let idx = -1;
      for (let i = 0; i < sched.length; i++) {
        cumS += sched[i].payment;
        if (cumS <= totalPaid) { installmentsCovered = i + 1; continue; }
        if (idx === -1) { idx = i; nextDueDate = sched[i].due_date; nextDueAmount = Math.min(cumS - totalPaid, balance); }
        if (sched[i].due_date < today) overdueAmount = Math.min(cumS - totalPaid, balance);
      }
      if (idx === -1) { // schedule complete but balance remains (late interest / prepayment rounding)
        nextDueDate = sched[sched.length - 1].due_date; nextDueAmount = balance;
        if (nextDueDate < today) overdueAmount = balance;
      }
    } else if (loan.due_date) {
      nextDueDate = loan.due_date; nextDueAmount = balance;
      if (loan.due_date < today) overdueAmount = balance;
    }
  }

  // payoff date: actual, or projected by continuing scheduled payments
  let payoffDate = paidOffDate, projected = false, totalInterest = interestCharged;
  if (amortNextAccrual) {
    const fwd = balance > 0 ? simulateForward(loan, principalRemaining, accruedUnpaid, amortNextAccrual) : { payoffDate: null, futureInterest: 0 };
    totalInterest = fwd.futureInterest == null ? null : interestCharged + fwd.futureInterest;
    if (balance > 0) { projected = true; payoffDate = fwd.payoffDate; }
  } else if (balance > 0) {
    projected = true;
    payoffDate = projectPayoff(loan, sched, { balance, nextDueDate, totalPaid });
  }

  return {
    principal: P, totalPaid, interestPaid, principalPaid, overpaid, balance, principalRemaining,
    accruedInterestUnpaid: accruedUnpaid, nextDueDate, nextDueAmount, overdueAmount, installmentsCovered,
    installments: sched.length, payoffDate, payoffProjected: projected, paidOff: balance === 0 && totalPaid > 0,
    totalInterest, payments: split,
    regularPayment: sched.length ? sched[0].payment : null,
  };
}

/** Continue level payments from the next accrual date. Returns {payoffDate, futureInterest}. */
function simulateForward(loan, B, acc, startDate) {
  const out = { payoffDate: null, futureInterest: 0 };
  if (!startDate || (B <= 0 && acc <= 0)) return out;
  const r = Number(loan.rate) / 1200;
  const pmt = amortizedPayment(loan.principal, Number(loan.rate), loan.term_months || 1);
  const anchor = parts(firstDue(loan)).d;
  for (let i = 0; i < 1200; i++) {
    const date = addMonths(startDate, i, anchor);
    const int = roundCents(B * r);
    acc += int; out.futureInterest += int;
    let amt = pmt;
    const ti = Math.min(amt, acc); acc -= ti; amt -= ti;
    const tp = Math.min(amt, B); B -= tp;
    if (B === 0 && acc === 0) { out.payoffDate = date; return out; }
    if (tp === 0) { out.futureInterest = null; return out; } // payment never covers the interest
  }
  return out;
}

function projectPayoff(loan, sched, st) {
  if (!st.nextDueDate) return null;
  if (sched.length) {
    // remaining installments at the planned amount
    let cumS = 0;
    for (const row of sched) { cumS += row.payment; if (cumS >= st.totalPaid + st.balance) return row.due_date; }
    return sched[sched.length - 1].due_date;
  }
  return loan.due_date || null;
}

module.exports = { amortizedPayment, simpleInterestTotal, schedule, status, firstDue, dueDateN };
