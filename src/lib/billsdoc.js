'use strict';
// Parser for "bills plan" documents written as plain paragraphs:
//   MONTH heading ("JANUARY", "November Bill", "une Bill") -> "WEEK n" -> "Month D" date lines
//   -> "<amount>[/<amount>] <lender product> [(PAID)] [extra]" bill lines -> "Balance: X Short: Y" / "Change: Z" notes.
// A "PAID RECORDS" marker starts the history part. Everything unclear becomes a flag with the default used.
const D = require('./dates');

const LENDERS = [
  // [normalized key (letters only), display name, provider]
  ['atomeloan', 'Atome Loan', 'Atome'], ['atomecard', 'Atome Card', 'Atome'], ['atomecash', 'Atome Cash', 'Atome'],
  ['tiktokloan', 'Tiktok Loan', 'Tiktok'], ['tiktokpaylater', 'Tiktok PayLater', 'Tiktok'], ['tiktokpay', 'Tiktok PayLater', 'Tiktok'],
  ['shopeeloan', 'Shopee Loan', 'Shopee'], ['shopeepaylater', 'Shopee PayLater', 'Shopee'], ['spaylater', 'Shopee PayLater', 'Shopee'],
  ['gcashgloan', 'GCash GLoan', 'GCash'], ['gloan', 'GCash GLoan', 'GCash'], ['ggives', 'GCash GGives', 'GCash'], ['mayacredit', 'Maya Credit', 'Maya'],
  ['homecredit', 'Home Credit', 'Home Credit'], ['billease', 'BillEase', 'BillEase'], ['lazadapaylater', 'Lazada PayLater', 'Lazada'],
];
const PROVIDERS = [...new Set(LENDERS.map(l => l[2]))];

/** "TiktokLoan", "Tiktok Pay", "shopee paylater" -> {name, provider} or null */
function normalizeLender(text) {
  const key = String(text || '').toLowerCase().replace(/[^a-z]/g, '');
  for (const [k, name, provider] of LENDERS) if (key === k) return { name, provider };
  for (const [k, name, provider] of LENDERS) if (key.startsWith(k)) return { name, provider, rest: true };
  return null;
}

const MONTH_NAMES = D.MONTHS;
/** Month from a heading word, tolerating a lost first letter ("uly" -> July). */
function monthFromWord(w) {
  const s = String(w || '').toLowerCase().replace(/[^a-z]/g, '');
  if (!s) return 0;
  const exact = D.monthIndexFromName(s);
  if (exact && s.length >= 3) return exact;
  const cand = MONTH_NAMES.map((m, i) => [m, i + 1]).filter(([m]) => s.length >= 3 && (m.endsWith(s) || m.slice(1).startsWith(s)));
  return cand.length === 1 ? cand[0][1] : 0;
}

function money(s) {
  const t = String(s || '').trim().toLowerCase().replace(/₱|php|p(?=\d)/g, '').replace(/,/g, '');
  const m = /^(\d+(?:\.\d+)?)(k)?$/.exec(t);
  if (!m) return null;
  return Math.round(Number(m[1]) * (m[2] ? 1000 : 1) * 100);
}

const RE = {
  paidRecords: /^\s*paid\s+records?\b/i,
  week: /^\s*week\s*(\d)\b/i,
  date: /^\s*([a-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?\b(.*)$/i,
  bill: /^\s*(₱?\s*[\d,]+(?:\.\d+)?)(?:\s*\/\s*(₱?\s*[\d,]+(?:\.\d+)?))?\s+(.+?)\s*$/,
  paid: /\(\s*paid\s*\)/i,
  balance: /\bbalance(?:\s+in\s+cash)?\s*:?\s*(₱?\s*[\d,.]+k?)/i,
  short: /\bshort\s*:?\s*(₱?\s*[\d,.]+k?)/i,
  shortAfter: /(₱?\s*[\d,.]+k?)\s*short\b/i,
  change: /\bchange\s*:?\s*(₱?\s*[\d,.]+k?)/i,
  total: /^\s*total\s*:?\s*(₱?\s*[\d,.]+k?)\s*$/i,
  allowance: /^\s*allowance\s*:?\s*(₱?\s*[\d,.]+k?)\s*$/i,
  remain: /\b(\d[\d,]*(?:\.\d+)?)\s*(k)?\s*remain(?:ing|s)?\b/i,
  yearHeading: /^\s*([a-z]{3,9})\s+(\d{4})\s*$/i,
};

/** Calendar week of the month: days 1-7 = 1, 8-14 = 2, 15-21 = 3, 22-28 = 4, 29+ = 5 */
const weekOf = (iso) => Math.min(5, Math.ceil(Number(iso.slice(8, 10)) / 7));

/**
 * Parse. lines: array of paragraph texts. opts.today anchors the years (the first month heading is
 * placed within six months of today; later headings advance; history after "PAID RECORDS" is the past).
 * Returns { items, docWeeks, monthNotes, flags, months }.
 */
function parseBills(paragraphs, { today = D.todayISO() } = {}) {
  const lines = [];
  paragraphs.forEach((p, pi) => String(p ?? '').split('\n').forEach(l => lines.push({ text: l.replace(/[“”‘’"]/g, '').trim(), para: pi })));
  const flags = [];
  const flag = (kind, message, extra = {}) => flags.push({ kind, message, ...extra });
  const items = []; const docWeeks = []; const monthNotes = [];
  let anchor = null; // {y, m} of the first month heading
  let year = null, month = null, section = 'plan', copy = 0;
  let curWeek = null; let curDate = null; let dateFromLine = null;
  const occ = new Map();
  const yearFor = (m) => {
    if (!anchor) {
      const ty = Number(today.slice(0, 4)), tm = Number(today.slice(5, 7));
      let y = ty; if (m - tm > 6) y--; else if (tm - m > 6) y++;
      anchor = { y, m }; return y;
    }
    if (section === 'records') return m <= anchor.m ? anchor.y : anchor.y - 1;
    return year != null && month != null && m < month ? year + 1 : (year ?? anchor.y);
  };
  const startMonth = (m, label) => {
    const y = yearFor(m);
    if (!(year === y && month === m)) copy++;
    year = y; month = m; curWeek = null; curDate = null;
    monthNotes.push({ month: `${y}-${D.pad(m)}`, kind: 'heading', text: label, section });
  };
  const key = () => `${year}-${D.pad(month)}`;
  const openWeek = (label) => {
    curWeek = { month: key(), label, notes: [], balance: null, docShort: null, docChange: null, items: [], section, copy };
    docWeeks.push(curWeek);
  };
  const ensureWeek = () => { if (!curWeek || curWeek.month !== key()) openWeek(null); return curWeek; };

  for (let i = 0; i < lines.length; i++) {
    const { text, para } = lines[i];
    if (!text) continue;
    const at = { line: i + 1, para: para + 1, text };
    if (RE.paidRecords.test(text)) { section = 'records'; curWeek = null; curDate = null; continue; }
    // month heading: a month word on its own, or "<Month> Bill", "NOVEMBER TOTAL"
    const words = text.replace(/[^a-z\s]/gi, ' ').trim().split(/\s+/);
    const hm = !/\d/.test(text) && words.length <= 3 && monthFromWord(words[0]);
    if (hm && (words.length === 1 || /^(bill|bills|total|plan)$/i.test(words[1] || ''))) {
      if (/total/i.test(text)) { monthNotes.push({ month: key(), kind: 'note', text, section }); continue; }
      if (D.monthIndexFromName(words[0].toLowerCase()) !== hm) flag('heading', `"${text}" read as ${D.MONTHS[hm - 1].replace(/^./, c => c.toUpperCase())}`, { ...at, default: D.MONTHS[hm - 1] });
      startMonth(hm, text);
      continue;
    }
    // "DECEMBER 2026": a month heading with its year
    const yh = RE.yearHeading.exec(text);
    if (yh && D.monthIndexFromName(yh[1].toLowerCase())) {
      const mm = D.monthIndexFromName(yh[1].toLowerCase()), yy = Number(yh[2]);
      if (!anchor) anchor = { y: yy, m: mm };
      if (!(year === yy && month === mm)) copy++;
      year = yy; month = mm; curWeek = null; curDate = null;
      monthNotes.push({ month: key(), kind: 'heading', text, section });
      continue;
    }
    // "APRILWEEK 5"-style heading glued to a week
    const glued = /^([a-z]{3,9})\s*week\s*(\d)$/i.exec(text.replace(/\s+/g, ' '));
    if (glued && monthFromWord(glued[1])) {
      startMonth(monthFromWord(glued[1]), glued[1]);
      openWeek(`WEEK ${glued[2]}`);
      continue;
    }
    const wk = RE.week.exec(text);
    if (wk && text.replace(RE.week, '').trim() === '') { if (month == null) continue; openWeek(`WEEK ${wk[1]}`); continue; }
    // date line "November 17", "Dec 26", "December 1 in"
    const dm = RE.date.exec(text);
    const dmMonth = dm && monthFromWord(dm[1]) && D.monthIndexFromName(dm[1].toLowerCase());
    if (dm && dmMonth && !/\d/.test(dm[3] || '') ) {
      let mm = dmMonth; const day = Number(dm[2]);
      if (month == null) startMonth(mm, dm[1]);
      if (mm !== month) {
        const ahead = (mm - month + 12) % 12;
        if (ahead >= 1 && ahead <= 3) {
          // a later month without its own heading ("December 1" after November): start it, keeping an empty "WEEK n" opened just before
          const pending = curWeek && !curWeek.items.length && curWeek.balance == null && curWeek.label ? curWeek : null;
          if (pending) docWeeks.splice(docWeeks.indexOf(pending), 1);
          startMonth(mm, D.MONTHS[mm - 1]);
          if (pending) openWeek(pending.label);
        } else {
          // an earlier month inside this month's section is a typo ("October 20" under November)
          flag('date', `"${text}" is under ${D.monthLabel(key())}; used ${D.MONTHS[month - 1].replace(/^./, c => c.toUpperCase())} ${day}`, { ...at, default: `${key()}-${D.pad(day)}` });
          mm = month;
        }
      }
      if ((dm[3] || '').trim()) flag('date', `"${text}" has extra text "${dm[3].trim()}"; read as ${D.monthLabel(key()).split(' ')[0]} ${day}`, { ...at });
      if (!D.isValidYMD(year, mm, day)) { flag('date', `"${text}" is not a real date; skipped`, at); continue; }
      curDate = D.ymd(year, mm, day); dateFromLine = true;
      if (!curWeek || curWeek.month !== key()) openWeek(null);
      continue;
    }
    // money notes
    const tot = RE.total.exec(text);
    if (tot) { monthNotes.push({ month: key(), kind: 'total', amount: money(tot[1]), text, section }); continue; }
    const alw = RE.allowance.exec(text);
    if (alw) { monthNotes.push({ month: key(), kind: 'income', amount: money(alw[1]), text, section }); continue; }
    if (/^\s*balance\b/i.test(text) || /^\s*short\b/i.test(text) || /^\s*change\b/i.test(text)) {
      // in the paid history, balance lines are notes; only the plan's weeks have money available
      const w = section === 'records' ? null : ensureWeek();
      const conditional = /\bif\b/i.test(text);
      const b = RE.balance.exec(text), s = RE.short.exec(text), c = RE.change.exec(text);
      if (w && b && !conditional && !/in\s+cash/i.test(text) && w.balance == null) w.balance = money(b[1]);
      const s2 = s || RE.shortAfter.exec(text);
      if (w && s2 && !conditional) { const v = money(s2[1]); if (v != null) w.docShort = v; }
      if (w && c && !conditional) { const v = money(c[1]); if (v != null) w.docChange = v; }
      if (w && (conditional || (!b && !s2 && !c))) w.notes.push(text);
      if (!w) monthNotes.push({ month: key(), kind: 'note', text, section });
      continue;
    }
    // bill line
    const bm = RE.bill.exec(text);
    const lender = bm && normalizeLender(bm[3].replace(RE.paid, ' ').replace(/\(.*?\)/g, ' ').replace(/\b\d+(\.\d+)?\s*k?\s*remain\w*\b/i, ' ').replace(/\s+/g, ' ').trim());
    if (bm && lender && month != null) {
      const a1 = money(bm[1]), a2 = bm[2] ? money(bm[2]) : null;
      let date = curDate;
      if (!date || date.slice(0, 7) !== key()) {
        // no date line in this month: use the day this lender and amount were last due
        const prev = [...items].reverse().find(x => x.lender === lender.name && x.amount === (a2 ?? a1));
        const day = prev ? Number(prev.due_date.slice(8, 10)) : 1;
        date = D.ymd(year, month, Math.min(day, D.daysInMonth(year, month)));
        flag('date', `"${text}" has no date line in ${D.monthLabel(key())}; used ${D.formatDate(date, 'MMM D, YYYY')}${prev ? ' (same day as before)' : ''}`, { ...at, default: date });
      }
      const k = `${copy}|${lender.name}|${date}|${a2 ?? a1}`;
      const n = (occ.get(k) || 0) + 1; occ.set(k, n);
      const paid = RE.paid.test(text);
      const rest = bm[3].replace(RE.paid, ' ');
      const remain = RE.remain.exec(rest);
      const item = { lender: lender.name, provider: lender.provider, due_date: date, amount: a2 ?? a1, statement_balance: a2 != null ? a1 : null, occurrence: n, status: paid ? 'paid' : 'unpaid', paid_amount: paid ? (a2 ?? a1) : 0, section, line: at.line, para: at.para, text, flags: [] };
      if (a2 != null) { const f = `"${text}": statement balance ${fmt(a1)}, minimum due ${fmt(a2)}; the plan uses ${fmt(a2)}`; item.flags.push(f); flag('amount', f, { ...at, default: a2 }); }
      if (remain) {
        const left = Math.round(Number(remain[1].replace(/,/g, '')) * (remain[2] ? 1000 : 1) * 100);
        item.status = 'partial'; item.paid_amount = Math.max(0, item.amount - left);
        const f = `"${text}": paid with ${fmt(left)} still remaining`; item.flags.push(f); flag('status', f, { ...at });
      }
      if (n > 1) { const f = `"${text}" appears ${n} times on ${D.formatDate(date, 'MMM D')}; kept as ${n} separate bills`; item.flags.push(f); flag('duplicate', f, { ...at }); }
      if (!lender.rest && /[a-z]/i.test(bm[3].replace(RE.paid, '').replace(/\(.*?\)/g, '').replace(/[a-z]+/gi, m => (normalizeLender(m) ? '' : m)).trim()) && !remain) { /* extra words kept in text */ }
      items.push(item);
      if (curWeek && curWeek.month === key()) curWeek.items.push(item); else { ensureWeek().items.push(item); }
      continue;
    }
    // anything else is a loose note for the current week (or month)
    if (curWeek && curWeek.month === key()) curWeek.notes.push(text);
    else if (month != null) monthNotes.push({ month: key(), kind: 'note', text, section });
  }

  // de-duplicate copies of the same month (e.g. November in the plan and in the paid records)
  const merged = new Map();
  for (const it of items) {
    const k = `${it.lender}|${it.due_date}|${it.amount}|${it.occurrence}`;
    const ex = merged.get(k);
    if (!ex) { merged.set(k, it); continue; }
    // the same bill in a repeated copy of the month: one bill, paid if either copy says PAID
    if (it.status === 'paid' && ex.status !== 'paid') { ex.status = 'paid'; ex.paid_amount = ex.amount; }
    ex.duplicate_lines = [...(ex.duplicate_lines || []), it.line];
    it.mergedInto = ex;
  }
  const out = [...merged.values()].sort((a, b) => a.due_date.localeCompare(b.due_date) || a.line - b.line);
  // week blocks of a repeated month copy are dropped when the first copy already has that block's bills
  // week blocks from a repeated month copy whose bills all merged into earlier ones are dropped
  const weeks = docWeeks.filter(w => !(w.items.length && w.items.every(i => i.mergedInto)) && (w.items.length || w.balance != null || w.notes.length));
  for (const w of weeks) w.items = w.items.filter(i => !i.mergedInto);
  const dupWeekKeys = new Set();
  for (const w of weeks) { const k = `${w.month}|${w.label}`; if (dupWeekKeys.has(k) && !w.items.length && w.balance == null) w.drop = true; dupWeekKeys.add(k); }
  // unpaid bills in the past
  for (const it of out) if (it.status === 'unpaid' && it.due_date < today) { const f = `${it.lender} ${fmt(it.amount)} due ${D.formatDate(it.due_date, 'MMM D, YYYY')} is not marked PAID: treated as unpaid / overdue`; it.flags.push(f); flags.push({ kind: 'status', message: f, line: it.line, text: it.text }); }
  // owner's week labels vs calendar weeks
  for (const w of weeks.filter(x => !x.drop)) {
    const cal = [...new Set(w.items.map(x => weekOf(x.due_date)))];
    w.calendarWeeks = cal;
    const n = w.label ? Number(/\d/.exec(w.label)[0]) : null;
    if (n != null && cal.length && !cal.includes(n)) w.labelNote = `Your label "${w.label}" = calendar week ${cal.join(', ')}`;
  }
  const months = [...new Set(out.map(i => i.due_date.slice(0, 7)))].sort();
  const uniqFlags = []; const fk = new Set();
  for (const f of flags) { const k = f.kind + f.message; if (!fk.has(k)) { fk.add(k); uniqFlags.push(f); } }
  const notes = []; const nk = new Set();
  for (const m of monthNotes) { const k = m.month + m.kind + m.text; if (!nk.has(k)) { nk.add(k); notes.push(m); } }
  return { items: out, docWeeks: weeks.filter(w => !w.drop), monthNotes: notes, flags: uniqFlags, months };
}

function fmt(c) { return '₱' + (c / 100).toLocaleString('en-US', { minimumFractionDigits: c % 100 ? 2 : 0, maximumFractionDigits: 2 }); }

/** Does a list of paragraphs look like a bills plan? (several "<amount> <known lender>" lines plus date lines) */
function looksLikeBills(paragraphs) {
  const lines = paragraphs.flatMap(p => String(p || '').split('\n'));
  const bills = lines.filter(l => { const m = RE.bill.exec(l.trim()); return m && normalizeLender(m[3].replace(RE.paid, ' ').replace(/\(.*?\)/g, ' ').trim()); }).length;
  const dates = lines.filter(l => RE.date.test(l.trim()) && D.monthIndexFromName((RE.date.exec(l.trim())[1] || '').toLowerCase())).length;
  return bills >= 5 && dates >= 3;
}

module.exports = { parseBills, looksLikeBills, normalizeLender, monthFromWord, weekOf, money, LENDERS, PROVIDERS, fmt };
