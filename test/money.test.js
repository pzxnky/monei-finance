'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const M = require('../src/lib/money');

test('parseMoney: plain, symbols, separators, suffixes', () => {
  const cases = [
    ['250', 25000], ['250.5', 25050], ['250.05', 25005], ['₱1,234.50', 123450], ['PHP 1,000', 100000], ['php1000', 100000], ['P500', 50000],
    ['1.5k', 150000], ['2K', 200000], ['1.25m', 125000000], ['0.01', 1], ['-50', -5000], ['(1,200.00)', -120000], ['1,000.00 DR', -100000],
    ['1,000.00 CR', 100000], ['+75', 7500], ['1 234.56', 123456], ['  42 ', 4200], ['500-', -50000], ['₱-20', -2000], ['-₱20', -2000],
  ];
  for (const [inp, want] of cases) assert.equal(M.parseMoney(inp), want, inp);
});

test('parseMoney: rounding half away from zero at the cent', () => {
  assert.equal(M.parseMoney('0.005'), 1);
  assert.equal(M.parseMoney('0.004'), 0);
  assert.equal(M.parseMoney('1.235'), 124);
  assert.equal(M.parseMoney('-1.235'), -124);
  assert.equal(M.parseMoney('19.999'), 2000);
  assert.equal(M.parseMoney('1.2345k'), 123450);
});

test('parseMoney: decimal comma and invalid input', () => {
  assert.equal(M.parseMoney('1.234,56', { decimalComma: true }), 123456);
  for (const bad of ['', 'abc', '1,23,4', '12.3.4', null, undefined, '--5', 'k']) assert.equal(M.parseMoney(bad), null, String(bad));
});

test('no float drift: 0.1 + 0.2 style sums are exact in cents', () => {
  const a = M.parseMoney('0.10'), b = M.parseMoney('0.20');
  assert.equal(a + b, 30);
  let t = 0; for (let i = 0; i < 1000; i++) t += M.parseMoney('0.01');
  assert.equal(t, 1000);
  assert.equal(M.sumCents([1999, 1, 100000]), 102000);
  assert.throws(() => M.sumCents([1.5]));
});

test('roundCents and percentOf', () => {
  assert.equal(M.roundCents(2.5), 3);
  assert.equal(M.roundCents(-2.5), -3);
  assert.equal(M.roundCents(2.4999), 2);
  assert.equal(Object.is(M.roundCents(-0.4), -0), false);
  assert.equal(M.percentOf(100000, 12), 12000);
  assert.equal(M.percentOf(33333, 1.5), 500); // 499.995 -> 500
});

test('formatCents', () => {
  assert.equal(M.formatCents(123450), '₱1,234.50');
  assert.equal(M.formatCents(-5), '-₱0.05');
  assert.equal(M.formatCents(-123450, { negative: 'parens' }), '(₱1,234.50)');
  assert.equal(M.formatCents(100000000, { symbol: '' }), '1,000,000.00');
  assert.equal(M.formatCents(123450, { symbol: '', thousands: false }), '1234.50');
  assert.equal(M.formatCents(123450, { decimals: 0 }), '₱1,235');
  assert.equal(M.formatCents(0), '₱0.00');
  assert.equal(M.centsToDecimal(-1), '-0.01');
  assert.equal(M.centsToNumber(123456), 1234.56);
});

test('allocate splits exactly', () => {
  assert.deepEqual(M.allocate(1000, 3), [334, 333, 333]);
  assert.equal(M.allocate(10000000, 7).reduce((s, x) => s + x, 0), 10000000);
  assert.deepEqual(M.allocate(-10, 3), [-4, -3, -3]);
});
