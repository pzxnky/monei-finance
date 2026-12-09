'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const JSZip = require('jszip');
const S = require('../scripts/sample-docs');
const { Docx } = require('../src/lib/docx');
const T = require('../src/lib/doctable');
const X = require('../src/lib/docextract');
const C = require('../src/lib/docclassify');
const importer = require('../src/services/importer');
const { startApp } = require('./helpers');

const TODAY = '2026-12-09';
const parts = async (buf) => { const z = await JSZip.loadAsync(buf); const o = {}; for (const n of Object.keys(z.files)) if (!z.files[n].dir) o[n] = await z.file(n).async('string'); return o; };
async function parse(buf) {
  const d = await Docx.load(buf);
  const blocks = d.blocks();
  return { d, blocks, tables: blocks.filter(b => b.type === 'table').map(b => b.rows), paragraphs: blocks.filter(b => b.type === 'p').map(b => ({ id: b.id, text: b.text, heading: b.heading })), text: d.text() };
}

test('docx: paragraphs, headings and tables are read', async () => {
  const p = await parse(await S.expensesDoc());
  assert.equal(p.blocks[0].type, 'p'); assert.equal(p.blocks[0].heading, 1); assert.equal(p.blocks[0].text, 'November 2026 expenses');
  assert.deepEqual(p.tables[0][0], ['Date', 'Description', 'Category', 'Amount']);
  assert.deepEqual(p.tables[0][3], ['2026-11-12', 'Meralco bill', 'Bills', 'PHP 1,450.75']);
  assert.equal(p.tables[0].length, 7);
  assert.match(p.text, /lunch with classmates/);
});

test('extraction: table with header, mixed dates, ₱/PHP/comma amounts, total row skipped', async () => {
  const p = await parse(await S.expensesDoc());
  const src = X.tableSource(p.tables[0], { today: TODAY });
  assert.equal(src.rows.length, 6); // header + 5 data rows, the Total row is skipped
  assert.equal(src.skipped, 1);
  const rows = importer.applyMapping({ rows: src.rows }, { ...src.config, default_account_id: 1 }, envFor());
  assert.deepEqual(rows.map(r => [r.date, r.amount, r.type]), [
    ['2026-11-07', 16400, 'expense'], ['2026-11-03', 25000, 'expense'], ['2026-11-12', 145075, 'expense'], ['2026-11-05', 123450, 'expense'], ['2026-11-20', 9900, 'expense']]);
  assert.equal(src.refs[3], 'Table 1, row 4');
});

test('extraction: table without header, negatives in parentheses and minus', async () => {
  const p = await parse(await S.noHeaderDoc());
  const src = X.tableSource(p.tables[0], { today: TODAY });
  const rows = importer.applyMapping({ rows: src.rows }, { ...src.config, default_account_id: 1 }, envFor());
  assert.deepEqual(rows.map(r => [r.date, r.type, r.amount]), [['2026-12-01', 'expense', 12000], ['2026-12-02', 'income', 100000], ['2026-12-03', 'expense', 9550]]);
});

test('extraction: paragraph lists, carried dates, allowance and loan mentions', async () => {
  const p = await parse(await S.allowanceDoc());
  const src = X.paragraphSource(p.paragraphs, { period: '2026-11', today: TODAY });
  assert.deepEqual(src.rows.slice(1).map(r => [r[0], r[2], r[3], r[4]]), [
    ['2026-11-06', '2000.00', 'income', 'Allowance'], ['2026-11-07', '189.00', 'expense', ''], ['2026-11-07', '164.00', 'expense', ''],
    ['2026-11-13', '2000.00', 'income', 'Allowance'], ['2026-11-13', '-45.50', 'expense', '']]);
  const loan = X.paragraphSource((await parse(await S.loanDoc())).paragraphs, { today: TODAY });
  assert.equal(loan.rows[1][4], 'Loans');
  const st = X.sources(await parse(await S.statementDoc()), { today: TODAY });
  assert.deepEqual(st.map(s => s.id), ['table:0']); // "Opening balance" / account number lines are not transactions
});

test('classification and period of each sample, folders', async () => {
  const want = { 'November 2026 expenses.docx': ['statement', '2026-11'], 'BPI_Statement_Nov2026.docx': ['statement', '2026-11'], 'Allowance log.docx': ['allowance', '2026-11'],
    'Budget plan 2026.docx': ['budget', '2026'], 'IOU John.docx': ['loan', '2026-10'], 'Notes.docx': ['notes', null], 'gcash copy.docx': ['statement', '2026-12'] };
  for (const [name, buf] of Object.entries(await S.all())) {
    const p = await parse(buf);
    const moneyRows = X.sources(p, { today: TODAY }).reduce((s, x) => s + x.rows.length - 1, 0);
    const c = C.classify({ filename: name, title: p.paragraphs[0]?.text, text: p.text, moneyRows });
    const period = C.detectPeriod({ filename: name, title: p.paragraphs[0]?.text, text: p.text }, { today: TODAY });
    assert.deepEqual([c.class, period], want[name], name);
  }
  assert.equal(C.folderFor('budget', '2026'), 'Budget plans/2026');
  assert.equal(C.folderFor('notes', null), 'Notes/No date');
  // receipts from text
  assert.equal(C.classify({ filename: 'scan.txt', text: 'PUREGOLD\nOFFICIAL RECEIPT\nTOTAL DUE 397.50\nCASH 500.00\nCHANGE 102.50', moneyRows: 3 }).class, 'receipt');
});

test('classifier learns from the owner: file-name rules', () => {
  assert.equal(C.fileKey('BPI_Statement_Nov-2026 (2).docx'), 'bpi statement');
  assert.equal(C.fileKey('Kuya Bens list December 2026.docx'), 'kuya bens list');
  const rules = [{ pattern: 'kuya bens list', class: 'receipt' }];
  assert.equal(C.classify({ filename: 'Kuya Bens list January 2027.docx', text: 'budget plan for food', moneyRows: 4 }, rules).class, 'receipt');
  assert.equal(C.classify({ filename: 'Other list.docx', text: 'monthly budget plan', moneyRows: 4 }, rules).class, 'budget');
});

test('table math: totals, subtotals, sort, group, format', async () => {
  const exp = (await parse(await S.expensesDoc())).tables[0];
  const r = T.recalcTotals(exp, { today: TODAY });
  assert.deepEqual(r.changes.map(c => [c.before, c.after, c.afterCents]), [['₱3,000.00', '₱3,198.25', 319825]]); // 164 + 250 + 1450.75 + 1234.50 + 99
  const bud = (await parse(await S.budgetDoc())).tables[0];
  const b = T.recalcTotals(bud, { today: TODAY });
  assert.deepEqual(b.changes.map(c => [c.label, c.after]), [['Subtotal needs', '6,500.00'], ['Grand total', '9,500.00']]);
  assert.equal(T.recalcTotals(T.planRows(bud, b.plan), { today: TODAY }).changes.length, 0); // second pass: nothing left to fix
  const s = T.sortTable(exp, { by: 'date', today: TODAY });
  const sorted = T.planRows(exp, s.plan);
  assert.deepEqual(sorted.map(x => x[1]), ['Description', 'Jollibee lunch', 'Puregold groceries', 'Grab to school', 'Meralco bill', 'Load', '']);
  assert.equal(sorted[6][0], 'Total'); // total stays last
  const byAmt = T.planRows(exp, T.sortTable(exp, { by: 'amount', dir: 'desc', today: TODAY }).plan).slice(1, 6).map(x => x[1]);
  assert.deepEqual(byAmt, ['Meralco bill', 'Puregold groceries', 'Jollibee lunch', 'Grab to school', 'Load']); // largest first
  const g = T.groupTable(exp, { by: 'category', today: TODAY });
  const grouped = T.planRows(exp, g.plan);
  assert.deepEqual(grouped.filter((_, i) => g.plan[i].kind === 'subtotal').map(x => [x[1], x[3]]), [['Subtotal Bills', '₱1,549.75'], ['Subtotal Food', '₱250.00'], ['Subtotal Groceries', '₱1,234.50'], ['Subtotal Transport', '₱164.00']]);
  assert.deepEqual(grouped[grouped.length - 1].slice(1), ['Total', '', '₱3,198.25']);
  const f = T.formatTable(exp, { today: TODAY, symbol: '₱', dateFormat: 'MM/DD/YYYY' });
  const formatted = T.planRows(exp, f.plan);
  assert.deepEqual(formatted.slice(1, 6).map(x => [x[0], x[3]]), [['11/07/2026', '₱164.00'], ['11/03/2026', '₱250.00'], ['11/12/2026', '₱1,450.75'], ['11/05/2026', '₱1,234.50'], ['11/20/2026', '₱99.00']]);
  assert.equal(T.cellMoney('(1,299.00)'), -129900); assert.equal(T.cellMoney('PHP 1,450.75'), 145075); assert.equal(T.cellMoney('2026'), null); assert.equal(T.cellMoney('11/02/2026'), null);
});

test('round trip: editing keeps styles, fonts and table style', async () => {
  const buf = await S.expensesDoc();
  const before = await parts(buf);
  const d = await Docx.load(buf);
  d.applyOps([{ op: 'cell', table: 0, row: 2, col: 3, text: '₱260.00' }, { op: 'paragraph', id: 1, text: 'Edited intro line.' }, { op: 'addRow', table: 0, after: 5, values: ['11/21/2026', 'Haircut', 'Personal', '₱150.00'] }]);
  const s = T.sortTable((await parse(await d.save())).tables[0], { by: 'date', today: TODAY });
  const d2 = await Docx.load(await d.save());
  d2.rebuildTable(d2.tables()[0], s.plan);
  const out = await d2.save();
  const after = await parts(out);
  // every part except the document body is byte-identical (styles, numbering, settings, theme, fonts)
  for (const name of Object.keys(before)) if (name !== 'word/document.xml') assert.equal(after[name], before[name], name);
  assert.match(after['word/styles.xml'], /w:styleId="MoneyTable"/);
  const reread = await Docx.load(out);
  const t = reread.tables()[0];
  // table properties (style, width) unchanged
  const tblPr = (x) => /<w:tblPr>.*?<\/w:tblPr>/s.exec(x)[0];
  assert.equal(tblPr(after['word/document.xml']), tblPr(before['word/document.xml']));
  // the edited cell and the new row keep Georgia 11pt
  const rows = reread.rowsOf(t);
  const cellXml = (tr, c) => new (require('@xmldom/xmldom').XMLSerializer)().serializeToString(reread.cellsOf(tr)[c]);
  const edited = rows.find(tr => reread.cellText(reread.cellsOf(tr)[1]) === 'Jollibee lunch');
  assert.match(cellXml(edited, 3), /w:rFonts w:ascii="Georgia"/); assert.match(cellXml(edited, 3), /<w:sz w:val="22"\/>/); assert.match(cellXml(edited, 3), />₱260.00</);
  const added = rows.find(tr => reread.cellText(reread.cellsOf(tr)[1]) === 'Haircut');
  assert.match(cellXml(added, 1), /Georgia/);
  // header row still shaded and bold
  assert.match(cellXml(rows[0], 0), /w:fill="D9EAD3"/); assert.match(cellXml(rows[0], 0), /<w:b\/>/);
  const m = reread.blocks().find(b => b.type === 'table').rows;
  assert.deepEqual(m.map(r => r[1]), ['Description', 'Jollibee lunch', 'Puregold groceries', 'Grab to school', 'Meralco bill', 'Load', 'Haircut', '']);
  assert.equal(reread.blocks()[1].text, 'Edited intro line.');
});

function envFor(existing = []) {
  return {
    categories: [{ id: 1, name: 'Other', kind: 'expense' }, { id: 2, name: 'Allowance', kind: 'income' }, { id: 3, name: 'Other income', kind: 'income' }, { id: 4, name: 'Loans', kind: 'expense' }],
    accounts: [{ id: 1, name: 'Cash' }], rules: [], dateOrder: 'MDY', existing,
    categorize: (text, kind) => (kind === 'income' ? 3 : 1),
  };
}

test('documents service: upload, auto-file, override + learning, actions with versions, undo, restore, import links', async () => {
  const s = await startApp();
  try {
    const c = s.client();
    await c.post('/api/auth/signup', { username: 'owner', password: 'correct horse' });
    const cash = (await c.post('/api/accounts', { name: 'Cash', kind: 'cash', opening_balance: 500000 })).data.row;
    const up = async (name, buf) => { const fd = new FormData(); fd.append('file', new Blob([buf]), name); const r = await c.post('/api/documents', undefined, { form: fd }); assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data.row; };
    const exp = await up('November 2026 expenses.docx', await S.expensesDoc());
    const bud = await up('Budget plan 2026.docx', await S.budgetDoc());
    const allow = await up('Allowance log.docx', await S.allowanceDoc());
    const notes = await up('notes.txt', Buffer.from('Remember: pay rent on Friday\nBuy rice'));
    assert.deepEqual([exp.class, exp.folder], ['statement', 'Statements/2026-11']);
    assert.deepEqual([bud.class, bud.folder], ['budget', 'Budget plans/2026']);
    assert.equal(allow.class, 'allowance'); assert.equal(notes.kind, 'txt');
    // bad files
    const fd = new FormData(); fd.append('file', new Blob(['not a zip']), 'fake.docx');
    assert.equal((await c.post('/api/documents', undefined, { form: fd })).status, 400);
    // search, filters, folders
    assert.deepEqual((await c.get('/api/documents?q=meralco')).data.map(d => d.id), [exp.id]);
    assert.deepEqual((await c.get('/api/documents?class=budget')).data.map(d => d.id), [bud.id]);
    assert.ok((await c.get('/api/documents/meta')).data.folders.some(f => f.folder === 'Allowance records/2026-11'));
    // owner override teaches the classifier
    let r = await c.put(`/api/documents/${notes.id}`, { class: 'receipt' });
    assert.equal(r.data.row.folder, 'Receipts/No date');
    assert.equal(s.db.prepare("SELECT class FROM doc_rules WHERE pattern = 'notes'").get().class, 'receipt');
    const notes2 = await up('Notes 2027.txt', Buffer.from('Remember the umbrella'));
    assert.equal(notes2.class, 'receipt');
    // totals action: preview does not save; apply makes version 2; undo goes back; restore works
    const pv = (await c.post(`/api/documents/${bud.id}/actions/preview`, { action: 'totals' })).data;
    assert.deepEqual(pv.tables[0].changes.map(x => x.after), ['6,500.00', '9,500.00']);
    assert.equal((await c.get(`/api/documents/${bud.id}`)).data.versions.length, 1);
    r = await c.post(`/api/documents/${bud.id}/actions/apply`, { action: 'totals', base_version: pv.base_version });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    let det = (await c.get(`/api/documents/${bud.id}`)).data;
    assert.equal(det.versions.length, 2);
    assert.equal(det.content.blocks.find(b => b.type === 'table').rows[7][1], '9,500.00');
    // stale base version is refused
    assert.equal((await c.post(`/api/documents/${bud.id}/actions/apply`, { action: 'sort', base_version: pv.base_version })).status, 409);
    await c.post('/api/undo', { batch: r.data.batch });
    det = (await c.get(`/api/documents/${bud.id}`)).data;
    assert.equal(det.versions.length, 1);
    assert.equal(det.content.blocks.find(b => b.type === 'table').rows[7][1], '10,000.00');
    // edit a cell through the editor API, then restore version 1
    r = await c.put(`/api/documents/${exp.id}/content`, { base_version: exp.current_version, ops: [{ op: 'cell', table: 0, row: 1, col: 3, text: '₱170.00' }] });
    assert.equal(r.data.version.version_no, 2);
    det = (await c.get(`/api/documents/${exp.id}`)).data;
    const v1 = det.versions.find(v => v.version_no === 1);
    const dl = await c.get(`/api/documents/${exp.id}/versions/${v1.id}/download`, { raw: true });
    assert.equal((await Docx.load(Buffer.from(await dl.arrayBuffer()))).tableMatrix((await Docx.load(Buffer.from(await (await c.get(`/api/documents/${exp.id}/versions/${v1.id}/download`, { raw: true })).arrayBuffer()))).tables()[0])[1][3], '₱164.00');
    r = await c.post(`/api/documents/${exp.id}/versions/${v1.id}/restore`, {});
    assert.equal(r.data.version.version_no, 3);
    det = (await c.get(`/api/documents/${exp.id}`)).data;
    assert.equal(det.content.blocks.find(b => b.type === 'table').rows[1][3], '₱164.00');
    // money: extract -> preview (duplicates) -> commit links transactions to the document rows
    await c.post('/api/transactions', { date: '2026-11-03', type: 'expense', amount: '250', account_id: cash.id, merchant: 'Jollibee lunch' });
    const x = (await c.post(`/api/documents/${exp.id}/extract`, {})).data;
    assert.equal(x.total_rows, 6);
    const prev = (await c.post('/api/import/preview', { upload_id: x.upload_id, config: x.config })).data;
    assert.deepEqual(prev.rows.map(rr => rr.duplicate), [false, true, false, false, false]);
    r = await c.post('/api/import/commit', { upload_id: x.upload_id, config: x.config, include: prev.rows.filter(rr => !rr.duplicate).map(rr => rr.index), overrides: { 5: { amount: '100.00', merchant: 'Load (edited)' } }, save_mapping: { name: 'My expense table' } });
    assert.equal(r.data.created, 4);
    det = (await c.get(`/api/documents/${exp.id}`)).data;
    assert.deepEqual(det.transactions.map(t => [t.merchant, t.amount, t.document_ref]).sort((a, b) => a[2].localeCompare(b[2])), [
      ['Grab to school', 16400, 'Table 1, row 2'], ['Meralco bill', 145075, 'Table 1, row 4'], ['Puregold groceries', 123450, 'Table 1, row 5'], ['Load (edited)', 10000, 'Table 1, row 6']]);
    // the next document with the same table layout gets the saved mapping (one click)
    const exp2 = await up('December 2026 expenses.docx', await S.expensesDoc());
    const x2 = (await c.post(`/api/documents/${exp2.id}/extract`, {})).data;
    assert.equal(x2.matched_mapping.name, 'My expense table');
    // allowance paragraphs: income rows are linked to the Allowance source
    const xa = (await c.post(`/api/documents/${allow.id}/extract`, {})).data;
    const pa = (await c.post('/api/import/preview', { upload_id: xa.upload_id, config: xa.config })).data;
    r = await c.post('/api/import/commit', { upload_id: xa.upload_id, config: xa.config, include: pa.rows.map(rr => rr.index) });
    assert.equal(r.data.created, 5);
    const src = (await c.get('/api/income')).data.sources.find(z => z.name === 'Allowance');
    assert.equal(s.db.prepare('SELECT COUNT(*) n FROM transactions WHERE income_source_id = ? AND document_id = ?').get(src.id, allow.id).n, 2);
    // chat: plan + execute a document edit, then file documents
    let card = (await c.post('/api/chat', { text: 'fix the totals in budget plan 2026.docx' })).data;
    assert.equal(card.kind, 'confirm', JSON.stringify(card));
    r = (await c.post('/api/chat/execute', { action: card.action })).data;
    assert.match(r.text, /version 3/); // numbers are never reused: version 2 was undone above
    card = (await c.post('/api/chat', { text: 'sort my November doc by date' })).data;
    assert.equal(card.kind, 'confirm');
    assert.equal(card.action.document_id, exp2.id); // newest November document with a table (its heading says November 2026)
    card = (await c.post('/api/chat', { text: 'import the expenses from the doc I just uploaded' })).data;
    assert.match(card.link, new RegExp(`#/documents/${exp2.id}\\?import=`));
    card = (await c.post('/api/chat', { text: 'update my allowance log with this week' })).data;
    assert.ok(['confirm', 'answer'].includes(card.kind));
    s.db.prepare("UPDATE documents SET folder = 'Somewhere', folder_source = 'auto' WHERE id = ?").run(exp2.id);
    card = (await c.post('/api/chat', { text: 'file my documents' })).data;
    assert.equal(card.kind, 'confirm');
    r = (await c.post('/api/chat/execute', { action: card.action })).data;
    assert.equal(s.db.prepare('SELECT folder FROM documents WHERE id = ?').get(exp2.id).folder, 'Statements/2026-11'); // its heading says November 2026
    // files are only served to a signed-in session
    const anon = s.client();
    assert.equal((await anon.get(`/api/documents/${exp.id}/download`)).status, 401);
    // backups include documents and their files
    const backup = JSON.parse(await (await c.get('/api/backup', { raw: true })).text());
    assert.ok(backup.tables.documents.length >= 5 && Object.keys(backup.files).some(f => f.startsWith('documents/')));
  } finally { await s.stop(); }
});
