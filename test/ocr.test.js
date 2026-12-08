'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { parseReceipt, fixDigits } = require('../src/lib/ocrparse');
const today = '2026-03-20';

test('store receipt: total beats cash/change/VAT, OCR letter-for-digit fixes', () => {
  const r = parseReceipt('PUREGOLD PRICE CLUB\nOFFICIAL RECEIPT\n15-Mar-2026 10:22\nRICE 5KG 289.OO\nEGGS 12PCS 1O8.50\nSUBTOTAL 397.50\nVATable Sales 354.91\nVAT 42.59\nTOTAL DUE 397.50\nCASH 500.00\nCHANGE 102.50', { today });
  assert.equal(r.amount, 39750);
  assert.equal(r.date, '2026-03-15');
  assert.equal(r.merchant, 'PUREGOLD PRICE CLUB');
  assert.equal(r.type, 'expense');
  assert.ok(r.amounts.some(a => a.cents === 28900));
});

test('restaurant receipt with peso prefix and thousands separator', () => {
  const r = parseReceipt('JOLLIBEE QC BRANCH\nDate: 03/15/2026\nChickenjoy 1pc 99.00\nTOTAL P 1,234.50\nCASH 1,500.00\nCHANGE 265.50', { today });
  assert.equal(r.amount, 123450);
  assert.equal(r.date, '2026-03-15');
  assert.equal(r.merchant, 'JOLLIBEE QC BRANCH');
});

test('GCash send screenshot: label on its own line, masked recipient, reference', () => {
  const r = parseReceipt('Sent via GCash\nExpress Send\nJU**N D.\n+63 917 *** 4567\nAmount\n500.00\nTotal Amount Sent\n₱500.00\nRef No. 1012 345 678901\nMar 15, 2026 3:45 PM', { today });
  assert.equal(r.amount, 50000);
  assert.equal(r.date, '2026-03-15');
  assert.equal(r.merchant, 'JU**N D');
  assert.equal(r.reference, '1012 345 678901');
  assert.equal(r.type, 'expense');
});

test('Maya received screenshot is income', () => {
  const r = parseReceipt('Maya\nYou received\n₱1,000.00\nfrom Juan Dela Cruz\nDate and time\nMar 18, 2026, 03:45 PM\nReference ID 5D3F 2A1B 9C8E', { today });
  assert.equal(r.amount, 100000);
  assert.equal(r.type, 'income');
  assert.equal(r.date, '2026-03-18');
  assert.equal(r.merchant, 'Juan Dela Cruz');
});

test('bank transfer, future dates ignored, unlabeled amounts pick the largest', () => {
  const r = parseReceipt('BPI\nTransfer successful\nTransfer Amount PHP 2,500.00\nService fee PHP 15.00\nPosted on 2026-03-19\nCard expiry 2029-01-01', { today });
  assert.equal(r.amount, 250000);
  assert.equal(r.date, '2026-03-19');
  const r2 = parseReceipt('Sari-sari\nItem 45.00\nItem 120.00', { today });
  assert.equal(r2.amount, 12000);
  const r3 = parseReceipt('nothing useful here', { today });
  assert.equal(r3.amount, null);
  assert.equal(r3.date, null);
});

test('fixDigits', () => {
  assert.equal(fixDigits('1O8.5O'), '108.50');
  assert.equal(fixDigits('1,2S4.50'), '1,254.50');
  assert.equal(fixDigits('TOTAL 1, 234.50'), 'TOTAL 1,234.50');
});
