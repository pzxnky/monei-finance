// Bills plan end-to-end check in Edge (headless) with the synthetic bills document. Own server on port 8815, temporary data.
// Usage: node scripts/e2e-bills.mjs   (screenshots: screenshots/bills-*)
import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const SAMPLES = require('./sample-docs.js');
const ExcelJS = require('exceljs');

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 8815, BASE = `http://127.0.0.1:${PORT}`;
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'monei-bills-'));
const SHOTS = path.join(ROOT, 'screenshots'); fs.mkdirSync(SHOTS, { recursive: true });
const results = [];
const check = (n, ok, d = '') => { results.push(!!ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${d ? ' — ' + d : ''}`); };
const server = spawn(process.execPath, [path.join(ROOT, 'src', 'server.js')], { env: { ...process.env, MONEI_PORT: String(PORT), MONEI_DATA_DIR: DATA }, stdio: 'ignore' });
for (let i = 0; i < 50; i++) { try { await fetch(BASE + '/api/auth/status'); break; } catch { await new Promise(r => setTimeout(r, 200)); } }
const docPath = path.join(DATA, 'bills plan.docx'); fs.writeFileSync(docPath, await SAMPLES.billsDoc());
const browser = await chromium.launch({ channel: 'msedge', headless: true });
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
const page = await ctx.newPage();
const errors = []; page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); }); page.on('pageerror', e => errors.push(e.message));
const shot = async (n, full = true) => { await page.evaluate(() => document.querySelectorAll('.toast').forEach(t => t.remove())); await page.waitForTimeout(400); await page.screenshot({ path: path.join(SHOTS, n + '.png'), fullPage: full }); };
const api = (u) => page.evaluate(async (x) => (await fetch(x)).json(), u);
const closeChat = async () => { if (await page.locator('.chat').isVisible()) await page.click('.chat-head button[aria-label="Close chat"]'); };
try {
  await page.goto(BASE);
  await page.fill('input[name=username]', 'owner'); await page.fill('input[name=password]', 'bills test pass'); await page.fill('input[name=password2]', 'bills test pass');
  await page.click('button[type=submit]'); await page.waitForSelector('[data-testid=recovery-code]'); await page.check('.auth-card input[type=checkbox]'); await page.click('.auth-card .btn.primary'); await page.waitForSelector('.sidebar');
  await page.evaluate(async () => { const st = await (await fetch('/api/auth/status')).json(); await fetch('/api/accounts', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'monei', 'X-CSRF-Token': st.csrf }, body: JSON.stringify({ name: 'GCash', kind: 'ewallet', opening_balance: '20000' }) }); });
  await closeChat();
  // upload through Documents and open the bills import
  await page.goto(BASE + '/#/documents'); await page.waitForSelector('.doc-drop');
  await page.locator('.doc-drop input[type=file]').setInputFiles(docPath);
  await page.waitForSelector('.doc-row');
  await page.click('.doc-row');
  await page.click('.tabs a:has-text("Money")');
  await page.click('text=Review and import bills');
  await page.waitForSelector('text=Import into Bills plan');
  check('import review lists the bills and the decisions made', (await page.locator('.change-list li').count()) >= 8 && (await page.locator('tbody tr').count()) === 24);
  await shot('bills-00-import-review');
  await page.click('text=Import into Bills plan');
  await page.waitForSelector('.bills-month');
  const plan = await api('/api/bills');
  check('24 bills imported, carry-over on by default', plan.months.flatMap(m => m.weeks.flatMap(w => w.items)).length === 24 && plan.carry === true);
  await page.click('text=fully paid month').catch(() => {});
  await page.waitForTimeout(300);
  const novW1 = page.locator('.bills-month', { hasText: 'November 2026' }).locator('.bills-week').first();
  check('Nov week 1: bills ₱6,800.00, short ₱3,800.00, document says ₱3,700', (await novW1.innerText()).includes('₱6,800.00') && (await novW1.locator('.result').innerText()).includes('Short ₱3,800.00') && (await novW1.innerText()).includes('₱3,700.00'));
  const decW3 = page.locator('.bills-month', { hasText: 'December 2026' }).locator('.bills-week', { hasText: 'Week 3' });
  check('Dec week 3 with carry-over: ₱1,400 carried in, short ₱10,600', (await decW3.innerText()).includes('₱1,400.00') && (await decW3.locator('.result').innerText()).includes('Short ₱10,600.00'));
  await shot('bills-01-plan-light');
  // pay a bill in the UI
  const row = page.locator('.bills-month', { hasText: 'January 2027' }).locator('.bill-row').first();
  await row.locator('button:has-text("Pay")').click();
  await page.fill('.modal input.money-input', '1,000');
  await page.click('.modal .modal-foot .btn.primary');
  await page.waitForSelector('.modal', { state: 'detached' }); await page.waitForTimeout(600);
  check('part payment recorded', (await row.innerText()).includes('Part paid'));
  // edit a week's money
  const bal = page.locator('.bills-month', { hasText: 'February 2027' }).locator('input.bal-input').first();
  await bal.fill('3,100'); await bal.dispatchEvent('change'); await page.waitForTimeout(800);
  check('changing the money for a week recomputes short/left', (await page.locator('.bills-month', { hasText: 'February 2027' }).locator('.result').first().innerText()).includes('Left'));
  // split the Atome Card into 3 months
  await page.locator('tr', { hasText: 'Atome Card' }).locator('button:has-text("Split")').click();
  await page.fill('.modal input.money-input >> nth=0', '18,260'); await page.locator('.modal input.money-input').first().dispatchEvent('change');
  await page.waitForSelector('.modal td:has-text("₱6,086.66")');
  await shot('bills-02-split', false);
  await page.click('.modal .modal-foot .btn.primary'); await page.waitForSelector('.modal', { state: 'detached' }); await page.waitForTimeout(600);
  const cards = (await api('/api/bills')).months.flatMap(m => m.weeks.flatMap(w => w.items)).filter(i => i.lender === 'Atome Card' && i.due_date >= '2026-12-01');
  check('split created 6,086.67 + 6,086.67 + 6,086.66', cards.map(i => i.amount).join(',') === '608667,608667,608666');
  // flags
  const before = await page.locator('.list-row button:has-text("OK")').count();
  await page.locator('.list-row button:has-text("OK")').first().click(); await page.waitForTimeout(600);
  check('a flag can be marked checked', (await page.locator('.list-row button:has-text("OK")').count()) === before - 1);
  // exports
  const [x] = await Promise.all([page.waitForEvent('download'), page.click('.page-head button:has-text("Spreadsheet")')]);
  const xp = path.join(DATA, 'bills.xlsx'); await x.saveAs(xp);
  const wb = new ExcelJS.Workbook(); await wb.xlsx.readFile(xp);
  check('spreadsheet has Summary, Plan, By lender, Paid history', wb.worksheets.map(w => w.name).join(',') === 'Summary,Plan,By lender,Paid history');
  const [pd] = await Promise.all([page.waitForEvent('download'), page.click('.page-head button:has-text("PDF")')]);
  const pp = path.join(DATA, 'bills.pdf'); await pd.saveAs(pp);
  check('PDF downloaded', fs.readFileSync(pp).subarray(0, 5).toString() === '%PDF-');
  // chat
  if (await page.locator('.chat').isHidden()) await page.click('.topbar button[aria-label="Ask"]');
  for (const q of ['what bills are due this week?', 'how much am I short this week?', 'how much do I still owe Atome?']) {
    const n = await page.locator('.chat-log > *').count();
    await page.fill('.chat-input input', q); await page.press('.chat-input input', 'Enter');
    await page.waitForFunction((k) => document.querySelectorAll('.chat-log > *').length >= k + 2, n);
  }
  check('chat answers bills questions', (await page.locator('.chat-log').innerText()).includes('You still owe Atome'));
  await shot('bills-03-chat', false);
  await closeChat();
  // dashboard card, dark mode, phone
  await page.goto(BASE + '/#/dashboard'); await page.waitForSelector('text=This week\'s bills');
  check('dashboard shows the bills cards', (await page.locator('text=Left to pay by lender').count()) === 1);
  await shot('bills-04-dashboard');
  await page.click('.topbar button[aria-label="Toggle light or dark mode"]');
  await page.goto(BASE + '/#/bills'); await page.waitForSelector('.bills-month'); await shot('bills-05-plan-dark');
  await page.click('.topbar button[aria-label="Toggle light or dark mode"]');
  await page.setViewportSize({ width: 390, height: 844 }); await page.reload(); await page.waitForSelector('.bills-month');
  check('phone: no sideways scroll on the Bills plan', (await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)) <= 0);
  await shot('bills-06-plan-phone');
  check('no browser console errors', errors.length === 0, errors.slice(0, 3).join(' | '));
} catch (e) { check('run completed', false, e.stack || e.message); await page.screenshot({ path: path.join(SHOTS, 'bills-zz-failure.png') }).catch(() => {}); }
finally {
  await browser.close(); server.kill(); await new Promise(r => { server.once('exit', r); setTimeout(r, 3000); });
  try { fs.rmSync(DATA, { recursive: true, force: true }); } catch { /* temp */ }
  const failed = results.filter(x => !x).length;
  console.log(`\n${results.length - failed}/${results.length} checks passed.`);
  process.exit(failed ? 1 : 0);
}
