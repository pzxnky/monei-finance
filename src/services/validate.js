'use strict';
const { isISODate } = require('../lib/dates');
const { parseMoney, isValidCents } = require('../lib/money');

class HttpError extends Error {
  constructor(status, message, details) { super(message); this.status = status; this.details = details; }
}
const bad = (msg, details) => new HttpError(400, msg, details);

// field spec: [type, options]
const T = {
  text: (o = {}) => ({ t: 'text', max: 200, ...o }),
  cents: (o = {}) => ({ t: 'cents', ...o }),
  date: (o = {}) => ({ t: 'date', ...o }),
  month: (o = {}) => ({ t: 'month', ...o }),
  int: (o = {}) => ({ t: 'int', ...o }),
  real: (o = {}) => ({ t: 'real', ...o }),
  bool: (o = {}) => ({ t: 'bool', ...o }),
  enum: (values, o = {}) => ({ t: 'enum', values, ...o }),
  fk: (table, o = {}) => ({ t: 'fk', table, ...o }),
  json: (o = {}) => ({ t: 'json', ...o }),
  tags: (o = {}) => ({ t: 'tags', ...o }),
};

const FREQ = ['daily', 'weekly', 'biweekly', 'monthly', 'yearly', 'custom'];

const SCHEMAS = {
  accounts: {
    name: T.text({ required: true, max: 60 }), kind: T.enum(['cash', 'bank', 'ewallet', 'credit', 'savings', 'other'], { required: true }),
    opening_balance: T.cents({ default: 0, allowNegative: true }), opening_date: T.date(), color: T.text({ max: 20 }),
    archived: T.bool({ default: 0 }), notes: T.text({ max: 2000 }), sort: T.int({ default: 0 }),
  },
  categories: {
    name: T.text({ required: true, max: 60 }), kind: T.enum(['expense', 'income'], { required: true }), icon: T.text({ max: 40 }), color: T.text({ max: 20 }),
  },
  income_sources: {
    name: T.text({ required: true, max: 60 }), expected_amount: T.cents({ min: 0 }), frequency: T.enum(['none', ...FREQ], { default: 'none' }),
    interval: T.int({ default: 1, min: 1, max: 365 }), start_date: T.date(), anchor_day: T.int({ min: 1, max: 31 }), account_id: T.fk('accounts'),
    category_id: T.fk('categories'), mode: T.enum(['auto', 'remind', 'off'], { default: 'remind' }), last_generated: T.date(), notes: T.text({ max: 2000 }),
  },
  loans: {
    name: T.text({ required: true, max: 80 }), counterparty: T.text({ required: true, max: 80 }), direction: T.enum(['owe', 'owed'], { required: true }),
    principal: T.cents({ required: true, min: 1 }), interest_type: T.enum(['none', 'simple', 'amortized'], { default: 'none' }),
    rate: T.real({ default: 0, min: 0, max: 1000 }), start_date: T.date({ required: true }), term_months: T.int({ min: 1, max: 600 }),
    first_due_date: T.date(), due_date: T.date(), account_id: T.fk('accounts'), notes: T.text({ max: 2000 }),
  },
  loan_payments: {
    loan_id: T.fk('loans', { required: true }), date: T.date({ required: true }), amount: T.cents({ required: true, min: 1 }),
    account_id: T.fk('accounts'), transaction_id: T.int(), notes: T.text({ max: 2000 }),
  },
  recurring: {
    name: T.text({ required: true, max: 80 }), type: T.enum(['income', 'expense', 'transfer'], { required: true }), amount: T.cents({ required: true, min: 1 }),
    account_id: T.fk('accounts', { required: true }), to_account_id: T.fk('accounts'), category_id: T.fk('categories'), merchant: T.text({ max: 120 }),
    frequency: T.enum(FREQ, { required: true }), interval: T.int({ default: 1, min: 1, max: 365 }), start_date: T.date({ required: true }),
    end_date: T.date(), anchor_day: T.int({ min: 1, max: 31 }), next_date: T.date(), mode: T.enum(['auto', 'remind'], { default: 'remind' }),
    active: T.bool({ default: 1 }), notes: T.text({ max: 2000 }),
  },
  transactions: {
    date: T.date({ required: true }), type: T.enum(['income', 'expense', 'transfer'], { required: true }), amount: T.cents({ required: true, min: 1 }),
    account_id: T.fk('accounts', { required: true }), to_account_id: T.fk('accounts'), category_id: T.fk('categories'), merchant: T.text({ max: 120 }),
    notes: T.text({ max: 4000 }), tags: T.tags(), attachment_id: T.fk('attachments', { noDeleted: true }), loan_id: T.fk('loans'), loan_payment_id: T.int(),
    recurring_id: T.int(), income_source_id: T.fk('income_sources'), source: T.text({ default: 'manual', max: 20 }), import_batch: T.text({ max: 60 }),
    document_id: T.fk('documents'), document_ref: T.text({ max: 80 }), bill_item_id: T.int(),
  },
  rules: {
    pattern: T.text({ required: true, max: 80 }), category_id: T.fk('categories', { required: true }), source: T.enum(['user', 'learned', 'default'], { default: 'user' }),
    hits: T.int({ default: 0 }),
  },
  budgets: { category_id: T.fk('categories', { required: true }), month: T.month(), amount: T.cents({ required: true, min: 0 }) },
  goals: {
    name: T.text({ required: true, max: 80 }), target: T.cents({ required: true, min: 1 }), target_date: T.date(), account_id: T.fk('accounts'),
    color: T.text({ max: 20 }), notes: T.text({ max: 2000 }),
  },
  goal_contributions: { goal_id: T.fk('goals', { required: true }), date: T.date({ required: true }), amount: T.cents({ required: true, allowNegative: true, nonZero: true }), notes: T.text({ max: 500 }) },
  templates: { name: T.text({ required: true, max: 80 }), config: T.json({ required: true }) },
  documents: {
    title: T.text({ required: true, max: 200 }), original_name: T.text({ required: true, max: 200 }), kind: T.enum(['docx', 'xlsx', 'csv', 'pdf', 'txt'], { required: true }),
    size: T.int({ default: 0 }), class: T.enum(['statement', 'receipt', 'budget', 'loan', 'allowance', 'notes', 'other'], { default: 'other' }),
    class_source: T.enum(['auto', 'rule', 'owner'], { default: 'auto' }), confidence: T.real({ min: 0, max: 1 }), period: T.text({ max: 7 }),
    period_source: T.enum(['auto', 'owner'], { default: 'auto' }), folder: T.text({ max: 120 }), folder_source: T.enum(['auto', 'owner'], { default: 'auto' }),
    tags: T.tags(), text: T.text({ max: 1000000 }), current_version: T.int(), filed_at: T.text({ max: 40 }),
  },
  document_versions: {
    document_id: T.fk('documents', { required: true }), version_no: T.int({ required: true, min: 1 }), stored_name: T.text({ required: true, max: 80 }),
    size: T.int({ required: true }), sha256: T.text({ max: 64 }), note: T.text({ max: 300 }),
  },
  doc_rules: { pattern: T.text({ required: true, max: 120 }), class: T.enum(['statement', 'receipt', 'budget', 'loan', 'allowance', 'notes', 'other'], { required: true }), source: T.enum(['learned', 'user'], { default: 'learned' }), hits: T.int({ default: 0 }) },
  import_mappings: { name: T.text({ required: true, max: 80 }), signature: T.text({ max: 2000 }), config: T.json({ required: true }) },
  bill_items: {
    lender: T.text({ required: true, max: 60 }), provider: T.text({ max: 40 }), due_date: T.date({ required: true }), amount: T.cents({ required: true, min: 1 }),
    statement_balance: T.cents({ min: 0 }), status: T.enum(['unpaid', 'paid', 'partial'], { default: 'unpaid' }), paid_amount: T.cents({ default: 0, min: 0 }),
    paid_date: T.date(), transaction_id: T.int(), occurrence: T.int({ default: 1, min: 1 }), document_id: T.fk('documents'), source_line: T.int(), note: T.text({ max: 500 }), flags: T.text({ max: 4000 }),
  },
  bill_weeks: { month: T.month({ required: true }), week: T.int({ required: true, min: 1, max: 5 }), balance: T.cents({ allowNegative: true }), balance_source: T.enum(['doc', 'owner', 'allowance'], { default: 'doc' }), doc_info: T.text({ max: 20000 }), notes: T.text({ max: 4000 }) },
  bill_flags: { fkey: T.text({ required: true, max: 400 }), kind: T.text({ required: true, max: 20 }), message: T.text({ required: true, max: 600 }), item_id: T.int(), month: T.text({ max: 7 }), week: T.int(), line: T.int(), document_id: T.int(), resolved: T.bool({ default: 0 }) },
  bill_debts: { lender: T.text({ required: true, max: 60 }), current_balance: T.cents({ min: 0 }), note: T.text({ max: 500 }) },
  bill_notes: { month: T.text({ max: 7 }), kind: T.text({ required: true, max: 20 }), amount: T.cents({ allowNegative: true }), text: T.text({ required: true, max: 500 }), document_id: T.int() },
};

function coerce(field, spec, v, db) {
  if (v === undefined) return undefined;
  if (v === '' && spec.t !== 'text') v = null;
  if (v === null) {
    if (spec.required) throw bad(`${field} is required`);
    return null;
  }
  switch (spec.t) {
    case 'text': {
      const s = String(v).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim();
      if (!s) { if (spec.required) throw bad(`${field} is required`); return null; }
      if (s.length > spec.max) throw bad(`${field} is too long (max ${spec.max})`);
      return s;
    }
    case 'cents': {
      let c;
      if (typeof v === 'number') { if (!Number.isInteger(v)) throw bad(`${field} must be whole cents`); c = v; }
      else { c = parseMoney(v); if (c == null) throw bad(`${field} is not a valid amount`); }
      if (!isValidCents(c)) throw bad(`${field} is out of range`);
      if (spec.min != null && c < spec.min) throw bad(`${field} must be at least ${spec.min / 100}`);
      if (!spec.allowNegative && spec.min == null && c < 0) throw bad(`${field} cannot be negative`);
      if (spec.nonZero && c === 0) throw bad(`${field} cannot be zero`);
      return c;
    }
    case 'date': if (!isISODate(String(v))) throw bad(`${field} must be a date (YYYY-MM-DD)`); return String(v);
    case 'month': if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(String(v))) throw bad(`${field} must be YYYY-MM`); return String(v);
    case 'int': {
      const n = typeof v === 'number' ? v : Number(v);
      if (!Number.isInteger(n)) throw bad(`${field} must be a whole number`);
      if (spec.min != null && n < spec.min) throw bad(`${field} must be at least ${spec.min}`);
      if (spec.max != null && n > spec.max) throw bad(`${field} must be at most ${spec.max}`);
      return n;
    }
    case 'real': {
      const n = Number(v);
      if (!Number.isFinite(n)) throw bad(`${field} must be a number`);
      if (spec.min != null && n < spec.min) throw bad(`${field} must be at least ${spec.min}`);
      if (spec.max != null && n > spec.max) throw bad(`${field} must be at most ${spec.max}`);
      return n;
    }
    case 'bool': return v === true || v === 1 || v === '1' || v === 'true' || v === 'on' ? 1 : 0;
    case 'enum': if (!spec.values.includes(v)) throw bad(`${field} must be one of ${spec.values.join(', ')}`); return v;
    case 'fk': {
      const n = Number(v);
      if (!Number.isInteger(n) || n <= 0) throw bad(`${field} is invalid`);
      const hasDel = spec.table !== 'attachments';
      const row = db.prepare(`SELECT id${hasDel ? ', deleted_at' : ''} FROM ${spec.table} WHERE id = ?`).get(n);
      if (!row) throw bad(`${field}: ${spec.table.replace(/_/g, ' ')} #${n} does not exist`);
      if (hasDel && row.deleted_at) throw bad(`${field}: ${spec.table.replace(/_/g, ' ')} #${n} is in the trash`);
      return n;
    }
    case 'json': {
      const obj = typeof v === 'string' ? JSON.parse(v) : v;
      if (typeof obj !== 'object') throw bad(`${field} must be an object`);
      const s = JSON.stringify(obj); if (s.length > 200000) throw bad(`${field} is too large`);
      return s;
    }
    case 'tags': {
      const arr = Array.isArray(v) ? v : String(v).split(',');
      const out = [...new Set(arr.map(x => String(x).trim().toLowerCase().replace(/^#/, '').replace(/[,]/g, '')).filter(Boolean))];
      if (out.some(x => x.length > 40)) throw bad('tags are too long');
      return out.length ? out.join(',') : null;
    }
  }
  throw new Error('unknown spec ' + spec.t);
}

/** Validate and clean data for an entity. partial=true for updates (only given fields). */
function validate(entity, data, db, { partial = false } = {}) {
  const schema = SCHEMAS[entity];
  if (!schema) throw new Error('Unknown entity ' + entity);
  if (!data || typeof data !== 'object') throw bad('Invalid body');
  const out = {};
  for (const [field, spec] of Object.entries(schema)) {
    let v = data[field];
    if (v === undefined && !partial) {
      if (spec.default !== undefined) v = spec.default;
      else if (spec.required) throw bad(`${field} is required`);
      else continue;
    }
    const c = coerce(field, spec, v, db);
    if (c !== undefined) out[field] = c;
  }
  return out;
}

module.exports = { HttpError, bad, validate, SCHEMAS };
