'use strict';
// Local natural-language-ish command parser for the chat box and quick-add bar.
// parseCommand(text, ctx) -> intent object. Pure: no database access.
//
// ctx = { today, accounts:[{id,name,kind}], categories:[{id,name,kind}], rules:[{pattern,category_id,source}],
//         loans:[{id,name,counterparty,direction}], sources:[{id,name,expected_amount,account_id}], defaultAccountId }
//
// The parser is one "provider"; services/chat.js can try other providers (e.g. an AI backend) first.

const { parseMoney } = require('./money');
const D = require('./dates');
const { norm, categorize, containsWord } = require('./rules');

const WEEKDAY_RE = '(sunday|monday|tuesday|wednesday|thursday|friday|saturday|sun|mon|tue|tues|wed|thu|thur|thurs|fri|sat)';
const MONTH_RE = '(january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec)';

function weekdayIndex(w) {
  const map = { sun: 0, mon: 1, tue: 2, tues: 2, wed: 3, thu: 4, thur: 4, thurs: 4, fri: 5, sat: 6 };
  return w.length > 4 ? D.WEEKDAYS.indexOf(w) : map[w];
}

function lev(a, b) {
  if (Math.abs(a.length - b.length) > 2) return 9;
  const dp = Array.from({ length: a.length + 1 }, (_, i) => [i]);
  for (let j = 1; j <= b.length; j++) dp[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) {
    dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  }
  return dp[a.length][b.length];
}

function clean(text) {
  return String(text || '').toLowerCase().replace(/[’‘`]/g, "'").replace(/[“”]/g, '"')
    .replace(/[?!]+/g, ' ').replace(/\.(?=\s|$)/g, ' ').replace(/\s+/g, ' ').trim();
}

// ---------- dates & ranges ----------

/** Extract a single date for a write command. Returns {date, rest}. */
function extractDate(s, today) {
  const tries = [
    [/\b(the )?day before yesterday\b/, () => D.addDays(today, -2)],
    [/\byesterday\b|\bkahapon\b/, () => D.addDays(today, -1)],
    [/\btoday\b|\bngayon\b|\bthis (morning|afternoon|evening)\b|\btonight\b/, () => today],
    [/\btomorrow\b|\bbukas\b/, () => D.addDays(today, 1)],
    [/\b(\d{1,3}) days? ago\b/, m => D.addDays(today, -Number(m[1]))],
    [/\ba week ago\b/, () => D.addDays(today, -7)],
    [new RegExp('\\blast ' + WEEKDAY_RE + '\\b'), m => lastWeekday(today, weekdayIndex(m[1]), true)],
    [new RegExp('\\b(on )?' + WEEKDAY_RE + '\\b'), m => lastWeekday(today, weekdayIndex(m[2]), false)],
    [/\b(on )?(\d{4}-\d{1,2}-\d{1,2})\b/, m => D.parseDate(m[2])],
    [/\b(on )?(\d{1,2}\/\d{1,2}\/\d{2,4})\b/, m => D.parseDate(m[2], { today })],
    [/\b(on )?(\d{1,2}\/\d{1,2})\b/, m => D.parseDate(m[2], { today })],
    [new RegExp('\\b(on )?' + MONTH_RE + '\\.? (\\d{1,2})(st|nd|rd|th)?(,? (\\d{4}))?\\b'), m => D.parseDate(`${m[2]} ${m[3]}${m[6] ? ', ' + m[6] : ''}`, { today })],
    [new RegExp('\\b(on )?(the )?(\\d{1,2})(st|nd|rd|th)? (of )?' + MONTH_RE + '( (\\d{4}))?\\b'), m => D.parseDate(`${m[3]} ${m[6]}${m[8] ? ' ' + m[8] : ''}`, { today })],
    [/\bon the (\d{1,2})(st|nd|rd|th)\b/, m => dayOfMonthPast(today, Number(m[1]))],
  ];
  for (const [re, fn] of tries) {
    const m = re.exec(s);
    if (m) {
      const d = fn(m);
      if (d) return { date: d, rest: (s.slice(0, m.index) + ' ' + s.slice(m.index + m[0].length)).replace(/\s+/g, ' ').trim(), matched: m[0] };
    }
  }
  return { date: null, rest: s };
}

function lastWeekday(today, wd, strictlyBefore) {
  const cur = D.weekday(today);
  let diff = (cur - wd + 7) % 7;
  if (diff === 0 && strictlyBefore) diff = 7;
  return D.addDays(today, -diff);
}
function dayOfMonthPast(today, day) {
  const k = D.monthKey(today);
  let [y, m] = k.split('-').map(Number);
  if (D.isValidYMD(y, m, day) && D.ymd(y, m, day) <= today) return D.ymd(y, m, day);
  const p = D.prevMonthKey(k).split('-').map(Number);
  return D.isValidYMD(p[0], p[1], day) ? D.ymd(p[0], p[1], day) : null;
}

/** Extract a date range for queries. Returns {range:{from,to,label}|null, rest}. */
function extractRange(s, today) {
  const named = [
    [/\b(this|current) month\b|\bmonth to date\b|\bthis mo\b/, 'this_month'], [/\blast month\b|\bprevious month\b/, 'last_month'],
    [/\bthis week\b/, 'this_week'], [/\blast week\b/, 'last_week'], [/\bthis year\b|\bytd\b|\byear to date\b/, 'this_year'],
    [/\blast year\b/, 'last_year'], [/\btoday\b/, 'today'], [/\byesterday\b/, 'yesterday'], [/\ball time\b|\bever\b|\btotal\b(?= *$)/, 'all'],
  ];
  for (const [re, name] of named) {
    const m = re.exec(s);
    if (m) return { range: D.namedRange(name, today), rest: cut(s, m) };
  }
  let m = /\b(last|past|previous) (\d{1,3}) days?\b/.exec(s);
  if (m) { const n = Number(m[2]); return { range: { from: D.addDays(today, -(n - 1)), to: today, label: `the last ${n} days` }, rest: cut(s, m) }; }
  m = new RegExp('\\b(in |for |of |during )?' + MONTH_RE + '( (\\d{4}))?\\b').exec(s);
  if (m && !/\bmay i\b/.test(s)) {
    const mo = D.monthIndexFromName(m[2]);
    let y = m[4] ? Number(m[4]) : Number(today.slice(0, 4));
    if (!m[4] && D.ymd(y, mo, 1) > today) y -= 1; // "november" in January means last November
    const key = `${y}-${D.pad(mo)}`;
    return { range: { ...D.monthRange(key), label: D.monthLabel(key) }, rest: cut(s, m) };
  }
  m = /\b(in |for )?(\d{4})\b/.exec(s);
  if (m && Number(m[2]) > 1990 && Number(m[2]) < 2200) return { range: { from: m[2] + '-01-01', to: m[2] + '-12-31', label: m[2] }, rest: cut(s, m) };
  return { range: null, rest: s };
}
function cut(s, m) { return (s.slice(0, m.index) + ' ' + s.slice(m.index + m[0].length)).replace(/\s+/g, ' ').trim(); }

// ---------- amounts ----------

const AMOUNT_RE = /(?:^|[\s(])((?:₱|php ?|p(?=\d)|\+)?\d[\d,]*(?:\.\d+)?(?: ?(?:k|m)(?![a-z]))?)(?: ?(?:pesos?|php|petot))?(?=$|[\s),;:])/g;

function extractAmount(s) {
  const found = [];
  let m; AMOUNT_RE.lastIndex = 0;
  while ((m = AMOUNT_RE.exec(s))) {
    const tok = m[1];
    const cents = parseMoney(tok.replace(/^\+/, '').replace(/ (?=[km]$)/, ''));
    if (cents == null || cents <= 0) continue;
    const strong = /^(₱|php|p\d|\+)/.test(tok) || /[km]$/.test(tok) || /\./.test(tok) || /,/.test(tok);
    found.push({ cents, tok, index: m.index + m[0].indexOf(tok), len: tok.length, strong, full: m[0] });
  }
  if (!found.length) return { amount: null, rest: s };
  const pick = found.find(f => f.strong) || found[0];
  const rest = (s.slice(0, pick.index) + ' ' + s.slice(pick.index + pick.len)).replace(/\b(pesos?|php)\b/g, ' ').replace(/\s+/g, ' ').trim();
  return { amount: pick.cents, rest, all: found };
}

// ---------- entity matching ----------

const STOP = new Set(['the', 'a', 'an', 'my', 'for', 'on', 'at', 'to', 'from', 'in', 'of', 'and', 'with', 'via', 'using', 'other', 'account', 'wallet', 'card', 'bank', 'income', 'money', 'loan', 'savings']);

function nameVariants(name) {
  const n = norm(name);
  const words = n.split(' ').filter(Boolean);
  const v = new Set([n]);
  if (words.length > 1 && words[0].length >= 3 && !STOP.has(words[0])) v.add(words[0]);
  const noAmp = n.replace(/ & .*$/, '').trim(); if (noAmp && noAmp !== n) v.add(noAmp);
  return [...v];
}

/** Find the best matching item (by name) mentioned in s. Returns {item, text} or null. */
function matchName(s, items, getName = x => x.name) {
  let best = null;
  for (const it of items) {
    for (const v of nameVariants(getName(it))) {
      if (!v) continue;
      if (containsWord(s, v) || containsWord(s, v.replace(/\s+/g, ''))) {
        if (!best || v.length > best.text.length) best = { item: it, text: v };
      }
    }
  }
  if (best) return best;
  // fuzzy: single words of 4+ letters within edit distance 1
  const words = s.split(/\s+/).filter(w => w.length >= 4);
  for (const it of items) {
    for (const v of nameVariants(getName(it))) {
      if (v.length < 4 || v.includes(' ')) continue;
      for (const w of words) if (lev(w, v) <= 1) return { item: it, text: w };
    }
  }
  return null;
}

function removeText(s, t) {
  if (!t) return s;
  const re = new RegExp('(^|\\s)(from |using |via |with |on |in |to |into |thru |through |at )?(my )?' + t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + "('s)?( account| wallet| card)?(?=\\s|$)");
  return s.replace(re, ' ').replace(/\s+/g, ' ').trim();
}

/** Account named after a preposition (from/using/via/with/on/in/to). */
function findAccount(s, accounts, preps = ['from', 'using', 'via', 'with', 'on', 'in', 'thru', 'through', 'paid with', 'by']) {
  for (const p of preps) {
    const re = new RegExp('\\b' + p + ' (my )?([a-z0-9&\'. -]+)');
    const m = re.exec(s);
    if (!m) continue;
    const seg = m[2].split(/\b(from|to|for|on|at|using|via|yesterday|today|last)\b/)[0].trim();
    const hit = seg && matchName(seg, accounts);
    if (hit) return hit;
  }
  return matchName(s, accounts);
}

function findCategory(s, ctx, kind) {
  const cats = ctx.categories.filter(c => !kind || c.kind === kind);
  const byName = matchName(s, cats);
  if (byName) return { id: byName.item.id, text: byName.text, explicit: true };
  const map = new Map(ctx.categories.map(c => [c.id, c]));
  const id = categorize(s, ctx.rules || [], map, kind);
  if (id) return { id, text: null, explicit: false };
  return null;
}

function fallbackCategory(ctx, kind) {
  const want = kind === 'income' ? 'other income' : 'other';
  const c = ctx.categories.find(c => c.kind === kind && norm(c.name) === want) || ctx.categories.find(c => c.kind === kind);
  return c ? c.id : null;
}

function findLoan(s, loans, direction) {
  const list = direction ? loans.filter(l => l.direction === direction) : loans;
  const hit = matchName(s, list, l => l.counterparty || l.name) || matchName(s, list, l => l.name);
  return hit;
}

const FILLER = /\b(i|i've|ive|just|add|added|log|record|spent|spend|spending|paid|pay|bought|buy|purchased|got|get|received|receive|earned|earn|for|on|at|the|a|an|my|of|some|worth|expense|expenses|income|new|transaction|entry|me|was|were|is|it|amount|total|please|pls|po|naman|from|using|via|with|to|in|today)\b/g;

function describe(rest) {
  const t = rest.replace(FILLER, ' ').replace(/[^a-z0-9&'.\- ]/g, ' ').replace(/\s+/g, ' ').trim();
  return t.replace(/\b[a-z]/g, c => c.toUpperCase()).replace(/'S\b/g, "'s");
}

// ---------- main ----------

function parseCommand(text, ctx) {
  const today = ctx.today;
  const original = String(text || '').trim();
  let s = clean(original);
  if (!s) return { intent: 'empty' };

  if (/^(undo|undo (that|it|last|the last( one| action| change)?)|revert( that)?|cancel that|bawi)$/.test(s)) return { intent: 'undo' };
  if (/^(delete|remove|erase|cancel) (the |my )?(last|latest|previous|most recent) (transaction|entry|one|record|expense|income)?$/.test(s) || /^(delete|remove) last$/.test(s))
    return { intent: 'delete_last' };
  if (/^(help|commands|what can you do|examples|how does this work|\?|hi|hello|hey)$/.test(s)) return { intent: 'help' };

  const billIntent = parseBillsCommand(s, today, ctx);
  if (billIntent) return billIntent;

  const docIntent = parseDocCommand(s, original, today);
  if (docIntent) return docIntent;

  // statements / exports
  if (/\b(statement|report)\b/.test(s) && /\b(make|generate|create|export|download|give|build|prepare|get)\b|\bas (a |an )?(spreadsheet|excel|sheet|doc|docx|word|pdf|document)\b/.test(s)) {
    let format = 'xlsx';
    if (/\b(doc|docx|word|document)\b/.test(s)) format = 'docx';
    if (/\bpdf\b/.test(s)) format = 'pdf';
    if (/\b(spreadsheet|excel|xlsx|sheet)\b/.test(s)) format = 'xlsx';
    const r = extractRange(s.replace(/\b(statement|report)\b/g, ' '), today);
    return { intent: 'statement', format, range: r.range || D.namedRange('this_month', today) };
  }

  // allowance questions
  if (/\ballowance\b/.test(s) && /\b(left|remaining|remain|natitira|still have)\b/.test(s)) return { intent: 'allowance_left' };
  if (/\ballowance\b/.test(s) && /\b(when|next|due)\b/.test(s) && !/\d/.test(s)) return { intent: 'next_allowance' };
  if (/\ballowance\b/.test(s) && /\b(expected|vs|versus|received this|how much did i (get|receive))\b/.test(s)) return { intent: 'allowance_status' };

  const isQuestion = /\?\s*$/.test(original) || /^(how|what|what's|whats|show|list|display|view|tell|give me|who|when|where|which|do i|does|did i|am i|is my|my (balance|loans|debts|budget|net worth)|balance|net worth|networth|recent|latest|upcoming)\b/.test(s) || (/\b(balance|net ?worth|budgets?|loans?|debts?)\b/.test(s) && !/\d/.test(s));

  if (isQuestion) return parseQuery(s, ctx) || unknown(original);

  // ----- writes -----

  // budgets: "set food budget 5000", "budget 3000 for transport", "food budget to 4k for december"
  if (/\bbudget\b/.test(s)) {
    const r = extractRange(s, today);
    const a = extractAmount(r.rest);
    if (a.amount != null) {
      const cat = findCategory(a.rest.replace(/\b(set|make|change|update|budget|to|for|of|my|monthly|per month|a month|every month)\b/g, ' '), ctx, 'expense');
      if (!cat || !cat.explicit && !cat.id) return { intent: 'clarify', message: 'Which category is this budget for? Try "set food budget 5000".' };
      const month = r.range && r.range.from.slice(0, 7) === r.range.to.slice(0, 7) && !/\b(every|monthly|each)\b/.test(s) ? r.range.from.slice(0, 7) : null;
      return { intent: 'set_budget', category_id: cat.id, amount: a.amount, month };
    }
  }

  const d = extractDate(s, today);
  const a = extractAmount(d.rest);
  const date = d.date || today;
  let rest = a.rest;
  const amount = a.amount;

  // "got my allowance" with no amount -> expected amount from the source
  const allowanceSrc = (ctx.sources || []).find(x => norm(x.name) === 'allowance');
  if (/\ballowance\b/.test(s) && /\b(got|received|receive|get|natanggap|dumating|came|arrived|in)\b|^allowance\b/.test(s)) {
    const src = matchName(s, ctx.sources || [])?.item || allowanceSrc;
    if (src) {
      const amt = amount ?? src.expected_amount ?? null;
      if (!amt) return { intent: 'clarify', message: `How much was your ${src.name.toLowerCase()}? Try "received 2000 allowance".` };
      const acc = findAccount(rest, ctx.accounts, ['to', 'into', 'in', 'on', 'via', 'thru']);
      return incomeIntent({ amount: amt, date, account_id: acc?.item.id ?? src.account_id ?? ctx.defaultAccountId, source: src, merchant: src.name, ctx, note: amount == null ? 'expected amount' : null });
    }
  }

  if (amount == null) return unknown(original, /\d/.test(s) ? 'I could not find an amount in that.' : undefined);

  // transfers
  if (/^(transfer|transferred|move|moved|xfer|send|sent|top ?up|topped up|cash ?in|withdraw|withdrew)\b/.test(s)) {
    let from = null, to = null;
    const mFrom = /\bfrom (my )?([a-z0-9&'. -]+?)(?= to\b| into\b|$)/.exec(rest);
    const mTo = /\b(?:to|into) (my )?([a-z0-9&'. -]+?)(?= from\b|$)/.exec(rest);
    if (mFrom) from = matchName(mFrom[2], ctx.accounts);
    if (mTo) to = matchName(mTo[2], ctx.accounts);
    if (/^withdr/.test(s) && !to) to = matchName('cash', ctx.accounts);
    if (to || (from && /^(transfer|move|xfer)/.test(s))) {
      if (!from) {
        const defAcc = ctx.accounts.find(x => x.id === ctx.defaultAccountId && (!to || x.id !== to.item.id)) || ctx.accounts.find(x => !to || x.id !== to.item.id);
        from = defAcc ? { item: defAcc } : null;
      }
      if (!to) return { intent: 'clarify', message: 'Transfer to which account? Try "transfer 1000 from BPI to GCash".' };
      if (from && to && from.item.id === to.item.id) return { intent: 'clarify', message: 'The from and to accounts are the same.' };
      if (from && to) return { intent: 'transfer', amount, date, account_id: from.item.id, to_account_id: to.item.id };
    }
  }

  // loan payments I make: "paid 2000 to john's loan", "pay john 2000", "paid my loan to john 2000"
  if (/\b(paid|pay|repaid|repay|payment|bayad|nagbayad)\b/.test(s) && !/\b(paid me|pays me|paid back me)\b/.test(s)) {
    const hit = findLoan(rest, ctx.loans || [], 'owe');
    if (hit && (/\bloan\b|\butang\b|\bdebt\b|'s\b/.test(s) || /\b(to|pay|paid) /.test(s))) {
      const r2 = removeText(rest, hit.text);
      const acc = findAccount(r2, ctx.accounts);
      return { intent: 'loan_payment', loan_id: hit.item.id, amount, date, account_id: acc?.item.id ?? null, direction: 'owe' };
    }
  }
  // payments I receive on money I lent: "john paid me 500", "received 500 from john"
  if (/\b(paid me|pays me|paid back|repaid me|gave back|returned|received|got)\b/.test(s)) {
    const hit = findLoan(rest, ctx.loans || [], 'owed');
    if (hit) {
      const r2 = removeText(rest, hit.text);
      const acc = findAccount(r2, ctx.accounts, ['to', 'into', 'in', 'on', 'via', 'thru']);
      return { intent: 'loan_payment', loan_id: hit.item.id, amount, date, account_id: acc?.item.id ?? null, direction: 'owed' };
    }
  }

  // income
  const incomeWords = /\b(got paid|get paid|paid me|received|receive|earned|earn|income|salary|sahod|allowance|bonus|commission|refund|cashback|sold|deposit|deposited|got \S+ from|gift from)\b|^\+/;
  const srcHit = matchName(rest, ctx.sources || []);
  if (incomeWords.test(s) || (srcHit && !/\b(spent|bought|paid for)\b/.test(s))) {
    const acc = findAccount(rest, ctx.accounts, ['to', 'into', 'in', 'on', 'via', 'thru', 'from']);
    let r2 = acc ? removeText(rest, acc.text) : rest;
    const src = srcHit?.item || null;
    if (srcHit) r2 = removeText(r2, srcHit.text);
    const cat = findCategory(rest, ctx, 'income');
    if (cat?.explicit) r2 = removeText(r2, cat.text);
    const merchantRaw = /\bfrom ([a-z][a-z .'-]+)$/.exec(r2);
    let merchant = describe(r2.replace(/\b(got paid|get paid|paid|salary|income|bonus)\b/g, ' '));
    if (merchantRaw) merchant = describe(merchantRaw[1]);
    return incomeIntent({ amount, date, account_id: acc?.item.id ?? src?.account_id ?? ctx.defaultAccountId, source: src, category_id: cat?.id, merchant: merchant || (src ? src.name : ''), ctx });
  }

  // expense (default)
  const acc = findAccount(rest, ctx.accounts);
  let r2 = acc ? removeText(rest, acc.text) : rest;
  const cat = findCategory(r2, ctx, 'expense');
  let merchant;
  const atM = /\bat ([a-z0-9][a-z0-9&'. -]*?)(?= for\b| on\b| using\b| via\b|$)/.exec(r2);
  if (cat?.explicit) {
    const without = removeText(r2, cat.text);
    merchant = describe(atM ? atM[1] : without) || describe(r2);
  } else merchant = describe(atM ? atM[1] : r2);
  return {
    intent: 'add_transaction', type: 'expense', amount, date,
    account_id: acc?.item.id ?? ctx.defaultAccountId ?? null,
    category_id: cat?.id ?? fallbackCategory(ctx, 'expense'), merchant,
  };
}

function incomeIntent({ amount, date, account_id, source, category_id, merchant, ctx, note }) {
  let cat = category_id;
  if (!cat && source) {
    const c = ctx.categories.find(c => c.kind === 'income' && (norm(c.name) === norm(source.name) || norm(c.name).startsWith(norm(source.name).split(' ')[0])));
    if (c) cat = c.id;
  }
  return {
    intent: 'add_transaction', type: 'income', amount, date, account_id: account_id ?? null,
    category_id: cat ?? fallbackCategory(ctx, 'income'), merchant, income_source_id: source?.id ?? null, note: note || undefined,
  };
}

function parseQuery(s, ctx) {
  const today = ctx.today;
  const { range, rest } = extractRange(s, today);

  if (/\bnet ?worth\b|\btotal worth\b|\bhow much am i worth\b/.test(s)) return { intent: 'net_worth' };

  // loans
  if (/\bowe|\butang\b|\bloans?\b|\bdebts?\b|\blent\b|\bborrow/.test(s)) {
    const owedToMe = /\bowes? me\b|\bowe me\b|\bowed to me\b|\bi lent\b|\breceivable/.test(s);
    const iOwe = /\bi (still )?owe\b|\bdo i owe\b|\bmy (debts?|utang)\b|\bi borrowed\b|\bowe (to )?\w/.test(s) && !owedToMe;
    const dir = owedToMe ? 'owed' : iOwe ? 'owe' : null;
    const hit = findLoan(s.replace(/\b(how much|do|does|i|still|owe|owes|me|loan|loans|left|remaining)\b/g, ' '), ctx.loans || [], dir);
    if (hit) return { intent: 'loan_balance', counterparty: hit.item.counterparty || hit.item.name, direction: hit.item.direction, loan_id: hit.item.id };
    if (/\bwho\b/.test(s) || /\b(show|list|my|all|view)\b/.test(s) || /\bloans?\b|\bdebts?\b/.test(s)) return { intent: 'show_loans', direction: dir };
    return { intent: 'show_loans', direction: dir };
  }

  // allowance
  if (/\ballowance\b/.test(s)) return { intent: 'allowance_status' };

  // budgets
  if (/\bbudgets?\b/.test(s)) {
    const cat = findCategory(rest.replace(/\b(budget|budgets|how|is|my|the|what|status|left|remaining|of|on)\b/g, ' '), ctx, 'expense');
    return { intent: 'budget_status', category_id: cat?.explicit ? cat.id : null, month: (range ? range.from : today).slice(0, 7) };
  }

  // spending
  if (/\b(spen[dt]|spending|expenses?|cost|bought|paid for|gastos|purchases?)\b/.test(s)) {
    const r = rest.replace(/\b(how much|what|did|do|i|have|has|spen[dt]|spending|expenses?|total|on|in|for|my|was|were|is|the|so far|much|cost|gastos)\b/g, ' ');
    const cat = findCategory(r, ctx, 'expense');
    const acc = matchName(r, ctx.accounts);
    const atM = /\bat ([a-z0-9][a-z0-9&'. -]+)$/.exec(rest);
    let merchant = atM ? atM[1].trim() : null;
    return { intent: 'query_spend', category_id: cat?.explicit ? cat.id : (cat && !merchant ? cat.id : null), merchant: merchant && !cat?.explicit ? merchant : (atM ? atM[1].trim() : null), account_id: acc?.item.id ?? null, range: range || D.namedRange('this_month', today) };
  }

  // income
  if (/\b(earn|earned|income|got paid|get paid|receive|received|made|salary|sahod)\b/.test(s)) {
    const src = matchName(rest, ctx.sources || []);
    return { intent: 'query_income', income_source_id: src?.item.id ?? null, range: range || D.namedRange('this_month', today) };
  }

  // balance
  if (/\bbalance\b|\bhow much (money )?(do i have|is (left )?in|left in|have i got)\b|\bmoney left\b|\bcash on hand\b|\bmy accounts\b/.test(s)) {
    const acc = matchName(rest.replace(/\b(balance|how much|money|do i have|is|in|my|left|what|whats|what's|of|the)\b/g, ' '), ctx.accounts);
    return { intent: 'query_balance', account_id: acc?.item.id ?? null };
  }

  if (/\b(recent|latest|last \d+|last few)\b.*\b(transactions?|entries|expenses|records|spending)\b|^(show|list|view) (my )?(transactions|entries)/.test(s)) {
    const m = /\blast (\d+)\b/.exec(s);
    return { intent: 'recent', limit: Math.min(50, m ? Number(m[1]) : 5) };
  }
  if (/\b(upcoming|due|bills|reminders?|next payments?)\b/.test(s)) return { intent: 'upcoming' };
  if (/\bcash ?flow\b|\bsummary\b|\bhow am i doing\b|\boverview\b/.test(s)) return { intent: 'summary', range: range || D.namedRange('this_month', today) };
  return null;
}

// ---------- bills & loans plan ----------
const { LENDERS: BILL_LENDERS, PROVIDERS: BILL_PROVIDERS } = require('./billsdoc');
/** "atome card" -> {lender:'Atome Card'}, "tiktok" -> {provider:'Tiktok'} */
function findBillLender(s, ctx = {}) {
  // a lender that is also one of the owner's accounts (GCash, Maya...) is read as the account
  const accounts = new Set((ctx.accounts || []).map(a => norm(a.name).replace(/[^a-z]/g, '')));
  const flat = s.replace(/[^a-z]/g, '');
  for (const [k, name, provider] of [...BILL_LENDERS].sort((a, b) => b[0].length - a[0].length)) if (k.length > 6 && flat.includes(k) && !accounts.has(provider.toLowerCase().replace(/[^a-z]/g, ''))) return { lender: name, provider };
  for (const p of BILL_PROVIDERS) if (!accounts.has(p.toLowerCase().replace(/[^a-z]/g, '')) && new RegExp('\\b' + p.toLowerCase().replace(/\s+/g, '\\s*') + '\\b').test(s)) return { provider: p };
  return null;
}
function parseBillsCommand(s, today, ctx) {
  const who = findBillLender(s, ctx);
  if (/\bbills?\b|\bloans?\b/.test(s) && /\b(spreadsheet|excel|xlsx|sheet|pdf)\b/.test(s) && !/\bstatement\b/.test(s)) return { intent: 'bills_export', format: /\bpdf\b/.test(s) ? 'pdf' : 'xlsx' };
  if (/\bshort\b/.test(s) && /\b(week|i|am|we)\b/.test(s) && !/\d{3,}/.test(s)) return { intent: 'bills_short', next: /\bnext week\b/.test(s) };
  if (/\bbills?\b/.test(s) && (/\bdue\b/.test(s) || /\b(what|which)\b.*\bbills?\b.*\b(this week|next week|today|this month)\b/.test(s)) && !who?.lender && !/\d{3,}/.test(s)) {
    const range = /\bnext week\b/.test(s) ? 'next_week' : /\bthis month\b/.test(s) ? 'this_month' : /\btoday\b/.test(s) ? 'today' : 'this_week';
    return { intent: 'bills_due', range };
  }
  if (!who) return null;
  const amt = extractAmount(s);
  const months = /(\d{1,3})\s*(months?|mos?|installments?)\b/.exec(s);
  if (/\bsplit\b/.test(s) && months) {
    const a = extractAmount(s.replace(months[0], ' '));
    return { intent: 'bills_split', ...who, months: Number(months[1]), balance: a.amount };
  }
  if (/\b(set|update|change|now|new)\b.*\bbalance\b|\bbalance\b.*\b(is|to|now)\b/.test(s) && amt.amount) return { intent: 'bills_set_balance', ...who, balance: amt.amount };
  if (/\b(owe|owed|still owe|remaining|left to pay|how much.*(left|remain))\b/.test(s)) return { intent: 'bills_owed', ...who };
  if (/\b(mark(ed)?\b.*\bpaid|paid|pay|bayad|nagbayad)\b/.test(s) && amt.amount) return { intent: 'bills_pay', ...who, amount: amt.amount, date: extractDate(s, today).date || today };
  return null;
}

// ---------- documents ----------
const DOC_WORDS = /\b(docs?|documents?|docx|log|files?|sheet|paper)\b|\.(docx|xlsx|csv|pdf|txt)\b/;
const DOC_CLASSES = [['allowance', /\b(allowance|baon)\b/], ['budget', /\bbudget\b/], ['statement', /\bstatement\b/], ['receipt', /\breceipts?\b/], ['loan', /\b(loan|iou|utang)\b/], ['notes', /\bnotes\b/]];

/** Which document a command means: by file name, month, type, or "the one I just uploaded". */
function docRef(s, original, today) {
  const ref = {};
  const f = /([\w][\w .()-]*?\.(docx|xlsx|csv|pdf|txt))\b/i.exec(original);
  if (f) ref.name = f[1].trim().replace(/^(in|from|on|of|my|the)\s+/i, '');
  if (/\b(just|last|latest|recent(ly)?|newest)\b.*\b(upload(ed)?|added|doc|document|file)\b|\bthis (doc|document|file)\b/.test(s)) ref.latest = true;
  for (const [cls, re] of DOC_CLASSES) if (re.test(s.replace(/\.(docx|xlsx|csv|pdf|txt)\b/, ''))) { ref.class = cls; break; }
  const m = new RegExp('\\b' + MONTH_RE + '( (\\d{4}))?\\b').exec(s);
  if (m && !/\bmay i\b/.test(s)) {
    const mo = D.monthIndexFromName(m[1]);
    let y = m[3] ? Number(m[3]) : Number(today.slice(0, 4));
    if (!m[3] && D.ymd(y, mo, 1) > today) y -= 1;
    ref.period = `${y}-${D.pad(mo)}`;
  }
  return ref;
}

function parseDocCommand(s, original, today) {
  if (/^(file|organi[sz]e|sort|arrange)( all)? (my |the )?(documents|docs|files)( into folders)?$/.test(s) || /\bfile (my |the )?(documents|docs|files)\b|\bauto[- ]?file\b/.test(s)) return { intent: 'doc_file' };
  if (!DOC_WORDS.test(s) && !/\.(docx|xlsx|csv|pdf|txt)\b/i.test(original)) return null;
  const ref = docRef(s, original, today);
  if (/\bimport\b|\bget (the )?(expenses|income|transactions|rows|amounts)\b|\bread (the )?(money|amounts)\b/.test(s)) {
    const type = /\bexpenses?|spending\b/.test(s) ? 'expense' : /\bincome|allowance received\b/.test(s) ? 'income' : null;
    return { intent: 'doc_import', ref, type };
  }
  const by = /\bby (amount|price|cost|value)\b/.test(s) ? 'amount' : /\bby (category|categories|type)\b/.test(s) ? 'category' : /\bby (name|description|merchant)\b/.test(s) ? 'description' : 'date';
  const dir = /\b(newest|latest|largest|biggest|highest|descending|desc)\b/.test(s) ? 'desc' : 'asc';
  if (/\b(update|refresh|sync|fill)\b/.test(s)) {
    const r = extractRange(s, today);
    return { intent: 'doc_edit', action: 'update', ref, range: r.range, mode: /\breplace\b|\bstart over\b/.test(s) ? 'replace' : 'append' };
  }
  if (/\b(total|totals|subtotals?|sum|sums)\b/.test(s) && /\b(fix|recalc(ulate)?|check|correct|update|redo|compute)\b/.test(s)) return { intent: 'doc_edit', action: 'totals', ref };
  if (/\b(group|organi[sz]e)\b/.test(s)) return { intent: 'doc_edit', action: 'group', by: /\bcategor/.test(s) ? 'category' : 'month', ref };
  if (/\bsort\b|\border\b|\barrange\b/.test(s)) return { intent: 'doc_edit', action: 'sort', by, dir, ref };
  if (/\bclean( ?up)?\b|\btidy\b|\bcleaned\b/.test(s)) return { intent: 'doc_edit', action: 'clean', ref };
  if (/\bformat\b|\bfix (the )?(dates|amounts|money|peso)/.test(s)) return { intent: 'doc_edit', action: 'format', ref };
  if (/\bopen|show\b/.test(s)) return { intent: 'doc_open', ref };
  return null;
}

const EXAMPLES = [
  'add 250 lunch yesterday from GCash', 'I got paid 30000 salary', 'received 2000 allowance', 'transfer 1000 from BPI to GCash',
  'how much did I spend on food this month?', "what's my balance?", 'how much allowance is left?', 'show loans',
  'paid 2000 to John\'s loan', 'set food budget 5000', 'make my November statement as a spreadsheet', 'sort my November doc by date', 'fix the totals in budget.docx', 'file my documents', 'undo',
];

function unknown(text, reason) {
  return { intent: 'unknown', text, message: reason || "I didn't understand that.", examples: EXAMPLES.slice(0, 8) };
}

module.exports = { parseCommand, extractDate, extractRange, extractAmount, matchName, lev, EXAMPLES };
