'use strict';
// Import a bills document into Monei from the command line, through the same Documents and Bills services the app uses.
// Stop the server first. Usage:
//   node scripts/bills-import.js --file "C:\path\bills.docx" [--data data] [--balance "Atome Card=18260"]
//        [--note "Atome Card=December amount undecided"] [--export "C:\Users\me\Documents\Monei"] [--clean-docx]
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { createApp } = require('../src/app');

const args = process.argv.slice(2);
const opt = (k) => { const i = args.indexOf('--' + k); return i >= 0 ? args[i + 1] : null; };
const all = (k) => args.map((a, i) => (a === '--' + k ? args[i + 1] : null)).filter(Boolean);
const file = opt('file');
if (!file || !fs.existsSync(file)) { console.error('Give --file <bills.docx>'); process.exit(1); }
const dataDir = path.resolve(opt('data') || path.join(__dirname, '..', 'data'));

(async () => {
  const app = createApp({ dataDir });
  try {
    const user = app.db.prepare('SELECT username FROM users LIMIT 1').get();
    const ctx = { username: user ? user.username : 'import' };
    const buf = fs.readFileSync(file);
    const sha = crypto.createHash('sha256').update(buf).digest('hex');
    // reuse the document if this exact file was uploaded before
    const prev = app.db.prepare('SELECT d.* FROM documents d JOIN document_versions v ON v.document_id = d.id WHERE d.deleted_at IS NULL AND v.deleted_at IS NULL AND v.sha256 = ? LIMIT 1').get(sha);
    const doc = prev ? { ...prev } : (await app.documents.upload(buf, path.basename(file), ctx)).row;
    console.log(prev ? `Document already in Monei: #${doc.id} ${doc.title}` : `Uploaded to Documents: #${doc.id} ${doc.title} (${doc.folder})`);
    const pv = await app.bills.importPreview(doc.id);
    console.log(`Preview: ${pv.counts.total} bills, ${pv.counts.new} new, ${pv.counts.updated} changed, ${pv.counts.same} unchanged; ${pv.flags.length} decisions flagged; ${pv.mismatches.length} weeks where the document's figures differ`);
    const r = await app.bills.importCommit(doc.id, ctx);
    console.log(`Imported: ${r.created} new, ${r.updated} updated, ${r.unchanged} unchanged`);
    for (const b of all('balance')) {
      const [lender, amt] = b.split('=');
      const res = app.bills.setDebtBalance(lender.trim(), Math.round(Number(amt.replace(/[₱,\s]/g, '')) * 100), ctx);
      console.log(`Current balance: ${res.row.lender} = ${amt.trim()}`);
    }
    for (const n of all('note')) {
      const [lender, text] = n.split('=');
      const key = `owner|${lender.trim()}|${text.trim()}`;
      if (!app.db.prepare('SELECT id FROM bill_flags WHERE deleted_at IS NULL AND fkey = ?').get(key)) app.repo.create('bill_flags', { fkey: key, kind: 'amount', message: `${lender.trim()}: ${text.trim()}`, document_id: doc.id }, ctx);
      console.log(`Flag added: ${lender.trim()}: ${text.trim()}`);
    }
    if (args.includes('--clean-docx')) { const c = await app.bills.cleanDocx(doc.id, ctx); console.log(`Cleaned copy saved as version ${c.version.version_no} of ${doc.title}`); }
    const out = opt('export');
    if (out) {
      fs.mkdirSync(out, { recursive: true });
      const BX = require('../src/services/billsexport');
      const plan = app.bills.plan();
      const sym = app.ledger.settings().currency_symbol || '₱';
      const stamp = require('../src/lib/dates').todayISO();
      const x = path.join(out, `Bills plan ${stamp}.xlsx`), p = path.join(out, `Bills plan ${stamp}.pdf`);
      fs.writeFileSync(x, Buffer.from(await BX.billsXLSX(plan, { symbol: sym })));
      fs.writeFileSync(p, await BX.billsPDF(plan, { symbol: sym }));
      console.log(`Saved:\n  ${x}\n  ${p}`);
    }
  } finally { await app.close(); }
})().catch((e) => { console.error(e.message); process.exit(1); });
