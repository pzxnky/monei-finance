'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { DEFAULT_CATEGORIES, DEFAULT_RULES } = require('./lib/rules');

const TS = "created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')), updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')), deleted_at TEXT";

const MIGRATIONS = [
  // 1: initial schema
  `
  CREATE TABLE users (id INTEGER PRIMARY KEY, username TEXT NOT NULL UNIQUE COLLATE NOCASE, pw_hash TEXT NOT NULL, recovery_hash TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')), updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')));
  CREATE TABLE sessions (token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, csrf TEXT NOT NULL, created_at INTEGER NOT NULL, last_seen INTEGER NOT NULL);
  CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);

  CREATE TABLE accounts (id INTEGER PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('cash','bank','ewallet','credit','savings','other')),
    opening_balance INTEGER NOT NULL DEFAULT 0, opening_date TEXT, color TEXT, archived INTEGER NOT NULL DEFAULT 0, notes TEXT, sort INTEGER NOT NULL DEFAULT 0, ${TS});

  CREATE TABLE categories (id INTEGER PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('expense','income')), icon TEXT, color TEXT, ${TS});

  CREATE TABLE attachments (id INTEGER PRIMARY KEY, stored_name TEXT NOT NULL UNIQUE, original_name TEXT, mime TEXT NOT NULL, size INTEGER NOT NULL, ocr_text TEXT,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')));

  CREATE TABLE income_sources (id INTEGER PRIMARY KEY, name TEXT NOT NULL, expected_amount INTEGER, frequency TEXT NOT NULL DEFAULT 'none'
      CHECK (frequency IN ('none','daily','weekly','biweekly','monthly','yearly','custom')),
    interval INTEGER NOT NULL DEFAULT 1, start_date TEXT, anchor_day INTEGER, account_id INTEGER REFERENCES accounts(id), category_id INTEGER REFERENCES categories(id),
    mode TEXT NOT NULL DEFAULT 'remind' CHECK (mode IN ('auto','remind','off')), last_generated TEXT, notes TEXT, ${TS});

  CREATE TABLE loans (id INTEGER PRIMARY KEY, name TEXT NOT NULL, counterparty TEXT NOT NULL, direction TEXT NOT NULL CHECK (direction IN ('owe','owed')),
    principal INTEGER NOT NULL CHECK (principal > 0), interest_type TEXT NOT NULL DEFAULT 'none' CHECK (interest_type IN ('none','simple','amortized')),
    rate REAL NOT NULL DEFAULT 0, start_date TEXT NOT NULL, term_months INTEGER, first_due_date TEXT, due_date TEXT, account_id INTEGER REFERENCES accounts(id), notes TEXT, ${TS});

  CREATE TABLE loan_payments (id INTEGER PRIMARY KEY, loan_id INTEGER NOT NULL REFERENCES loans(id), date TEXT NOT NULL, amount INTEGER NOT NULL CHECK (amount > 0),
    account_id INTEGER REFERENCES accounts(id), transaction_id INTEGER, notes TEXT, ${TS});

  CREATE TABLE recurring (id INTEGER PRIMARY KEY, name TEXT NOT NULL, type TEXT NOT NULL CHECK (type IN ('income','expense','transfer')), amount INTEGER NOT NULL CHECK (amount > 0),
    account_id INTEGER REFERENCES accounts(id), to_account_id INTEGER REFERENCES accounts(id), category_id INTEGER REFERENCES categories(id), merchant TEXT,
    frequency TEXT NOT NULL CHECK (frequency IN ('daily','weekly','biweekly','monthly','yearly','custom')), interval INTEGER NOT NULL DEFAULT 1,
    start_date TEXT NOT NULL, end_date TEXT, anchor_day INTEGER, next_date TEXT NOT NULL, mode TEXT NOT NULL DEFAULT 'remind' CHECK (mode IN ('auto','remind')),
    active INTEGER NOT NULL DEFAULT 1, notes TEXT, ${TS});

  CREATE TABLE transactions (id INTEGER PRIMARY KEY, date TEXT NOT NULL, type TEXT NOT NULL CHECK (type IN ('income','expense','transfer')),
    amount INTEGER NOT NULL CHECK (amount > 0), account_id INTEGER NOT NULL REFERENCES accounts(id), to_account_id INTEGER REFERENCES accounts(id),
    category_id INTEGER REFERENCES categories(id), merchant TEXT, notes TEXT, tags TEXT, attachment_id INTEGER REFERENCES attachments(id),
    loan_id INTEGER REFERENCES loans(id), loan_payment_id INTEGER, recurring_id INTEGER, income_source_id INTEGER REFERENCES income_sources(id),
    source TEXT NOT NULL DEFAULT 'manual', import_batch TEXT, ${TS},
    CHECK ((type = 'transfer') = (to_account_id IS NOT NULL)), CHECK (to_account_id IS NULL OR to_account_id <> account_id));
  CREATE INDEX tx_date ON transactions(date) WHERE deleted_at IS NULL;
  CREATE INDEX tx_account ON transactions(account_id);
  CREATE INDEX tx_to_account ON transactions(to_account_id);
  CREATE INDEX tx_category ON transactions(category_id);

  CREATE TABLE rules (id INTEGER PRIMARY KEY, pattern TEXT NOT NULL, category_id INTEGER NOT NULL REFERENCES categories(id), source TEXT NOT NULL DEFAULT 'user'
    CHECK (source IN ('user','learned','default')), hits INTEGER NOT NULL DEFAULT 0, ${TS});

  CREATE TABLE budgets (id INTEGER PRIMARY KEY, category_id INTEGER NOT NULL REFERENCES categories(id), month TEXT, amount INTEGER NOT NULL CHECK (amount >= 0), ${TS});
  CREATE UNIQUE INDEX budgets_unique ON budgets(category_id, IFNULL(month, '*')) WHERE deleted_at IS NULL;

  CREATE TABLE goals (id INTEGER PRIMARY KEY, name TEXT NOT NULL, target INTEGER NOT NULL CHECK (target > 0), target_date TEXT, account_id INTEGER REFERENCES accounts(id), color TEXT, notes TEXT, ${TS});
  CREATE TABLE goal_contributions (id INTEGER PRIMARY KEY, goal_id INTEGER NOT NULL REFERENCES goals(id), date TEXT NOT NULL, amount INTEGER NOT NULL CHECK (amount <> 0), notes TEXT, ${TS});

  CREATE TABLE templates (id INTEGER PRIMARY KEY, name TEXT NOT NULL, config TEXT NOT NULL, ${TS});
  CREATE TABLE import_mappings (id INTEGER PRIMARY KEY, name TEXT NOT NULL, signature TEXT, config TEXT NOT NULL, ${TS});

  CREATE TABLE audit (id INTEGER PRIMARY KEY, ts TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')), username TEXT, entity TEXT NOT NULL, entity_id INTEGER,
    action TEXT NOT NULL, before TEXT, after TEXT, batch TEXT, summary TEXT, undone INTEGER NOT NULL DEFAULT 0);
  CREATE INDEX audit_batch ON audit(batch);
  `,
  // 2: phone access setting, session device info
  `
  ALTER TABLE sessions ADD COLUMN ip TEXT;
  ALTER TABLE sessions ADD COLUMN user_agent TEXT;
  INSERT OR IGNORE INTO settings(key, value) VALUES ('phone_access', '0');
  `,
  // 3: documents
  `
  CREATE TABLE documents (id INTEGER PRIMARY KEY, title TEXT NOT NULL, original_name TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('docx','xlsx','csv','pdf','txt')),
    size INTEGER NOT NULL DEFAULT 0, class TEXT NOT NULL DEFAULT 'other', class_source TEXT NOT NULL DEFAULT 'auto', confidence REAL, period TEXT, period_source TEXT NOT NULL DEFAULT 'auto',
    folder TEXT, folder_source TEXT NOT NULL DEFAULT 'auto', tags TEXT, text TEXT, current_version INTEGER, filed_at TEXT,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')), updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')), deleted_at TEXT);
  CREATE TABLE document_versions (id INTEGER PRIMARY KEY, document_id INTEGER NOT NULL REFERENCES documents(id), version_no INTEGER NOT NULL, stored_name TEXT NOT NULL UNIQUE,
    size INTEGER NOT NULL, sha256 TEXT, note TEXT,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')), updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')), deleted_at TEXT);
  CREATE INDEX docver_doc ON document_versions(document_id);
  CREATE TABLE doc_rules (id INTEGER PRIMARY KEY, pattern TEXT NOT NULL, class TEXT NOT NULL, source TEXT NOT NULL DEFAULT 'learned', hits INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')), updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')), deleted_at TEXT);
  ALTER TABLE transactions ADD COLUMN document_id INTEGER REFERENCES documents(id);
  ALTER TABLE transactions ADD COLUMN document_ref TEXT;
  CREATE INDEX tx_document ON transactions(document_id);
  `,
  // 4: bills & loans plan
  `
  CREATE TABLE bill_items (id INTEGER PRIMARY KEY, lender TEXT NOT NULL, provider TEXT, due_date TEXT NOT NULL, amount INTEGER NOT NULL CHECK (amount > 0),
    statement_balance INTEGER, status TEXT NOT NULL DEFAULT 'unpaid' CHECK (status IN ('unpaid','paid','partial')), paid_amount INTEGER NOT NULL DEFAULT 0,
    paid_date TEXT, transaction_id INTEGER, occurrence INTEGER NOT NULL DEFAULT 1, document_id INTEGER REFERENCES documents(id), source_line INTEGER, note TEXT, flags TEXT,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')), updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')), deleted_at TEXT);
  CREATE INDEX bill_items_due ON bill_items(due_date);
  CREATE TABLE bill_weeks (id INTEGER PRIMARY KEY, month TEXT NOT NULL, week INTEGER NOT NULL, balance INTEGER, balance_source TEXT NOT NULL DEFAULT 'doc', doc_info TEXT, notes TEXT,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')), updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')), deleted_at TEXT);
  CREATE UNIQUE INDEX bill_weeks_unique ON bill_weeks(month, week) WHERE deleted_at IS NULL;
  CREATE TABLE bill_flags (id INTEGER PRIMARY KEY, fkey TEXT NOT NULL, kind TEXT NOT NULL, message TEXT NOT NULL, item_id INTEGER, month TEXT, week INTEGER, line INTEGER, document_id INTEGER,
    resolved INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')), updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')), deleted_at TEXT);
  CREATE UNIQUE INDEX bill_flags_key ON bill_flags(fkey) WHERE deleted_at IS NULL;
  CREATE TABLE bill_notes (id INTEGER PRIMARY KEY, month TEXT, kind TEXT NOT NULL, amount INTEGER, text TEXT NOT NULL, document_id INTEGER,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')), updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')), deleted_at TEXT);
  INSERT OR IGNORE INTO settings(key, value) VALUES ('bills_carry', '1');
  CREATE TABLE bill_debts (id INTEGER PRIMARY KEY, lender TEXT NOT NULL, current_balance INTEGER, note TEXT,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')), updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')), deleted_at TEXT);
  CREATE UNIQUE INDEX bill_debts_lender ON bill_debts(lender) WHERE deleted_at IS NULL;
  ALTER TABLE transactions ADD COLUMN bill_item_id INTEGER;
  `,
];

function openDb(dataDir) {
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(path.join(dataDir, 'uploads'), { recursive: true });
  const db = new DatabaseSync(path.join(dataDir, 'monei.db'));
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000; PRAGMA synchronous = NORMAL;');
  migrate(db);
  return db;
}

function migrate(db) {
  const v = db.prepare('PRAGMA user_version').get().user_version;
  for (let i = v; i < MIGRATIONS.length; i++) {
    db.exec('BEGIN');
    try { db.exec(MIGRATIONS[i]); db.exec(`PRAGMA user_version = ${i + 1}`); db.exec('COMMIT'); }
    catch (e) { db.exec('ROLLBACK'); throw e; }
  }
  if (v === 0) seed(db);
}

const DEFAULT_SETTINGS = {
  currency_code: 'PHP', currency_symbol: '₱', locale: 'en-PH', date_order: 'MDY', idle_minutes: '30', default_account_id: '', display_name: '', phone_access: '0',
};

function seed(db) {
  db.exec('BEGIN');
  try {
    const setS = db.prepare('INSERT OR IGNORE INTO settings(key, value) VALUES (?, ?)');
    for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) setS.run(k, v);
    const insC = db.prepare('INSERT INTO categories(name, kind, icon, color) VALUES (?, ?, ?, ?)');
    const ids = {};
    for (const c of DEFAULT_CATEGORIES) ids[c.key] = Number(insC.run(c.name, c.kind, c.icon, c.color).lastInsertRowid);
    const insR = db.prepare("INSERT INTO rules(pattern, category_id, source) VALUES (?, ?, 'default')");
    for (const [k, words] of Object.entries(DEFAULT_RULES)) for (const w of words) insR.run(w, ids[k]);
    const insS = db.prepare("INSERT INTO income_sources(name, frequency, mode, category_id) VALUES (?, 'none', 'off', ?)");
    insS.run('Allowance', ids.allowance); insS.run('Salary', ids.salary); insS.run('Gift', ids.gift_in);
    insS.run('Side hustle', ids.business); insS.run('Other', ids.other_in);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}

module.exports = { openDb, DEFAULT_SETTINGS };
