'use strict';
// Calendar dates are ISO strings "YYYY-MM-DD" in the owner's local time zone.
// Arithmetic is done on UTC midnight Date objects so DST never shifts a day.

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const MONTH_ABBR = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

function pad(n, w = 2) { return String(n).padStart(w, '0'); }

function todayISO(now = new Date()) {
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

function isValidYMD(y, m, d) {
  if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(d)) return false;
  if (y < 1900 || y > 2200 || m < 1 || m > 12 || d < 1) return false;
  return d <= daysInMonth(y, m);
}

function isISODate(s) {
  if (typeof s !== 'string') return false;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  return !!m && isValidYMD(+m[1], +m[2], +m[3]);
}

function daysInMonth(y, m) { return new Date(Date.UTC(y, m, 0)).getUTCDate(); }

function parts(iso) { const [y, m, d] = iso.split('-').map(Number); return { y, m, d }; }
function toUTC(iso) { const { y, m, d } = parts(iso); return Date.UTC(y, m - 1, d); }
function fromUTC(ms) { const dt = new Date(ms); return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`; }
function ymd(y, m, d) { return `${y}-${pad(m)}-${pad(d)}`; }

function addDays(iso, n) { return fromUTC(toUTC(iso) + n * 86400000); }
function diffDays(a, b) { return Math.round((toUTC(b) - toUTC(a)) / 86400000); } // b - a
function weekday(iso) { return new Date(toUTC(iso)).getUTCDay(); }

/** Add months keeping the day, clamped to month end. anchorDay overrides the day (e.g. 31). */
function addMonths(iso, n, anchorDay) {
  const { y, m, d } = parts(iso);
  const idx = (y * 12 + (m - 1)) + n;
  const ny = Math.floor(idx / 12), nm = idx % 12 + 1;
  const day = Math.min(anchorDay || d, daysInMonth(ny, nm));
  return ymd(ny, nm, day);
}
function addYears(iso, n, anchorDay) { return addMonths(iso, 12 * n, anchorDay); }

function monthKey(iso) { return iso.slice(0, 7); }
function monthStart(iso) { return iso.slice(0, 7) + '-01'; }
function monthEnd(iso) { const { y, m } = parts(iso); return ymd(y, m, daysInMonth(y, m)); }
function monthRange(key) { // "YYYY-MM"
  const [y, m] = key.split('-').map(Number);
  return { from: ymd(y, m, 1), to: ymd(y, m, daysInMonth(y, m)) };
}
function prevMonthKey(key) { return monthKey(addMonths(key + '-01', -1)); }
function monthsBetween(fromKey, toKey) { // inclusive list of YYYY-MM
  const out = []; let k = fromKey;
  while (k <= toKey && out.length < 1200) { out.push(k); k = monthKey(addMonths(k + '-01', 1)); }
  return out;
}
function monthLabel(key, short = false) {
  const [y, m] = key.split('-').map(Number);
  const name = MONTHS[m - 1];
  return (short ? name.slice(0, 3) : name).replace(/^./, c => c.toUpperCase()) + ' ' + y;
}

/** Whole months between two dates (b - a), counting partial as not complete. */
function wholeMonthsBetween(a, b) {
  const A = parts(a), B = parts(b);
  let n = (B.y - A.y) * 12 + (B.m - A.m);
  if (B.d < A.d && B.d !== daysInMonth(B.y, B.m)) n--;
  return n;
}

function monthIndexFromName(s) {
  s = s.toLowerCase().replace(/\.$/, '');
  let i = MONTHS.indexOf(s); if (i >= 0) return i + 1;
  i = MONTH_ABBR.indexOf(s.slice(0, 3)); if (i >= 0 && (s.length === 3 || MONTHS[i].startsWith(s) || s === 'sept')) return i + 1;
  return 0;
}

function fullYear(y) { if (y < 100) return y + 2000; return y; }

/**
 * Parse a date string from imports / OCR.
 * format: 'auto' | 'YYYY-MM-DD' | 'MM/DD/YYYY' | 'DD/MM/YYYY' | 'YYYY/MM/DD' | 'DD-MMM-YYYY' | 'MMM DD, YYYY'
 * order: 'MDY' | 'DMY' preference for ambiguous numeric dates (auto).
 * Returns ISO string or null.
 */
function parseDate(input, { format = 'auto', order = 'MDY', today } = {}) {
  if (input == null) return null;
  if (input instanceof Date) {
    if (isNaN(input)) return null;
    // Excel dates come as UTC midnight
    return ymd(input.getUTCFullYear(), input.getUTCMonth() + 1, input.getUTCDate());
  }
  if (typeof input === 'number') { // Excel serial date
    if (input > 20000 && input < 80000) return fromUTC(Date.UTC(1899, 11, 30) + Math.round(input) * 86400000);
    return null;
  }
  let s = String(input).trim().replace(/\s+/g, ' ');
  if (!s) return null;
  if (format === 'MM/DD/YYYY') order = 'MDY';
  if (format === 'DD/MM/YYYY') order = 'DMY';
  let m;
  // ISO (with optional time)
  if ((m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[T ].*)?$/.exec(s))) {
    const y = +m[1], mo = +m[2], d = +m[3];
    return isValidYMD(y, mo, d) ? ymd(y, mo, d) : null;
  }
  // numeric d/m/y or m/d/y
  if ((m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|\d{4})(?:,?\s.*)?$/.exec(s))) {
    const a = +m[1], b = +m[2], y = fullYear(+m[3]);
    let mo, d;
    if (order === 'DMY') { d = a; mo = b; } else { mo = a; d = b; }
    if (format === 'auto') {
      if (a > 12 && b <= 12) { d = a; mo = b; } else if (b > 12 && a <= 12) { mo = a; d = b; }
    }
    return isValidYMD(y, mo, d) ? ymd(y, mo, d) : null;
  }
  // numeric m/d without year
  if ((m = /^(\d{1,2})\/(\d{1,2})$/.exec(s)) && today) {
    const a = +m[1], b = +m[2];
    let mo = order === 'DMY' ? b : a, d = order === 'DMY' ? a : b;
    if (a > 12 && b <= 12) { d = a; mo = b; }
    return withInferredYear(mo, d, today);
  }
  // "15 Mar 2026", "15-Mar-2026", "15 March, 2026"
  if ((m = /^(\d{1,2})[\s-]([a-z]{3,9})\.?[\s,-]+(\d{2}|\d{4})\b/i.exec(s))) {
    const mo = monthIndexFromName(m[2]); const y = fullYear(+m[3]); const d = +m[1];
    return mo && isValidYMD(y, mo, d) ? ymd(y, mo, d) : null;
  }
  // "Mar 15, 2026", "March 15 2026", "Mar-15-2026"
  if ((m = /^([a-z]{3,9})\.?[\s-](\d{1,2})(?:st|nd|rd|th)?,?[\s-](\d{4}|\d{2})\b/i.exec(s))) {
    const mo = monthIndexFromName(m[1]); const y = fullYear(+m[3]); const d = +m[2];
    return mo && isValidYMD(y, mo, d) ? ymd(y, mo, d) : null;
  }
  // no year: "Mar 15", "15 Mar"
  if (today && ((m = /^([a-z]{3,9})\.?\s(\d{1,2})(?:st|nd|rd|th)?$/i.exec(s)) || (m = /^(\d{1,2})(?:st|nd|rd|th)?\s([a-z]{3,9})\.?$/i.exec(s)))) {
    let mo, d;
    if (/^\d/.test(m[1])) { d = +m[1]; mo = monthIndexFromName(m[2]); } else { mo = monthIndexFromName(m[1]); d = +m[2]; }
    if (!mo) return null;
    return withInferredYear(mo, d, today);
  }
  return null;
}

/** For dates without a year, pick the most recent such date not after today (past bias). */
function withInferredYear(mo, d, today) {
  const ty = +today.slice(0, 4);
  for (const y of [ty, ty - 1]) {
    if (isValidYMD(y, mo, d) && ymd(y, mo, d) <= today) return ymd(y, mo, d);
  }
  return isValidYMD(ty, mo, d) ? ymd(ty, mo, d) : null;
}

/** Format an ISO date with tokens: YYYY YY MMMM MMM MM M DD D ddd */
function formatDate(iso, fmt = 'YYYY-MM-DD') {
  if (!iso) return '';
  const { y, m, d } = parts(iso);
  const wd = WEEKDAYS[weekday(iso)];
  const map = {
    YYYY: String(y), YY: String(y).slice(2), MMMM: cap(MONTHS[m - 1]), MMM: cap(MONTH_ABBR[m - 1]),
    MM: pad(m), M: String(m), DD: pad(d), D: String(d), dddd: cap(wd), ddd: cap(wd.slice(0, 3)),
  };
  return fmt.replace(/YYYY|YY|MMMM|MMM|MM|M|DD|D|dddd|ddd/g, t => map[t]);
}
function cap(s) { return s.charAt(0).toUpperCase() + s.slice(1); }

/** Named ranges used by filters, chat and reports. */
function namedRange(name, today) {
  const t = today;
  switch (name) {
    case 'today': return { from: t, to: t, label: 'today' };
    case 'yesterday': { const y = addDays(t, -1); return { from: y, to: y, label: 'yesterday' }; }
    case 'this_week': { const wd = (weekday(t) + 6) % 7; const from = addDays(t, -wd); return { from, to: addDays(from, 6), label: 'this week' }; }
    case 'last_week': { const wd = (weekday(t) + 6) % 7; const from = addDays(t, -wd - 7); return { from, to: addDays(from, 6), label: 'last week' }; }
    case 'this_month': return { from: monthStart(t), to: monthEnd(t), label: 'this month' };
    case 'last_month': { const k = prevMonthKey(monthKey(t)); return { ...monthRange(k), label: 'last month' }; }
    case 'this_year': return { from: t.slice(0, 4) + '-01-01', to: t.slice(0, 4) + '-12-31', label: 'this year' };
    case 'last_year': { const y = +t.slice(0, 4) - 1; return { from: y + '-01-01', to: y + '-12-31', label: 'last year' }; }
    case 'last_7_days': return { from: addDays(t, -6), to: t, label: 'the last 7 days' };
    case 'last_30_days': return { from: addDays(t, -29), to: t, label: 'the last 30 days' };
    case 'last_90_days': return { from: addDays(t, -89), to: t, label: 'the last 90 days' };
    case 'all': return { from: '1900-01-01', to: '2200-12-31', label: 'all time' };
    default: return null;
  }
}

module.exports = {
  MONTHS, MONTH_ABBR, WEEKDAYS, pad, todayISO, isISODate, isValidYMD, daysInMonth, addDays, diffDays, weekday,
  addMonths, addYears, monthKey, monthStart, monthEnd, monthRange, prevMonthKey, monthsBetween, monthLabel,
  wholeMonthsBetween, monthIndexFromName, parseDate, formatDate, namedRange, ymd, withInferredYear,
};
