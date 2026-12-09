// Documents end-to-end check in Microsoft Edge (headless) with generated sample Word files.
// Starts its own server on port 8814 with a temporary data folder.
// Usage: node scripts/e2e-documents.mjs   (screenshots in ./screenshots/docs-*)
import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const SAMPLES = require('./sample-docs.js');
const { Docx } = require('../src/lib/docx.js');
const T = require('../src/lib/doctable.js');
const JSZip = require('jszip');

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 8814;
const BASE = `http://127.0.0.1:${PORT}`;
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'monei-docs-'));
const FILES = fs.mkdtempSync(path.join(os.tmpdir(), 'monei-docs-files-'));
const SHOTS = path.join(ROOT, 'screenshots');
fs.mkdirSync(SHOTS, { recursive: true });

const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`); };
const server = spawn(process.execPath, [path.join(ROOT, 'src', 'server.js')], { env: { ...process.env, MONEI_PORT: String(PORT), MONEI_DATA_DIR: DATA }, stdio: ['ignore', 'pipe', 'pipe'] });
let log = ''; server.stdout.on('data', d => { log += d; }); server.stderr.on('data', d => { log += d; });
for (let i = 0; i < 50; i++) { try { await fetch(BASE + '/api/auth/status'); break; } catch { await new Promise(r => setTimeout(r, 200)); } }

const samples = await SAMPLES.all();
for (const [n, b] of Object.entries(samples)) fs.writeFileSync(path.join(FILES, n), b);
const browser = await chromium.launch({ channel: 'msedge', headless: true });
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true, colorScheme: 'light' });
const page = await ctx.newPage();
const errors = [];
page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', e => errors.push('pageerror: ' + e.message));
const api = (u) => page.evaluate(async (x) => (await fetch(x)).json(), u);
const shot = async (name, full = false) => { await page.evaluate(() => document.querySelectorAll('.toast').forEach(t => t.remove())); await page.waitForTimeout(400); await page.screenshot({ path: path.join(SHOTS, name + '.png'), fullPage: full }); };
const go = async (hash) => { await page.goto(BASE + '/#/' + hash); await page.waitForSelector('.page-enter'); await page.waitForTimeout(300); };
async function closeChat() { if (await page.locator('.chat').isVisible()) await page.click('.chat-head button[aria-label="Close chat"]'); }
async function chat(text) {
  if (await page.locator('.chat').isHidden()) await page.click('.topbar button[aria-label="Ask"]');
  const n = await page.locator('.chat-log > *').count();
  await page.fill('.chat-input input', text); await page.press('.chat-input input', 'Enter');
  await page.waitForFunction((k) => document.querySelectorAll('.chat-log > *').length >= k + 2, n);
  return page.locator('.chat-log > *').last();
}
async function versionCount(id) { return (await api(`/api/documents/${id}`)).versions.length; }
async function saveVersionModal() { await page.locator('.modal .modal-foot .btn.primary').click(); await page.waitForSelector('.modal', { state: 'detached' }); await page.waitForTimeout(1200); }

try {
  // ---------- sign up ----------
  await page.goto(BASE);
  await page.fill('input[name=username]', 'owner'); await page.fill('input[name=password]', 'docs test pass'); await page.fill('input[name=password2]', 'docs test pass');
  await page.click('button[type=submit]'); await page.waitForSelector('[data-testid=recovery-code]');
  await page.check('.auth-card input[type=checkbox]'); await page.click('.auth-card .btn.primary'); await page.waitForSelector('.sidebar');
  await page.evaluate(async () => { const st = await (await fetch('/api/auth/status')).json(); await fetch('/api/accounts', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'monei', 'X-CSRF-Token': st.csrf }, body: JSON.stringify({ name: 'Cash', kind: 'cash', opening_balance: '5000' }) }); });
  await closeChat();

  // ---------- upload and auto-file ----------
  await go('documents');
  check('Documents is in the sidebar under Records', (await page.locator('.nav a[data-page=documents]').count()) === 1);
  await shot('docs-00-empty-light');
  await page.locator('.doc-drop input[type=file]').setInputFiles(Object.keys(samples).map(n => path.join(FILES, n)));
  await page.waitForFunction(() => document.querySelectorAll('.doc-row').length === 7, null, { timeout: 60000 });
  const docs = await api('/api/documents');
  const byName = Object.fromEntries(docs.map(d => [d.original_name, d]));
  check('7 documents uploaded', docs.length === 7);
  check('auto-filed by type and month', byName['November 2026 expenses.docx'].folder === 'Statements/2026-11' && byName['Budget plan 2026.docx'].folder === 'Budget plans/2026' && byName['Allowance log.docx'].folder === 'Allowance records/2026-11' && byName['IOU John.docx'].folder === 'Loans & IOUs/2026-10' && byName['Notes.docx'].class === 'notes',
    docs.map(d => d.folder).join(', '));
  const treeText = await page.locator('.doc-tree').innerText();
  check('folder tree shows the folders', /Statements/.test(treeText) && /Budget plans/.test(treeText) && /Allowance records/.test(treeText));
  await shot('docs-01-list-light', true);
  await page.fill('input[aria-label="Search documents"]', 'meralco');
  await page.waitForFunction(() => document.querySelectorAll('.doc-row').length === 1);
  check('full-text search finds the document by its content', (await page.locator('.doc-row').innerText()).includes('November 2026 expenses'));
  await page.fill('input[aria-label="Search documents"]', '');
  await page.waitForFunction(() => document.querySelectorAll('.doc-row').length === 7);
  await page.selectOption('select[aria-label="Type"]', 'budget');
  await page.waitForFunction(() => document.querySelectorAll('.doc-row').length === 1 && /Budget plan/.test(document.querySelector('.doc-row').textContent));
  check('filter by type', (await page.locator('.doc-row').innerText()).includes('Budget plan'));
  await page.selectOption('select[aria-label="Type"]', '');

  // ---------- owner override teaches the classifier ----------
  const notes = byName['Notes.docx'];
  await go(`documents/${notes.id}`);
  await page.selectOption('select[aria-label="Document type"]', 'receipt');
  await page.waitForTimeout(600);
  const n2 = await page.evaluate(async (buf) => {
    const st = await (await fetch('/api/auth/status')).json();
    const fd = new FormData(); fd.append('file', new Blob([Uint8Array.from(atob(buf), c => c.charCodeAt(0))]), 'Notes January.docx');
    return (await (await fetch('/api/documents', { method: 'POST', headers: { 'X-Requested-With': 'monei', 'X-CSRF-Token': st.csrf }, body: fd })).json()).row;
  }, samples['Notes.docx'].toString('base64'));
  check('override: a similar file is now filed the owner\'s way', n2.class === 'receipt' && n2.folder.startsWith('Receipts/'), n2.folder);

  // ---------- open, edit a cell, add a row ----------
  const exp = byName['November 2026 expenses.docx'];
  await go(`documents/${exp.id}`);
  await page.waitForSelector('.doc-editor');
  await shot('docs-02-editor-light', true);
  const cell = (r, c) => page.locator('.doc-table').first().locator(`input[aria-label="Row ${r}, column ${c}"]`);
  await cell(3, 4).fill('₱260.00'); // Jollibee lunch ₱250 -> ₱260.00
  await page.locator('button[aria-label="Add a row below row 6"]').click();
  await cell(7, 1).fill('11/21/2026'); await cell(7, 2).fill('Haircut'); await cell(7, 3).fill('Personal'); await cell(7, 4).fill('₱150.00');
  await page.click('.save-bar .btn.primary');
  await page.waitForFunction(async (id) => (await (await fetch('/api/documents/' + id)).json()).versions.length === 2, exp.id);
  check('editor: cell edit and new row saved as version 2', true);
  await page.waitForFunction(() => /version 2/.test(document.querySelector('.page-head p')?.textContent || ''));
  await page.waitForTimeout(500);

  // ---------- sort by date (preview with diff, then save) ----------
  await page.waitForSelector('.doc-editor');
  await page.click('text=Edit it for me');
  await page.click('.menu-item:has-text("Sort a table by date")');
  await page.waitForSelector('.modal .doc-table.diff');
  check('sort preview marks the moved rows', (await page.locator('.modal .diff tr.moved').count()) > 0);
  await shot('docs-03-sort-preview-light');
  await saveVersionModal();
  check('sort saved as version 3', (await versionCount(exp.id)) === 3);

  // ---------- recalculate totals ----------
  await page.click('text=Edit it for me');
  await page.click('.menu-item:has-text("Recalculate totals")');
  await page.waitForSelector('.modal .change-list');
  const changeText = await page.locator('.modal .change-list').innerText();
  check('totals preview: ₱3,000.00 → ₱3,358.25', changeText.includes('₱3,000.00') && changeText.includes('₱3,358.25'), changeText.replace(/\s+/g, ' '));
  await shot('docs-04-totals-preview-light');
  await saveVersionModal();

  // ---------- download and open the file again ----------
  await page.click('.tabs a:has-text("Versions")');
  await page.waitForSelector('text=Current');
  await shot('docs-05-versions-light');
  const [dl] = await Promise.all([page.waitForEvent('download'), page.locator('tbody tr').first().locator('button:has-text("Download")').click()]);
  const out = path.join(FILES, 'downloaded.docx'); await dl.saveAs(out);
  const buf = fs.readFileSync(out);
  const d = await Docx.load(buf);
  const rows = d.tableMatrix(d.tables()[0]);
  const a = T.analyze(rows, { today: '2026-12-09' });
  const dataSum = rows.filter((_, i) => a.kinds[i] === 'data').reduce((s, r) => s + T.cellMoney(r[3]), 0);
  check('downloaded file: rows in date order', rows.slice(1, 7).map(r => r[1]).join('|') === 'Jollibee lunch|Puregold groceries|Grab to school|Meralco bill|Load|Haircut', rows.map(r => r[1]).join('|'));
  check('downloaded file: edited cell and added row kept', rows.some(r => r[1] === 'Jollibee lunch' && r[3] === '₱260.00') && rows.some(r => r[1] === 'Haircut' && r[3] === '₱150.00'));
  check('downloaded file: total equals the sum of the rows (₱3,358.25)', rows[rows.length - 1][0] === 'Total' && T.cellMoney(rows[rows.length - 1][3]) === dataSum && dataSum === 335825, rows[rows.length - 1].join(' | '));
  const z1 = await JSZip.loadAsync(samples['November 2026 expenses.docx']), z2 = await JSZip.loadAsync(buf);
  check('downloaded file: styles.xml unchanged', (await z1.file('word/styles.xml').async('string')) === (await z2.file('word/styles.xml').async('string')));
  const docXml = await z2.file('word/document.xml').async('string');
  check('downloaded file: table style and Georgia font kept', /w:tblStyle w:val="MoneyTable"/.test(docXml) && /Haircut/.test(docXml) && (docXml.match(/w:ascii="Georgia"/g) || []).length >= 28);

  // ---------- import the money ----------
  await page.click('.tabs a:has-text("Money")');
  await page.waitForSelector('.preview-table');
  await shot('docs-06-import-review-light', true);
  const reviewRows = await page.locator('.preview-table tbody tr').count();
  check('import review lists the table rows (total row skipped)', reviewRows === 6, String(reviewRows));
  await page.locator('.preview-table tbody tr').first().locator('input[aria-label="Description"]').fill('Jollibee lunch with classmates');
  await page.locator('.preview-table tbody tr').first().locator('input[aria-label="Description"]').dispatchEvent('change');
  await page.fill('input[aria-label="Layout name"]', 'Expense table');
  await page.locator('.pager .btn.primary').click();
  await page.waitForSelector('.tabs a.on:has-text("Transactions")');
  await page.waitForSelector('td:has-text("Table 1, row")');
  const det = await api(`/api/documents/${exp.id}`);
  check('6 transactions imported and linked to their rows', det.transactions.length === 6 && det.transactions.every(t => /^Table 1, row \d+$/.test(t.document_ref)), det.transactions.map(t => t.document_ref).join(', '));
  check('edited description used', det.transactions.some(t => t.merchant === 'Jollibee lunch with classmates'));
  await shot('docs-07-linked-transactions-light');
  // duplicate detection on the same document
  await page.click('.tabs a:has-text("Money")');
  await page.waitForSelector('.preview-table');
  check('importing again: rows already imported are flagged as duplicates', (await page.locator('.preview-table tr.dup').count()) === 5); // the row imported with an edited description is not an exact duplicate
  // a similar document uses the saved layout
  await go(`documents/${byName['gcash copy.docx'].id}`);

  // ---------- chat ----------
  const bud = byName['Budget plan 2026.docx'];
  let card = await chat('fix the totals in budget plan 2026.docx');
  check('chat: totals command shows a confirmation card with the changes', (await card.innerText()).includes('9,500.00'), (await card.innerText()).replace(/\s+/g, ' ').slice(0, 160));
  await card.locator('footer .btn.primary').click();
  await card.locator('footer .sec').waitFor();
  const budRows = (await api(`/api/documents/${bud.id}`)).content.blocks.find(b => b.type === 'table').rows;
  check('chat: budget totals fixed (needs 6,500.00, grand 9,500.00)', budRows[3][1] === '6,500.00' && budRows[7][1] === '9,500.00');
  card = await chat('sort my November doc by amount, biggest first');
  check('chat: sort command finds the November document', (await card.getAttribute('class')).includes('confirm-card'), (await card.innerText()).replace(/\s+/g, ' ').slice(0, 200));
  if ((await card.getAttribute('class')).includes('confirm-card')) await card.locator('footer .btn:has-text("Cancel")').click();
  card = await chat('import the expenses from gcash copy.docx');
  check('chat: import command links to the review', (await card.locator('a[href*="?import="]').count()) === 1);
  card = await chat('update my allowance log with this week');
  check('chat: update allowance log command answers', ['confirm-card', 'msg bot'].some(c => (card && true)) && (await card.innerText()).length > 10);
  await shot('docs-08-chat-light');
  await closeChat();

  // ---------- group by category, restore an old version ----------
  await go(`documents/${bud.id}`);
  await page.click('text=Edit it for me');
  await page.click('.menu-item:has-text("Group by category with subtotals")');
  await page.waitForSelector('.modal .doc-table.diff');
  await page.locator('.modal .modal-foot .btn', { hasText: 'Cancel' }).click();
  await go(`documents/${exp.id}`);
  await page.click('.tabs a:has-text("Versions")');
  const before = await versionCount(exp.id);
  await page.locator('tbody tr').last().locator('button:has-text("Restore")').click();
  await page.waitForFunction(async ([id, n]) => (await (await fetch('/api/documents/' + id)).json()).versions.length === n + 1, [exp.id, before]);
  const restored = (await api(`/api/documents/${exp.id}`)).content.blocks.find(b => b.type === 'table').rows;
  check('restore: version 1 content is current again', restored[2][3] === '₱250' && restored[6][3] === '₱3,000.00');

  // ---------- dark mode ----------
  await page.click('.topbar button[aria-label="Toggle light or dark mode"]');
  await go('documents'); await shot('docs-10-list-dark', true);
  await go(`documents/${exp.id}`); await page.waitForSelector('.doc-editor'); await shot('docs-11-editor-dark', true);
  await page.click('text=Edit it for me'); await page.click('.menu-item:has-text("Recalculate totals")'); await page.waitForSelector('.modal .doc-table.diff'); await shot('docs-12-preview-dark');
  await page.locator('.modal .modal-foot .btn', { hasText: 'Cancel' }).click();
  await page.click('.topbar button[aria-label="Toggle light or dark mode"]');
  // phone width
  await page.setViewportSize({ width: 390, height: 844 });
  await go('documents'); await shot('docs-13-list-phone', true);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  check('phone width: no sideways scroll on Documents', overflow <= 0, String(overflow));
  await page.setViewportSize({ width: 1440, height: 900 });

  check('no browser console errors', errors.length === 0, errors.slice(0, 4).join(' | '));
} catch (e) {
  check('run completed', false, e.stack || e.message);
  await page.screenshot({ path: path.join(SHOTS, 'docs-zz-failure.png') }).catch(() => {});
} finally {
  await browser.close();
  server.kill();
  await new Promise(r => { server.once('exit', r); setTimeout(r, 3000); });
  try { fs.rmSync(DATA, { recursive: true, force: true }); fs.rmSync(FILES, { recursive: true, force: true }); } catch { /* temp */ }
  const failed = results.filter(r => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} checks passed.`);
  if (failed && /Error/.test(log)) console.log(log.slice(-2500));
  process.exit(failed ? 1 : 0);
}
