'use strict';
// Chat command service. Parsing is done by "providers" (currently only the local parser).
// A provider is { name, parse(text, ctx) -> intent | null }. An AI backend could be added to
// PROVIDERS later; its intents go through the same plan/execute path and the same validation.
const { parseCommand, EXAMPLES } = require('../lib/chatparse');
const { formatCents } = require('../lib/money');
const D = require('../lib/dates');
const S = require('../lib/schedule');
const { bad, HttpError } = require('./validate');

const PROVIDERS = [{ name: 'local', parse: parseCommand }];

const WRITE_INTENTS = new Set(['add_transaction', 'transfer', 'loan_payment', 'set_budget', 'delete_last', 'undo']);
const DOC_INTENTS = new Set(['doc_edit', 'doc_file', 'doc_import', 'doc_open']);
const C = require('../lib/docclassify');

class Chat {
  constructor(deps) {
    this.ledger = deps.ledger; this.finance = deps.finance; this.repo = deps.repo;
    Object.defineProperty(this, 'documents', { get: () => deps.documents }); // created after the chat service
    Object.defineProperty(this, 'bills', { get: () => deps.bills });
  }

  money(c) { return formatCents(c, { symbol: this.ledger.settings().currency_symbol || '₱' }); }
  dateLabel(iso) { const t = D.todayISO(); if (iso === t) return 'today'; if (iso === D.addDays(t, -1)) return 'yesterday'; return D.formatDate(iso, 'ddd, MMM D, YYYY'); }

  context(today = D.todayISO()) {
    return {
      today,
      accounts: this.ledger.accounts().filter(a => !a.archived).map(a => ({ id: a.id, name: a.name, kind: a.kind })),
      categories: this.ledger.categories().map(c => ({ id: c.id, name: c.name, kind: c.kind })),
      rules: this.ledger.rules(),
      loans: this.ledger.loans({ today }).map(l => ({ id: l.id, name: l.name, counterparty: l.counterparty, direction: l.direction })),
      sources: this.ledger.incomeSources().map(s => ({ id: s.id, name: s.name, expected_amount: s.expected_amount, account_id: s.account_id })),
      defaultAccountId: this.finance.defaultAccountId(),
    };
  }

  parse(text, today) {
    const ctx = this.context(today);
    for (const p of PROVIDERS) {
      const r = p.parse(text, ctx);
      if (r && r.intent !== 'unknown') return { ...r, parser: p.name };
    }
    return parseCommand(text, ctx);
  }

  /** Turn text into an answer (reads) or a confirmation card (writes). Nothing is written here. */
  async plan(text, today = D.todayISO()) {
    if (typeof text !== 'string' || !text.trim()) throw bad('Type a command');
    if (text.length > 500) throw bad('That message is too long');
    const intent = this.parse(text, today);
    if (DOC_INTENTS.has(intent.intent)) return this.docPlan(intent, today);
    if (String(intent.intent).startsWith('bills_')) return this.billsPlan(intent, today);
    if (WRITE_INTENTS.has(intent.intent)) return this.confirmCard(intent);
    return this.answer(intent, today);
  }

  name(entity, id) { if (!id) return '—'; const r = this.repo.get(entity, id, { withDeleted: true }); return r ? r.name : '—'; }

  confirmCard(it) {
    switch (it.intent) {
      case 'add_transaction': {
        if (!it.account_id) return { kind: 'answer', text: 'Add an account first (Accounts page), then try again.' };
        const rows = [['Type', it.type === 'income' ? 'Income' : 'Expense'], ['Amount', this.money(it.amount)], ['Date', this.dateLabel(it.date)],
          [it.type === 'income' ? 'To account' : 'From account', this.name('accounts', it.account_id)], ['Category', this.name('categories', it.category_id)]];
        if (it.merchant) rows.push([it.type === 'income' ? 'From' : 'Merchant', it.merchant]);
        if (it.income_source_id) rows.push(['Income source', this.name('income_sources', it.income_source_id)]);
        if (it.note === 'expected amount') rows.push(['Note', 'Using the expected amount']);
        const dups = this.finance.findDuplicates({ date: it.date, amount: it.amount, type: it.type, merchant: it.merchant });
        return { kind: 'confirm', title: it.type === 'income' ? 'Add income' : 'Add expense', rows, warning: dups.length ? 'A transaction with the same date, amount and description already exists.' : null, action: strip(it) };
      }
      case 'transfer':
        return { kind: 'confirm', title: 'Transfer', rows: [['Amount', this.money(it.amount)], ['From', this.name('accounts', it.account_id)], ['To', this.name('accounts', it.to_account_id)], ['Date', this.dateLabel(it.date)]], action: strip(it) };
      case 'loan_payment': {
        const l = this.ledger.loan(it.loan_id);
        const accId = it.account_id || l.account_id || this.finance.defaultAccountId();
        const rows = [['Loan', l.name], ['Amount', this.money(it.amount)], ['Date', this.dateLabel(it.date)],
          [l.direction === 'owe' ? 'Paid from' : 'Received into', accId ? this.name('accounts', accId) : 'Not linked to an account'],
          ['Balance after', this.money(Math.max(0, l.status.balance - it.amount))]];
        return { kind: 'confirm', title: l.direction === 'owe' ? 'Record loan payment' : 'Record repayment received', rows, warning: it.amount > l.status.balance ? `This is more than the remaining balance (${this.money(l.status.balance)}).` : null, action: { ...strip(it), account_id: accId } };
      }
      case 'set_budget': {
        const cur = this.ledger.budgetFor(it.category_id, it.month || D.todayISO().slice(0, 7));
        return { kind: 'confirm', title: 'Set budget', rows: [['Category', this.name('categories', it.category_id)], ['Amount', this.money(it.amount) + ' per month'], ['Applies to', it.month ? D.monthLabel(it.month) : 'Every month'], ['Current', cur ? this.money(cur.amount) : 'None']], action: strip(it) };
      }
      case 'delete_last': {
        const t = this.repo.db.prepare('SELECT * FROM transactions WHERE deleted_at IS NULL ORDER BY created_at DESC, id DESC LIMIT 1').get();
        if (!t) return { kind: 'answer', text: 'There are no transactions to delete.' };
        return { kind: 'confirm', title: 'Delete last transaction', danger: true, rows: [['Date', this.dateLabel(t.date)], ['Amount', this.money(t.amount)], ['Type', t.type], ['Description', t.merchant || '—']], action: { intent: 'delete_last', id: t.id } };
      }
      case 'undo': {
        const a = this.repo.db.prepare("SELECT batch, summary, ts FROM audit WHERE undone = 0 AND batch IS NOT NULL AND action IN ('create','update','delete','restore') ORDER BY id DESC LIMIT 1").get();
        if (!a) return { kind: 'answer', text: 'There is nothing to undo.' };
        const n = this.repo.db.prepare("SELECT COUNT(*) n FROM audit WHERE batch = ? AND undone = 0 AND action IN ('create','update','delete','restore')").get(a.batch).n;
        return { kind: 'confirm', title: 'Undo', rows: [['Last change', a.summary || 'Change'], ['Changes', String(n)]], action: { intent: 'undo', batch: a.batch } };
      }
    }
    throw bad('Unsupported');
  }

  /** Apply a confirmed action. Everything is re-validated by the finance layer. */
  async execute(action, ctx) {
    if (action && action.intent === 'doc_edit') {
      const r = await this.documents.applyAction(Number(action.document_id), action.action, action.opts || {}, action.base_version, ctx);
      const d = this.documents.get(Number(action.document_id));
      return { kind: 'done', text: `Saved as version ${r.version.version_no} of ${d.title}. ${r.summary}.`, batch: r.batch, link: `#/documents/${d.id}` };
    }
    if (action && action.intent === 'bills_pay') {
      const r = this.bills.pay(Number(action.item_id), { amount: action.amount, date: action.date }, ctx);
      return { kind: 'done', text: `Marked ${r.row.lender} ${this.money(action.amount)} ${r.row.status === 'paid' ? 'paid' : 'partly paid'}. Recorded as spending in Loans.`, batch: r.batch, link: '#/bills' };
    }
    if (action && action.intent === 'bills_split') {
      const r = this.bills.splitApply(action.opts, ctx);
      return { kind: 'done', text: `Split ${r.lender} ${this.money(r.balance)} into ${r.months} monthly bills from ${D.formatDate(r.first, 'MMM D, YYYY')}.`, batch: r.batch, link: '#/bills' };
    }
    if (action && action.intent === 'bills_set_balance') {
      const r = this.bills.setDebtBalance(action.lender || action.provider, action.balance, ctx);
      return { kind: 'done', text: `${r.row.lender} balance set to ${this.money(action.balance)}.`, batch: r.batch, link: '#/bills' };
    }
    if (action && action.intent === 'doc_file') {
      const r = await this.documents.fileAll(null, ctx);
      return { kind: 'done', text: `Filed ${r.moves.length} document${r.moves.length === 1 ? '' : 's'}.`, batch: r.batch, link: '#/documents' };
    }
    if (!action || !WRITE_INTENTS.has(action.intent)) throw bad('Unknown action');
    switch (action.intent) {
      case 'add_transaction': {
        const r = this.finance.createTransaction({
          date: action.date, type: action.type, amount: action.amount, account_id: action.account_id, category_id: action.category_id,
          merchant: action.merchant, income_source_id: action.income_source_id, source: 'chat',
        }, ctx);
        return { kind: 'done', text: `Added ${action.type} of ${this.money(r.row.amount)}${r.row.merchant ? ' · ' + r.row.merchant : ''}.`, batch: r.batch, id: r.row.id };
      }
      case 'transfer': {
        const r = this.finance.createTransaction({ date: action.date, type: 'transfer', amount: action.amount, account_id: action.account_id, to_account_id: action.to_account_id, source: 'chat', merchant: 'Transfer' }, ctx);
        return { kind: 'done', text: `Moved ${this.money(r.row.amount)} from ${this.name('accounts', r.row.account_id)} to ${this.name('accounts', r.row.to_account_id)}.`, batch: r.batch };
      }
      case 'loan_payment': {
        const r = this.finance.recordLoanPayment(action.loan_id, { date: action.date, amount: action.amount, account_id: action.account_id || null }, ctx);
        const l = this.ledger.loan(action.loan_id);
        return { kind: 'done', text: `Recorded ${this.money(r.row.amount)} for ${l.name}. Remaining balance: ${this.money(l.status.balance)}.`, batch: r.batch };
      }
      case 'set_budget': {
        const r = this.finance.setBudget({ category_id: action.category_id, month: action.month || null, amount: action.amount }, ctx);
        return { kind: 'done', text: `${this.name('categories', action.category_id)} budget set to ${this.money(action.amount)}${action.month ? ' for ' + D.monthLabel(action.month) : ' per month'}.`, batch: r.batch };
      }
      case 'delete_last': {
        const r = this.finance.deleteTransaction(action.id, ctx);
        return { kind: 'done', text: `Deleted ${r.row.merchant || 'the transaction'} (${this.money(r.row.amount)}). It is in the Trash.`, batch: r.batch };
      }
      case 'undo': {
        const r = this.repo.undoBatch(action.batch, ctx);
        return { kind: 'done', text: `Undone: ${r.summary || 'last change'}.`, batch: null };
      }
    }
    throw new HttpError(400, 'Unknown action');
  }

  /** Find the document a chat command refers to. */
  resolveDoc(ref = {}, opts = {}) { return this.resolveDocs(ref, opts)[0] || null; }

  /** Candidate documents, best first. */
  resolveDocs(ref = {}, { editable = false } = {}) {
    let docs = this.repo.db.prepare('SELECT id, title, original_name, kind, class, period, created_at, updated_at FROM documents WHERE deleted_at IS NULL ORDER BY created_at DESC, id DESC').all().map(r => ({ ...r }));
    if (editable) docs = docs.filter(d => d.kind === 'docx');
    if (!docs.length) return [];
    if (ref.name) {
      const n = ref.name.toLowerCase();
      const hit = docs.filter(d => n.endsWith(d.original_name.toLowerCase()) || n.endsWith(d.title.toLowerCase()))
        .concat(docs.filter(d => d.original_name.toLowerCase().includes(n.split(/\s+/).pop().replace(/\.[a-z]+$/, ''))));
      if (hit.length) return [...new Set(hit)];
    }
    let c = docs;
    if (ref.class) c = c.filter(d => d.class === ref.class);
    // a month matches documents of that month first, then documents covering the whole year
    if (ref.period) c = [...c.filter(d => d.period === ref.period), ...c.filter(d => d.period && d.period.length === 4 && ref.period.startsWith(d.period))];
    if (c.length) return c;
    if (ref.latest || (!ref.class && !ref.period && !ref.name)) return docs;
    return [];
  }

  billsPlan(it, today) {
    const m = (c) => this.money(c);
    const P = require('../lib/billsplan');
    const plan = this.bills.plan(today);
    const items = plan.months.flatMap(x => x.weeks.flatMap(w => w.items));
    const left = (i) => P.remaining(i);
    const name = it.lender || it.provider;
    const mine = (i) => (it.lender ? i.lender === it.lender : it.provider ? (i.provider || '').toLowerCase() === it.provider.toLowerCase() : true);
    if (!items.length && it.intent !== 'bills_export') return { kind: 'answer', text: 'No bills yet. Upload your bills document under Documents and import it into the Bills plan.', link: '#/bills' };
    switch (it.intent) {
      case 'bills_export': {
        const label = it.format === 'pdf' ? 'PDF' : 'spreadsheet (.xlsx)';
        return { kind: 'file', text: `Your bills plan as a ${label} is ready.`, url: `/api/bills/export?format=${it.format}`, filename: `bills-plan.${it.format}` };
      }
      case 'bills_due': {
        const wk = Math.min(5, Math.ceil(Number(today.slice(8, 10)) / 7));
        let range;
        if (it.range === 'today') range = { from: today, to: today, label: 'today' };
        else if (it.range === 'this_month') range = { ...D.monthRange(today.slice(0, 7)), label: 'this month' };
        else if (it.range === 'next_week') { const r = P.weekRange(today.slice(0, 7), Math.min(5, wk + 1)); range = { ...r, label: 'next week' }; if (wk === 5) { const nm = D.monthKey(D.addMonths(today.slice(0, 7) + '-01', 1)); range = { ...P.weekRange(nm, 1), label: 'next week' }; } }
        else range = { ...P.weekRange(today.slice(0, 7), wk), label: 'this week' };
        const due = items.filter(i => left(i) > 0 && i.due_date >= range.from && i.due_date <= range.to);
        const over = items.filter(i => left(i) > 0 && i.due_date < today);
        const tail = over.length ? ` Also overdue: ${over.length} bill${over.length === 1 ? '' : 's'}, ${m(over.reduce((s, i) => s + left(i), 0))}.` : '';
        if (!due.length) {
          const next = plan.summary.nextBill;
          return { kind: 'answer', text: `No bills due ${range.label} (${D.formatDate(range.from, 'MMM D')}–${D.formatDate(range.to, 'MMM D')}).${next ? ` Next: ${next.lender} ${m(next.amount)} on ${D.formatDate(next.due_date, 'MMM D')}.` : ''}${tail}`, link: '#/bills' };
        }
        return { kind: 'answer', text: `${due.length} bill${due.length === 1 ? '' : 's'} due ${range.label}: ${m(due.reduce((s, i) => s + left(i), 0))}.${tail}`, table: due.map(i => [`${D.formatDate(i.due_date, 'MMM D')} · ${i.lender}${i.status === 'partial' ? ' (part paid)' : ''}`, m(left(i))]), link: '#/bills' };
      }
      case 'bills_short': {
        const all = plan.months.flatMap(x => x.weeks);
        const tw = plan.summary.thisWeek;
        let w = it.next ? all.find(x => x.from > today) : all.find(x => x.current);
        if (!w) {
          const r = tw && tw.result;
          return { kind: 'answer', text: `No bills this week.${r ? ` ${m(r)} carries in from last week.` : ''}`, link: '#/bills' };
        }
        const label = `${D.monthLabel(w.month).split(' ')[0]} week ${w.week}`;
        if (w.result == null) return { kind: 'answer', text: `${label}: bills ${m(w.due)}. No money available set for this week yet; add it on the Bills plan.`, link: '#/bills' };
        const money = `${w.balance != null ? m(w.balance) : 'no balance'}${w.carryIn ? ` + ${m(w.carryIn)} carried in` : ''}`;
        return { kind: 'answer', text: w.result < 0 ? `${label}: you are short ${m(-w.result)} (bills ${m(w.due)}, money ${money}).` : `${label}: not short. ${m(w.result)} left after bills of ${m(w.due)} (money ${money}).`, link: '#/bills' };
      }
      case 'bills_owed': {
        const ls = plan.lenders.filter(l => (it.lender ? l.lender === it.lender : (l.provider || '').toLowerCase() === (it.provider || '').toLowerCase()));
        if (!ls.length) return { kind: 'answer', text: `No ${name} bills in your plan.` };
        const total = ls.reduce((s, l) => s + l.remaining, 0);
        const debts = this.bills.debts().filter(d => ls.some(l => l.lender === d.lender) && d.current_balance != null);
        return { kind: 'answer', text: `You still owe ${name} ${m(total)} in planned bills.${debts.length ? ' Current balance you set: ' + debts.map(d => `${d.lender} ${m(d.current_balance)}`).join(', ') + '.' : ''}`,
          table: ls.map(l => [`${l.lender}${l.payoffMonth ? ' · done ' + D.monthLabel(l.payoffMonth) : ''}`, m(l.remaining)]), link: '#/bills' };
      }
      case 'bills_pay': {
        const it2 = this.bills.findForPayment({ lender: it.lender, provider: it.lender ? null : it.provider, amount: it.amount }, today);
        if (!it2) return { kind: 'answer', text: `I found no unpaid ${name} bill of ${m(it.amount)}. Open the Bills plan to pick it.`, link: '#/bills' };
        const leftAmt = left(it2);
        const amount = Math.min(it.amount, leftAmt);
        return { kind: 'confirm', title: 'Mark bill paid', rows: [['Bill', `${it2.lender} ${m(it2.amount)}`], ['Due', D.formatDate(it2.due_date, 'ddd, MMM D, YYYY') + (it2.due_date < today ? ' (overdue)' : '')], ['Paying', m(amount) + (amount < leftAmt ? ` of ${m(leftAmt)}` : '')], ['Recorded as', 'Spending, Loans category']],
          action: { intent: 'bills_pay', item_id: it2.id, amount, date: it.date || today } };
      }
      case 'bills_split': {
        let p;
        try { p = this.bills.splitPreview({ lender: it.lender || it.provider, months: it.months, balance: it.balance }); } catch (e) { return { kind: 'answer', text: e.message, link: '#/bills' }; }
        const rows = [['Debt', `${p.lender} ${m(p.balance)}`], ...p.rows.slice(0, 6).map(r => [D.formatDate(r.due_date, 'MMM D, YYYY'), m(r.amount)])];
        if (p.rows.length > 6) rows.push(['…', `${p.rows.length - 6} more`]);
        if (p.replaces.length) rows.push(['Replaces', `${p.replaces.length} unpaid ${p.lender} bill${p.replaces.length === 1 ? '' : 's'} from ${D.formatDate(p.first, 'MMM D')}`]);
        return { kind: 'confirm', title: `Split into ${p.months} months`, rows, action: { intent: 'bills_split', opts: { lender: p.lender, months: p.months, balance: p.balance, first: p.first } } };
      }
      case 'bills_set_balance':
        return { kind: 'confirm', title: 'Set debt balance', rows: [['Debt', name], ['New balance', m(it.balance)]], action: { intent: 'bills_set_balance', lender: it.lender, provider: it.provider, balance: it.balance } };
    }
    return { kind: 'answer', text: 'Open the Bills plan to see your bills.', link: '#/bills' };
  }

  async docPlan(it, today) {
    const what = [it.ref?.name, it.ref?.class && C.CLASSES[it.ref.class], it.ref?.period && C.periodLabel(it.ref.period)].filter(Boolean).join(', ');
    if (it.intent === 'doc_file') {
      const r = await this.documents.fileAll(null, {}, { dryRun: true });
      if (!r.moves.length) return { kind: 'answer', text: 'All documents are already filed.', link: '#/documents' };
      return { kind: 'confirm', title: 'File documents', rows: [['Documents', String(r.moves.length)], ...r.moves.slice(0, 5).map(m => [m.title.slice(0, 40), m.to])], action: { intent: 'doc_file' } };
    }
    const candidates = this.resolveDocs(it.ref, { editable: it.intent === 'doc_edit' });
    let d = candidates[0] || null;
    if (!d) return { kind: 'answer', text: `I could not find ${what ? 'a document for ' + what : 'that document'}. Upload it under Documents first.`, link: '#/documents' };
    if (it.intent === 'doc_open') return { kind: 'answer', text: `${d.title} (${C.CLASSES[d.class]}, ${C.periodLabel(d.period)}).`, link: `#/documents/${d.id}` };
    if (it.intent === 'doc_import') {
      const det = await this.documents.detail(d.id);
      if (!det.sources.length) return { kind: 'answer', text: `I found no dates and amounts in ${d.title}.`, link: `#/documents/${d.id}` };
      const n = det.sources.reduce((s, x) => s + x.rows, 0);
      return { kind: 'answer', text: `${d.title} has ${n} row${n === 1 ? '' : 's'} with amounts. Review them before they are saved${it.type ? ` (only ${it.type === 'expense' ? 'expenses' : 'income'} are ticked)` : ''}.`, link: `#/documents/${d.id}?import=${encodeURIComponent(det.sources[0].id)}${it.type ? '&type=' + it.type : ''}` };
    }
    const opts = {};
    if (it.by) opts.by = it.by;
    if (it.dir) opts.dir = it.dir;
    if (it.mode) opts.mode = it.mode;
    if (it.range) { opts.from = it.range.from; opts.to = it.range.to; }
    let p, firstError = null;
    // several documents can match ("my November doc"): use the first one the edit applies to
    for (const cand of candidates.slice(0, 10)) {
      try {
        const r = await this.documents.preview(cand.id, it.action, opts);
        if (!p) { p = r; d = cand; } // remember the first that applies, even if it needs no change
        if (r.changed) { p = r; d = cand; break; }
      } catch (e) { if (!firstError) firstError = `${cand.title}: ${e.message}`; }
    }
    if (!p) return { kind: 'answer', text: firstError || 'That document cannot be edited.', link: `#/documents/${d.id}` };
    if (!p.changed) return { kind: 'answer', text: `${d.title}: nothing to change. ${p.summary}.`, link: `#/documents/${d.id}` };
    const rows = [['Document', d.title], ['Change', p.summary]];
    for (const t of p.tables) for (const ch of (t.changes || []).filter(c => c.before != null && c.after != null).slice(0, 3)) rows.push([String(ch.label || `Row ${ch.row + 1}`).slice(0, 30), `${ch.before || '—'} → ${ch.after}`]);
    rows.push(['Saved as', 'A new version (the old one is kept)']);
    return { kind: 'confirm', title: 'Edit document', rows, link: `#/documents/${d.id}`, action: { intent: 'doc_edit', document_id: d.id, action: it.action, opts, base_version: p.base_version } };
  }

  answer(it, today) {
    const m = c => this.money(c);
    switch (it.intent) {
      case 'empty': return { kind: 'answer', text: 'Type a command, for example "lunch 250".' };
      case 'help': return { kind: 'help', text: 'You can add, ask and change things in plain words. Some examples:', examples: EXAMPLES };
      case 'clarify': return { kind: 'answer', text: it.message };
      case 'unknown': return { kind: 'help', text: it.message + ' Try one of these:', examples: it.examples };
      case 'query_spend': {
        const f = { from: it.range.from, to: it.range.to, type: 'expense', limit: 1 };
        if (it.category_id) f.category_id = it.category_id;
        if (it.account_id) f.account_id = it.account_id;
        if (it.merchant) f.q = it.merchant;
        const r = this.ledger.transactions(f);
        const what = it.category_id ? ` on ${this.name('categories', it.category_id)}` : it.merchant ? ` at ${titleCase(it.merchant)}` : '';
        const where = it.account_id ? ` from ${this.name('accounts', it.account_id)}` : '';
        let extra = '';
        if (!it.category_id && !it.merchant) {
          const top = this.ledger.summary(it.range).byCategory.slice(0, 3).map(c => `${c.name} ${m(c.amount)}`).join(', ');
          if (top) extra = ` Top: ${top}.`;
        }
        const b = it.category_id ? this.ledger.budgetFor(it.category_id, it.range.from.slice(0, 7)) : null;
        if (b && it.range.from.slice(0, 7) === it.range.to.slice(0, 7)) extra += ` Budget ${m(b.amount)}, ${b.amount - r.sums.expense >= 0 ? m(b.amount - r.sums.expense) + ' left' : m(r.sums.expense - b.amount) + ' over'}.`;
        return { kind: 'answer', text: `You spent ${m(r.sums.expense)}${what}${where} ${it.range.label} (${r.total} transaction${r.total === 1 ? '' : 's'}).${extra}` };
      }
      case 'query_income': {
        const f = { from: it.range.from, to: it.range.to, type: 'income', limit: 1 };
        if (it.income_source_id) f.income_source_id = it.income_source_id;
        const r = this.ledger.transactions(f);
        return { kind: 'answer', text: `You received ${m(r.sums.income)}${it.income_source_id ? ' from ' + this.name('income_sources', it.income_source_id) : ''} ${it.range.label}.` };
      }
      case 'query_balance': {
        const accs = this.ledger.accounts();
        if (it.account_id) { const a = accs.find(x => x.id === it.account_id); return { kind: 'answer', text: `${a.name} balance: ${m(a.balance)}.` }; }
        if (!accs.length) return { kind: 'answer', text: 'You have no accounts yet. Add one on the Accounts page.' };
        const total = accs.reduce((s, a) => s + a.balance, 0);
        return { kind: 'answer', text: `Total across accounts: ${m(total)}.`, table: accs.filter(a => !a.archived).map(a => [a.name, m(a.balance)]) };
      }
      case 'net_worth': {
        const nw = this.ledger.netWorth(today);
        return { kind: 'answer', text: `Net worth: ${m(nw.netWorth)}.`, table: [['Accounts', m(nw.accountsTotal)], ['Owed to you', m(nw.receivable)], ['You owe', m(-nw.payable)]] };
      }
      case 'show_loans': {
        let loans = this.ledger.loans({ today });
        if (it.direction) loans = loans.filter(l => l.direction === it.direction);
        if (!loans.length) return { kind: 'answer', text: it.direction === 'owed' ? 'Nobody owes you money right now.' : it.direction === 'owe' ? 'You have no debts recorded.' : 'No loans recorded yet. Add one on the Loans page.' };
        const owe = loans.filter(l => l.direction === 'owe').reduce((s, l) => s + l.status.balance, 0);
        const owed = loans.filter(l => l.direction === 'owed').reduce((s, l) => s + l.status.balance, 0);
        return {
          kind: 'answer', text: `You owe ${m(owe)} in total; others owe you ${m(owed)}.`, link: '#/loans',
          table: loans.map(l => [`${l.name} (${l.direction === 'owe' ? 'you owe' : 'owes you'})`, l.status.balance ? m(l.status.balance) + (l.status.nextDueDate ? ' · next ' + D.formatDate(l.status.nextDueDate, 'MMM D') : '') : 'Paid off']),
        };
      }
      case 'loan_balance': {
        const l = this.ledger.loan(it.loan_id, today);
        const st = l.status;
        if (st.balance === 0 && st.totalPaid > 0) return { kind: 'answer', text: `${l.name} is fully paid${st.payoffDate ? ' (' + this.dateLabel(st.payoffDate) + ')' : ''}.` };
        const who = l.direction === 'owe' ? `You still owe ${l.counterparty} ${m(st.balance)}` : `${l.counterparty} still owes you ${m(st.balance)}`;
        const next = st.nextDueDate ? ` Next due ${this.dateLabel(st.nextDueDate)}: ${m(st.nextDueAmount)}.` : '';
        const od = st.overdueAmount ? ` Overdue: ${m(st.overdueAmount)}.` : '';
        return { kind: 'answer', text: `${who} (paid so far ${m(st.totalPaid)}).${next}${od}`, link: `#/loans/${l.id}` };
      }
      case 'budget_status': {
        const b = this.ledger.budgets(it.month);
        if (it.category_id) {
          const row = b.rows.find(r => r.category_id === it.category_id);
          if (!row) return { kind: 'answer', text: `No budget set for ${this.name('categories', it.category_id)}. Try "set ${this.name('categories', it.category_id).toLowerCase()} budget 5000".` };
          return { kind: 'answer', text: `${row.category_name}: spent ${m(row.spent)} of ${m(row.amount)} in ${D.monthLabel(it.month)} — ${row.remaining >= 0 ? m(row.remaining) + ' left' : m(-row.remaining) + ' over'}.` };
        }
        if (!b.rows.length) return { kind: 'answer', text: 'No budgets yet. Try "set food budget 5000".' };
        return { kind: 'answer', text: `${D.monthLabel(it.month)}: spent ${m(b.spent)} of ${m(b.total)} budgeted.`, table: b.rows.map(r => [r.category_name, `${m(r.spent)} / ${m(r.amount)}`]), link: '#/budgets' };
      }
      case 'recent': {
        const r = this.ledger.transactions({ limit: it.limit, sort: 'date', dir: 'desc' });
        if (!r.rows.length) return { kind: 'answer', text: 'No transactions yet.' };
        return { kind: 'answer', text: `Your last ${r.rows.length} transactions:`, table: r.rows.map(t => [`${D.formatDate(t.date, 'MMM D')} · ${t.merchant || t.category_name || t.type}`, (t.type === 'expense' ? '-' : t.type === 'income' ? '+' : '') + m(t.amount)]), link: '#/transactions' };
      }
      case 'upcoming': {
        const up = this.ledger.upcoming(today, 30);
        if (!up.length) return { kind: 'answer', text: 'Nothing due in the next 30 days.' };
        return { kind: 'answer', text: 'Coming up in the next 30 days:', table: up.slice(0, 12).map(u => [`${D.formatDate(u.date, 'MMM D')} · ${u.name}${u.overdue ? ' (overdue)' : ''}`, m(u.amount)]) };
      }
      case 'summary': {
        const s = this.ledger.summary(it.range);
        return { kind: 'answer', text: `${cap(it.range.label)}: income ${m(s.income)}, spending ${m(s.expense)}, net ${m(s.net)}.` };
      }
      case 'allowance_left': case 'next_allowance': case 'allowance_status': return this.allowanceAnswer(it.intent, today);
      case 'statement': {
        const url = `/api/statements/generate?format=${it.format}&from=${it.range.from}&to=${it.range.to}`;
        const label = { xlsx: 'spreadsheet (.xlsx)', docx: 'Word document (.docx)', pdf: 'PDF' }[it.format];
        return { kind: 'file', text: `Your statement for ${it.range.label} is ready as a ${label}.`, url, filename: `statement-${it.range.from}-to-${it.range.to}.${it.format}` };
      }
    }
    return { kind: 'help', text: "I didn't understand that. Try one of these:", examples: EXAMPLES };
  }

  allowanceAnswer(intent, today) {
    const m = c => this.money(c);
    const src = this.ledger.primaryAllowance();
    if (!src) return { kind: 'answer', text: 'There is no "Allowance" income source. Add one under Income.' };
    if (src.frequency === 'none' || !src.start_date) return { kind: 'answer', text: 'Set your allowance schedule first (Income page → Allowance → how often and when).', link: '#/income' };
    const txns = this.ledger.sourceIncome(src.id);
    const cyc = S.allowanceCycle(src, txns, this.ledger.expenses(D.addDays(today, -400), today), today);
    if (intent === 'next_allowance') {
      if (!cyc.nextDate) return { kind: 'answer', text: 'No upcoming allowance in the schedule.' };
      const days = D.diffDays(today, cyc.nextDate);
      return { kind: 'answer', text: `Your next allowance is ${this.dateLabel(cyc.nextDate)} (in ${days} day${days === 1 ? '' : 's'})${src.expected_amount ? `, expected ${m(src.expected_amount)}` : ''}.` };
    }
    if (intent === 'allowance_status') {
      const range = D.namedRange('this_month', today);
      const e = S.expectedVsReceived(src, txns, range.from, range.to, today);
      return { kind: 'answer', text: `This month: received ${m(e.receivedTotal)} of ${m(e.expectedTotal)} expected allowance.`, table: e.occurrences.map(o => [D.formatDate(o.date, 'ddd, MMM D'), `${o.status}${o.received ? ' · ' + m(o.received) : ''}`]) };
    }
    if (!cyc.received && cyc.spent === 0) return { kind: 'answer', text: `No allowance recorded for the current period yet. Next one: ${cyc.nextDate ? this.dateLabel(cyc.nextDate) : '—'}.` };
    const left = cyc.left;
    const tail = cyc.daysLeft ? ` until ${this.dateLabel(cyc.nextDate)} (${cyc.daysLeft} day${cyc.daysLeft === 1 ? '' : 's'}). ${left > 0 ? `You can spend about ${m(cyc.safeDaily)} a day.` : 'You are over for this period.'}` : '.';
    return { kind: 'answer', text: `${left >= 0 ? 'You have ' + m(left) + ' left' : 'You are ' + m(-left) + ' over'} of this period's allowance (received ${m(cyc.received)}, spent ${m(cyc.spent)})${tail}` };
  }
}

function strip(it) { const { parser, ...rest } = it; void parser; return rest; }
function titleCase(s) { return String(s).replace(/\b[a-z]/g, c => c.toUpperCase()); }
function cap(s) { return s.charAt(0).toUpperCase() + s.slice(1); }

module.exports = { Chat, PROVIDERS };
