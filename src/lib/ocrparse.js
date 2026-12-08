'use strict';
// Extract amount / date / merchant candidates from OCR text of receipts and
// e-wallet / bank app screenshots. Results are suggestions for a review screen.

const { parseMoney } = require('./money');
const { parseDate, addDays } = require('./dates');

const LABELS = [
  [/\bgrand\s*total\b/, 130], [/\btotal\s*amount(\s*(sent|paid|due))?\b/, 125], [/\bamount\s*(due|paid|sent|received)\b/, 120],
  [/\btotal\s*(due|paid|payment|sales?)\b/, 120], [/\byou\s*(sent|paid|received)\b/, 115], [/\btransfer\s*amount\b/, 115],
  [/\bsub\s*-?\s*total\b/, 40], [/\btotal\b/, 100], [/\bamount\b/, 85], [/\bnet\s*amount\b/, 110],
  [/\b(sent|paid|payment|debit(ed)?|credit(ed)?|received)\b/, 55],
  [/\b(change|cash\s*tendered|tendered|cash|vat(able)?|vat\s*exempt|discount|tax|balance|available|points|qty|quantity|zero\s*rated|service\s*charge|fee)\b/, -60],
];

/** Fix common OCR confusions inside numeric-looking tokens. */
function fixDigits(s) {
  let prev;
  do {
    prev = s;
    s = s.replace(/(\d[.,]?)[oO]/g, '$10')        // 1O8 -> 108, 289.OO -> 289.00
      .replace(/[oO](?=[.,]?\d)(?<=[\s₱P]|^)/g, '0')
      .replace(/(\d)[lI|](?=\d)/g, '$11')
      .replace(/(\d[,.]?)[sS](?=\d)/g, '$15');
  } while (s !== prev);
  return s.replace(/(\d)\s*,\s+(\d{3})/g, '$1,$2').replace(/(\d)\s+\.\s*(\d{2})\b/g, '$1.$2');
}

const MONEY_RE = /(?:(₱|php|p(?=\s?\d))\s*)?(-?\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?|-?\d+\.\d{2}|-?\d+)(?![\d/:-])/gi;

function moneyTokens(line) {
  const out = [];
  const s = fixDigits(line);
  let m; MONEY_RE.lastIndex = 0;
  while ((m = MONEY_RE.exec(s))) {
    const raw = m[2];
    const hasSym = !!m[1];
    const hasDec = /\.\d{2}$/.test(raw);
    const digits = raw.replace(/[^\d]/g, '');
    // skip things that are probably ids, phone numbers, years, times, quantities
    if (!hasDec && !hasSym) continue;
    if (digits.length > 12) continue;
    const before = s.slice(Math.max(0, m.index - 1), m.index);
    if (/[\d/:]/.test(before)) continue;
    const cents = parseMoney(raw);
    if (cents == null || cents <= 0) continue;
    out.push({ cents, hasSym, hasDec });
  }
  return out;
}

function labelScore(line) {
  const l = line.toLowerCase();
  let pos = null, neg = null;
  for (const [re, sc] of LABELS) {
    if (!re.test(l)) continue;
    if (sc < 0) neg = Math.min(neg ?? 0, sc); else pos = Math.max(pos ?? 0, sc);
  }
  if (/\bsub\s*-?\s*total\b/.test(l)) return 40;
  if (neg != null && (pos == null || !/\b(total|amount)\b/.test(l))) return neg;
  return pos;
}

const DATE_PATTERNS = [
  /\b\d{4}-\d{1,2}-\d{1,2}\b/g,
  /\b\d{1,2}[/.-]\d{1,2}[/.-](?:\d{4}|\d{2})\b/g,
  /\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+\d{1,2}(?:st|nd|rd|th)?,?\s+\d{4}\b/gi,
  /\b\d{1,2}[\s-](?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?[\s,-]+\d{2,4}\b/gi,
];

function findDates(text, { today, order = 'MDY' } = {}) {
  const found = [];
  const lines = text.split(/\r?\n/);
  lines.forEach((line, idx) => {
    for (const re of DATE_PATTERNS) {
      re.lastIndex = 0; let m;
      while ((m = re.exec(line))) {
        const iso = parseDate(m[0], { order, today });
        if (!iso) continue;
        if (today && iso > addDays(today, 1)) continue; // ignore future dates (expiry etc.)
        const score = (/\b(date|time|transaction|txn|posted|on)\b/i.test(line) ? 10 : 0) - idx * 0.1;
        found.push({ date: iso, text: m[0], score });
      }
    }
  });
  found.sort((a, b) => b.score - a.score);
  const uniq = []; const seen = new Set();
  for (const f of found) if (!seen.has(f.date)) { seen.add(f.date); uniq.push(f); }
  return uniq;
}

const NOT_MERCHANT = /\b(official\s*receipt|receipt|invoice|sales\s*invoice|date|time|cashier|tin\b|vat\s*reg|min\b|sn\b|serial|permit|ptu|accreditation|thank|transaction|ref(erence)?|amount|total|successful|success|completed|details|qty|item|pos\b|terminal|order|table|guest|customer|address|tel|phone|www\.|http|@)/i;

function findMerchant(lines) {
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i].trim();
    const m = /^(?:sent\s*to|paid\s*to|send\s*to|pay\s*to|to|merchant|store|biller|recipient|received\s*from|from)\s*[:\-]?\s+(.{3,60})$/i.exec(l);
    if (m && /[a-z]{2}/i.test(m[1]) && !/^\+?\d[\d\s*]+$/.test(m[1])) return clean(m[1]);
    if (/^(sent\s*to|paid\s*to|to|recipient|received\s*from|from|merchant|biller)\s*:?$/i.test(l) && lines[i + 1] && /[a-z]{2}/i.test(lines[i + 1])) return clean(lines[i + 1]);
  }
  // e-wallet receipts: masked recipient name right above a phone number
  for (let i = 1; i < lines.length; i++) {
    if (/^\+?63[\d\s*]{6,}$|^09[\d\s*]{6,}$/.test(lines[i].trim()) && /[a-z]{2}/i.test(lines[i - 1])) return clean(lines[i - 1]);
  }
  for (const raw of lines.slice(0, 8)) {
    const l = raw.trim();
    if (l.length < 3 || l.length > 48) continue;
    const letters = (l.match(/[a-z]/gi) || []).length;
    if (letters < 3 || letters / l.length < 0.55) continue;
    if (NOT_MERCHANT.test(l)) continue;
    if (/^(gcash|maya|paymaya|sent via|express send|bdo|bpi|metrobank|unionbank|landbank|security bank|rcbc|pnb|chinabank|eastwest)\b/i.test(l) && lines.length > 3) {
      // app chrome; keep looking but remember as fallback
      continue;
    }
    return clean(l);
  }
  return '';
}
function clean(s) { return s.replace(/[|_~•·]+/g, ' ').replace(/\s+/g, ' ').replace(/[\s:.,-]+$/, '').trim(); }

function guessType(text) {
  const t = text.toLowerCase();
  if (/\b(you\s*received|received\s*from|cash\s*in|incoming|credited|deposit(ed)?|money\s*in|refund)\b/.test(t)) return 'income';
  return 'expense';
}

function findReference(text) {
  const m = /\bref(?:erence)?\.?\s*(?:no\.?|number|id|#)?\s*[:.]?\s*([A-Z0-9][A-Z0-9 -]{5,30}[A-Z0-9])/i.exec(text);
  return m ? m[1].replace(/\s+/g, ' ').trim() : '';
}

/** Main entry: returns suggestions for the review screen. */
function parseReceipt(text, opts = {}) {
  const lines = String(text || '').split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  const cands = new Map(); // cents -> best candidate
  let pendingLabel = null;
  lines.forEach((line, idx) => {
    const toks = moneyTokens(line);
    const ls = labelScore(line);
    if (!toks.length) { pendingLabel = ls != null && ls > 0 ? { score: ls, label: line } : null; return; }
    const score0 = ls != null ? ls : pendingLabel ? pendingLabel.score - 5 : 10;
    const label = ls != null ? line : pendingLabel ? pendingLabel.label + ' ' + line : line;
    pendingLabel = null;
    toks.forEach((t, j) => {
      // on a labelled line the right-most number is usually the value
      let s = score0 + (t.hasSym ? 15 : 0) + (t.hasDec ? 5 : 0) + (j === toks.length - 1 ? 3 : 0) + idx * 0.01;
      const prev = cands.get(t.cents);
      if (!prev || s > prev.score) cands.set(t.cents, { cents: t.cents, score: s, label: label.slice(0, 80) });
    });
  });
  let amounts = [...cands.values()].sort((a, b) => b.score - a.score || b.cents - a.cents);
  // when nothing is labelled, the largest positive amount is the best guess
  if (amounts.length && amounts[0].score < 50) amounts = amounts.sort((a, b) => (b.score >= 0) - (a.score >= 0) || b.cents - a.cents);
  const dates = findDates(lines.join('\n'), opts);
  return {
    amount: amounts.length ? amounts[0].cents : null,
    amounts: amounts.slice(0, 8),
    date: dates.length ? dates[0].date : null,
    dates: dates.slice(0, 5).map(d => d.date),
    merchant: findMerchant(lines),
    type: guessType(lines.join('\n')),
    reference: findReference(lines.join('\n')),
  };
}

module.exports = { parseReceipt, moneyTokens, findDates, findMerchant, fixDigits };
