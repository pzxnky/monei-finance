'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const ExcelJS = require('exceljs');
const { HyperFormula } = require('hyperformula');
const S = require('../scripts/sample-docs');
const B = require('../src/lib/billsdoc');
const P = require('../src/lib/billsplan');
const { splitInstallments } = require('../src/lib/installments');
const { parseCommand } = require('../src/lib/chatparse');
const { makeCtx } = require('./helpers-ctx');
const { startApp } = require('./helpers');

const TODAY = '2026-12-11';
const parsed = () => B.parseBills(S.BILLS_LINES, { today: TODAY });
const plan = (carry, parse = parsed()) => {
  const wk = P.weeksFromDoc(parse.docWeeks).map(w => ({ ...w, doc_info: JSON.stringify(w.doc_info), notes: w.notes.join('\n'), balance_source: 'doc' }));
  return P.buildPlan(parse.items.map((x, i) => ({ ...x, id: i + 1 })), wk, { carry, today: TODAY });
};
const week = (p, month, n) => p.months.find(m => m.month === month).weeks.find(w => w.week === n);

test('lender names are normalized', () => {
  assert.equal(B.normalizeLender('TiktokLoan').name, 'Tiktok Loan');
  assert.equal(B.normalizeLender('Tiktok Pay').name, 'Tiktok PayLater');
  assert.equal(B.normalizeLender('tiktok   paylater').name, 'Tiktok PayLater');
  assert.equal(B.normalizeLender('Shopee paylater').name, 'Shopee PayLater');
  assert.equal(B.normalizeLender('ATOME CASH').name, 'Atome Cash');
  assert.equal(B.normalizeLender('balance tiktok if loan'), null);
  assert.equal(B.monthFromWord('uly'), 7);
  assert.equal(B.monthFromWord('JANUARY'), 1);
  assert.equal(B.looksLikeBills(S.BILLS_LINES), true);
  assert.equal(B.looksLikeBills(['Things to remember', 'Bring the umbrella']), false);
});

test('parser: months, years, typos, duplicates, statuses, notes', () => {
  const r = parsed();
  const at = (d, lender) => r.items.filter(i => i.due_date === d && i.lender === lender);
  assert.equal(r.items.length, 24);
  assert.deepEqual(r.months, ['2026-07', '2026-09', '2026-10', '2026-11', '2026-12', '2027-01', '2027-02', '2027-04', '2027-05', '2027-08']);
  // December has no heading; its lines start December
  assert.equal(at('2026-12-01', 'Atome Loan').length, 2);
  // "October 19" inside November / December -> the 19th of that month (Atome Card)
  assert.equal(at('2026-11-19', 'Atome Card')[0].amount, 500000);
  const card = at('2026-12-19', 'Atome Card')[0];
  assert.deepEqual([card.amount, card.statement_balance, card.status], [600000, 1200000, 'unpaid']);
  // the same loan twice on one day stays two bills
  assert.deepEqual(at('2027-01-01', 'Atome Loan').map(i => i.occurrence), [1, 2]);
  // "1K REMAIN" -> partial, 1,000 still to pay
  const part = at('2026-10-18', 'Atome Loan')[0];
  assert.deepEqual([part.status, part.paid_amount], ['partial', 500000]);
  // "APRILWEEK 5"-style heading and a month without a heading ("May 1")
  assert.equal(at('2027-04-01', 'Atome Loan').length, 1);
  assert.equal(at('2027-05-01', 'Atome Loan').length, 1);
  // "August" with no date line -> the lender's usual day, flagged
  assert.equal(at('2027-08-01', 'Atome Loan').length, 1);
  assert.ok(r.flags.some(f => /no date line in August 2027/.test(f.message)));
  // November listed twice: one set of bills; paid if either copy says PAID
  assert.equal(at('2026-11-17', 'Tiktok Loan').length, 1);
  assert.equal(at('2026-11-17', 'Tiktok Loan')[0].status, 'paid');
  assert.equal(at('2026-11-01', 'Atome Loan').length, 1);
  // past bills without (PAID) are unpaid and flagged
  for (const [d, l] of [['2026-07-23', 'Tiktok Loan'], ['2026-11-26', 'Shopee Loan']]) assert.equal(at(d, l)[0].status, 'unpaid');
  assert.ok(r.flags.some(f => /Jul 23, 2026 is not marked PAID/.test(f.message)));
  assert.ok(r.flags.some(f => /"uly Bill" read as July/.test(f.message)));
  assert.ok(r.flags.some(f => /statement balance ₱12,000, minimum due ₱6,000/.test(f.message)));
  // loose notes stay notes, the allowance is an income note
  const notes = r.monthNotes.filter(n => n.kind !== 'heading');
  assert.ok(notes.some(n => n.kind === 'income' && n.amount === 1000000 && n.month === '2026-09'));
  assert.ok(notes.some(n => n.kind === 'total' && n.amount === 450000 && n.month === '2026-07'));
  const decW3 = r.docWeeks.find(w => w.month === '2026-12' && w.label === 'WEEK 3');
  assert.equal(decW3.balance, null);
  assert.ok(decW3.notes.some(n => /if sell/.test(n)));
  assert.ok(!r.items.some(i => /balance tiktok/.test(i.text)));
});

test('weekly math without carry-over: short / left and the document\'s own figures', () => {
  const p = plan(false);
  const nov1 = week(p, '2026-11', 1);
  assert.deepEqual([nov1.due, nov1.balance, nov1.result, nov1.short], [680000, 300000, -380000, 380000]);
  assert.deepEqual(nov1.checks.map(c => [c.doc, c.computed, c.agrees]), [[-370000, -380000, false]]); // document says short 3,700
  // January: the document's WEEK 1 and WEEK 2 fall in calendar week 1; their balances add up
  const jan1 = week(p, '2027-01', 1);
  assert.deepEqual([jan1.due, jan1.balance, jan1.result], [750000, 700000, -50000]);
  assert.ok(jan1.checks.every(c => c.agrees));
  assert.equal(jan1.doc.find(b => b.label === 'WEEK 2').labelNote, 'Your label "WEEK 2" = calendar week 1');
  const apr = week(p, '2027-04', 1);
  assert.deepEqual(apr.checks.map(c => [c.doc, c.computed]), [[-9900, -10000]]);
  assert.equal(week(p, '2026-12', 1).result, 140000);
  assert.equal(week(p, '2026-12', 3).result, null); // no money figure ("10k if sell" is only a note)
  const nov = p.months.find(m => m.month === '2026-11');
  assert.deepEqual([nov.total, nov.paid, nov.toPay], [1290000, 1260000, 30000]);
});

test('carry-over on: leftovers move forward, shortfalls never do', () => {
  const p = plan(true);
  const dec1 = week(p, '2026-12', 1), dec3 = week(p, '2026-12', 3), dec4 = week(p, '2026-12', 4), jan1 = week(p, '2027-01', 1), feb1 = week(p, '2027-02', 1);
  assert.equal(week(p, '2026-11', 1).carryIn, 0); // the paid history's balance notes do not carry into the plan
  assert.deepEqual([dec1.carryIn, dec1.result, dec1.carryOut], [0, 140000, 140000]);
  assert.deepEqual([dec3.balance, dec3.carryIn, dec3.available, dec3.result, dec3.carryOut], [null, 140000, 140000, -1060000, 0]);
  assert.deepEqual([dec4.carryIn, dec4.result, dec4.carryOut], [0, 170000, 170000]);
  assert.deepEqual([jan1.carryIn, jan1.available, jan1.result], [170000, 870000, 120000]);
  assert.deepEqual([feb1.carryIn, feb1.result], [120000, 110000]);
  assert.deepEqual([jan1.weekCheck.doc, jan1.weekCheck.computed, jan1.weekCheck.agrees], [-50000, 120000, false]);
  // a week with money but no bills carries its whole balance
  const q = P.buildPlan([{ id: 1, lender: 'Atome Loan', due_date: '2027-03-20', amount: 100000, status: 'unpaid', paid_amount: 0 }],
    [{ month: '2027-03', week: 1, balance: 250000, balance_source: 'owner' }, { month: '2027-03', week: 3, balance: 0, balance_source: 'owner' }], { carry: true, today: TODAY });
  const w1 = q.months[0].weeks.find(w => w.week === 1), w3 = q.months[0].weeks.find(w => w.week === 3);
  assert.deepEqual([w1.due, w1.carryOut, w3.carryIn, w3.result], [0, 250000, 250000, 150000]);
});

test('per-lender totals, summary', () => {
  const p = plan(true);
  const atome = p.lenders.find(l => l.lender === 'Atome Loan');
  // 6,000 (1K remains on Oct 18: 1,000) + Dec 18 6,000 + Jan 2x3,100 + Feb, Apr, May, Aug 3,100
  assert.equal(atome.remaining, 100000 + 600000 + 310000 * 6);
  assert.equal(atome.payoffMonth, '2027-08');
  assert.equal(p.lenders.find(l => l.lender === 'Tiktok PayLater').remaining, 0);
  assert.equal(p.summary.overdue, 400000 + 30000 + 140000 + 100000); // Jul 23, Nov 26, Dec 5, the 1K left on Oct 18
  assert.equal(p.summary.nextBill.due_date, '2026-12-18');
  assert.equal(p.summary.owed, p.lenders.reduce((s, l) => s + l.remaining, 0));
});

test('installments: exact split, custom amount, coverage', () => {
  assert.deepEqual(splitInstallments(1826000, 3).rows.map(r => r.amount), [608667, 608667, 608666]);
  const six = splitInstallments(1826000, 6, { first: '2026-12-19' });
  assert.deepEqual(six.rows.map(r => r.amount), [304333, 304333, 304333, 304333, 304333, 304335]);
  assert.equal(six.covered, 1826000);
  assert.deepEqual(six.rows.map(r => r.due_date), ['2026-12-19', '2027-01-19', '2027-02-19', '2027-03-19', '2027-04-19', '2027-05-19']);
  const custom = splitInstallments(1826000, 3, { amount: 600000 });
  assert.deepEqual([custom.rows[2].amount, custom.coverage], [600000, -26000]); // 3 x 6,000 leaves 260 uncovered
  const fee = splitInstallments(1826000, 3, { fee: 5000 });
  assert.deepEqual([fee.rows[0].amount, fee.totalToPay], [613667, 1841000]);
  assert.throws(() => splitInstallments(0, 3));
  assert.deepEqual(splitInstallments(1000, 3).rows.map(r => r.amount), [333, 333, 334]);
});

test('chat commands for bills', () => {
  const c = makeCtx(TODAY);
  const like = (t, exp) => { const r = parseCommand(t, c); for (const [k, v] of Object.entries(exp)) assert.deepEqual(r[k], v, `${t}: ${JSON.stringify(r)}`); };
  like('what bills are due this week?', { intent: 'bills_due', range: 'this_week' });
  like('any bills due next week', { intent: 'bills_due', range: 'next_week' });
  like('mark Atome 3952 paid', { intent: 'bills_pay', provider: 'Atome', amount: 395200 });
  like('paid 946 tiktok', { intent: 'bills_pay', provider: 'Tiktok', amount: 94600 });
  like('paid 6956 atome loan yesterday', { intent: 'bills_pay', lender: 'Atome Loan', amount: 695600, date: '2026-12-10' });
  like('how much am I short this week?', { intent: 'bills_short', next: false });
  like('how much do I still owe Atome?', { intent: 'bills_owed', provider: 'Atome' });
  like('how much do i owe on atome card', { intent: 'bills_owed', lender: 'Atome Card' });
  like('split atome card 18260 into 3 months', { intent: 'bills_split', lender: 'Atome Card', months: 3, balance: 1826000 });
  like('split atome card into 6 months', { intent: 'bills_split', lender: 'Atome Card', months: 6, balance: null });
  like('set atome card balance to 18260', { intent: 'bills_set_balance', lender: 'Atome Card', balance: 1826000 });
  like('make my bills spreadsheet', { intent: 'bills_export', format: 'xlsx' });
  like('bills pdf', { intent: 'bills_export', format: 'pdf' });
  // other commands still work
  like('how much do I still owe John?', { intent: 'loan_balance' });
  like('make my November statement as a spreadsheet', { intent: 'statement' });
  like('grab 180', { intent: 'add_transaction' });
});

test('bills service: import through Documents, re-import, pay/unpay/undo, split, chat, xlsx formulas', async () => {
  const s = await startApp();
  try {
    const c = s.client();
    await c.post('/api/auth/signup', { username: 'owner', password: 'correct horse' });
    await c.post('/api/accounts', { name: 'GCash', kind: 'ewallet', opening_balance: 5000000 });
    const upload = async (buf, name) => { const fd = new FormData(); fd.append('file', new Blob([buf]), name); return (await c.post('/api/documents', undefined, { form: fd })).data.row; };
    const doc = await upload(await S.billsDoc(), 'bills plan.docx');
    let r = await c.post('/api/bills/import/preview', { document_id: doc.id });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.deepEqual([r.data.counts.total, r.data.counts.new], [24, 24]);
    assert.ok(r.data.mismatches.length >= 2);
    r = await c.post('/api/bills/import', { document_id: doc.id });
    assert.deepEqual([r.data.created, r.data.updated], [24, 0]);
    // importing the same document again changes nothing
    r = await c.post('/api/bills/import', { document_id: doc.id });
    assert.deepEqual([r.data.created, r.data.updated, r.data.unchanged], [0, 0, 24]);
    let plan = (await c.get('/api/bills')).data;
    assert.equal(plan.carry, true); // on by default
    assert.ok(plan.flags.some(f => f.kind === 'math' && /your document says short ₱3,700/.test(f.message)));
    assert.ok(plan.notes.some(n => n.kind === 'income' && n.amount === 1000000));
    // owner pays a bill in the app; a later document version marks Jan 1 paid and changes Jan 5's amount
    const dec18 = s.db.prepare("SELECT * FROM bill_items WHERE lender = 'Atome Loan' AND due_date = '2026-12-18'").get();
    r = await c.post(`/api/bills/items/${dec18.id}/pay`, { amount: '2,000' });
    assert.deepEqual([r.data.row.status, r.data.row.paid_amount, r.data.transaction.amount], ['partial', 200000, 200000]);
    assert.equal(r.data.transaction.category_id, s.db.prepare("SELECT id FROM categories WHERE name = 'Loans'").get().id);
    const payBatch = r.data.batch;
    r = await c.post(`/api/bills/items/${dec18.id}/pay`, {});
    assert.equal(r.data.row.status, 'paid');
    assert.equal(s.db.prepare('SELECT COUNT(*) n FROM transactions WHERE bill_item_id = ? AND deleted_at IS NULL').get(dec18.id).n, 2);
    await c.post('/api/undo', { batch: r.data.batch });
    assert.equal(s.repo.get('bill_items', dec18.id).status, 'partial');
    const v2 = S.BILLS_LINES.map(l => (l === '1300 Shopee paylater' ? '1350 Shopee paylater' : l)).map(l => (l === 'January 1' ? 'January 1' : l));
    const jan1 = v2.indexOf('January 1'); v2[jan1 + 1] = '3100 Atome Loan (PAID)';
    const fd2 = new FormData(); fd2.append('file', new Blob([await S.billsDoc(v2)]), 'bills plan v2.docx');
    const doc2 = (await c.post('/api/documents', undefined, { form: fd2 })).data.row;
    r = await c.post('/api/bills/import', { document_id: doc2.id });
    assert.deepEqual([r.data.created, r.data.updated], [0, 2]);
    assert.equal(s.db.prepare('SELECT COUNT(*) n FROM bill_items WHERE deleted_at IS NULL').get().n, 24);
    assert.equal(s.db.prepare("SELECT amount FROM bill_items WHERE due_date = '2027-01-05'").get().amount, 135000);
    assert.equal(s.repo.get('bill_items', dec18.id).paid_amount, 200000); // the app's payment is not undone by the document
    // unpay removes the app payment
    await c.post(`/api/bills/items/${dec18.id}/unpay`, {});
    assert.equal(s.db.prepare('SELECT COUNT(*) n FROM transactions WHERE bill_item_id = ? AND deleted_at IS NULL').get(dec18.id).n, 0);
    void payBatch;
    // week balance set by the owner survives a re-import
    await c.put('/api/bills/weeks', { month: '2026-12', week: 3, balance: '5000' });
    await c.post('/api/bills/import', { document_id: doc2.id });
    assert.equal(s.db.prepare("SELECT balance FROM bill_weeks WHERE month = '2026-12' AND week = 3").get().balance, 500000);
    // debt balance and split, then re-split after one installment is paid
    r = await c.put('/api/bills/debts', { lender: 'Atome Card', balance: '18,260' });
    assert.equal(r.data.row.current_balance, 1826000);
    r = await c.post('/api/bills/split/preview', { lender: 'Atome Card', months: 3 });
    assert.deepEqual([r.data.first, r.data.rows.map(x => x.amount), r.data.replaces.length], ['2026-12-19', [608667, 608667, 608666], 1]);
    r = await c.post('/api/bills/split', { lender: 'Atome Card', months: 3 });
    let cards = s.db.prepare("SELECT * FROM bill_items WHERE lender = 'Atome Card' AND deleted_at IS NULL AND due_date >= '2026-12-01' ORDER BY due_date").all();
    assert.deepEqual(cards.map(x => x.amount), [608667, 608667, 608666]);
    await c.post(`/api/bills/items/${cards[0].id}/pay`, {});
    r = await c.post('/api/bills/split', { lender: 'Atome Card', months: 6, balance: '12,173.33', first: '2027-01-19' });
    cards = s.db.prepare("SELECT * FROM bill_items WHERE lender = 'Atome Card' AND deleted_at IS NULL AND due_date >= '2026-12-01' ORDER BY due_date").all();
    assert.equal(cards.length, 7);
    assert.equal(cards[0].status, 'paid');
    assert.equal(cards.slice(1).reduce((x, i) => x + i.amount, 0), 1217333);
    assert.ok(s.db.prepare("SELECT COUNT(*) n FROM audit WHERE entity = 'bill_debts' AND action = 'update'").get().n >= 1); // balance change is in History
    // chat
    let card = (await c.post('/api/chat', { text: 'mark Atome 3100 paid' })).data;
    assert.equal(card.kind, 'confirm', JSON.stringify(card));
    assert.match(card.rows[1][1], /overdue|Jan|Feb/);
    r = (await c.post('/api/chat/execute', { action: card.action })).data;
    assert.match(r.text, /Marked Atome Loan/);
    card = (await c.post('/api/chat', { text: 'how much do I still owe Atome?' })).data;
    assert.match(card.text, /You still owe Atome/);
    card = (await c.post('/api/chat', { text: 'how much am I short this week?' })).data;
    assert.equal(card.kind, 'answer');
    card = (await c.post('/api/chat', { text: 'what bills are due this week?' })).data;
    assert.equal(card.kind, 'answer');
    card = (await c.post('/api/chat', { text: 'make my bills spreadsheet' })).data;
    assert.equal(card.url, '/api/bills/export?format=xlsx');
    // xlsx: recompute every formula and compare with the app
    plan = (await c.get('/api/bills')).data;
    const buf = Buffer.from(await (await c.get('/api/bills/export?format=xlsx', { raw: true })).arrayBuffer());
    const wb = new ExcelJS.Workbook(); await wb.xlsx.load(buf);
    assert.deepEqual(wb.worksheets.map(w => w.name), ['Summary', 'Plan', 'By lender', 'Paid history']);
    const sheets = {};
    for (const ws of wb.worksheets) { const rows = []; for (let i = 1; i <= ws.rowCount; i++) { const row = []; for (let j = 1; j <= ws.columnCount; j++) { const v = ws.getCell(i, j).value; row.push(v && typeof v === 'object' && v.formula ? '=' + v.formula : v instanceof Date ? Math.round(v.getTime() / 86400000) + 25569 : v ?? null); } rows.push(row); } sheets[ws.name] = rows; }
    const hf = HyperFormula.buildFromSheets(sheets, { licenseKey: 'gpl-v3' });
    const val = (sh, r1, c1) => hf.getCellValue({ sheet: hf.getSheetId(sh), row: r1 - 1, col: c1 - 1 });
    const cents = (x) => Math.round(Number(x) * 100);
    const planWs = wb.getWorksheet('Plan');
    let checked = 0;
    for (let i = 2; i <= planWs.rowCount; i++) {
      const label = planWs.getCell(i, 2).value;
      const m = /^Week (\d) total$/.exec(label || '');
      if (!m) continue;
      const month = sheets.Plan[i - 2].find((x, j) => j === 0 && x) || null; void month;
      const monthKey = (() => { for (let k = i - 1; k >= 2; k--) { const t = planWs.getCell(k, 1).value; if (t && !/total/.test(t)) { const [mn, y] = t.split(' '); return `${y}-${String(new Date(`${mn} 1, 2000`).getMonth() + 1).padStart(2, '0')}`; } } return null; })();
      const w = plan.months.find(x => x.month === monthKey).weeks.find(x => x.week === Number(m[1]));
      assert.equal(cents(val('Plan', i, 8)), w.due, `${monthKey} week ${m[1]} total`);
      assert.equal(cents(val('Plan', i, 10)), w.carryIn, `${monthKey} week ${m[1]} carried in`);
      if (w.result != null) assert.equal(cents(val('Plan', i, 11)), w.result, `${monthKey} week ${m[1]} short/left`);
      assert.equal(cents(val('Plan', i, 12)), w.carryOut, `${monthKey} week ${m[1]} carried out`);
      checked++;
    }
    assert.ok(checked >= 10);
    const lw = wb.getWorksheet('By lender');
    for (let i = 2; i <= plan.lenders.length + 1; i++) {
      const l = plan.lenders.find(x => x.lender === lw.getCell(i, 1).value);
      assert.deepEqual([cents(val('By lender', i, 2)), cents(val('By lender', i, 3)), cents(val('By lender', i, 4))], [l.total, l.paid, l.remaining], l.lender);
    }
    assert.equal(cents(val('Summary', 6, 2)), plan.summary.owed);
    const pdf = Buffer.from(await (await c.get('/api/bills/export?format=pdf', { raw: true })).arrayBuffer());
    assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
    // cleaned .docx in the owner's style, as a new version
    r = await c.post('/api/bills/docx', { document_id: doc.id });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    const det = (await c.get(`/api/documents/${doc.id}`)).data;
    assert.equal(det.versions.length, 2);
    const texts = det.content.blocks.filter(b => b.type === 'p').map(b => b.text);
    assert.ok(texts.includes('DECEMBER 2026') && texts.includes('WEEK 1') && texts.some(t => /^3,100 Atome Loan \(PAID\)$/.test(t)));
  } finally { await s.stop(); }
});

test('cleaned .docx reads back to the same bills (re-import from it changes nothing)', async () => {
  const s = await startApp();
  try {
    const c = s.client();
    await c.post('/api/auth/signup', { username: 'owner', password: 'correct horse' });
    await c.post('/api/accounts', { name: 'Cash', kind: 'cash' });
    const fd = new FormData(); fd.append('file', new Blob([await S.billsDoc()]), 'bills.docx');
    const doc = (await c.post('/api/documents', undefined, { form: fd })).data.row;
    await c.post('/api/bills/import', { document_id: doc.id });
    const before = s.db.prepare('SELECT lender, due_date, amount, status, paid_amount, statement_balance FROM bill_items WHERE deleted_at IS NULL ORDER BY due_date, lender, amount').all();
    const r = await c.post('/api/bills/docx', { document_id: doc.id });
    assert.equal(r.data.version.version_no, 2);
    const again = await c.post('/api/bills/import', { document_id: doc.id });
    assert.deepEqual([again.data.created, again.data.updated], [0, 0], JSON.stringify(again.data));
    const after = s.db.prepare('SELECT lender, due_date, amount, status, paid_amount, statement_balance FROM bill_items WHERE deleted_at IS NULL ORDER BY due_date, lender, amount').all();
    assert.deepEqual(after, before);
    const text = (await c.get(`/api/documents/${doc.id}`)).data.content.blocks.filter(b => b.type === 'p').map(b => b.text);
    assert.ok(text.includes('6,000 Atome Loan 1,000 REMAIN'));
    assert.ok(text.includes('12,000/6,000 Atome Card'));
    assert.ok(text.some(t => /^Balance: 3,000  Short: 3,800$/.test(t)));
    // the cleaned text itself parses back to the same bills
    const back = B.parseBills(text, { today: TODAY }).items.map(i => [i.lender, i.due_date, i.amount, i.status, i.paid_amount, i.statement_balance]).sort((x, y) => `${x[1]}${x[0]}${x[2]}`.localeCompare(`${y[1]}${y[0]}${y[2]}`));
    const want = before.map(i => [i.lender, i.due_date, i.amount, i.status, i.paid_amount, i.statement_balance]).sort((x, y) => `${x[1]}${x[0]}${x[2]}`.localeCompare(`${y[1]}${y[0]}${y[2]}`));
    assert.deepEqual(back, want);
  } finally { await s.stop(); }
});
