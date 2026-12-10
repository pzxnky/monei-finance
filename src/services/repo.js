'use strict';
// Generic create / update / soft-delete / restore with a full audit trail and undo.
const crypto = require('node:crypto');
const { validate, SCHEMAS, HttpError } = require('./validate');

const ENTITIES = Object.keys(SCHEMAS);
const LABELS = {
  accounts: 'account', categories: 'category', income_sources: 'income source', loans: 'loan', loan_payments: 'loan payment',
  recurring: 'recurring item', transactions: 'transaction', rules: 'rule', budgets: 'budget', goals: 'goal',
  goal_contributions: 'goal contribution', templates: 'template', import_mappings: 'import mapping', documents: 'document', document_versions: 'document version', doc_rules: 'document rule', bill_items: 'bill', bill_weeks: 'bill week', bill_flags: 'bill flag', bill_notes: 'bill note', bill_debts: 'debt',
};

const OMITTED = '[long text not stored in history]';
function now() { return new Date().toISOString(); }
function newBatch() { return crypto.randomBytes(8).toString('hex'); }

class Repo {
  constructor(db) {
    this.db = db;
    this.depth = 0;
  }

  /** Run fn inside one SQLite transaction (nestable). */
  tx(fn) {
    if (this.depth > 0) { this.depth++; try { return fn(); } finally { this.depth--; } }
    this.db.exec('BEGIN IMMEDIATE');
    this.depth = 1;
    try { const r = fn(); this.db.exec('COMMIT'); return r; }
    catch (e) { try { this.db.exec('ROLLBACK'); } catch { /* already rolled back */ } throw e; }
    finally { this.depth = 0; }
  }

  check(entity) { if (!ENTITIES.includes(entity)) throw new HttpError(404, 'Unknown entity'); }

  get(entity, id, { withDeleted = false } = {}) {
    this.check(entity);
    const row = this.db.prepare(`SELECT * FROM ${entity} WHERE id = ?`).get(Number(id));
    if (!row || (!withDeleted && row.deleted_at)) return null;
    return { ...row };
  }

  mustGet(entity, id, opts) {
    const r = this.get(entity, id, opts);
    if (!r) throw new HttpError(404, `${cap(LABELS[entity] || entity)} not found`);
    return r;
  }

  list(entity, { withDeleted = false, order = 'id' } = {}) {
    this.check(entity);
    return this.db.prepare(`SELECT * FROM ${entity} ${withDeleted ? '' : 'WHERE deleted_at IS NULL'} ORDER BY ${order}`).all().map(r => ({ ...r }));
  }

  audit(ctx, entity, id, action, before, after, summary) {
    // keep the log small: long document text is not copied into every history entry
    const slim = (o) => (o && typeof o.text === 'string' && o.text.length > 2000 ? { ...o, text: OMITTED } : o);
    before = slim(before); after = slim(after);
    this.db.prepare('INSERT INTO audit(username, entity, entity_id, action, before, after, batch, summary) VALUES (?,?,?,?,?,?,?,?)')
      .run(ctx.username || null, entity, id, action, before ? JSON.stringify(before) : null, after ? JSON.stringify(after) : null, ctx.batch || null, summary || ctx.summary || null);
  }

  create(entity, data, ctx = {}, { validated = false } = {}) {
    this.check(entity);
    const clean = validated ? data : validate(entity, data, this.db);
    return this.tx(() => {
      const cols = Object.keys(clean);
      const sql = cols.length
        ? `INSERT INTO ${entity} (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`
        : `INSERT INTO ${entity} DEFAULT VALUES`;
      const info = this.db.prepare(sql).run(...cols.map(c => clean[c]));
      const row = this.get(entity, Number(info.lastInsertRowid), { withDeleted: true });
      this.audit(ctx, entity, row.id, 'create', null, row);
      return row;
    });
  }

  update(entity, id, patch, ctx = {}, { validated = false } = {}) {
    this.check(entity);
    const before = this.mustGet(entity, id);
    const clean = validated ? patch : validate(entity, patch, this.db, { partial: true });
    const cols = Object.keys(clean).filter(c => clean[c] !== before[c]);
    if (!cols.length) return before;
    return this.tx(() => {
      this.db.prepare(`UPDATE ${entity} SET ${cols.map(c => c + ' = ?').join(', ')}, updated_at = ? WHERE id = ?`)
        .run(...cols.map(c => clean[c]), now(), before.id);
      const after = this.get(entity, before.id, { withDeleted: true });
      this.audit(ctx, entity, before.id, 'update', pick(before, cols), pick(after, cols));
      return after;
    });
  }

  remove(entity, id, ctx = {}) {
    this.check(entity);
    const before = this.mustGet(entity, id);
    return this.tx(() => {
      const ts = now();
      this.db.prepare(`UPDATE ${entity} SET deleted_at = ?, updated_at = ? WHERE id = ?`).run(ts, ts, before.id);
      this.audit(ctx, entity, before.id, 'delete', before, null);
      return { ...before, deleted_at: ts };
    });
  }

  restore(entity, id, ctx = {}) {
    this.check(entity);
    const row = this.get(entity, id, { withDeleted: true });
    if (!row) throw new HttpError(404, 'Not found');
    if (!row.deleted_at) return row;
    return this.tx(() => {
      try {
        this.db.prepare(`UPDATE ${entity} SET deleted_at = NULL, updated_at = ? WHERE id = ?`).run(now(), row.id);
      } catch (e) {
        if (/UNIQUE/.test(e.message)) throw new HttpError(409, `Cannot restore: an active ${LABELS[entity]} with the same key already exists`);
        throw e;
      }
      this.audit(ctx, entity, row.id, 'restore', null, { ...row, deleted_at: null });
      return this.get(entity, row.id);
    });
  }

  /** Permanently delete trashed rows (only rows already in the trash). */
  purge(entity, id, ctx = {}) {
    this.check(entity);
    const row = this.get(entity, id, { withDeleted: true });
    if (!row || !row.deleted_at) throw new HttpError(400, 'Only items in the trash can be deleted permanently');
    return this.tx(() => {
      this.db.prepare(`DELETE FROM ${entity} WHERE id = ?`).run(row.id);
      this.audit(ctx, entity, row.id, 'purge', row, null);
    });
  }

  /** Revert every change in a batch (most recent first). */
  undoBatch(batch, ctx = {}) {
    const rows = this.db.prepare("SELECT * FROM audit WHERE batch = ? AND undone = 0 AND action IN ('create','update','delete','restore') ORDER BY id DESC").all(batch);
    if (!rows.length) throw new HttpError(404, 'Nothing to undo');
    const undoCtx = { ...ctx, batch: newBatch() };
    return this.tx(() => {
      for (const a of rows) {
        const before = a.before ? JSON.parse(a.before) : null;
        const after = a.after ? JSON.parse(a.after) : null;
        const cur = this.db.prepare(`SELECT * FROM ${a.entity} WHERE id = ?`).get(a.entity_id);
        if (!cur) continue;
        const ts = now();
        if (a.action === 'create' || a.action === 'restore') {
          this.db.prepare(`UPDATE ${a.entity} SET deleted_at = ?, updated_at = ? WHERE id = ?`).run(ts, ts, a.entity_id);
        } else if (a.action === 'delete') {
          this.db.prepare(`UPDATE ${a.entity} SET deleted_at = NULL, updated_at = ? WHERE id = ?`).run(ts, a.entity_id);
        } else if (a.action === 'update') {
          const cols = Object.keys(before).filter(c => c !== 'updated_at' && before[c] !== OMITTED);
          if (cols.length) this.db.prepare(`UPDATE ${a.entity} SET ${cols.map(c => c + ' = ?').join(', ')}, updated_at = ? WHERE id = ?`).run(...cols.map(c => before[c]), ts, a.entity_id);
        }
        const now2 = this.db.prepare(`SELECT * FROM ${a.entity} WHERE id = ?`).get(a.entity_id);
        this.audit(undoCtx, a.entity, a.entity_id, 'undo', { ...cur }, { ...now2 }, `Undo ${a.action} of ${LABELS[a.entity] || a.entity} #${a.entity_id}`);
        this.db.prepare('UPDATE audit SET undone = 1 WHERE id = ?').run(a.id);
        void after;
      }
      return { undone: rows.length, summary: rows[rows.length - 1].summary };
    });
  }

  /** Undo the most recent batch that has not been undone. */
  undoLast(ctx = {}) {
    const a = this.db.prepare("SELECT batch FROM audit WHERE undone = 0 AND batch IS NOT NULL AND action IN ('create','update','delete','restore') ORDER BY id DESC LIMIT 1").get();
    if (!a) throw new HttpError(404, 'Nothing to undo');
    return this.undoBatch(a.batch, ctx);
  }
}

function pick(o, cols) { const r = {}; for (const c of cols) r[c] = o[c]; return r; }
function cap(s) { return s.charAt(0).toUpperCase() + s.slice(1); }

module.exports = { Repo, newBatch, ENTITIES, LABELS };
