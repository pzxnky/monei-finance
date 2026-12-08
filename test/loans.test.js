'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const L = require('../src/lib/loans');

const base = { principal: 10000000, start_date: '2026-01-15' }; // 100,000.00

test('amortized payment matches the standard formula', () => {
  // P = 100,000, 12% / yr, 12 months: A = P*r/(1-(1+r)^-n) = 8,884.88
  assert.equal(L.amortizedPayment(10000000, 12, 12), 888488);
  // P = 200,000, 6% / yr, 360 months: 1,199.10 (classic mortgage example)
  assert.equal(L.amortizedPayment(20000000, 6, 360), 119910);
  // zero rate: equal principal
  assert.equal(L.amortizedPayment(120000, 0, 12), 10000);
});

test('amortization schedule sums exactly and ends at zero', () => {
  const loan = { ...base, interest_type: 'amortized', rate: 12, term_months: 12 };
  const s = L.schedule(loan);
  assert.equal(s.length, 12);
  assert.equal(s[0].interest, 100000); // 1% of 100,000
  assert.equal(s[0].principal, 788488);
  assert.equal(s[0].due_date, '2026-02-15');
  assert.equal(s.reduce((a, r) => a + r.principal, 0), 10000000);
  assert.equal(s[11].balance, 0);
  assert.equal(s.reduce((a, r) => a + r.interest, 0), 661853); // total interest 6,618.53
  for (const r of s) assert.equal(r.payment, r.principal + r.interest);
});

test('amortized status: on-schedule payments, extra payment, overdue', () => {
  const loan = { ...base, interest_type: 'amortized', rate: 12, term_months: 12 };
  const s = L.schedule(loan);
  const pays = s.slice(0, 3).map((r, i) => ({ id: i + 1, date: r.due_date, amount: r.payment }));
  const st = L.status(loan, pays, '2026-04-20');
  assert.equal(st.balance, s[2].balance);
  assert.equal(st.interestPaid, s[0].interest + s[1].interest + s[2].interest);
  assert.equal(st.nextDueDate, '2026-05-15');
  assert.equal(st.nextDueAmount, 888488);
  assert.equal(st.overdueAmount, 0);
  assert.equal(st.payoffDate, '2027-01-15');
  // extra 10,000 principal payment on 2026-04-20 shortens the loan and reduces interest
  const st2 = L.status(loan, [...pays, { id: 9, date: '2026-04-20', amount: 1000000 }], '2026-04-20');
  assert.equal(st2.balance, s[2].balance - 1000000);
  assert.ok(st2.payoffDate < '2027-01-15');
  assert.ok(st2.totalInterest < 661853);
  // nothing paid by June: interest accrued on 5 due dates? (Feb..Jun 15 -> 5 accruals by 2026-06-20)
  const st3 = L.status(loan, [], '2026-06-20');
  assert.equal(st3.accruedInterestUnpaid, 5 * 100000);
  assert.equal(st3.balance, 10000000 + 500000);
  assert.equal(st3.nextDueDate, '2026-02-15');
  assert.equal(st3.overdueAmount, 5 * 888488);
});

test('amortized: full payoff marks paid', () => {
  const loan = { ...base, interest_type: 'amortized', rate: 12, term_months: 12 };
  const all = L.schedule(loan).map((r, i) => ({ id: i + 1, date: r.due_date, amount: r.payment }));
  const st = L.status(loan, all, '2027-02-01');
  assert.equal(st.balance, 0);
  assert.equal(st.paidOff, true);
  assert.equal(st.interestPaid, 661853);
  assert.equal(st.principalPaid, 10000000);
  assert.equal(st.payoffDate, '2027-01-15');
  assert.equal(st.nextDueDate, null);
});

test('simple (add-on) interest: totals and proportional split', () => {
  const loan = { ...base, principal: 1200000, interest_type: 'simple', rate: 10, term_months: 12 }; // 12,000 at 10% for 1 year
  assert.equal(L.simpleInterestTotal(loan), 120000);
  const s = L.schedule(loan);
  assert.equal(s.reduce((a, r) => a + r.payment, 0), 1320000);
  assert.equal(s[0].payment, 110000);
  const st = L.status(loan, [{ id: 1, date: '2026-02-15', amount: 110000 }, { id: 2, date: '2026-03-15', amount: 110000 }], '2026-03-20');
  assert.equal(st.balance, 1100000);
  assert.equal(st.interestPaid, 20000); // 2/12 of 1,200
  assert.equal(st.principalPaid, 200000);
  assert.equal(st.nextDueDate, '2026-04-15');
  // overpayment
  const st2 = L.status(loan, [{ id: 1, date: '2026-02-15', amount: 1400000 }], '2026-03-01');
  assert.equal(st2.balance, 0);
  assert.equal(st2.overpaid, 80000);
  assert.equal(st2.paidOff, true);
});

test('no-interest loans: lump sum and installments', () => {
  const lump = { principal: 500000, start_date: '2026-11-01', interest_type: 'none', due_date: '2026-12-31' };
  let st = L.status(lump, [{ id: 1, date: '2026-11-20', amount: 200000 }], '2026-12-01');
  assert.equal(st.balance, 300000);
  assert.equal(st.nextDueDate, '2026-12-31');
  assert.equal(st.nextDueAmount, 300000);
  st = L.status(lump, [{ id: 1, date: '2026-11-20', amount: 200000 }], '2027-01-05');
  assert.equal(st.overdueAmount, 300000);
  const inst = { principal: 100000, start_date: '2026-01-10', interest_type: 'none', term_months: 3 };
  assert.deepEqual(L.schedule(inst).map(r => r.payment), [33334, 33333, 33333]);
  st = L.status(inst, [{ id: 1, date: '2026-02-10', amount: 33334 }], '2026-02-11');
  assert.equal(st.balance, 66666);
  assert.equal(st.nextDueDate, '2026-03-10');
  assert.equal(st.payoffDate, '2026-04-10');
  assert.equal(st.interestPaid, 0);
});
