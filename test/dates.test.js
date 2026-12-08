'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const D = require('../src/lib/dates');

test('addMonths clamps to month end and keeps the anchor day', () => {
  assert.equal(D.addMonths('2026-01-31', 1), '2026-02-28');
  assert.equal(D.addMonths('2028-01-31', 1), '2028-02-29');
  assert.equal(D.addMonths('2026-02-28', 1, 31), '2026-03-31');
  assert.equal(D.addMonths('2026-12-15', 1), '2027-01-15');
  assert.equal(D.addMonths('2026-01-15', -1), '2025-12-15');
});

test('parseDate handles statement and receipt formats', () => {
  const t = '2026-03-20';
  assert.equal(D.parseDate('2026-03-15'), '2026-03-15');
  assert.equal(D.parseDate('03/15/2026'), '2026-03-15');
  assert.equal(D.parseDate('15/03/2026'), '2026-03-15'); // day > 12 disambiguates
  assert.equal(D.parseDate('04/03/2026', { order: 'DMY' }), '2026-03-04');
  assert.equal(D.parseDate('04/03/2026', { order: 'MDY' }), '2026-04-03');
  assert.equal(D.parseDate('15-Mar-2026'), '2026-03-15');
  assert.equal(D.parseDate('Mar 15, 2026'), '2026-03-15');
  assert.equal(D.parseDate('March 15 2026 3:45 PM'), '2026-03-15');
  assert.equal(D.parseDate('15 March 2026'), '2026-03-15');
  assert.equal(D.parseDate('3/15/26'), '2026-03-15');
  assert.equal(D.parseDate('Mar 15', { today: t }), '2026-03-15');
  assert.equal(D.parseDate('Dec 25', { today: t }), '2025-12-25'); // past bias
  assert.equal(D.parseDate('2026-02-30'), null);
  assert.equal(D.parseDate('hello'), null);
  assert.equal(D.parseDate(46096), '2026-03-15'); // Excel serial
});

test('ranges and labels', () => {
  assert.deepEqual(D.monthRange('2026-02'), { from: '2026-02-01', to: '2026-02-28' });
  assert.deepEqual(D.namedRange('this_week', '2026-12-09'), { from: '2026-12-07', to: '2026-12-13', label: 'this week' });
  assert.equal(D.namedRange('last_month', '2026-01-10').from, '2025-12-01');
  assert.deepEqual(D.monthsBetween('2025-11', '2026-02'), ['2025-11', '2025-12', '2026-01', '2026-02']);
  assert.equal(D.formatDate('2026-03-05', 'MMM D, YYYY'), 'Mar 5, 2026');
  assert.equal(D.formatDate('2026-03-05', 'DD/MM/YYYY'), '05/03/2026');
  assert.equal(D.diffDays('2026-02-27', '2026-03-01'), 2);
  assert.equal(D.wholeMonthsBetween('2026-01-31', '2026-02-28'), 1);
});
