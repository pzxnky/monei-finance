'use strict';
// Read-side queries: balances, transaction lists, rollups, budgets, loans, income sources, goals, upcoming.
const D = require('../lib/dates');
const L = require('../lib/loans');
const S = require('../lib/schedule');
const R = require('../lib/rollups');

class Ledger {
  constructor(db) { this.db = db; }

  // ---------- settings ----------
  settings() {
    const o = {};
    for (const r of this.db.prepare('SELECT key, value FROM settings').all()) o[r.key] = r.value;
    o.idle_minutes = Number(o.idle_minutes) || 30;
    o.default_account_id = o.default_account_id ? Number(o.default_account_id) : null;
    return o;
  }
  today() { return D.todayISO(); }

  // ---------- accounts ----------
  accounts({ withArchived = true, asOf } = {}) {
    const d = asOf || '9999-12-31';
    return this.db.prepare(`
      SELECT a.*, a.opening_balance
        + IFNULL((SELECT SUM(CASE t.type WHEN 'income' THEN t.amount ELSE -t.amount END) FROM transactions t
                  WHERE t.account_id = a.id AND t.deleted_at IS NULL AND t.date <= ?), 0)
        + IFNULL((SELECT SUM(t.amount) FROM transactions t WHERE t.to_account_id = a.id AND t.type = 'transfer' AND t.deleted_at IS NULL AND t.date <= ?), 0)
        AS balance,
        (SELECT COUNT(*) FROM transactions t WHERE (t.account_id = a.id OR t.to_account_id = a.id) AND t.deleted_at IS NULL) AS tx_count
      FROM accounts a WHERE a.deleted_at IS NULL ${withArchived ? '' : 'AND a.archived = 0'} ORDER BY a.sort, a.id`).all(d, d).map(r => ({ ...r }));
  }

  /** Sum of balances of the given accounts (all when null) at the end of date asOf (inclusive). */
  balanceAt(asOf, accountIds = null) {
    const accs = this.accounts({ asOf });
    return accs.filter(a => !accountIds || accountIds.includes(a.id)).reduce((s, a) => s + a.balance, 0);
  }

  // ---------- categories ----------
  categories() { return this.db.prepare('SELECT * FROM categories WHERE deleted_at IS NULL ORDER BY kind DESC, name').all().map(r => ({ ...r })); }
  categoryMap() { return new Map(this.db.prepare('SELECT * FROM categories').all().map(c => [c.id, { ...c }])); }
  rules() { return this.db.prepare('SELECT * FROM rules WHERE deleted_at IS NULL').all().map(r => ({ ...r })); }

  // ---------- transactions ----------
  rawTransactions({ from = '0000-01-01', to = '9999-12-31', accountIds } = {}) {
    let rows = this.db.prepare('SELECT * FROM transactions WHERE deleted_at IS NULL AND date >= ? AND date <= ? ORDER BY date, id').all(from, to).map(r => ({ ...r }));
    if (accountIds) { const s = new Set(accountIds); rows = rows.filter(t => s.has(t.account_id) || (t.to_account_id && s.has(t.to_account_id))); }
    return rows;
  }

  /**
   * Filtered, sorted transaction list with joined names.
   * f: {from,to,type,account_id,category_id (id or array),q,min,max,tag,source,loan_id,income_source_id,sort,dir,limit,offset,deleted}
   */
  transactions(f = {}) {
    const where = [f.deleted ? 't.deleted_at IS NOT NULL' : 't.deleted_at IS NULL'];
    const args = [];
    if (f.from) { where.push('t.date >= ?'); args.push(f.from); }
    if (f.to) { where.push('t.date <= ?'); args.push(f.to); }
    if (f.type) { where.push('t.type = ?'); args.push(f.type); }
    if (f.account_id) { where.push('(t.account_id = ? OR t.to_account_id = ?)'); args.push(+f.account_id, +f.account_id); }
    const cats = f.category_id == null || f.category_id === '' ? [] : [].concat(f.category_id).flatMap(x => String(x).split(',')).filter(Boolean);
    if (cats.length) {
      const hasNone = cats.includes('none');
      const ids = cats.filter(c => c !== 'none').map(Number).filter(Number.isInteger);
      const parts = [];
      if (ids.length) { parts.push(`t.category_id IN (${ids.map(() => '?').join(',')})`); args.push(...ids); }
      if (hasNone) parts.push('t.category_id IS NULL');
      where.push('(' + parts.join(' OR ') + ')');
    }
    if (f.min != null && f.min !== '') { where.push('t.amount >= ?'); args.push(Number(f.min)); }
    if (f.max != null && f.max !== '') { where.push('t.amount <= ?'); args.push(Number(f.max)); }
    if (f.tag) { where.push("(',' || IFNULL(t.tags,'') || ',') LIKE ?"); args.push('%,' + String(f.tag).toLowerCase().replace(/[%_]/g, '') + ',%'); }
    if (f.source) { where.push('t.source = ?'); args.push(f.source); }
    if (f.loan_id) { where.push('t.loan_id = ?'); args.push(+f.loan_id); }
    if (f.income_source_id) { where.push('t.income_source_id = ?'); args.push(+f.income_source_id); }
    if (f.document_id) { where.push('t.document_id = ?'); args.push(+f.document_id); }
    if (f.ids) { const ids = [].concat(f.ids).map(Number); where.push(`t.id IN (${ids.map(() => '?').join(',') || 'NULL'})`); args.push(...ids); }
    if (f.q) {
      const q = '%' + String(f.q).toLowerCase().replace(/[%_\\]/g, m => '\\' + m) + '%';
      // an amount search like "250" or "1,234.50" also matches the amount (stored in cents)
      const { parseMoney } = require('../lib/money');
      const cents = /^[\s₱p]*[\d,]+(\.\d{1,2})?\s*$/i.test(String(f.q)) ? parseMoney(String(f.q)) : null;
      where.push("(LOWER(IFNULL(t.merchant,'')) LIKE ? ESCAPE '\\' OR LOWER(IFNULL(t.notes,'')) LIKE ? ESCAPE '\\' OR LOWER(IFNULL(t.tags,'')) LIKE ? ESCAPE '\\' OR LOWER(IFNULL(c.name,'')) LIKE ? ESCAPE '\\'" + (cents != null ? ' OR t.amount = ?' : '') + ')');
      args.push(q, q, q, q);
      if (cents != null) args.push(cents);
    }
    const sorts = { date: 't.date', amount: 't.amount', merchant: "LOWER(IFNULL(t.merchant,''))", category: "LOWER(IFNULL(c.name,''))", account: 'LOWER(a.name)', type: 't.type', created: 't.created_at' };
    const sortCol = sorts[f.sort] || 't.date';
    const dir = f.dir === 'asc' ? 'ASC' : 'DESC';
    const base = `FROM transactions t JOIN accounts a ON a.id = t.account_id LEFT JOIN accounts a2 ON a2.id = t.to_account_id LEFT JOIN categories c ON c.id = t.category_id
      LEFT JOIN income_sources s ON s.id = t.income_source_id LEFT JOIN loans l ON l.id = t.loan_id WHERE ${where.join(' AND ')}`;
    const total = this.db.prepare(`SELECT COUNT(*) n, IFNULL(SUM(CASE WHEN t.type='income' THEN t.amount END),0) inc, IFNULL(SUM(CASE WHEN t.type='expense' THEN t.amount END),0) exp,
      IFNULL(SUM(CASE WHEN t.type='transfer' THEN t.amount END),0) trf ${base}`).get(...args);
    const limit = Math.min(Math.max(Number(f.limit) || 100, 1), 10000);
    const offset = Math.max(Number(f.offset) || 0, 0);
    const rows = this.db.prepare(`SELECT t.*, a.name AS account_name, a2.name AS to_account_name, c.name AS category_name, c.color AS category_color, c.icon AS category_icon,
      s.name AS income_source_name, l.name AS loan_name, (SELECT title FROM documents dd WHERE dd.id = t.document_id) AS document_title ${base} ORDER BY ${sortCol} ${dir}, t.id ${dir} LIMIT ? OFFSET ?`).all(...args, limit, offset).map(r => ({ ...r }));
    if (f.account_id && !f.deleted) {
      const acc = this.db.prepare('SELECT opening_balance FROM accounts WHERE id = ?').get(+f.account_id);
      const all = this.rawTransactions({ accountIds: [+f.account_id] });
      const run = R.runningBalance(all, +f.account_id, acc ? acc.opening_balance : 0);
      for (const r of rows) r.running_balance = run.get(r.id) ?? null;
    }
    return { rows, total: total.n, sums: { income: total.inc, expense: total.exp, transfer: total.trf, net: total.inc - total.exp }, limit, offset };
  }

  tags() {
    const set = new Map();
    for (const r of this.db.prepare("SELECT tags FROM transactions WHERE deleted_at IS NULL AND tags IS NOT NULL AND tags <> ''").all())
      for (const t of r.tags.split(',')) set.set(t, (set.get(t) || 0) + 1);
    return [...set.entries()].sort((a, b) => b[1] - a[1]).map(([tag, count]) => ({ tag, count }));
  }

  // ---------- summary / rollups ----------
  summary({ from, to }) {
    const txns = this.rawTransactions({ from, to });
    const tot = R.totals(txns);
    const cats = this.categoryMap();
    const decorate = (list) => list.map(x => ({ ...x, name: cats.get(x.category_id)?.name || 'Uncategorized', color: cats.get(x.category_id)?.color || '#71717a', icon: cats.get(x.category_id)?.icon }));
    return {
      from, to, ...tot, count: txns.filter(t => t.type !== 'transfer').length,
      byCategory: decorate(R.byCategory(txns, 'expense')), incomeByCategory: decorate(R.byCategory(txns, 'income')),
      bySource: this.incomeBySource(txns),
    };
  }

  incomeBySource(txns) {
    const srcs = new Map(this.db.prepare('SELECT id, name FROM income_sources').all().map(s => [s.id, s.name]));
    const m = new Map();
    for (const t of txns) if (t.type === 'income') { const k = t.income_source_id || 0; m.set(k, (m.get(k) || 0) + t.amount); }
    return [...m.entries()].map(([id, amount]) => ({ income_source_id: id || null, name: id ? srcs.get(id) || 'Unknown' : 'No source', amount })).sort((a, b) => b.amount - a.amount);
  }

  monthly({ fromKey, toKey }) {
    const range = { from: D.monthRange(fromKey).from, to: D.monthRange(toKey).to };
    return R.monthly(this.rawTransactions(range), fromKey, toKey);
  }

  /** End-of-month net worth series (accounts only + loans as of each month end). */
  netWorthSeries(fromKey, toKey) {
    return D.monthsBetween(fromKey, toKey).map(k => {
      const end = D.monthRange(k).to;
      const assets = this.balanceAt(end);
      const loans = this.loans({ today: end, asOf: end });
      const recv = loans.filter(l => l.direction === 'owed').reduce((s, l) => s + l.status.balance, 0);
      const pay = loans.filter(l => l.direction === 'owe').reduce((s, l) => s + l.status.balance, 0);
      return { month: k, accounts: assets, net_worth: assets + recv - pay };
    });
  }

  netWorth(today = this.today()) {
    const accs = this.accounts();
    const loans = this.loans({ today });
    const accountsTotal = accs.reduce((s, a) => s + a.balance, 0);
    const receivable = loans.filter(l => l.direction === 'owed').reduce((s, l) => s + l.status.balance, 0);
    const payable = loans.filter(l => l.direction === 'owe').reduce((s, l) => s + l.status.balance, 0);
    const assets = accs.filter(a => a.balance > 0).reduce((s, a) => s + a.balance, 0) + receivable;
    const liabilities = accs.filter(a => a.balance < 0).reduce((s, a) => s - a.balance, 0) + payable;
    return { accountsTotal, receivable, payable, assets, liabilities, netWorth: accountsTotal + receivable - payable };
  }

  // ---------- budgets ----------
  budgetFor(categoryId, month) {
    return this.db.prepare('SELECT * FROM budgets WHERE deleted_at IS NULL AND category_id = ? AND (month = ? OR month IS NULL) ORDER BY month IS NULL LIMIT 1').get(categoryId, month);
  }

  budgets(month) {
    const { from, to } = D.monthRange(month);
    const rows = this.db.prepare(`SELECT b.*, c.name AS category_name, c.color, c.icon FROM budgets b JOIN categories c ON c.id = b.category_id
      WHERE b.deleted_at IS NULL AND c.deleted_at IS NULL AND (b.month = ? OR (b.month IS NULL AND NOT EXISTS
        (SELECT 1 FROM budgets b2 WHERE b2.category_id = b.category_id AND b2.month = ? AND b2.deleted_at IS NULL))) ORDER BY c.name`).all(month, month).map(r => ({ ...r }));
    const spentQ = this.db.prepare("SELECT IFNULL(SUM(amount),0) s FROM transactions WHERE deleted_at IS NULL AND type = 'expense' AND category_id = ? AND date >= ? AND date <= ?");
    for (const b of rows) {
      b.spent = spentQ.get(b.category_id, from, to).s;
      b.remaining = b.amount - b.spent;
      b.pct = b.amount ? b.spent / b.amount : (b.spent ? 1 : 0);
      b.repeats = b.month == null;
    }
    const total = rows.reduce((s, b) => s + b.amount, 0);
    const spent = rows.reduce((s, b) => s + b.spent, 0);
    const allSpent = this.db.prepare("SELECT IFNULL(SUM(amount),0) s FROM transactions WHERE deleted_at IS NULL AND type = 'expense' AND date >= ? AND date <= ?").get(from, to).s;
    return { month, rows, total, spent, remaining: total - spent, unbudgetedSpent: allSpent - spent };
  }

  // ---------- loans ----------
  loanPayments(loanId) {
    return this.db.prepare('SELECT * FROM loan_payments WHERE loan_id = ? AND deleted_at IS NULL ORDER BY date, id').all(loanId).map(r => ({ ...r }));
  }

  loans({ today = this.today(), asOf, withDeleted = false } = {}) {
    const rows = this.db.prepare(`SELECT * FROM loans ${withDeleted ? '' : 'WHERE deleted_at IS NULL'} ORDER BY start_date, id`).all().map(r => ({ ...r }));
    return rows.filter(l => !asOf || l.start_date <= asOf).map(l => {
      let pays = this.loanPayments(l.id);
      if (asOf) pays = pays.filter(p => p.date <= asOf);
      return { ...l, status: L.status(l, pays, today) };
    });
  }

  loan(id, today = this.today()) {
    const l = this.db.prepare('SELECT * FROM loans WHERE id = ?').get(id);
    if (!l) return null;
    const pays = this.loanPayments(l.id);
    const st = L.status(l, pays, today);
    const byId = new Map(st.payments.map(p => [p.id, p]));
    return { ...l, status: st, schedule: L.schedule(l), payments: pays.map(p => ({ ...p, ...(byId.get(p.id) || {}) })) };
  }

  // ---------- income sources ----------
  incomeSources() { return this.db.prepare('SELECT * FROM income_sources WHERE deleted_at IS NULL ORDER BY id').all().map(r => ({ ...r })); }

  sourceIncome(sourceId) {
    return this.db.prepare("SELECT id, date, amount FROM transactions WHERE deleted_at IS NULL AND type = 'income' AND income_source_id = ? ORDER BY date").all(sourceId).map(r => ({ ...r }));
  }
  expenses(from, to) {
    return this.db.prepare("SELECT id, date, amount FROM transactions WHERE deleted_at IS NULL AND type = 'expense' AND date >= ? AND date <= ?").all(from, to).map(r => ({ ...r }));
  }

  /** Per-source expected vs received for a range, plus the allowance cycle. */
  incomeStatus({ from, to, today = this.today() }) {
    const out = [];
    for (const src of this.incomeSources()) {
      const txns = this.sourceIncome(src.id);
      const scheduled = src.frequency !== 'none' && src.start_date;
      const evr = scheduled ? S.expectedVsReceived(src, txns, from, to, today)
        : { occurrences: [], expectedTotal: 0, expectedToDate: 0, receivedTotal: txns.filter(t => t.date >= from && t.date <= to).reduce((s, t) => s + t.amount, 0), outstanding: 0 };
      let cycle = null;
      if (scheduled) {
        const start = D.addDays(today, -400);
        cycle = S.allowanceCycle(src, txns, this.expenses(start, today), today);
      }
      out.push({ ...src, ...evr, cycle, next_date: scheduled ? S.nextAfter(src, D.addDays(today, -1)) : null });
    }
    return out;
  }

  primaryAllowance() {
    return this.incomeSources().find(s => s.name.toLowerCase() === 'allowance') || null;
  }

  // ---------- goals ----------
  goals() {
    const goals = this.db.prepare('SELECT * FROM goals WHERE deleted_at IS NULL ORDER BY id').all().map(r => ({ ...r }));
    const accs = new Map(this.accounts().map(a => [a.id, a]));
    const contrib = this.db.prepare('SELECT IFNULL(SUM(amount),0) s FROM goal_contributions WHERE goal_id = ? AND deleted_at IS NULL');
    for (const g of goals) {
      g.saved = g.account_id && accs.has(g.account_id) ? Math.max(0, accs.get(g.account_id).balance) : contrib.get(g.id).s;
      g.linked_account_name = g.account_id ? accs.get(g.account_id)?.name : null;
      g.remaining = Math.max(0, g.target - g.saved);
      g.pct = Math.min(1, g.saved / g.target);
      if (g.target_date && g.remaining > 0) {
        const months = Math.max(1, D.wholeMonthsBetween(this.today(), g.target_date) + 1);
        g.monthly_needed = Math.ceil(g.remaining / months);
      }
    }
    return goals;
  }

  goalContributions(goalId) {
    return this.db.prepare('SELECT * FROM goal_contributions WHERE goal_id = ? AND deleted_at IS NULL ORDER BY date DESC, id DESC').all(goalId).map(r => ({ ...r }));
  }

  // ---------- recurring & upcoming ----------
  recurring() {
    return this.db.prepare(`SELECT r.*, a.name AS account_name, c.name AS category_name FROM recurring r LEFT JOIN accounts a ON a.id = r.account_id
      LEFT JOIN categories c ON c.id = r.category_id WHERE r.deleted_at IS NULL ORDER BY r.next_date`).all().map(r => ({ ...r }));
  }

  upcoming(today = this.today(), days = 30) {
    const until = D.addDays(today, days);
    const items = [];
    for (const r of this.recurring()) {
      if (!r.active || !r.next_date || r.next_date > until) continue;
      items.push({ kind: 'recurring', id: r.id, name: r.name, date: r.next_date, amount: r.amount, type: r.type, overdue: r.next_date < today, mode: r.mode });
    }
    for (const l of this.loans({ today })) {
      const st = l.status;
      if (!st.nextDueDate || st.balance <= 0 || st.nextDueDate > until) continue;
      items.push({ kind: 'loan', id: l.id, name: l.name, date: st.nextDueDate, amount: st.nextDueAmount, type: l.direction === 'owe' ? 'expense' : 'income', overdue: st.nextDueDate < today, overdue_amount: st.overdueAmount, direction: l.direction });
    }
    for (const s of this.incomeSources()) {
      if (s.frequency === 'none' || !s.start_date || s.mode === 'off') continue;
      const txns = this.sourceIncome(s.id);
      const evr = S.expectedVsReceived(s, txns, D.addDays(today, -14), until, today);
      for (const o of evr.occurrences) {
        if (o.status === 'received') continue;
        items.push({ kind: 'income', id: s.id, name: s.name, date: o.date, amount: s.expected_amount || 0, type: 'income', overdue: o.date < today, status: o.status, received: o.received });
      }
    }
    return items.sort((a, b) => a.date.localeCompare(b.date));
  }

  // ---------- audit ----------
  history({ limit = 200, offset = 0, entity } = {}) {
    const args = [];
    let where = '1=1';
    if (entity) { where += ' AND entity = ?'; args.push(entity); }
    return this.db.prepare(`SELECT * FROM audit WHERE ${where} ORDER BY id DESC LIMIT ? OFFSET ?`).all(...args, Math.min(+limit || 200, 1000), +offset || 0).map(r => ({ ...r }));
  }

  trash() {
    const out = [];
    const q = (entity, label, sql) => { for (const r of this.db.prepare(sql).all()) out.push({ entity, label, ...r }); };
    q('transactions', 'Transaction', "SELECT id, deleted_at, date, amount, type, IFNULL(merchant,'') AS name FROM transactions WHERE deleted_at IS NOT NULL");
    q('accounts', 'Account', 'SELECT id, deleted_at, name FROM accounts WHERE deleted_at IS NOT NULL');
    q('categories', 'Category', 'SELECT id, deleted_at, name FROM categories WHERE deleted_at IS NOT NULL');
    q('loans', 'Loan', 'SELECT id, deleted_at, name, principal AS amount FROM loans WHERE deleted_at IS NOT NULL');
    q('loan_payments', 'Loan payment', 'SELECT id, deleted_at, date, amount FROM loan_payments WHERE deleted_at IS NOT NULL');
    q('budgets', 'Budget', "SELECT b.id, b.deleted_at, IFNULL(b.month,'every month') AS date, b.amount, c.name FROM budgets b JOIN categories c ON c.id = b.category_id WHERE b.deleted_at IS NOT NULL");
    q('goals', 'Goal', 'SELECT id, deleted_at, name, target AS amount FROM goals WHERE deleted_at IS NOT NULL');
    q('goal_contributions', 'Goal contribution', 'SELECT id, deleted_at, date, amount FROM goal_contributions WHERE deleted_at IS NOT NULL');
    q('recurring', 'Recurring item', 'SELECT id, deleted_at, name, amount FROM recurring WHERE deleted_at IS NOT NULL');
    q('income_sources', 'Income source', 'SELECT id, deleted_at, name FROM income_sources WHERE deleted_at IS NOT NULL');
    q('rules', 'Rule', 'SELECT id, deleted_at, pattern AS name FROM rules WHERE deleted_at IS NOT NULL');
    q('templates', 'Template', 'SELECT id, deleted_at, name FROM templates WHERE deleted_at IS NOT NULL');
    q('documents', 'Document', 'SELECT id, deleted_at, title AS name FROM documents WHERE deleted_at IS NOT NULL');
    q('import_mappings', 'Import mapping', 'SELECT id, deleted_at, name FROM import_mappings WHERE deleted_at IS NOT NULL');
    return out.sort((a, b) => b.deleted_at.localeCompare(a.deleted_at));
  }
}

module.exports = { Ledger };
