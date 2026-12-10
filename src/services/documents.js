'use strict';
// Documents: upload, versions, content, classification and filing, money extraction, and edits.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { Docx } = require('../lib/docx');
const T = require('../lib/doctable');
const C = require('../lib/docclassify');
const X = require('../lib/docextract');
const D = require('../lib/dates');
const { parseCSV } = require('../lib/csv');
const importer = require('./importer');
const { HttpError, bad } = require('./validate');
const { newBatch } = require('./repo');

const KINDS = {
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  csv: 'text/csv; charset=utf-8', pdf: 'application/pdf', txt: 'text/plain; charset=utf-8',
};

function kindOf(filename, buf) {
  const ext = String(filename || '').toLowerCase().split('.').pop();
  const zip = buf.subarray(0, 2).toString() === 'PK';
  if (ext === 'docx' && zip) return 'docx';
  if ((ext === 'xlsx' || ext === 'xlsm') && zip) return 'xlsx';
  if (ext === 'pdf' && buf.subarray(0, 5).toString() === '%PDF-') return 'pdf';
  const textLike = !buf.subarray(0, 4096).includes(0);
  if ((ext === 'csv' || ext === 'tsv') && textLike) return 'csv';
  if ((ext === 'txt' || ext === 'md') && textLike) return 'txt';
  if (ext === 'doc') throw bad('Old .doc files are not supported. Open it in Word and save it as .docx.');
  throw bad('Upload a Word (.docx), Excel (.xlsx), CSV, PDF or text file.');
}

/** Parse any supported file into {title, text, tables:[matrix], paragraphs:[{id,text,heading}], blocks?} */
async function readContent(kind, buf, filename) {
  const stem = String(filename || 'Document').replace(/\.[^.]+$/, '');
  if (kind === 'docx') {
    const d = await Docx.load(buf);
    const blocks = d.blocks();
    const firstHeading = blocks.find(b => b.type === 'p' && b.heading && b.text.trim()) || blocks.find(b => b.type === 'p' && b.text.trim());
    return { title: firstHeading ? firstHeading.text.trim().slice(0, 120) : stem, text: d.text(), blocks, tables: blocks.filter(b => b.type === 'table').map(b => b.rows), paragraphs: blocks.filter(b => b.type === 'p').map(b => ({ id: b.id, text: b.text, heading: b.heading })), editable: true };
  }
  if (kind === 'xlsx') {
    const first = await importer.readXlsx(buf, 0);
    const tables = [first.rows];
    for (let i = 1; i < first.sheets.length; i++) tables.push((await importer.readXlsx(buf, i)).rows);
    return { title: stem, text: tables.map(t => t.map(r => r.join('\t')).join('\n')).join('\n\n'), tables, paragraphs: [], sheets: first.sheets };
  }
  if (kind === 'csv') { const rows = parseCSV(buf.toString('utf8')); return { title: stem, text: rows.map(r => r.join('\t')).join('\n'), tables: [rows], paragraphs: [] }; }
  if (kind === 'pdf') {
    let lines;
    try { lines = await importer.pdfLines ? await importer.pdfLines(buf) : []; } catch { lines = []; }
    const text = lines.map(l => l.join('  ')).join('\n');
    const rows = importer.pdfToTable(lines);
    return { title: stem, text, tables: rows.length ? [[['Date', 'Description', 'Amount 1', 'Amount 2', 'Amount 3'], ...rows]] : [], paragraphs: rows.length ? [] : lines.map((l, i) => ({ id: i, text: l.join(' ') })) };
  }
  const text = buf.toString('utf8').replace(/^﻿/, '');
  const lines = text.split(/\r?\n/);
  return { title: (lines.find(l => l.trim()) || stem).trim().slice(0, 120), text, tables: [], paragraphs: lines.map((l, i) => ({ id: i, text: l })) };
}

class Documents {
  constructor({ db, repo, ledger, finance, dataDir }) {
    Object.assign(this, { db, repo, ledger, finance });
    this.dir = path.join(dataDir, 'documents');
    fs.mkdirSync(this.dir, { recursive: true });
    this.cache = new Map(); // version id -> parsed content
  }

  settings() { const s = this.ledger.settings(); return { order: s.date_order, symbol: s.currency_symbol || '₱', today: D.todayISO() }; }
  rules() { return this.db.prepare('SELECT * FROM doc_rules WHERE deleted_at IS NULL').all().map(r => ({ ...r })); }

  // ---------- storage ----------
  writeFile(buf, kind) {
    const name = crypto.randomBytes(16).toString('hex') + '.' + kind;
    fs.writeFileSync(path.join(this.dir, name), buf, { flag: 'wx' });
    return { stored_name: name, size: buf.length, sha256: crypto.createHash('sha256').update(buf).digest('hex') };
  }
  fileOf(version) {
    const p = path.join(this.dir, path.basename(version.stored_name));
    if (!fs.existsSync(p)) throw new HttpError(404, 'The file for this version is missing');
    return fs.readFileSync(p);
  }
  get(id) { const d = this.repo.get('documents', id); if (!d) throw new HttpError(404, 'Document not found'); return d; }
  version(docId, versionId) {
    const v = this.db.prepare('SELECT * FROM document_versions WHERE id = ? AND document_id = ? AND deleted_at IS NULL').get(versionId, docId);
    if (!v) throw new HttpError(404, 'Version not found');
    return { ...v };
  }
  current(doc) {
    const v = this.db.prepare('SELECT * FROM document_versions WHERE id = ? AND deleted_at IS NULL').get(doc.current_version)
      || this.db.prepare('SELECT * FROM document_versions WHERE document_id = ? AND deleted_at IS NULL ORDER BY version_no DESC LIMIT 1').get(doc.id);
    if (!v) throw new HttpError(404, 'This document has no versions');
    return { ...v };
  }
  versions(docId) { return this.db.prepare('SELECT id, document_id, version_no, size, note, created_at FROM document_versions WHERE document_id = ? AND deleted_at IS NULL ORDER BY version_no DESC').all(docId).map(r => ({ ...r })); }

  async content(doc, version = null) {
    const v = version || this.current(doc);
    if (this.cache.has(v.id)) return this.cache.get(v.id);
    const c = await readContent(doc.kind, this.fileOf(v), doc.original_name);
    c.version = { id: v.id, version_no: v.version_no };
    this.cache.set(v.id, c);
    if (this.cache.size > 30) this.cache.delete(this.cache.keys().next().value);
    return c;
  }

  // ---------- upload & filing ----------
  classifyContent(content, filename) {
    const st = this.settings();
    const moneyRows = X.sources(content, { order: st.order, today: st.today }).reduce((s, x) => s + x.rows.length - 1, 0);
    const cls = C.classify({ filename, title: content.title, text: content.text, moneyRows }, this.rules());
    const period = C.detectPeriod({ filename, title: content.title, text: content.text }, { today: st.today, order: st.order });
    return { cls, period, moneyRows };
  }

  async upload(buf, filename, ctx) {
    if (!buf || !buf.length) throw bad('The file is empty');
    const kind = kindOf(filename, buf);
    let content;
    try { content = await readContent(kind, buf, filename); } catch (e) { throw bad(`Could not read this file: ${e.message}`); }
    const { cls, period } = this.classifyContent(content, filename);
    const file = this.writeFile(buf, kind);
    const c = this.finance.ctx({ ...ctx, summary: `Uploaded ${filename}` });
    return this.repo.tx(() => {
      const doc = this.repo.create('documents', {
        title: content.title || filename, original_name: String(filename).slice(0, 200), kind, size: buf.length,
        class: cls.class, class_source: cls.rule ? 'rule' : 'auto', confidence: cls.confidence, period, period_source: 'auto',
        folder: C.folderFor(cls.class, period), folder_source: 'auto', tags: C.autoTags(cls.class, period, content.text), text: String(content.text || '').slice(0, 1000000), filed_at: new Date().toISOString(),
      }, c);
      const v = this.repo.create('document_versions', { document_id: doc.id, version_no: 1, ...file, note: 'Original upload' }, c);
      const row = this.repo.update('documents', doc.id, { current_version: v.id }, c);
      return { row, batch: c.batch };
    });
  }

  /** Re-file documents the owner has not set by hand (all, or the given ids). */
  async fileAll(ids, ctx, { dryRun = false } = {}) {
    const docs = ids ? ids.map(id => this.get(id)) : this.db.prepare('SELECT * FROM documents WHERE deleted_at IS NULL').all().map(r => ({ ...r }));
    const c = this.finance.ctx({ ...ctx, summary: 'Filed documents' });
    const moves = [];
    for (const d of docs) {
      const content = await this.content(d);
      const { cls, period } = this.classifyContent(content, d.original_name);
      const patch = {};
      if (d.class_source !== 'owner' && cls.class !== d.class) { patch.class = cls.class; patch.class_source = cls.rule ? 'rule' : 'auto'; patch.confidence = cls.confidence; }
      if (d.period_source !== 'owner' && period !== d.period) patch.period = period;
      const newClass = patch.class || d.class, newPeriod = 'period' in patch ? patch.period : d.period;
      if (d.folder_source !== 'owner') { const f = C.folderFor(newClass, newPeriod); if (f !== d.folder) patch.folder = f; }
      if (Object.keys(patch).length || !d.filed_at) moves.push({ id: d.id, title: d.title, from: d.folder, to: patch.folder || d.folder, class: newClass, period: newPeriod, patch });
    }
    if (dryRun) return { moves };
    this.repo.tx(() => { for (const m of moves) this.repo.update('documents', m.id, { ...m.patch, filed_at: new Date().toISOString() }, c); });
    return { moves, batch: c.batch };
  }

  /** Owner override of class / period / folder / tags / title. A class change teaches the classifier. */
  override(id, patch, ctx) {
    const d = this.get(id);
    const c = this.finance.ctx({ ...ctx, summary: `Edited details of ${d.title}` });
    const p = {};
    if (patch.title != null) p.title = String(patch.title).slice(0, 200);
    if (patch.class && patch.class !== d.class) { if (!C.CLASSES[patch.class]) throw bad('Unknown document type'); p.class = patch.class; p.class_source = 'owner'; p.confidence = 1; }
    if (patch.period !== undefined && patch.period !== d.period) { if (patch.period && !/^\d{4}(-(0[1-9]|1[0-2]))?$/.test(patch.period)) throw bad('Period must be YYYY-MM or YYYY'); p.period = patch.period || null; p.period_source = 'owner'; }
    if (patch.tags !== undefined) p.tags = patch.tags;
    if (patch.folder !== undefined && patch.folder !== d.folder) {
      const f = String(patch.folder || '').trim().replace(/\\/g, '/').replace(/\/{2,}/g, '/').replace(/^\/|\/$/g, '');
      if (!f || f.length > 120 || /\.\./.test(f)) throw bad('Choose a folder name');
      p.folder = f; p.folder_source = 'owner';
    } else if ((p.class || 'period' in p) && d.folder_source !== 'owner') p.folder = C.folderFor(p.class || d.class, 'period' in p ? p.period : d.period);
    return this.repo.tx(() => {
      const row = this.repo.update('documents', id, p, c);
      if (p.class) this.learn(d.original_name || d.title, p.class, c);
      return { row, batch: c.batch };
    });
  }

  learn(name, cls, ctx) {
    const key = C.fileKey(name);
    if (!key || key.length < 3) return;
    const ex = this.db.prepare('SELECT * FROM doc_rules WHERE deleted_at IS NULL AND pattern = ?').get(key);
    if (ex) { if (ex.class !== cls) this.repo.update('doc_rules', ex.id, { class: cls, hits: ex.hits + 1 }, ctx); }
    else this.repo.create('doc_rules', { pattern: key, class: cls, source: 'learned', hits: 1 }, ctx);
  }

  list(f = {}) {
    const where = ['d.deleted_at IS NULL']; const args = [];
    if (f.class) { where.push('d.class = ?'); args.push(f.class); }
    if (f.period) { where.push('(d.period = ? OR d.period LIKE ?)'); args.push(f.period, f.period + '%'); }
    if (f.folder) { where.push('(d.folder = ? OR d.folder LIKE ?)'); args.push(f.folder, f.folder + '/%'); }
    if (f.tag) { where.push("(',' || IFNULL(d.tags,'') || ',') LIKE ?"); args.push('%,' + String(f.tag).toLowerCase().replace(/[%_]/g, '') + ',%'); }
    if (f.q) {
      const words = String(f.q).toLowerCase().split(/\s+/).filter(Boolean).slice(0, 8);
      for (const w of words) { where.push("(LOWER(d.title || ' ' || d.original_name || ' ' || IFNULL(d.tags,'') || ' ' || IFNULL(d.text,'')) LIKE ? ESCAPE '\\')"); args.push('%' + w.replace(/[%_\\]/g, m => '\\' + m) + '%'); }
    }
    const rows = this.db.prepare(`SELECT d.id, d.title, d.original_name, d.kind, d.size, d.class, d.class_source, d.confidence, d.period, d.period_source, d.folder, d.folder_source, d.tags, d.current_version, d.created_at, d.updated_at,
      (SELECT COUNT(*) FROM document_versions v WHERE v.document_id = d.id AND v.deleted_at IS NULL) AS versions,
      (SELECT COUNT(*) FROM transactions t WHERE t.document_id = d.id AND t.deleted_at IS NULL) AS transactions
      FROM documents d WHERE ${where.join(' AND ')} ORDER BY IFNULL(d.period, '') DESC, d.updated_at DESC LIMIT 500`).all(...args).map(r => ({ ...r }));
    if (f.q) {
      const q = String(f.q).toLowerCase();
      const text = new Map(this.db.prepare(`SELECT id, text FROM documents WHERE id IN (${rows.map(() => '?').join(',') || 'NULL'})`).all(...rows.map(r => r.id)).map(r => [r.id, r.text || '']));
      for (const r of rows) { const t = text.get(r.id); const i = t.toLowerCase().indexOf(q.split(/\s+/)[0]); r.snippet = i >= 0 ? t.slice(Math.max(0, i - 40), i + 80).replace(/\s+/g, ' ') : null; }
    }
    return rows;
  }

  folders() {
    const rows = this.db.prepare('SELECT folder, class, period, COUNT(*) n FROM documents WHERE deleted_at IS NULL GROUP BY folder ORDER BY folder').all().map(r => ({ ...r }));
    const tags = new Map();
    for (const r of this.db.prepare("SELECT tags FROM documents WHERE deleted_at IS NULL AND tags IS NOT NULL AND tags <> ''").all()) for (const t of r.tags.split(',')) tags.set(t, (tags.get(t) || 0) + 1);
    const periods = this.db.prepare('SELECT period, COUNT(*) n FROM documents WHERE deleted_at IS NULL AND period IS NOT NULL GROUP BY period ORDER BY period DESC').all().map(r => ({ ...r }));
    return { folders: rows, tags: [...tags.entries()].map(([tag, n]) => ({ tag, n })).sort((a, b) => b.n - a.n), periods, classes: C.CLASSES };
  }

  async detail(id) {
    const d = this.get(id);
    const content = await this.content(d);
    const st = this.settings();
    const sources = X.sources(content, { order: st.order, today: st.today, period: d.period }).map(s => ({ id: s.id, kind: s.kind, label: s.label, rows: s.rows.length - 1, skipped: s.skipped || 0 }));
    const { text, ...rest } = d; void text;
    return {
      ...rest, classLabel: C.CLASSES[d.class], periodLabel: C.periodLabel(d.period),
      content: { title: content.title, blocks: content.blocks || null, tables: content.blocks ? null : content.tables, paragraphs: content.blocks ? null : content.paragraphs, editable: !!content.editable, sheets: content.sheets },
      version: content.version, versions: this.versions(id), sources,
      billsLike: require('../lib/billsdoc').looksLikeBills((content.blocks ? content.blocks.filter(b => b.type === 'p').map(b => b.text) : (content.paragraphs || []).map(p => p.text))),
      transactions: this.db.prepare('SELECT t.id, t.date, t.type, t.amount, t.merchant, t.document_ref, c.name AS category_name, a.name AS account_name FROM transactions t JOIN accounts a ON a.id = t.account_id LEFT JOIN categories c ON c.id = t.category_id WHERE t.document_id = ? AND t.deleted_at IS NULL ORDER BY t.date, t.id').all(id).map(r => ({ ...r })),
    };
  }

  // ---------- versions ----------
  newVersion(doc, buf, note, ctx) {
    const file = this.writeFile(buf, doc.kind);
    const n = (this.db.prepare('SELECT MAX(version_no) n FROM document_versions WHERE document_id = ?').get(doc.id).n || 0) + 1;
    return this.repo.tx(() => {
      const v = this.repo.create('document_versions', { document_id: doc.id, version_no: n, ...file, note: String(note || '').slice(0, 300) }, ctx);
      const row = this.repo.update('documents', doc.id, { current_version: v.id }, ctx);
      return { version: v, row };
    });
  }
  async refreshText(doc) {
    const d = this.get(doc.id);
    const content = await this.content(d);
    this.db.prepare('UPDATE documents SET text = ? WHERE id = ?').run(String(content.text || '').slice(0, 1000000), d.id);
  }
  async restore(docId, versionId, ctx) {
    const d = this.get(docId);
    const v = this.version(docId, versionId);
    const c = this.finance.ctx({ ...ctx, summary: `Restored version ${v.version_no} of ${d.title}` });
    const r = this.newVersion(d, this.fileOf(v), `Restored version ${v.version_no}`, c);
    await this.refreshText(d);
    return { ...r, batch: c.batch };
  }

  // ---------- editing ----------
  async docx(doc) {
    if (doc.kind !== 'docx') throw bad('Only Word (.docx) documents can be edited in Monei');
    return Docx.load(this.fileOf(this.current(doc)));
  }
  checkBase(doc, base) {
    if (base != null && Number(base) !== doc.current_version) throw new HttpError(409, 'This document changed since you opened it. Reload to see the latest version.');
  }
  async saveEdits(docId, { base_version, ops, note }, ctx) {
    const d = this.get(docId);
    this.checkBase(d, base_version);
    if (!Array.isArray(ops) || !ops.length) throw bad('Nothing to save');
    if (ops.length > 5000) throw bad('Too many changes at once');
    const docx = await this.docx(d);
    try { docx.applyOps(ops); } catch (e) { throw bad(e.message); }
    const c = this.finance.ctx({ ...ctx, summary: `Edited ${d.title}` });
    const r = this.newVersion(d, await docx.save(), note || 'Edited in Monei', c);
    await this.refreshText(d);
    return { ...r, batch: c.batch };
  }

  /** Compute an automatic edit. Nothing is written. Returns {diff, plans} */
  async computeAction(d, action, opts = {}) {
    const st = this.settings();
    const docx = await this.docx(d);
    const content = await this.content(d);
    const tables = content.tables;
    const moneyTables = tables.map((m, i) => ({ i, a: T.analyze(m, { order: st.order, today: st.today }) })).filter(x => x.a.money.length && x.a.kinds.includes('data'));
    const pick = () => {
      if (opts.table != null) { const t = Number(opts.table); if (!tables[t]) throw bad(`Table ${t + 1} not found`); return [t]; }
      if (!moneyTables.length) throw bad('This document has no table with amounts');
      return action === 'clean' || action === 'totals' || action === 'format' ? moneyTables.map(x => x.i) : [moneyTables[0].i];
    };
    const out = [];
    const catName = (text) => { const id = this.finance.suggestCategory(text, 'expense'); return id ? (this.repo.get('categories', id) || {}).name : ''; };
    for (const t of pick()) {
      const rows = tables[t];
      const o = { order: st.order, today: st.today };
      let res, summary;
      if (action === 'sort') { res = T.sortTable(rows, { ...o, by: opts.by || 'date', dir: opts.dir || 'asc' }); summary = `Sorted by ${opts.by || 'date'}${opts.dir === 'desc' ? ' (newest/largest first)' : ''}`; }
      else if (action === 'totals') { res = T.recalcTotals(rows, o); summary = res.changes.length ? `${res.changes.length} total${res.changes.length === 1 ? '' : 's'} corrected` : 'Totals were already correct'; }
      else if (action === 'group') { res = T.groupTable(rows, { ...o, by: opts.by || 'month', categorize: catName }); summary = `Grouped by ${opts.by || 'month'} into ${res.groups} group${res.groups === 1 ? '' : 's'} with subtotals`; }
      else if (action === 'format') { res = T.formatTable(rows, { ...o, symbol: st.symbol, dateFormat: st.order === 'DMY' ? 'DD/MM/YYYY' : 'MM/DD/YYYY' }); summary = `${res.changes.length} date and amount cell${res.changes.length === 1 ? '' : 's'} reformatted`; }
      else if (action === 'clean') {
        const f = T.formatTable(rows, { ...o, symbol: st.symbol, dateFormat: st.order === 'DMY' ? 'DD/MM/YYYY' : 'MM/DD/YYYY' });
        let cur = f.plan; let curRows = T.planRows(rows, cur);
        const a2 = T.analyze(curRows, o);
        if (a2.date >= 0) { const s = T.sortTable(curRows, { ...o, by: 'date', analysis: a2 }); cur = compose(cur, s.plan, curRows); curRows = T.planRows(rows, cur); }
        const tt = T.recalcTotals(curRows, o); cur = compose(cur, tt.plan, curRows);
        res = { plan: cur }; summary = 'Cleaned: dates and amounts formatted, rows in date order, totals recalculated';
      } else if (action === 'update') { res = this.updatePlan(d, rows, opts, o); summary = res.summary; }
      else throw bad('Unknown action');
      const after = T.planRows(rows, res.plan);
      out.push({ table: t, summary, plan: res.plan, before: rows, after, afterKinds: res.plan.map(p => p.kind || 'data'), changes: res.changes || null, ...diffCells(rows, res.plan, after) });
    }
    let paragraphs = [];
    if (action === 'clean' && content.blocks) {
      paragraphs = content.blocks.filter(b => b.type === 'p').map(b => ({ id: b.id, before: b.text, after: b.text.replace(/[ \t]+$/gm, '').replace(/ {2,}/g, ' ').replace(/^\s+(?=\S)/, '') })).filter(p => p.after !== p.before);
    }
    void docx;
    const changed = out.some(x => x.changedCells.length || x.added.length || x.removed.length || x.moved) || paragraphs.length;
    return { action, base_version: d.current_version, tables: out, paragraphs, changed: !!changed, summary: out.map(x => `Table ${x.table + 1}: ${x.summary}`).join('. ') + (paragraphs.length ? `. ${paragraphs.length} paragraph${paragraphs.length === 1 ? '' : 's'} tidied` : '') };
  }

  /** Rows from the app's transactions, written in the table's own layout. */
  updatePlan(d, rows, opts, o) {
    const a = T.analyze(rows, o);
    const range = opts.from && opts.to ? { from: opts.from, to: opts.to } : d.period && d.period.length === 7 ? D.monthRange(d.period) : d.period ? { from: d.period + '-01-01', to: d.period + '-12-31' } : D.namedRange('this_month', o.today);
    const data = rows.filter((_, i) => a.kinds[i] === 'data');
    const vals = data.map(r => T.rowValue(r, a));
    let type = opts.type || null;
    if (!type) type = a.debit >= 0 || a.credit >= 0 ? null : vals.length && vals.every(v => v > 0) && d.class === 'allowance' ? 'income' : vals.length && vals.every(v => v < 0) ? 'expense' : null;
    const f = { from: range.from, to: range.to, limit: 2000, sort: 'date', dir: 'asc' };
    if (type) f.type = type;
    if (opts.income_source_id) f.income_source_id = opts.income_source_id;
    else if (type === 'income' && d.class === 'allowance') { const s = this.ledger.primaryAllowance(); if (s) f.income_source_id = s.id; }
    if (opts.category_id) f.category_id = opts.category_id;
    if (opts.account_id) f.account_id = opts.account_id;
    let txns = this.ledger.transactions(f).rows.filter(t => t.type !== 'transfer');
    const dateFmt = dateStyle(data.map(r => r[a.date]), o.order);
    const anyNeg = a.amount >= 0 && vals.some(v => v < 0);
    const sign = (t) => (t.type === 'expense' ? -t.amount : t.amount);
    const toRow = (t) => {
      const v = Array(a.width).fill('');
      if (a.date >= 0) v[a.date] = D.formatDate(t.date, dateFmt);
      if (a.description >= 0) v[a.description] = t.merchant || t.category_name || '';
      if (a.category >= 0) v[a.category] = t.category_name || '';
      if (a.type >= 0) v[a.type] = t.type === 'income' ? 'Income' : 'Expense';
      if (a.account >= 0) v[a.account] = t.account_name || '';
      if (a.notes >= 0) v[a.notes] = t.notes || '';
      if (a.amount >= 0) v[a.amount] = T.fmtMoney(anyNeg || !type ? sign(t) : t.amount, a.moneyStyle[a.amount]);
      if (a.debit >= 0 && t.type === 'expense') v[a.debit] = T.fmtMoney(t.amount, a.moneyStyle[a.debit]);
      if (a.credit >= 0 && t.type === 'income') v[a.credit] = T.fmtMoney(t.amount, a.moneyStyle[a.credit]);
      return v;
    };
    const append = opts.mode !== 'replace';
    const dataIdx = rows.map((_, i) => i).filter(i => a.kinds[i] === 'data');
    if (append) { // skip transactions already in the table (same date and amount)
      const have = new Set(dataIdx.map(i => `${T.cellDate(rows[i][a.date], o) || ''}|${Math.abs(T.rowValue(rows[i], a))}`));
      txns = txns.filter(t => !have.has(`${t.date}|${t.amount}`));
    }
    const plan = [];
    rows.forEach((_, i) => { if (a.kinds[i] === 'header') plan.push({ from: i, kind: 'header' }); });
    if (append) dataIdx.forEach(i => plan.push({ from: i, kind: 'data' }));
    const tpl = T.dataTemplate(a);
    txns.forEach(t => plan.push({ from: null, template: tpl, kind: 'data', values: toRow(t), bold: false }));
    const curRows = T.planRows(rows, plan);
    const hasTotal = a.kinds.includes('total') || a.kinds.includes('subtotal');
    let final = plan;
    if (hasTotal) {
      const tt = T.totalTemplate(a);
      const sumsAll = T.sums(curRows.filter((_, i) => plan[i].kind === 'data'), a);
      final = [...plan, { from: a.kinds.lastIndexOf('total') >= 0 ? a.kinds.lastIndexOf('total') : null, template: tt.index, kind: 'total', values: T.totalRowValues('Total', sumsAll, a, a.width), bold: tt.bold }];
    }
    return { plan: final, summary: `${append ? 'Added' : 'Replaced with'} ${txns.length} transaction${txns.length === 1 ? '' : 's'} from ${D.formatDate(range.from, 'MMM D')} to ${D.formatDate(range.to, 'MMM D, YYYY')}${type ? ` (${type === 'income' ? 'income' : 'spending'}${f.income_source_id ? ', allowance' : ''})` : ''}`, added: txns.length };
  }

  async preview(docId, action, opts) {
    const d = this.get(docId);
    const r = await this.computeAction(d, action, opts);
    for (const t of r.tables) delete t.plan;
    return r;
  }

  async applyAction(docId, action, opts, base_version, ctx) {
    const d = this.get(docId);
    this.checkBase(d, base_version);
    const r = await this.computeAction(d, action, opts);
    if (!r.changed) throw bad('Nothing to change: the document already looks like that');
    const docx = await this.docx(d);
    const tables = docx.tables();
    for (const t of r.tables) docx.rebuildTable(tables[t.table], t.plan);
    if (r.paragraphs.length) { const els = docx.elements(); for (const p of r.paragraphs) docx.setParagraphText(els[p.id], p.after); }
    const c = this.finance.ctx({ ...ctx, summary: `${ACTION_LABELS[action]}: ${d.title}` });
    const res = this.newVersion(d, await docx.save(), `${ACTION_LABELS[action]}${opts.by ? ` by ${opts.by}` : ''}`, c);
    await this.refreshText(d);
    return { ...res, batch: c.batch, summary: r.summary };
  }

  // ---------- money extraction -> import review ----------
  async extract(docId, sourceId, uploads) {
    const d = this.get(docId);
    const content = await this.content(d);
    const st = this.settings();
    const all = X.sources(content, { order: st.order, today: st.today, period: d.period });
    const src = all.find(s => s.id === sourceId) || all[0];
    if (!src) throw bad('No dates and amounts were found in this document');
    const table = { kind: 'document', rows: src.rows, headerRow: 0 };
    const id = uploads.put({ table, filename: d.original_name, doc: { id: d.id, version_id: content.version.id, refs: src.refs } });
    return { upload_id: id, table, source: { id: src.id, label: src.label, kind: src.kind }, sources: all.map(s => ({ id: s.id, label: s.label })), defaultConfig: src.config };
  }
}

const ACTION_LABELS = { sort: 'Sorted table', totals: 'Recalculated totals', group: 'Grouped with subtotals', format: 'Formatted dates and amounts', clean: 'Cleaned copy', update: 'Updated from records' };

/** Chain plan2 (over rows produced by plan1) back onto the original rows. */
function compose(plan1, plan2, rows1) {
  return plan2.map(p => {
    if (p.from == null) return { ...p };
    const base = plan1[p.from];
    return { from: base.from, template: base.template, kind: p.kind || base.kind, values: p.values || rows1[p.from], bold: p.bold ?? base.bold };
  });
}

/** Which cells changed, which rows were added / removed / moved. */
function diffCells(before, plan, after) {
  const changedCells = []; const added = []; const used = new Set(); let moved = false; const movedRows = [];
  plan.forEach((p, i) => {
    if (p.from == null) { added.push(i); return; }
    used.add(p.from);
    if (p.from !== i) { moved = true; movedRows.push(i); }
    const b = before[p.from] || [];
    after[i].forEach((v, c) => { if (String(v ?? '') !== String(b[c] ?? '')) changedCells.push([i, c]); });
  });
  const removed = before.map((_, i) => i).filter(i => !used.has(i));
  return { changedCells, added, removed, moved, movedRows };
}

/** Date format used by existing cells, so new rows look the same. */
function dateStyle(samples, order) {
  const s = samples.map(x => String(x || '').trim()).find(Boolean) || '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return 'YYYY-MM-DD';
  if (/^\d{1,2}\/\d{1,2}\/\d{4}$/.test(s)) return order === 'DMY' ? 'DD/MM/YYYY' : 'MM/DD/YYYY';
  if (/^[A-Za-z]{3,9}\.? \d{1,2}, \d{4}$/.test(s)) return /^[A-Za-z]{4,}/.test(s) && !/^(sept)/i.test(s) ? 'MMMM D, YYYY' : 'MMM D, YYYY';
  if (/^\d{1,2} [A-Za-z]{3,9}\.? \d{4}$/.test(s)) return 'D MMM YYYY';
  if (/^[A-Za-z]{3} \d{1,2}$/.test(s)) return 'MMM D';
  return order === 'DMY' ? 'DD/MM/YYYY' : 'MM/DD/YYYY';
}

module.exports = { Documents, readContent, kindOf, KINDS, compose, diffCells, dateStyle, ACTION_LABELS };
