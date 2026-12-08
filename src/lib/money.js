'use strict';
// All money is handled as integer cents. Never store or sum floats.

const MAX_CENTS = 9_000_000_000_000_00; // well inside Number.MAX_SAFE_INTEGER

/** Round a (possibly fractional) cent value half away from zero. */
function roundCents(x) {
  if (!Number.isFinite(x)) throw new Error('Not a finite number');
  const r = Math.sign(x) * Math.round(Math.abs(x) + 1e-9);
  return r === 0 ? 0 : r; // avoid -0
}

/**
 * Parse a decimal string exactly into cents, optionally scaled by 10^scale
 * (scale 3 for "k", 6 for "m"). Rounds half away from zero at the cent.
 * Returns null when the string is not a plain decimal number.
 */
function decimalStringToCents(str, scale = 0) {
  const m = /^(-)?(\d*)(?:\.(\d*))?$/.exec(str);
  if (!m || (m[2] === '' && (m[3] === undefined || m[3] === ''))) return null;
  const neg = !!m[1];
  let intPart = m[2] || '0';
  let frac = m[3] || '';
  // apply the power-of-ten scale by shifting digits
  if (scale > 0) {
    const take = frac.slice(0, scale).padEnd(scale, '0');
    intPart = intPart + take;
    frac = frac.slice(scale);
  }
  const centsDigits = frac.slice(0, 2).padEnd(2, '0');
  const rest = frac.slice(2);
  let cents = BigInt(intPart) * 100n + BigInt(centsDigits);
  if (rest.length && rest[0] >= '5') cents += 1n; // half away from zero (sign applied after)
  if (cents > BigInt(MAX_CENTS)) return null;
  const n = Number(cents);
  return neg ? (n === 0 ? 0 : -n) : n;
}

/**
 * Parse human money input into cents.
 * Accepts: "250", "₱1,234.50", "PHP 1,000", "1.5k", "2M", "-50", "(1,200.00)",
 * "1 234,56" (with decimalComma), "1,000.00 DR" / "CR".
 * Returns null if not parseable.
 */
function parseMoney(input, opts = {}) {
  if (typeof input === 'number') {
    if (!Number.isFinite(input)) return null;
    return roundCents(input * 100);
  }
  if (input == null) return null;
  let s = String(input).trim();
  if (!s) return null;
  let neg = false;
  if (/^\(.*\)$/.test(s)) { neg = true; s = s.slice(1, -1).trim(); }
  const drcr = /\s*\b(dr|cr)\.?$/i.exec(s);
  let crdr = null;
  if (drcr) { crdr = drcr[1].toLowerCase(); s = s.slice(0, drcr.index).trim(); }
  s = s.replace(/^(php|₱|p|\$|usd|eur|€|£|¥)\s*/i, '');
  if (s.startsWith('-')) { neg = !neg; s = s.slice(1).trim(); }
  else if (s.startsWith('+')) s = s.slice(1).trim();
  s = s.replace(/^(php|₱|\$|€|£|¥)\s*/i, '');
  if (s.endsWith('-')) { neg = !neg; s = s.slice(0, -1).trim(); }
  s = s.replace(/\s*(php|₱)$/i, '');
  let scale = 0;
  const suf = /^(.*?)\s*([km])$/i.exec(s);
  if (suf) { s = suf[1]; scale = suf[2].toLowerCase() === 'k' ? 3 : 6; }
  if (opts.decimalComma) {
    s = s.replace(/[\s.'’]/g, '').replace(',', '.');
  } else {
    // thousands separators: commas, spaces, apostrophes (only between digit groups)
    if (!/^\d{1,3}([,\s'’]\d{3})*(\.\d*)?$/.test(s) && !/^\d*(\.\d*)?$/.test(s)) return null;
    s = s.replace(/[,\s'’]/g, '');
  }
  const cents = decimalStringToCents(s, scale);
  if (cents == null) return null;
  let v = neg ? -cents : cents;
  if (crdr === 'dr') v = -Math.abs(v);
  if (v === 0) v = 0;
  return v;
}

/** Format cents as a plain decimal string, e.g. 123450 -> "1234.50". */
function centsToDecimal(cents) {
  const neg = cents < 0;
  const a = Math.abs(cents);
  const s = Math.floor(a / 100) + '.' + String(a % 100).padStart(2, '0');
  return neg ? '-' + s : s;
}

/** Cents -> JS number of currency units (only for display / spreadsheet cells). */
function centsToNumber(cents) { return Number(centsToDecimal(cents)); }

function groupThousands(intStr, sep = ',') {
  return intStr.replace(/\B(?=(\d{3})+(?!\d))/g, sep);
}

/**
 * Format cents for display.
 * opts: symbol ('₱'), thousands (true), decimals (2|0), negative ('minus'|'parens'), plusSign
 */
function formatCents(cents, opts = {}) {
  const { symbol = '₱', thousands = true, decimals = 2, negative = 'minus', plusSign = false, sep = ',' } = opts;
  if (cents == null || !Number.isFinite(cents)) return '';
  const neg = cents < 0;
  let a = Math.abs(cents);
  let body;
  if (decimals === 0) {
    const units = Math.floor((a + 50) / 100);
    body = thousands ? groupThousands(String(units), sep) : String(units);
  } else {
    const units = Math.floor(a / 100);
    body = (thousands ? groupThousands(String(units), sep) : String(units)) + '.' + String(a % 100).padStart(2, '0');
  }
  const withSym = symbol ? symbol + body : body;
  if (neg) return negative === 'parens' ? '(' + withSym + ')' : '-' + withSym;
  return plusSign && cents > 0 ? '+' + withSym : withSym;
}

/** Sum an array of cents (or objects via key) with integer safety checks. */
function sumCents(arr, key) {
  let t = 0;
  for (const x of arr) {
    const v = key ? x[key] : x;
    if (!Number.isInteger(v)) throw new Error('Non-integer cents in sum: ' + v);
    t += v;
  }
  if (!Number.isSafeInteger(t)) throw new Error('Sum overflow');
  return t;
}

/** Split cents into n parts that sum exactly to the total (first parts get the extra cent). */
function allocate(cents, n) {
  if (n <= 0) return [];
  const base = Math.trunc(cents / n);
  let rem = cents - base * n;
  const out = [];
  for (let i = 0; i < n; i++) {
    let v = base;
    if (rem > 0) { v++; rem--; } else if (rem < 0) { v--; rem++; }
    out.push(v);
  }
  return out;
}

/** cents * percent / 100, rounded to the cent. percent may be fractional (e.g. 12.5). */
function percentOf(cents, percent) { return roundCents(cents * percent / 100); }

function isValidCents(v) { return Number.isSafeInteger(v) && Math.abs(v) <= MAX_CENTS; }

module.exports = { roundCents, parseMoney, decimalStringToCents, centsToDecimal, centsToNumber, formatCents, sumCents, allocate, percentOf, isValidCents, MAX_CENTS };
