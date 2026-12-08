'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('../src/lib/schedule');

test('monthly schedule on the 31st clamps and recovers', () => {
  const r = { frequency: 'monthly', interval: 1, start_date: '2026-01-31' };
  assert.deepEqual(S.occurrences(r, '2026-01-01', '2026-05-31'), ['2026-01-31', '2026-02-28', '2026-03-31', '2026-04-30', '2026-05-31']);
  assert.equal(S.nextAfter(r, '2026-02-28'), '2026-03-31');
  assert.equal(S.lastOnOrBefore(r, '2026-03-30'), '2026-02-28');
  assert.equal(S.nextAfter(r, '2025-12-01'), '2026-01-31');
});

test('weekly / biweekly / daily / custom schedules', () => {
  assert.deepEqual(S.occurrences({ frequency: 'weekly', start_date: '2026-12-04' }, '2026-12-01', '2026-12-31'), ['2026-12-04', '2026-12-11', '2026-12-18', '2026-12-25']);
  assert.deepEqual(S.occurrences({ frequency: 'biweekly', start_date: '2026-12-04' }, '2026-12-01', '2027-01-10'), ['2026-12-04', '2026-12-18', '2027-01-01']);
  assert.equal(S.occurrences({ frequency: 'daily', start_date: '2026-02-01' }, '2026-02-01', '2026-02-28').length, 28);
  assert.deepEqual(S.occurrences({ frequency: 'custom', interval: 10, start_date: '2026-01-01' }, '2026-01-01', '2026-02-01'), ['2026-01-01', '2026-01-11', '2026-01-21', '2026-01-31']);
  assert.deepEqual(S.occurrences({ frequency: 'monthly', start_date: '2026-01-15', end_date: '2026-03-01' }, '2026-01-01', '2026-12-31'), ['2026-01-15', '2026-02-15']);
});

test('expected vs received: weekly allowance across a month boundary', () => {
  const src = { frequency: 'weekly', start_date: '2026-11-27', expected_amount: 150000 };
  const txns = [
    { date: '2026-11-27', amount: 150000 }, // belongs to Nov 27 (outside Dec range)
    { date: '2026-12-03', amount: 150000 }, // one day early for Dec 4 (grace window)
    { date: '2026-12-11', amount: 100000 }, // partial
  ];
  const r = S.expectedVsReceived(src, txns, '2026-12-01', '2026-12-31', '2026-12-20');
  assert.deepEqual(r.occurrences.map(o => [o.date, o.status, o.received]), [
    ['2026-12-04', 'received', 150000], ['2026-12-11', 'partial', 100000], ['2026-12-18', 'missed', 0], ['2026-12-25', 'pending', 0]]);
  assert.equal(r.expectedTotal, 600000);
  assert.equal(r.expectedToDate, 450000);
  assert.equal(r.receivedTotal, 250000);
  assert.equal(r.outstanding, 200000);
});

test('expected vs received: monthly on the 31st through February', () => {
  const src = { frequency: 'monthly', start_date: '2026-01-31', expected_amount: 500000 };
  const r = S.expectedVsReceived(src, [{ date: '2026-02-28', amount: 500000 }], '2026-02-01', '2026-02-28', '2026-03-01');
  assert.deepEqual(r.occurrences.map(o => [o.date, o.status]), [['2026-02-28', 'received']]);
  const r2 = S.expectedVsReceived(src, [], '2026-02-01', '2026-02-28', '2026-02-28');
  assert.equal(r2.occurrences[0].status, 'due');
});

test('allowance cycle: days left and safe daily spend (weekly)', () => {
  const src = { frequency: 'weekly', start_date: '2026-12-04', expected_amount: 150000 };
  const inc = [{ date: '2026-12-04', amount: 150000 }];
  const exp = [{ date: '2026-12-03', amount: 99900 }, { date: '2026-12-05', amount: 30000 }, { date: '2026-12-07', amount: 10050 }];
  const c = S.allowanceCycle(src, inc, exp, '2026-12-07');
  assert.equal(c.cycleStart, '2026-12-04');
  assert.equal(c.nextDate, '2026-12-11');
  assert.equal(c.received, 150000);
  assert.equal(c.spent, 40050); // spending before the cycle is not counted
  assert.equal(c.left, 109950);
  assert.equal(c.daysLeft, 4); // Dec 7, 8, 9, 10
  assert.equal(c.safeDaily, 27487); // floor(109950 / 4)
  // the day before the next allowance: 1 day left
  const c2 = S.allowanceCycle(src, inc, exp, '2026-12-10');
  assert.equal(c2.daysLeft, 1);
  assert.equal(c2.safeDaily, 109950);
});

test('allowance cycle: monthly at month end, overspent, early arrival', () => {
  const src = { frequency: 'monthly', start_date: '2026-01-31', expected_amount: 600000 };
  const inc = [{ date: '2026-01-31', amount: 600000 }];
  const c = S.allowanceCycle(src, inc, [{ date: '2026-02-10', amount: 700000 }], '2026-02-14');
  assert.equal(c.nextDate, '2026-02-28');
  assert.equal(c.daysLeft, 14);
  assert.equal(c.left, -100000);
  assert.equal(c.safeDaily, 0);
  // allowance arrives a day early (Feb 27): counted as received, new cycle money
  const c2 = S.allowanceCycle(src, [...inc, { date: '2026-02-27', amount: 600000 }], [], '2026-02-27');
  assert.equal(c2.received, 1200000);
  assert.equal(c2.daysLeft, 1);
  // leap year February
  const c3 = S.allowanceCycle({ ...src, start_date: '2028-01-31' }, [{ date: '2028-01-31', amount: 600000 }], [], '2028-02-01');
  assert.equal(c3.nextDate, '2028-02-29');
  assert.equal(c3.daysLeft, 28);
  assert.equal(c3.safeDaily, Math.floor(600000 / 28));
});
