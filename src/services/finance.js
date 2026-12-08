'use strict';
// Write-side business logic on top of Repo (validation, auto-categorization, learning,
// loan payment <-> transaction linking, recurring generation, income sources).
const D = require('../lib/dates');
const S = require('../lib/schedule');
const { categorize, merchantKey, dupKey, norm } = require('../lib/rules');
const { validate, HttpError, bad } = require('./validate');
const { newBatch } = require('./repo');

class Finance {
  constructor(repo, ledger) { this.repo = repo; this.ledger = ledger; this.db = repo.db; }

  ctx(base = {}) { return { username: base.username, batch: base.batch || newBatch(), summary: base.summary }; }

  defaultAccountId() {
    const s = this.ledger.settings();
    if (s.default_account_id && this.repo.get('accounts', s.default_account_id)) return s.default_account_id;
    const a = this.db.prepare('SELECT id FROM accounts WHERE deleted_at IS NULL AND archived = 0 ORDER BY sort, id LIMIT 1').get();
    return a ? a.id : null;
  }

  categoryByName(name, kind) {
    return this.db.prepare('SELECT * FROM categories WHERE deleted_at IS NULL AND kind = ? AND LOWER(name) = LOWER(?)').get(kind, name);
  }
  fallbackCategory(kind) {
    const c = this.categoryByName(kind === 'income' ? 'Other income' : 'Other', kind)
      || this.db.prepare('SELECT * FROM categories WHERE deleted_at IS NULL AND kind = ? ORDER BY id LIMIT 1').get(kind);
    return c ? c.id : null;
  }
  loanCategory(kind) {
    return (this.categoryByName(kind === 'income' ? 'Loan money' : 'Loans', kind) || {}).id || this.fallbackCategory(kind);
  }

  /** Suggest a category for a description. */
  suggestCategory(text, kind) {
    const rules = this.ledger.rules();
    const id = categorize(text, rules, this.ledger.categoryMap(), kind);
    return id || null;
  }

  // ---------- transactions ----------

  normalizeTx(data, existing) {
    const merged = { ...(existing || {}), ...data };
    const clean = validate('transactions', merged, this.db);
    if (clean.type === 'transfer') {
      if (!clean.to_account_id) throw bad('A transfer needs a "to" account');
      if (clean.to_account_id === clean.account_id) throw bad('Transfer accounts must be different');
      clean.category_id = null; clean.income_source_id = null;
    } else {
      clean.to_account_id = null;
      if (clean.type !== 'income') clean.income_source_id = null;
      if (clean.income_source_id && !clean.category_id) {
        const src = this.repo.get('income_sources', clean.income_source_id);
        if (src && src.category_id) clean.category_id = src.category_id;
      }
      if (!clean.category_id) {
        clean.category_id = this.suggestCategory([clean.merchant, clean.notes].filter(Boolean).join(' '), clean.type) || this.fallbackCategory(clean.type);
      }
      const cat = this.repo.get('categories', clean.category_id);
      if (cat && cat.kind !== clean.type) throw bad(`Category "${cat.name}" is for ${cat.kind}, not ${clean.type}`);
    }
    return clean;
  }

  findDuplicates(t, excludeId) {
    const k = dupKey(t);
    return this.db.prepare('SELECT id, date, amount, type, merchant FROM transactions WHERE deleted_at IS NULL AND date = ? AND amount = ? AND id <> ?')
      .all(t.date, t.amount, excludeId || 0).filter(r => dupKey(r) === k).map(r => ({ ...r }));
  }

  createTransaction(data, ctx) {
    ctx = this.ctx(ctx);
    if (!data.account_id && data.type !== 'transfer') data = { ...data, account_id: this.defaultAccountId() };
    const clean = this.normalizeTx(data);
    const dups = this.findDuplicates(clean);
    const row = this.repo.create('transactions', clean, { ...ctx, summary: ctx.summary || txSummary('Added', clean) }, { validated: true });
    return { row, duplicates: dups, batch: ctx.batch };
  }

  updateTransaction(id, patch, ctx) {
    ctx = this.ctx(ctx);
    const before = this.repo.mustGet('transactions', id);
    const base = stripMeta(before);
    // switching between income/expense without choosing a category: pick a fitting one again
    if (patch.type && patch.type !== before.type && patch.category_id === undefined) { base.category_id = null; if (patch.type !== 'income') base.income_source_id = null; }
    if (patch.type && patch.type !== 'transfer' && patch.to_account_id === undefined) base.to_account_id = null;
    const merged = this.normalizeTx(patch, base);
    return this.repo.tx(() => {
      const row = this.repo.update('transactions', id, merged, { ...ctx, summary: ctx.summary || txSummary('Edited', merged) }, { validated: true });
      if (patch.category_id !== undefined && before.category_id !== row.category_id && row.merchant && row.type !== 'transfer') this.learn(row.merchant, row.category_id, ctx);
      if (row.loan_payment_id) {
        const p = this.repo.get('loan_payments', row.loan_payment_id);
        if (p) this.repo.update('loan_payments', p.id, { date: row.date, amount: row.amount, account_id: row.account_id }, ctx);
      }
      return { row, batch: ctx.batch };
    });
  }

  deleteTransaction(id, ctx) {
    ctx = this.ctx(ctx);
    const t = this.repo.mustGet('transactions', id);
    return this.repo.tx(() => {
      this.repo.remove('transactions', id, { ...ctx, summary: ctx.summary || txSummary('Deleted', t) });
      if (t.loan_payment_id && this.repo.get('loan_payments', t.loan_payment_id)) this.repo.remove('loan_payments', t.loan_payment_id, ctx);
      return { batch: ctx.batch, row: t };
    });
  }

  bulk(ids, action, patch, ctx) {
    ctx = this.ctx({ ...ctx, summary: `Bulk ${action} of ${ids.length} transactions` });
    if (!Array.isArray(ids) || !ids.length) throw bad('No transactions selected');
    if (ids.length > 5000) throw bad('Too many rows at once');
    return this.repo.tx(() => {
      for (const id of ids) {
        if (action === 'delete') this.deleteTransaction(id, ctx);
        else if (action === 'update') this.updateTransaction(id, patch, ctx);
        else throw bad('Unknown bulk action');
      }
      return { batch: ctx.batch, count: ids.length };
    });
  }

  /** Learn merchant -> category from a user correction. */
  learn(merchant, categoryId, ctx) {
    const key = merchantKey(merchant);
    if (!key || key.length < 3) return;
    const existing = this.db.prepare("SELECT * FROM rules WHERE deleted_at IS NULL AND source IN ('learned','user') AND LOWER(pattern) = ?").get(key);
    if (existing) {
      if (existing.category_id !== categoryId) this.repo.update('rules', existing.id, { category_id: categoryId, hits: existing.hits + 1 }, ctx);
    } else {
      this.repo.create('rules', { pattern: key, category_id: categoryId, source: 'learned', hits: 1 }, ctx);
    }
  }

  // ---------- accounts & categories ----------

  deleteAccount(id, ctx) {
    ctx = this.ctx(ctx);
    const n = this.db.prepare('SELECT COUNT(*) n FROM transactions WHERE deleted_at IS NULL AND (account_id = ? OR to_account_id = ?)').get(id, id).n;
    if (n > 0) throw new HttpError(409, `This account has ${n} transaction${n === 1 ? '' : 's'}. Archive it instead, or move/delete its transactions first.`);
    this.repo.remove('accounts', id, ctx);
    return { batch: ctx.batch };
  }

  deleteCategory(id, ctx) {
    ctx = this.ctx(ctx);
    const cat = this.repo.mustGet('categories', id);
    return this.repo.tx(() => {
      const fallback = this.db.prepare('SELECT id FROM categories WHERE deleted_at IS NULL AND kind = ? AND id <> ? ORDER BY (LOWER(name) IN (\'other\',\'other income\')) DESC, id LIMIT 1').get(cat.kind, id);
      for (const t of this.db.prepare('SELECT id FROM transactions WHERE deleted_at IS NULL AND category_id = ?').all(id)) {
        this.repo.update('transactions', t.id, { category_id: fallback ? fallback.id : null }, ctx);
      }
      for (const r of this.db.prepare('SELECT id FROM rules WHERE deleted_at IS NULL AND category_id = ?').all(id)) this.repo.remove('rules', r.id, ctx);
      for (const b of this.db.prepare('SELECT id FROM budgets WHERE deleted_at IS NULL AND category_id = ?').all(id)) this.repo.remove('budgets', b.id, ctx);
      this.repo.remove('categories', id, ctx);
      return { batch: ctx.batch };
    });
  }

  // ---------- budgets ----------

  setBudget({ category_id, month = null, amount }, ctx) {
    ctx = this.ctx(ctx);
    const clean = validate('budgets', { category_id, month, amount }, this.db);
    const cat = this.repo.mustGet('categories', clean.category_id);
    if (cat.kind !== 'expense') throw bad('Budgets are for expense categories');
    const existing = this.db.prepare('SELECT * FROM budgets WHERE deleted_at IS NULL AND category_id = ? AND IFNULL(month, \'*\') = IFNULL(?, \'*\')').get(clean.category_id, clean.month ?? null);
    const summary = `Set ${cat.name} budget`;
    const row = existing ? this.repo.update('budgets', existing.id, { amount: clean.amount }, { ...ctx, summary })
      : this.repo.create('budgets', clean, { ...ctx, summary }, { validated: true });
    return { row, batch: ctx.batch };
  }

  // ---------- loans ----------

  createLoan(data, ctx) {
    ctx = this.ctx(ctx);
    const clean = validate('loans', data, this.db);
    if (clean.interest_type === 'amortized' && !clean.term_months) throw bad('An amortized loan needs a term in months');
    if (clean.interest_type !== 'none' && !(clean.rate > 0)) throw bad('Enter an interest rate, or choose "No interest"');
    if (clean.interest_type === 'simple' && !clean.term_months && !clean.due_date) throw bad('Simple interest needs a term or a due date');
    if (clean.due_date && clean.due_date < clean.start_date) throw bad('Due date is before the start date');
    if (clean.first_due_date && clean.first_due_date < clean.start_date) throw bad('First due date is before the start date');
    return this.repo.tx(() => {
      const loan = this.repo.create('loans', clean, { ...ctx, summary: `Added loan ${clean.name}` }, { validated: true });
      if (data.record_disbursement && (data.disbursement_account_id || clean.account_id)) {
        const accountId = Number(data.disbursement_account_id || clean.account_id);
        const type = clean.direction === 'owe' ? 'income' : 'expense';
        this.createTransaction({
          date: clean.start_date, type, amount: clean.principal, account_id: accountId, category_id: this.loanCategory(type),
          merchant: clean.counterparty, notes: clean.direction === 'owe' ? `Borrowed (${clean.name})` : `Lent (${clean.name})`, loan_id: loan.id, source: 'loan',
        }, ctx);
      }
      return { row: loan, batch: ctx.batch };
    });
  }

  updateLoan(id, patch, ctx) {
    ctx = this.ctx(ctx);
    const before = this.repo.mustGet('loans', id);
    const merged = validate('loans', { ...stripMeta(before), ...patch }, this.db);
    if (merged.interest_type === 'amortized' && !merged.term_months) throw bad('An amortized loan needs a term in months');
    const row = this.repo.update('loans', id, merged, { ...ctx, summary: `Edited loan ${merged.name}` }, { validated: true });
    return { row, batch: ctx.batch };
  }

  deleteLoan(id, ctx) {
    ctx = this.ctx(ctx);
    const loan = this.repo.mustGet('loans', id);
    return this.repo.tx(() => {
      this.repo.remove('loans', id, { ...ctx, summary: `Deleted loan ${loan.name}` });
      return { batch: ctx.batch };
    });
  }

  recordLoanPayment(loanId, data, ctx) {
    ctx = this.ctx(ctx);
    const loan = this.repo.mustGet('loans', loanId);
    const clean = validate('loan_payments', { ...data, loan_id: loan.id, transaction_id: null }, this.db);
    if (clean.date < loan.start_date) throw bad('Payment date is before the loan started');
    return this.repo.tx(() => {
      const summary = `${loan.direction === 'owe' ? 'Paid' : 'Received'} loan payment (${loan.name})`;
      let pay = this.repo.create('loan_payments', clean, { ...ctx, summary }, { validated: true });
      let tx = null;
      if (clean.account_id) {
        const type = loan.direction === 'owe' ? 'expense' : 'income';
        tx = this.createTransaction({
          date: clean.date, type, amount: clean.amount, account_id: clean.account_id, category_id: this.loanCategory(type),
          merchant: loan.counterparty, notes: clean.notes || `Loan payment: ${loan.name}`, loan_id: loan.id, loan_payment_id: pay.id, source: 'loan',
        }, { ...ctx, summary }).row;
        pay = this.repo.update('loan_payments', pay.id, { transaction_id: tx.id }, ctx);
      }
      return { row: pay, transaction: tx, batch: ctx.batch };
    });
  }

  updateLoanPayment(id, patch, ctx) {
    ctx = this.ctx(ctx);
    const p = this.repo.mustGet('loan_payments', id);
    const clean = validate('loan_payments', { ...stripMeta(p), ...patch, loan_id: p.loan_id }, this.db);
    return this.repo.tx(() => {
      const row = this.repo.update('loan_payments', id, clean, ctx, { validated: true });
      if (row.transaction_id && this.repo.get('transactions', row.transaction_id)) {
        if (row.account_id) this.repo.update('transactions', row.transaction_id, { date: row.date, amount: row.amount, account_id: row.account_id }, ctx);
        else this.repo.remove('transactions', row.transaction_id, ctx);
      }
      return { row, batch: ctx.batch };
    });
  }

  deleteLoanPayment(id, ctx) {
    ctx = this.ctx(ctx);
    const p = this.repo.mustGet('loan_payments', id);
    return this.repo.tx(() => {
      this.repo.remove('loan_payments', id, { ...ctx, summary: 'Deleted loan payment' });
      if (p.transaction_id && this.repo.get('transactions', p.transaction_id)) this.repo.remove('transactions', p.transaction_id, ctx);
      return { batch: ctx.batch };
    });
  }

  // ---------- recurring ----------

  scheduleOf(r) {
    return { frequency: r.frequency, interval: r.interval, start_date: r.start_date, anchor_day: r.anchor_day || +r.start_date.slice(8, 10), end_date: r.end_date };
  }

  createRecurring(data, ctx) {
    ctx = this.ctx(ctx);
    const clean = validate('recurring', data, this.db);
    this.checkRecurring(clean);
    if (!clean.anchor_day) clean.anchor_day = +clean.start_date.slice(8, 10);
    if (!clean.next_date) clean.next_date = clean.start_date;
    const row = this.repo.create('recurring', clean, { ...ctx, summary: `Added recurring ${clean.name}` }, { validated: true });
    return { row, batch: ctx.batch };
  }

  updateRecurring(id, patch, ctx) {
    ctx = this.ctx(ctx);
    const before = this.repo.mustGet('recurring', id);
    const merged = validate('recurring', { ...stripMeta(before), ...patch }, this.db);
    this.checkRecurring(merged);
    if (patch.start_date && patch.start_date !== before.start_date) {
      merged.anchor_day = +merged.start_date.slice(8, 10);
      if (!patch.next_date) merged.next_date = merged.start_date;
    }
    const row = this.repo.update('recurring', id, merged, ctx, { validated: true });
    return { row, batch: ctx.batch };
  }

  checkRecurring(r) {
    if (r.type === 'transfer' && (!r.to_account_id || r.to_account_id === r.account_id)) throw bad('A recurring transfer needs two different accounts');
    if (r.type !== 'transfer') r.to_account_id = null;
    if (r.end_date && r.end_date < r.start_date) throw bad('End date is before the start date');
  }

  /** Record the next occurrence of a recurring item as a transaction and advance it. */
  recordRecurring(id, { date, amount } = {}, ctx) {
    ctx = this.ctx(ctx);
    const r = this.repo.mustGet('recurring', id);
    return this.repo.tx(() => {
      const t = this.createTransaction({
        date: date || r.next_date, type: r.type, amount: amount || r.amount, account_id: r.account_id, to_account_id: r.to_account_id,
        category_id: r.category_id, merchant: r.merchant || r.name, notes: r.notes, recurring_id: r.id, source: 'recurring',
      }, { ...ctx, summary: `Recorded ${r.name}` });
      this.advanceRecurring(r, ctx);
      return { row: t.row, batch: ctx.batch };
    });
  }

  skipRecurring(id, ctx) {
    ctx = this.ctx(ctx);
    const r = this.repo.mustGet('recurring', id);
    this.advanceRecurring(r, { ...ctx, summary: `Skipped ${r.name} on ${r.next_date}` });
    return { batch: ctx.batch };
  }

  advanceRecurring(r, ctx) {
    const next = S.nextAfter(this.scheduleOf(r), r.next_date);
    if (!next) this.repo.update('recurring', r.id, { active: 0 }, ctx);
    else this.repo.update('recurring', r.id, { next_date: next }, ctx);
  }

  /** Generate due entries for auto recurring items and auto income sources. Idempotent. */
  processDue(today = D.todayISO(), ctx = {}) {
    let created = 0;
    const base = { ...ctx, username: ctx.username || 'system' };
    for (const r of this.db.prepare("SELECT * FROM recurring WHERE deleted_at IS NULL AND active = 1 AND mode = 'auto' AND next_date <= ?").all(today)) {
      let cur = { ...r }; let guard = 0;
      while (cur.active && cur.next_date <= today && guard++ < 400) {
        this.recordRecurring(cur.id, {}, { ...base, batch: newBatch() });
        cur = this.repo.get('recurring', cur.id); created++;
        if (!cur) break;
      }
    }
    for (const s of this.db.prepare("SELECT * FROM income_sources WHERE deleted_at IS NULL AND mode = 'auto' AND frequency <> 'none' AND start_date IS NOT NULL AND expected_amount > 0 AND account_id IS NOT NULL").all()) {
      const from = s.last_generated ? D.addDays(s.last_generated, 1) : s.start_date;
      if (from > today) continue;
      const txns = this.ledger.sourceIncome(s.id);
      const evr = S.expectedVsReceived(s, txns, from, today, today);
      this.repo.tx(() => {
        for (const o of evr.occurrences) {
          if (o.status === 'received' || o.received > 0) continue;
          this.createTransaction({ date: o.date, type: 'income', amount: s.expected_amount, account_id: s.account_id, category_id: s.category_id, income_source_id: s.id, merchant: s.name, source: 'recurring' },
            { ...base, batch: newBatch(), summary: `${s.name} (expected)` });
          created++;
        }
        this.repo.update('income_sources', s.id, { last_generated: today }, { ...base, batch: newBatch() });
      });
    }
    return created;
  }

  // ---------- income sources ----------

  receiveIncome(sourceId, { amount, date, account_id, notes } = {}, ctx) {
    const s = this.repo.mustGet('income_sources', sourceId);
    const amt = amount ?? s.expected_amount;
    if (!amt) throw bad(`How much was the ${s.name.toLowerCase()}?`);
    const acc = account_id || s.account_id || this.defaultAccountId();
    if (!acc) throw bad('Add an account first');
    return this.createTransaction({ date: date || D.todayISO(), type: 'income', amount: amt, account_id: acc, category_id: s.category_id, income_source_id: s.id, merchant: s.name, notes, source: 'manual' },
      { ...ctx, summary: `Received ${s.name}` });
  }

  saveIncomeSource(id, data, ctx) {
    ctx = this.ctx(ctx);
    if (data.start_date && !data.anchor_day) data = { ...data, anchor_day: +String(data.start_date).slice(8, 10) };
    if (id) {
      const before = this.repo.mustGet('income_sources', id);
      const merged = validate('income_sources', { ...stripMeta(before), ...data }, this.db);
      if (merged.frequency !== 'none' && !merged.start_date) throw bad('Pick the date of the next (or last) payment so the schedule can be computed');
      if (data.start_date && data.start_date !== before.start_date) merged.last_generated = null;
      return { row: this.repo.update('income_sources', id, merged, ctx, { validated: true }), batch: ctx.batch };
    }
    const clean = validate('income_sources', data, this.db);
    if (clean.frequency !== 'none' && !clean.start_date) throw bad('Pick the date of the next (or last) payment so the schedule can be computed');
    return { row: this.repo.create('income_sources', clean, ctx, { validated: true }), batch: ctx.batch };
  }
}

function stripMeta(row) {
  const { id, created_at, updated_at, deleted_at, ...rest } = row; void id; void created_at; void updated_at; void deleted_at;
  return rest;
}
function txSummary(verb, t) {
  return `${verb} ${t.type} ${(t.amount / 100).toFixed(2)}${t.merchant ? ' · ' + t.merchant : ''}`;
}

module.exports = { Finance, stripMeta, norm };
