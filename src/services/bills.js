'use strict';
// Bills & loans plan: items with due dates and statuses, weekly balances, flags, import from documents.
const D = require('../lib/dates');
const S = require('../lib/schedule');
const B = require('../lib/billsdoc');
const P = require('../lib/billsplan');
const { HttpError, bad } = require('./validate');
const { Docx } = require('../lib/docx');

const CLEAN_NOTE = 'Cleaned and sorted bills plan (made by Monei)';

class Bills {
  constructor({ db, repo, ledger, finance, documents }) { Object.assign(this, { db, repo, ledger, finance }); this._docs = documents; }
  get documents() { return typeof this._docs === 'function' ? this._docs() : this._docs; }

  items() { return this.db.prepare('SELECT * FROM bill_items WHERE deleted_at IS NULL ORDER BY due_date, id').all().map(r => ({ ...r })); }
  weeks() { return this.db.prepare('SELECT * FROM bill_weeks WHERE deleted_at IS NULL').all().map(r => ({ ...r })); }
  carry() { return this.ledger.settings().bills_carry !== '0'; } // on unless turned off

  // ---------- debts: current balance and installments ----------
  debts() {
    const plan = P.lenderTotals(this.items(), D.todayISO());
    const stored = new Map(this.db.prepare('SELECT * FROM bill_debts WHERE deleted_at IS NULL').all().map(r => [r.lender, { ...r }]));
    const names = [...new Set([...plan.map(l => l.lender), ...stored.keys()])];
    return names.map(n => ({ lender: n, ...(plan.find(l => l.lender === n) || { total: 0, paid: 0, remaining: 0 }), current_balance: stored.get(n)?.current_balance ?? null, debt_id: stored.get(n)?.id ?? null, note: stored.get(n)?.note ?? null }));
  }
  setDebtBalance(lender, balance, ctx) {
    const l = B.normalizeLender(lender); const name = l ? l.name : String(lender || '').trim();
    if (!name) throw bad('Choose a lender');
    const c = this.finance.ctx({ ...ctx, summary: `Set ${name} balance` });
    const ex = this.db.prepare('SELECT * FROM bill_debts WHERE deleted_at IS NULL AND lender = ?').get(name);
    const row = ex ? this.repo.update('bill_debts', ex.id, { current_balance: balance }, c) : this.repo.create('bill_debts', { lender: name, current_balance: balance }, c);
    return { row, batch: c.batch };
  }
  /** The day of the month a lender is usually due (e.g. the 19th for Atome Card). */
  usualDay(lender) {
    const counts = new Map();
    for (const i of this.items().filter(x => x.lender === lender)) { const d = Number(i.due_date.slice(8, 10)); counts.set(d, (counts.get(d) || 0) + 1); }
    const best = [...counts.entries()].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0];
    return best ? best[0] : 1;
  }
  /** Preview a split: installments, what it replaces (unpaid bills of this lender due on or after the first new date). */
  splitPreview({ lender, months, amount, fee, first, balance }, today = D.todayISO()) {
    const { splitInstallments } = require('../lib/installments');
    const { parseMoney } = require('../lib/money');
    const l = B.normalizeLender(lender); const name = l ? l.name : String(lender || '').trim();
    if (!name) throw bad('Choose a lender');
    const debt = this.db.prepare('SELECT * FROM bill_debts WHERE deleted_at IS NULL AND lender = ?').get(name);
    const bal = balance != null && balance !== '' ? (typeof balance === 'number' ? balance : parseMoney(balance)) : debt && debt.current_balance != null ? debt.current_balance : null;
    if (!bal) throw bad(`Set the current balance of ${name} first`);
    let firstDue = first;
    if (!firstDue) { const day = this.usualDay(name); let d = D.ymd(Number(today.slice(0, 4)), Number(today.slice(5, 7)), Math.min(day, D.daysInMonth(Number(today.slice(0, 4)), Number(today.slice(5, 7))))); if (d < today) d = D.addMonths(d, 1, day); firstDue = d; }
    if (!D.isISODate(firstDue)) throw bad('Choose the first due date');
    const amt = amount != null && amount !== '' ? (typeof amount === 'number' ? amount : parseMoney(amount)) : null;
    const feeC = fee != null && fee !== '' ? (typeof fee === 'number' ? fee : parseMoney(fee)) : 0;
    let split;
    try { split = splitInstallments(bal, Number(months), { amount: amt, fee: feeC || 0, first: firstDue }); } catch (e) { throw bad(e.message); }
    const replaces = this.items().filter(i => i.lender === name && i.status === 'unpaid' && (i.paid_amount || 0) === 0 && i.due_date >= firstDue);
    return { lender: name, provider: l ? l.provider : null, balance: bal, first: firstDue, months: Number(months), ...split, replaces };
  }
  splitApply(opts, ctx) {
    const p = this.splitPreview(opts);
    const c = this.finance.ctx({ ...ctx, summary: `Split ${p.lender} ${B.fmt(p.balance)} into ${p.months} months` });
    this.repo.tx(() => {
      for (const it of p.replaces) this.repo.remove('bill_items', it.id, c);
      for (const r of p.rows) this.repo.create('bill_items', { lender: p.lender, provider: p.provider, due_date: r.due_date, amount: r.amount, status: 'unpaid', paid_amount: 0,
        note: `Installment ${r.n} of ${p.months}${r.fee ? ` (incl. ${B.fmt(r.fee)} fee)` : ''}` }, c);
      const debt = this.db.prepare('SELECT * FROM bill_debts WHERE deleted_at IS NULL AND lender = ?').get(p.lender);
      if (!debt) this.repo.create('bill_debts', { lender: p.lender, current_balance: p.balance }, c);
      else if (debt.current_balance !== p.balance) this.repo.update('bill_debts', debt.id, { current_balance: p.balance }, c);
    });
    return { ...p, batch: c.batch };
  }

  allowanceFor() {
    const src = this.ledger.primaryAllowance();
    if (!src || src.frequency === 'none' || !src.start_date || !src.expected_amount) return null;
    return (from, to) => S.occurrences(src, from, to).length * src.expected_amount || null;
  }

  plan(today = D.todayISO()) {
    const p = P.buildPlan(this.items(), this.weeks(), { carry: this.carry(), today, allowanceFor: this.allowanceFor() });
    p.flags = this.db.prepare('SELECT * FROM bill_flags WHERE deleted_at IS NULL ORDER BY resolved, id').all().map(r => ({ ...r }));
    p.notes = this.db.prepare('SELECT * FROM bill_notes WHERE deleted_at IS NULL ORDER BY month, id').all().map(r => ({ ...r }));
    p.carry = this.carry();
    p.today = today;
    // the document's own figures that disagree with the computed ones
    p.mismatches = p.months.flatMap(m => m.weeks.flatMap(w => w.checks.filter(c => !c.agrees).map(c => ({ month: m.month, week: w.week, ...c }))));
    return p;
  }

  setCarry(on) {
    this.db.prepare("INSERT INTO settings(key, value) VALUES ('bills_carry', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(on ? '1' : '0');
    return { carry: !!on };
  }

  setBalance({ month, week, balance }, ctx) {
    const c = this.finance.ctx({ ...ctx, summary: `Set money available for ${D.monthLabel(month)} week ${week}` });
    const ex = this.db.prepare('SELECT * FROM bill_weeks WHERE deleted_at IS NULL AND month = ? AND week = ?').get(month, Number(week));
    const value = balance === '' || balance == null ? null : balance;
    const row = ex ? this.repo.update('bill_weeks', ex.id, { balance: value, balance_source: 'owner' }, c)
      : this.repo.create('bill_weeks', { month, week: Number(week), balance: value, balance_source: 'owner' }, c);
    return { row, batch: c.batch };
  }

  // ---------- items ----------
  addItem(data, ctx) {
    const l = B.normalizeLender(data.lender) || { name: String(data.lender || '').trim(), provider: null };
    const c = this.finance.ctx({ ...ctx, summary: `Added bill ${l.name}` });
    return { row: this.repo.create('bill_items', { ...data, lender: l.name, provider: data.provider || l.provider }, c), batch: c.batch };
  }
  updateItem(id, patch, ctx) {
    const it = this.repo.mustGet('bill_items', id);
    const p = { ...patch };
    if (p.lender) { const l = B.normalizeLender(p.lender); if (l) { p.lender = l.name; p.provider = l.provider; } }
    const c = this.finance.ctx({ ...ctx, summary: `Edited bill ${it.lender}` });
    return { row: this.repo.update('bill_items', id, p, c), batch: c.batch };
  }
  deleteItem(id, ctx) { const c = this.finance.ctx(ctx); this.repo.remove('bill_items', id, { ...c, summary: 'Deleted bill' }); return { batch: c.batch }; }

  /** Mark a bill (partly) paid: records the payment as spending in the Loans category, linked to the bill. */
  pay(id, { amount, date, account_id } = {}, ctx) {
    const it = this.repo.mustGet('bill_items', id);
    const left = P.remaining(it);
    if (left <= 0) throw bad(`${it.lender} ${B.fmt(it.amount)} is already paid`);
    const { parseMoney } = require('../lib/money');
    const amt = amount == null || amount === '' ? left : typeof amount === 'number' ? amount : parseMoney(amount);
    if (!amt || amt <= 0) throw bad('Enter the amount paid');
    if (amt > left) throw bad(`That is more than the ${B.fmt(left)} still due on this bill`);
    const acc = account_id || this.finance.defaultAccountId();
    if (!acc) throw bad('Add an account first (Accounts page)');
    const day = date || D.todayISO();
    const c = this.finance.ctx({ ...ctx, summary: `Paid ${it.lender} ${B.fmt(amt)}` });
    return this.repo.tx(() => {
      const tx = this.finance.createTransaction({ date: day, type: 'expense', amount: amt, account_id: Number(acc), category_id: this.finance.loanCategory('expense'), merchant: it.lender,
        notes: `Bill due ${D.formatDate(it.due_date, 'MMM D, YYYY')}`, source: 'bills', bill_item_id: it.id }, c).row;
      const paid = (it.paid_amount || 0) + amt;
      const row = this.repo.update('bill_items', it.id, { paid_amount: paid, status: paid >= it.amount ? 'paid' : 'partial', paid_date: day, transaction_id: tx.id }, c);
      return { row, transaction: tx, batch: c.batch };
    });
  }

  /** Back to unpaid: removes the payments recorded in the app for this bill. */
  unpay(id, ctx) {
    const it = this.repo.mustGet('bill_items', id);
    const c = this.finance.ctx({ ...ctx, summary: `Marked ${it.lender} unpaid` });
    return this.repo.tx(() => {
      for (const t of this.db.prepare('SELECT id FROM transactions WHERE deleted_at IS NULL AND bill_item_id = ?').all(it.id)) this.repo.remove('transactions', t.id, c);
      const row = this.repo.update('bill_items', it.id, { status: 'unpaid', paid_amount: 0, paid_date: null, transaction_id: null }, c);
      return { row, batch: c.batch };
    });
  }

  resolveFlag(id, resolved, ctx) {
    this.repo.mustGet('bill_flags', id);
    const c = this.finance.ctx(ctx);
    return { row: this.repo.update('bill_flags', id, { resolved: resolved ? 1 : 0 }, c), batch: c.batch };
  }

  // ---------- import from a document ----------
  async parseDocument(documentId) {
    const d = this.documents.get(documentId);
    // read the owner's latest version, not a cleaned copy Monei generated (that would replace the owner's own figures)
    const versions = this.db.prepare('SELECT * FROM document_versions WHERE document_id = ? AND deleted_at IS NULL ORDER BY version_no DESC').all(d.id);
    const own = versions.find(v => v.note !== CLEAN_NOTE) || versions[0];
    const content = await this.documents.content(d, own ? { ...own } : null);
    const paras = content.blocks ? content.blocks.filter(b => b.type === 'p').map(b => b.text) : (content.paragraphs || []).map(p => p.text);
    if (!B.looksLikeBills(paras)) throw bad('This document does not look like a bills plan (lines like "1250 Atome Loan (PAID)" under month and date lines)');
    return { doc: d, parsed: B.parseBills(paras, { today: D.todayISO() }) };
  }

  /** Match parsed bills to stored ones: same lender, date and amount first, then same lender and date (amount changed). */
  match(parsed) {
    const existing = this.items();
    const used = new Set();
    const pairs = [];
    for (const p of parsed) {
      let ex = existing.find(e => !used.has(e.id) && e.lender === p.lender && e.due_date === p.due_date && e.amount === p.amount);
      if (!ex) ex = existing.find(e => !used.has(e.id) && e.lender === p.lender && e.due_date === p.due_date && !parsed.some(q => q !== p && q.lender === e.lender && q.due_date === e.due_date && q.amount === e.amount));
      if (ex) used.add(ex.id);
      pairs.push({ parsed: p, existing: ex || null });
    }
    return pairs;
  }

  async importPreview(documentId) {
    const { doc, parsed } = await this.parseDocument(documentId);
    const pairs = this.match(parsed.items);
    const rows = pairs.map(({ parsed: p, existing: e }) => {
      let change = 'new';
      if (e) {
        const st = mergedStatus(e, p);
        change = e.amount !== p.amount ? 'amount' : st.status !== e.status || st.paid_amount !== e.paid_amount ? 'status' : 'same';
      }
      return { ...strip(p), existing_id: e ? e.id : null, change, current_status: e ? e.status : null };
    });
    const weeks = P.weeksFromDoc(parsed.docWeeks);
    const checks = weeks.flatMap(w => w.doc_info.map(b => ({ month: w.month, week: w.week, ...P.docCheck(b, parsed.items.filter(i => B.weekOf(i.due_date) === w.week && i.due_date.startsWith(w.month))) }))).filter(c => !c.agrees);
    return { document: { id: doc.id, title: doc.title }, rows, counts: { total: rows.length, new: rows.filter(r => r.change === 'new').length, updated: rows.filter(r => r.change === 'amount' || r.change === 'status').length, same: rows.filter(r => r.change === 'same').length },
      flags: parsed.flags, weeks: weeks.map(w => ({ month: w.month, week: w.week, balance: w.balance, labels: w.doc_info.map(b => b.label).filter(Boolean), notes: w.notes })), mismatches: checks, notes: parsed.monthNotes.filter(n => n.kind !== 'heading'), months: parsed.months };
  }

  async importCommit(documentId, ctx) {
    const { doc, parsed } = await this.parseDocument(documentId);
    const c = this.finance.ctx({ ...ctx, summary: `Imported bills from ${doc.title}` });
    const pairs = this.match(parsed.items);
    let created = 0, updated = 0;
    this.repo.tx(() => {
      const ids = new Map();
      for (const { parsed: p, existing: e } of pairs) {
        const fields = { lender: p.lender, provider: p.provider, due_date: p.due_date, amount: p.amount, statement_balance: p.statement_balance, occurrence: p.occurrence, document_id: doc.id, source_line: p.line, flags: p.flags.length ? JSON.stringify(p.flags) : null };
        if (!e) { const r = this.repo.create('bill_items', { ...fields, status: p.status, paid_amount: p.paid_amount }, c); ids.set(P.itemKey(p), r.id); created++; continue; }
        const st = mergedStatus(e, p);
        const patch = { ...fields, ...st };
        const before = this.repo.get('bill_items', e.id);
        // only real changes count (amount, date, status...); a new document version alone does not rewrite the bill
        const changed = ['lender', 'due_date', 'amount', 'statement_balance', 'status', 'paid_amount'].some(k => (patch[k] ?? null) !== (before[k] ?? null));
        if (changed) { this.repo.update('bill_items', e.id, patch, c); updated++; }
        ids.set(P.itemKey(p), e.id);
      }
      // weeks: the document's balances, unless the owner changed them in the app
      for (const w of P.weeksFromDoc(parsed.docWeeks)) {
        const ex = this.db.prepare('SELECT * FROM bill_weeks WHERE deleted_at IS NULL AND month = ? AND week = ?').get(w.month, w.week);
        const data = { doc_info: JSON.stringify(w.doc_info), notes: w.notes.length ? w.notes.join('\n') : null };
        if (!ex) this.repo.create('bill_weeks', { month: w.month, week: w.week, balance: w.balance, balance_source: 'doc', ...data }, c);
        else {
          const patch = { ...data };
          if (ex.balance_source !== 'owner') { patch.balance = w.balance; patch.balance_source = 'doc'; }
          if (Object.keys(patch).some(k => (patch[k] ?? null) !== (ex[k] ?? null))) this.repo.update('bill_weeks', ex.id, patch, c);
        }
      }
      // flags (kept resolved if the owner already dealt with them)
      const flags = [...parsed.flags];
      for (const w of P.weeksFromDoc(parsed.docWeeks)) for (const b of w.doc_info) {
        const chk = P.docCheck(b, parsed.items.filter(i => i.due_date.startsWith(w.month) && B.weekOf(i.due_date) === w.week));
        if (!chk.agrees) flags.push({ kind: 'math', month: w.month, week: w.week, message: `${D.monthLabel(w.month)} ${b.label || 'week ' + w.week}: bills ${B.fmt(chk.total)}, balance ${B.fmt(chk.balance)} → ${chk.computed < 0 ? 'short ' + B.fmt(-chk.computed) : 'left ' + B.fmt(chk.computed)}; your document says ${chk.doc < 0 ? 'short ' + B.fmt(-chk.doc) : 'change ' + B.fmt(chk.doc)}` });
      }
      for (const n of parsed.monthNotes.filter(x => x.kind === 'total' && x.amount != null)) {
        const tot = parsed.items.filter(i => i.due_date.startsWith(n.month)).reduce((s, i) => s + i.amount, 0);
        if (tot !== n.amount) flags.push({ kind: 'math', month: n.month, message: `${D.monthLabel(n.month)}: your "${n.text}" vs ${B.fmt(tot)} for the bills listed` });
      }
      for (const f of flags) {
        const key = `${f.kind}|${f.message}`.slice(0, 400);
        if (this.db.prepare('SELECT id FROM bill_flags WHERE deleted_at IS NULL AND fkey = ?').get(key)) continue;
        this.repo.create('bill_flags', { fkey: key, kind: f.kind, message: f.message.slice(0, 600), month: f.month || null, week: f.week || null, line: f.line || null, document_id: doc.id }, c);
      }
      // notes (income notes, totals, loose notes)
      for (const n of parsed.monthNotes.filter(x => x.kind !== 'heading')) {
        if (this.db.prepare('SELECT id FROM bill_notes WHERE deleted_at IS NULL AND IFNULL(month, \'\') = ? AND kind = ? AND text = ?').get(n.month || '', n.kind, n.text)) continue;
        this.repo.create('bill_notes', { month: n.month || null, kind: n.kind, amount: n.amount ?? null, text: n.text, document_id: doc.id }, c);
      }
      void ids;
    });
    return { created, updated, unchanged: pairs.length - created - updated, batch: c.batch };
  }

  // ---------- cleaned .docx in the owner's own style ----------
  async cleanDocx(documentId, ctx) {
    const d = this.documents.get(documentId);
    if (d.kind !== 'docx') throw bad('The cleaned copy needs a Word document');
    const plan = this.plan();
    const docx = await this.documents.docx(d);
    const paras = docx.paragraphs();
    const text = (p) => require('../lib/docx').paragraphText(p).trim();
    // templates taken from the owner's own paragraphs, so fonts and spacing stay theirs
    const find = (re) => paras.find(p => re.test(text(p))) || paras.find(p => text(p)) || paras[0];
    const T = {
      month: find(/^[A-Z ]{3,}$|bill$/i), week: find(/^week\s*\d$/i), date: find(/^[A-Za-z]+ \d{1,2}$/), bill: find(/^\d[\d,]*\s+\w+.*\(paid\)/i),
      balance: find(/^balance/i), empty: paras.find(p => !text(p)) || paras[0],
    };
    const lines = [];
    const add = (tpl, t) => lines.push({ tpl, text: t });
    const peso = (c) => (c / 100).toLocaleString('en-US', { maximumFractionDigits: 2 });
    for (const m of plan.months) {
      add(T.month, D.monthLabel(m.month).split(' ')[0].toUpperCase() + ' ' + m.month.slice(0, 4));
      for (const w of m.weeks) {
        add(T.week, `WEEK ${w.week}`);
        let last = null;
        for (const it of w.items) {
          if (it.due_date !== last) { add(T.date, D.formatDate(it.due_date, 'MMMM D')); last = it.due_date; }
          const st = it.status === 'paid' ? ' (PAID)' : it.status === 'partial' ? ` ${peso(it.amount - it.paid_amount)} REMAIN` : '';
          add(T.bill, `${it.statement_balance ? peso(it.statement_balance) + '/' : ''}${peso(it.amount)} ${it.lender}${st}`);
        }
        // the document's own style: Short / Change against that week's balance (carry-over is a separate line)
        if (w.balance != null) { const r = w.balance - w.due; add(T.balance, `Balance: ${peso(w.balance)}  ${r < 0 ? 'Short: ' + peso(-r) : 'Change: ' + peso(r)}`); }
        else add(T.balance, `Total due: ${peso(w.due)}`);
        if (w.carryIn) add(T.balance, `Carried in: ${peso(w.carryIn)}`);
        add(T.empty, '');
      }
      add(T.balance, `${D.monthLabel(m.month).split(' ')[0].toUpperCase()} TOTAL: ${peso(m.total)}  Paid: ${peso(m.paid)}  To pay: ${peso(m.toPay)}`);
      add(T.empty, '');
    }
    docx.replaceBody(lines.map(l => ({ template: l.tpl, text: l.text })));
    const c = this.finance.ctx({ ...ctx, summary: `Cleaned bills document ${d.title}` });
    const r = this.documents.newVersion(d, await docx.save(), CLEAN_NOTE, c);
    await this.documents.refreshText(d);
    return { ...r, batch: c.batch };
  }

  /** Find the bill a chat command means: unpaid, matching lender/provider and amount; overdue first, then the earliest. */
  findForPayment({ lender, provider, amount }, today = D.todayISO()) {
    let its = this.items().filter(i => P.remaining(i) > 0);
    if (lender) its = its.filter(i => i.lender === lender);
    else if (provider) its = its.filter(i => (i.provider || '').toLowerCase() === provider.toLowerCase());
    if (amount) its = its.filter(i => i.amount === amount || P.remaining(i) === amount);
    its.sort((a, b) => a.due_date.localeCompare(b.due_date));
    return its[0] || null;
  }
}

/** Status after a re-import: the document can mark a bill paid, but never undoes a payment made in the app. */
function mergedStatus(e, p) {
  if (e.status === 'paid') return { status: 'paid', paid_amount: e.paid_amount || e.amount };
  if (p.status === 'paid') return { status: 'paid', paid_amount: p.amount };
  const paid = Math.max(e.paid_amount || 0, p.paid_amount || 0);
  return { status: paid > 0 ? (paid >= p.amount ? 'paid' : 'partial') : 'unpaid', paid_amount: paid };
}
function strip(p) { const { mergedInto, ...r } = p; void mergedInto; return r; }

module.exports = { Bills, mergedStatus };
