// End-to-end test in Microsoft Edge (headless) against a throwaway instance.
// It starts its own server on port 8811 with a temporary data folder, so the real data/ is never touched.
// Usage: npm run e2e  (screenshots go to ./screenshots)
import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const ExcelJS = require('exceljs');
const PDFDocument = require('pdfkit');
const JSZip = require('jszip');

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1')), '..');
const PORT = 8811;
const BASE = `http://127.0.0.1:${PORT}`;
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'monei-e2e-'));
const WORK = fs.mkdtempSync(path.join(os.tmpdir(), 'monei-e2e-files-'));
const SHOTS = path.join(ROOT, 'screenshots');
fs.mkdirSync(SHOTS, { recursive: true });

const pad = n => String(n).padStart(2, '0');
const now = new Date();
const TODAY = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
const addDays = (iso, n) => { const [y, m, d] = iso.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10); };
const MONTH = TODAY.slice(0, 7);
const day = n => `${MONTH}-${pad(n)}`;
const peso = c => (c < 0 ? '−' : '') + '₱' + Math.floor(Math.abs(c) / 100).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',') + '.' + pad(Math.abs(c) % 100);

const results = [];
function check(name, cond, detail = '') { results.push({ name, ok: !!cond, detail }); console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`); }

// ---------- server ----------
const server = spawn(process.execPath, [path.join(ROOT, 'src', 'server.js')], { env: { ...process.env, MONEI_PORT: String(PORT), MONEI_DATA_DIR: DATA }, stdio: ['ignore', 'pipe', 'pipe'] });
let serverLog = '';
server.stdout.on('data', d => { serverLog += d; }); server.stderr.on('data', d => { serverLog += d; });
for (let i = 0; i < 50; i++) { try { await fetch(BASE + '/api/auth/status'); break; } catch { await new Promise(r => setTimeout(r, 200)); } }

const browser = await chromium.launch({ channel: 'msedge', headless: true });
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true, colorScheme: 'light' });
const page = await ctx.newPage();
const consoleErrors = [];
page.on('console', m => { if (m.type() === 'error') consoleErrors.push(m.text() + ' @ ' + (m.location()?.url || '')); });
page.on('pageerror', e => consoleErrors.push('pageerror: ' + e.message));
page.on('response', r => { if (r.status() >= 500) consoleErrors.push(`HTTP ${r.status()} ${r.url()}`); });

const api = async (url) => page.evaluate(async (u) => (await fetch(u, { headers: { 'X-Requested-With': 'monei' } })).json(), url);
const waitIdle = () => page.waitForTimeout(350);
const modal = () => page.locator('.modal').last();
async function closeToasts() { await page.evaluate(() => document.querySelectorAll('.toast').forEach(t => t.remove())); }
async function shot(name, { full = false } = {}) { await closeToasts(); await page.waitForTimeout(500); await page.screenshot({ path: path.join(SHOTS, name + '.png'), fullPage: full }); }
async function go(hash) { await page.goto(BASE + '/#/' + hash); await page.waitForSelector('.page-enter'); await waitIdle(); }
async function chat(text) {
  const panel = page.locator('.chat');
  if (await panel.isHidden()) await page.click('.topbar button[aria-label="Ask"]');
  const before = await page.locator('.chat-log > *').count();
  await page.fill('.chat-input input', text);
  await page.press('.chat-input input', 'Enter');
  await page.waitForFunction((n) => document.querySelectorAll('.chat-log > *').length >= n + 2, before);
  return page.locator('.chat-log > *').last();
}
async function chatConfirm(text) {
  const card = await chat(text);
  const cls = await card.getAttribute('class');
  if (!cls.includes('confirm-card')) throw new Error(`No confirmation card for "${text}": ${await card.innerText()}`);
  await card.locator('footer .btn').first().click();
  await card.locator('footer .sec, footer .hint').first().waitFor();
  return card;
}

try {
  // ---------- 1. sign up ----------
  await page.goto(BASE);
  await page.waitForSelector('.auth-card');
  await shot('01-signup-light');
  await page.fill('input[name=username]', 'owner');
  await page.fill('input[name=password]', 'first password 1');
  await page.fill('input[name=password2]', 'first password 1');
  await page.click('button[type=submit]');
  await page.waitForSelector('[data-testid=recovery-code]');
  const recovery = (await page.innerText('[data-testid=recovery-code]')).trim();
  check('signup shows a recovery code', /^[A-Z2-9]{5}(-[A-Z2-9]{5}){3}$/.test(recovery), recovery);
  await page.check('.auth-card input[type=checkbox]');
  await page.click('.auth-card .btn.primary');
  await page.waitForSelector('.sidebar');
  await waitIdle();
  await shot('02-dashboard-empty-light');
  const st = await (await fetch(BASE + '/api/auth/status')).json();
  check('signup is closed after the first account', st.hasUser === true);

  // ---------- 2. accounts ----------
  async function addAccount(name, kind, opening) {
    await go('accounts');
    await page.click('.page-head .btn.primary');
    const m = modal();
    await m.locator('input').first().fill(name);
    await m.locator('select').first().selectOption(kind);
    await m.locator('input.money-input').fill(opening);
    await m.locator('.modal-foot .btn.primary').click();
    await page.waitForSelector('.modal', { state: 'detached' });
    await waitIdle();
  }
  await addAccount('Cash', 'cash', '1,500');
  await addAccount('GCash', 'ewallet', '2000');
  await addAccount('BPI Savings', 'bank', '15000.00');
  let accounts = await api('/api/accounts');
  const acc = Object.fromEntries(accounts.map(a => [a.name, a]));
  check('three accounts created with opening balances', accounts.length === 3 && acc.Cash.balance === 150000 && acc.GCash.balance === 200000 && acc['BPI Savings'].balance === 1500000);

  // ---------- 3. allowance schedule ----------
  const lastFriday = (() => { let d = TODAY; while (new Date(d + 'T00:00:00Z').getUTCDay() !== 5) d = addDays(d, -1); return d; })();
  await go('income');
  await page.locator('.card', { hasText: 'Allowance' }).locator('button[aria-label="Edit Allowance"]').click();
  {
    const m = modal();
    await m.locator('input.money-input').fill('2000');
    await m.locator('select').nth(0).selectOption('weekly');
    await m.locator('input[type=date]').fill(lastFriday);
    await m.locator('select').nth(1).selectOption({ label: 'GCash' });
    await m.locator('.modal-foot .btn.primary').click();
    await page.waitForSelector('.modal', { state: 'detached' });
  }
  await waitIdle();
  const inc = await api('/api/income');
  const allowance = inc.sources.find(s => s.name === 'Allowance');
  check('allowance schedule saved (weekly, ₱2,000, GCash)', allowance.frequency === 'weekly' && allowance.expected_amount === 200000 && allowance.account_id === acc.GCash.id, `next ${allowance.next_date}`);

  // ---------- 4. typed transaction via the form ----------
  await go('transactions');
  await page.click('.page-head .btn.primary');
  {
    const m = modal();
    await m.locator('input[name=amount]').fill('250');
    await m.locator('input[name=merchant]').fill('Jollibee');
    await page.waitForTimeout(500); // auto-category suggestion
    await m.locator('select[name=account_id]').selectOption({ label: 'Cash' });
    await m.locator('input[name=tags]').fill('school');
    await m.locator('.modal-foot .btn.primary').click();
    await page.waitForSelector('.modal', { state: 'detached' });
  }
  await waitIdle();
  let tx = await api('/api/transactions?limit=50&from=1900-01-01&to=2200-12-31');
  const jolli = tx.rows.find(t => t.merchant === 'Jollibee');
  check('form: expense saved and auto-categorized', jolli && jolli.amount === 25000 && jolli.category_name === 'Food & dining' && jolli.tags === 'school', jolli && jolli.category_name);

  // ---------- 5. quick-add bar ----------
  await page.fill('input[aria-label="Quick add"]', 'grab 180 yesterday gcash');
  await page.press('input[aria-label="Quick add"]', 'Enter');
  await page.waitForSelector('.card .badge');
  await page.press('input[aria-label="Quick add"]', 'Enter');
  await page.waitForTimeout(600);
  tx = await api('/api/transactions?limit=50&from=1900-01-01&to=2200-12-31');
  const grab = tx.rows.find(t => t.merchant === 'Grab');
  check('quick-add: "grab 180 yesterday gcash"', grab && grab.amount === 18000 && grab.date === addDays(TODAY, -1) && grab.account_name === 'GCash' && grab.category_name === 'Transport');

  // ---------- 6. chat commands ----------
  await chatConfirm('add 250 lunch yesterday from GCash');
  await chatConfirm('received 2000 allowance');
  await chatConfirm('transfer 1000 from BPI to GCash');
  let card = await chat('how much did I spend on food this month?');
  const foodText = await card.innerText();
  check('chat: food spending answer', foodText.includes('₱500.00'), foodText.replace(/\s+/g, ' '));
  card = await chat("what's my balance?");
  check('chat: balance answer has a table', (await card.locator('table').count()) === 1);
  card = await chat('how much allowance is left?');
  const allowText = await card.innerText();
  check('chat: allowance left answer', /left|over/.test(allowText), allowText.replace(/\s+/g, ' '));
  card = await chat('when is my next allowance?');
  check('chat: next allowance answer', /next allowance/i.test(await card.innerText()), (await card.innerText()).replace(/\s+/g, ' '));
  card = await chat('blah blah');
  check('chat: unknown command shows examples', (await card.locator('.chip').count()) >= 4);
  // write + undo via chat
  await chatConfirm('coffee 95 today');
  let c1 = (await api('/api/transactions?q=coffee')).total;
  await chatConfirm('delete last transaction');
  let c2 = (await api('/api/transactions?q=coffee')).total;
  await chatConfirm('undo');
  let c3 = (await api('/api/transactions?q=coffee')).total;
  check('chat: delete last + undo restore it', c1 === 1 && c2 === 0 && c3 === 1, `${c1}/${c2}/${c3}`);
  // the "Undo" button on a confirmation card
  card = await chatConfirm('snacks 45');
  await card.locator('footer button', { hasText: 'Undo' }).click();
  await page.waitForTimeout(400);
  check('chat: card Undo button reverts', (await api('/api/transactions?q=snacks')).total === 0);
  await shot('10-chat-panel-light');

  // ---------- 7. OCR: generated receipt image ----------
  const receiptPng = path.join(WORK, 'receipt.png');
  {
    const p2 = await ctx.newPage();
    await p2.setViewportSize({ width: 420, height: 560 });
    const [y, m, d] = TODAY.split('-');
    await p2.setContent(`<body style="margin:0;background:#fff"><div style="font:18px/1.5 'Courier New',monospace;padding:28px;color:#111">PUREGOLD PRICE CLUB<br>QC BRANCH<br>OFFICIAL RECEIPT<br>Date: ${m}/${d}/${y} 10:22<br>RICE 5KG &nbsp;&nbsp;&nbsp;&nbsp; 289.00<br>EGGS 12PCS &nbsp;&nbsp; 108.50<br>COOKING OIL &nbsp; 837.00<br>SUBTOTAL &nbsp;&nbsp;&nbsp; 1,234.50<br>VAT 12% &nbsp;&nbsp;&nbsp;&nbsp; 132.27<br>TOTAL DUE &nbsp;&nbsp;&nbsp;1,234.50<br>CASH &nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp; 1,500.00<br>CHANGE &nbsp;&nbsp;&nbsp;&nbsp;&nbsp; 265.50<br>THANK YOU</div></body>`);
    await p2.screenshot({ path: receiptPng });
    await p2.close();
  }
  await go('dashboard');
  await page.click('.topbar button[aria-label="Add from screenshot"]');
  await modal().locator('.drop input[type=file]').setInputFiles(receiptPng);
  await page.waitForSelector('.review', { timeout: 60000 });
  await waitIdle();
  const ocrAmount = await modal().locator('input[name=amount]').inputValue();
  const ocrMerchant = await modal().locator('input[name=merchant]').inputValue();
  const ocrDate = await modal().locator('input[name=date]').inputValue();
  check('OCR: review screen filled from the receipt', ocrAmount === '1234.50' && /PUREGOLD/i.test(ocrMerchant) && ocrDate === TODAY, `${ocrAmount} · ${ocrMerchant} · ${ocrDate}`);
  check('OCR: nothing saved before review', (await api('/api/transactions?q=puregold')).total === 0);
  await shot('11-ocr-review-light');
  await modal().locator('select[name=account_id]').selectOption({ label: 'Cash' });
  await modal().locator('.modal-foot .btn.primary').click();
  await page.waitForSelector('.modal', { state: 'detached' });
  await waitIdle();
  const pg = (await api('/api/transactions?q=puregold')).rows[0];
  check('OCR: saved with the image attached and Groceries category', pg && pg.amount === 123450 && pg.attachment_id && pg.category_name === 'Groceries', pg && pg.category_name);
  const att = await page.evaluate(async (id) => (await fetch('/api/attachments/' + id)).status, pg.attachment_id);
  check('OCR: attachment served to the logged-in session', att === 200);

  // paste (Ctrl+V) path: dispatch a paste event carrying the image
  const b64 = fs.readFileSync(receiptPng).toString('base64');
  await page.evaluate(async (b) => {
    const bin = Uint8Array.from(atob(b), c => c.charCodeAt(0));
    const dt = new DataTransfer(); dt.items.add(new File([bin], 'pasted.png', { type: 'image/png' }));
    document.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  }, b64);
  await page.waitForSelector('.review', { timeout: 60000 });
  check('paste: Ctrl+V image opens the review screen', true);
  await modal().locator('.modal-foot .btn', { hasText: 'Cancel' }).click();
  await page.waitForSelector('.modal', { state: 'detached' });
  check('paste: cancelling the review saves nothing', (await api('/api/transactions?q=puregold')).total === 1);

  // ---------- 8. file imports ----------
  const csvPath = path.join(WORK, 'bpi-statement.csv');
  fs.writeFileSync(csvPath, `Posting Date,Description,Amount\n${day(2)},MERALCO BILLS PAYMENT,-450.75\n${day(3)},SHOPEE PH,"-1,299.00"\n${day(4)},REFUND SHOPEE,500.00\n`);
  await go('import');
  await page.locator('.drop input[type=file]').setInputFiles(csvPath);
  await page.waitForSelector('.preview-table');
  await page.locator('.mapping-grid select').nth(4).selectOption({ label: 'BPI Savings' }); // account when no column
  await page.waitForTimeout(600);
  await shot('12-import-mapping-light');
  await page.fill('input[placeholder^="Name this layout"]', 'BPI CSV');
  await page.locator('.pager .btn.primary').click();
  await page.waitForSelector('text=Imported 3 transactions');
  check('CSV import: 3 rows imported to BPI', (await api('/api/transactions?q=shopee')).total === 2);
  // same file again: the saved layout is recognised and rows are flagged as duplicates
  await page.click('text=Import another file');
  await page.locator('.drop input[type=file]').setInputFiles(csvPath);
  await page.waitForSelector('.preview-table');
  const matched = await page.locator('.badge.pos', { hasText: 'BPI CSV' }).count();
  const dupRows = await page.locator('.preview-table tr.dup').count();
  check('CSV import: saved layout recognised and duplicates flagged', matched === 1 && dupRows === 3, `${matched} / ${dupRows}`);

  const xlsxPath = path.join(WORK, 'my-sheet.xlsx');
  {
    const wb = new ExcelJS.Workbook(); const ws = wb.addWorksheet('Spending');
    ws.addRow(['My spending log']); ws.addRow([]);
    ws.addRow(['When', 'What', 'Out', 'In', 'Notes']);
    ws.addRow([new Date(Date.UTC(+MONTH.slice(0, 4), +MONTH.slice(5) - 1, 2)), 'Coffee', 120, null, 'with friends']);
    ws.addRow([new Date(Date.UTC(+MONTH.slice(0, 4), +MONTH.slice(5) - 1, 3)), 'Load', 99, null, null]);
    await wb.xlsx.writeFile(xlsxPath);
  }
  await go('import');
  await page.locator('.drop input[type=file]').setInputFiles(xlsxPath);
  await page.waitForSelector('.preview-table');
  // the title row and blank row above the header are skipped, and When/What/Out/In are recognised
  check('XLSX import: header row found below the title row', (await page.locator('.mapping-grid select').first().inputValue()) === '1');
  check('XLSX import: money in/out columns recognised', (await page.locator('.mapping-grid select').nth(1).inputValue()) === 'split');
  const sels = page.locator('.mapping-grid').nth(1).locator('select');
  check('XLSX import: date/description/out/in mapped', [await sels.nth(0).inputValue(), await sels.nth(1).inputValue(), await sels.nth(2).inputValue(), await sels.nth(3).inputValue()].join() === '0,1,2,3');
  await page.locator('.mapping-grid').first().locator('select').nth(3).selectOption({ label: 'Cash' });
  await page.waitForTimeout(600);
  await page.locator('.pager .btn.primary').click();
  await page.waitForSelector('text=Imported 2 transactions');
  const coffee = (await api('/api/transactions?q=load&type=expense')).rows.find(r => r.merchant === 'Load');
  check('XLSX import: own layout mapped (header on row 3, out/in columns)', coffee && coffee.amount === 9900 && coffee.account_name === 'Cash' && coffee.date === day(3));

  const pdfPath = path.join(WORK, 'statement.pdf');
  await new Promise((resolve) => {
    const doc = new PDFDocument({ size: 'A4', margin: 50 }); const out = fs.createWriteStream(pdfPath); doc.pipe(out);
    doc.fontSize(14).text('BPI Statement of Account'); doc.moveDown();
    doc.fontSize(10);
    const rows = [['Date', 'Description', 'Debit', 'Balance'], [`${MONTH.slice(5)}/05/${MONTH.slice(0, 4)}`, 'POS JOLLIBEE MAKATI', '350.00', '9,650.00'], [`${MONTH.slice(5)}/06/${MONTH.slice(0, 4)}`, 'ATM FEE', '18.00', '9,632.00']];
    let y = 120;
    for (const r of rows) { doc.text(r[0], 50, y); doc.text(r[1], 140, y); doc.text(r[2], 360, y, { width: 70, align: 'right' }); doc.text(r[3], 450, y, { width: 80, align: 'right' }); y += 18; }
    doc.end(); out.on('finish', resolve);
  });
  await go('import');
  await page.locator('.drop input[type=file]').setInputFiles(pdfPath);
  await page.waitForSelector('.preview-table');
  await page.locator('.mapping-grid').first().locator('select').nth(1).selectOption('signed');
  await page.waitForTimeout(400);
  await page.locator('.mapping-grid').first().locator('select').nth(2).selectOption('positive');
  await page.waitForTimeout(400);
  await page.locator('.mapping-grid').first().locator('select').nth(4).selectOption({ label: 'BPI Savings' });
  await page.waitForTimeout(400);
  // amount column = "Amount 1"
  await page.locator('.mapping-grid').nth(1).locator('select').nth(2).selectOption('2');
  await page.waitForTimeout(600);
  await page.locator('.pager .btn.primary').click();
  await page.waitForSelector('text=Imported 2 transactions');
  const atm = (await api('/api/transactions?q=atm')).rows[0];
  check('PDF import: text statement lines imported', atm && atm.amount === 1800 && atm.type === 'expense' && atm.category_name === 'Fees & charges', atm && `${atm.amount} ${atm.category_name}`);

  // ---------- 9. loan + payments ----------
  await go('loans');
  await page.click('text=I borrowed money');
  {
    const m = modal();
    await m.locator('input[placeholder="Person or lender"]').fill('John');
    await m.locator('input.money-input').fill('10000');
    await m.locator('select').nth(1).selectOption('amortized');
    await m.locator('input[type=number]').first().fill('12');
    await m.locator('input[type=date]').first().fill(addDays(TODAY, -30).slice(0, 8) + TODAY.slice(8)); // a month ago, same day
    await m.locator('input[placeholder^="Leave empty"]').fill('6');
    await m.locator('select').nth(2).selectOption({ label: 'BPI Savings' });
    await m.locator('label.check input').check();
    await page.waitForTimeout(800);
    const prevText = await m.locator('.callout').innerText();
    check('loan form: live payment preview (₱1,725.48 × 6)', prevText.includes('₱1,725.48') && prevText.includes('6 monthly'), prevText.replace(/\s+/g, ' '));
    await m.locator('.modal-foot .btn.primary').click();
  }
  await page.waitForSelector('.modal', { state: 'detached' });
  await page.waitForSelector('text=Remaining balance');
  const loanId = Number(page.url().split('/').pop());
  // record a payment through the UI on the first due date
  let loan = await api(`/api/loans/${loanId}`);
  const firstDue = loan.schedule[0].due_date;
  await page.click('.page-head .btn.primary');
  {
    const m = modal();
    check('payment form pre-fills the next amount due', (await m.locator('input.money-input').inputValue()) === '1725.48');
    await m.locator('input[type=date]').fill(firstDue);
    await m.locator('select').selectOption({ label: 'GCash' });
    await m.locator('.modal-foot .btn.primary').click();
  }
  await page.waitForSelector('.modal', { state: 'detached' });
  await waitIdle();
  loan = await api(`/api/loans/${loanId}`);
  check('loan payment splits interest ₱100.00 / principal ₱1,625.48', loan.payments[0].interest === 10000 && loan.payments[0].principal === 162548);
  check('loan balance after first payment = ₱8,374.52', loan.status.balance === 837452, peso(loan.status.balance));
  // chat payment (extra, all principal unless more interest accrued)
  await chatConfirm("paid 2000 to John's loan");
  loan = await api(`/api/loans/${loanId}`);
  const expectedBal = TODAY >= addDays(firstDue, 0) && loan.status.accruedInterestUnpaid === 0 ? 637452 : null;
  check('chat loan payment reduces the balance to ₱6,374.52', loan.status.balance === expectedBal, peso(loan.status.balance));
  card = await chat('how much do I still owe John?');
  check('chat: "how much do I still owe John?"', (await card.innerText()).includes(peso(loan.status.balance)));
  await go(`loans/${loanId}`);
  check('loan page shows the remaining balance', (await page.locator('.stat .figure').first().innerText()).includes(peso(loan.status.balance)));
  await shot('20-loan-detail-light', { full: true });

  // ---------- 10. budgets ----------
  await go('budgets');
  await page.click('.page-head .btn.primary');
  {
    const m = modal();
    await m.locator('select').selectOption({ label: 'Food & dining' });
    await m.locator('input.money-input').fill('5000');
    await m.locator('.modal-foot .btn.primary').click();
  }
  await page.waitForSelector('.modal', { state: 'detached' });
  await chatConfirm('set transport budget 1500');
  await go('budgets');
  const b = await api(`/api/budgets?month=${MONTH}`);
  const food = b.rows.find(r => r.category_name === 'Food & dining');
  const foodSpent = (await api(`/api/transactions?category_id=${food.category_id}&from=${MONTH}-01&to=${MONTH}-31&limit=500`)).sums.expense;
  check('budget: food ₱5,000 with spent = sum of food transactions', food.amount === 500000 && food.spent === foodSpent, `${peso(food.spent)} spent`);
  check('budget: transport set from chat', b.rows.some(r => r.category_name === 'Transport' && r.amount === 150000));
  await shot('21-budgets-light');

  // ---------- 11. inline edit + bulk edit ----------
  await go('transactions?all=1');
  const coffeeRow = page.locator('tbody tr', { hasText: 'with friends' }).first();
  await coffeeRow.locator('td.money .cell-edit').click();
  await page.locator('input.inline').fill('125.5');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(700);
  const coffeeTx = (await api('/api/transactions?q=coffee&limit=10&from=1900-01-01&to=2200-12-31')).rows.find(r => r.merchant === 'Coffee' && r.source === 'import');
  check('inline edit: amount changed to ₱125.50', coffeeTx && coffeeTx.amount === 12550);
  await shot('03-transactions-light');

  // ---------- 12. custom template + export ----------
  await go('settings/templates');
  await page.click('text=Create a template');
  {
    const m = modal();
    await m.locator('input').first().fill('My sheet');
    // turn off Category and Account, rename Amount
    const rowsSel = m.locator('.colrow');
    for (const label of ['Category', 'Account']) await rowsSel.filter({ hasText: label }).first().locator('input[type=checkbox]').uncheck();
    await rowsSel.filter({ hasText: 'Amount' }).first().locator('input.input').fill('Pesos');
    await m.locator('select').first().selectOption('DD/MM/YYYY');
    await m.locator('select').nth(3).selectOption('true');   // symbol
    await m.locator('select').nth(4).selectOption('parens'); // negatives
    await m.locator('select').nth(5).selectOption('month');  // group by month
    await shot('30-template-editor-light');
    await m.locator('.modal-foot .btn.primary').click();
  }
  await page.waitForSelector('.modal', { state: 'detached' });
  await waitIdle();
  const [dl] = await Promise.all([page.waitForEvent('download'), page.locator('.card', { hasText: 'My sheet' }).locator('button', { hasText: 'CSV' }).click()]);
  const csvOut = path.join(WORK, 'export.csv'); await dl.saveAs(csvOut);
  const exported = fs.readFileSync(csvOut, 'utf8');
  const [yy, mm] = MONTH.split('-');
  check('template export: own columns, names, date and number format', exported.includes('Date,Description,Pesos') && exported.includes(`03/${mm}/${yy},Load,(₱99.00)`) && /Subtotal [A-Z][a-z]+ \d{4}/.test(exported), exported.split('\n').slice(0, 3).join(' | '));

  // ---------- 13. statements ----------
  await go('reports');
  for (const fmt of ['xlsx', 'docx', 'pdf']) {
    await page.click('text=Generate statement');
    const m = modal();
    await m.locator('.seg button').nth(['xlsx', 'docx', 'pdf'].indexOf(fmt)).click();
    if (fmt === 'docx') await m.locator('select').selectOption({ label: 'My sheet' });
    const [d2] = await Promise.all([page.waitForEvent('download'), m.locator('.modal-foot .btn.primary').click()]);
    const out = path.join(WORK, 'statement.' + fmt); await d2.saveAs(out);
    if (fmt === 'xlsx') {
      const wb = new ExcelJS.Workbook(); await wb.xlsx.readFile(out);
      const s = wb.getWorksheet('Summary');
      let closing = null; s.eachRow(r => { if (r.getCell(1).value === 'Closing balance') closing = r.getCell(2).value; });
      const rep = await api(`/api/reports?period=month&key=${MONTH}`);
      check('statement xlsx: sheets and closing balance match the app', wb.worksheets.map(w => w.name).join(',') === 'Summary,Transactions,Loans,Budgets' && Math.round(closing.result * 100) === rep.closing, `${closing.formula} = ${closing.result}`);
    } else if (fmt === 'docx') {
      const zip = await JSZip.loadAsync(fs.readFileSync(out));
      const xml = await zip.file('word/document.xml').async('string');
      check('statement docx: has totals and the template column "Pesos"', xml.includes('Closing balance') && xml.includes('Pesos'));
    } else check('statement pdf: generated', fs.readFileSync(out).subarray(0, 5).toString() === '%PDF-');
  }
  await page.locator('.chat-input input').waitFor();
  card = await chat('make my statement for this month as a doc');
  check('chat: statement command offers a download', (await card.locator('button', { hasText: 'DOCX' }).count()) === 1);
  await shot('22-reports-light', { full: true });

  // ---------- 14. totals cross-check ----------
  accounts = await api('/api/accounts');
  const all = await api('/api/transactions?limit=10000&from=1900-01-01&to=2200-12-31');
  const sumBal = accounts.reduce((s, a) => s + a.balance, 0);
  check('balances: sum of accounts = openings + income − expenses', sumBal === 1850000 + all.sums.income - all.sums.expense, `${peso(sumBal)}`);
  const dash = await api(`/api/dashboard?from=${MONTH}-01&to=${MONTH}-31`);
  check('dashboard net worth = accounts − loan balance', dash.netWorth.netWorth === sumBal - loan.status.balance, peso(dash.netWorth.netWorth));
  const catSum = dash.summary.byCategory.reduce((s, c) => s + c.amount, 0);
  check('dashboard category totals add up to spending', catSum === dash.summary.expense);
  await go('dashboard');
  if (await page.locator('.chat').isVisible()) await page.click('.chat-head button[aria-label="Close chat"]');
  await shot('04-dashboard-light', { full: true });

  // ---------- 15. dark mode screenshots ----------
  await page.click('.topbar button[aria-label="Toggle light or dark mode"]');
  await page.waitForTimeout(600);
  await shot('05-dashboard-dark', { full: true });
  for (const [h2, name] of [['transactions?all=1', '06-transactions-dark'], [`loans/${loanId}`, '07-loan-detail-dark'], ['budgets', '08-budgets-dark'], ['reports', '09-reports-dark'], ['income', '13-income-dark'], ['import', '14-import-dark'], ['settings/templates', '15-templates-dark'], ['settings/history', '16-history-dark']]) {
    await go(h2); await page.waitForTimeout(400); await shot(name, { full: h2 === 'reports' });
  }
  await page.click('.topbar button[aria-label="Ask"]');
  await chat('how much did I spend on food this month?');
  await shot('17-chat-dark');
  await page.click('.topbar button[aria-label="Toggle light or dark mode"]');
  await go('income'); await shot('13-income-light');
  await go('accounts'); await shot('18-accounts-light');

  // ---------- 16. phone-sized window ----------
  if (await page.locator('.chat').isVisible()) await page.click('.chat-head button[aria-label="Close chat"]');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload(); await page.waitForSelector('.sidebar');
  await go('dashboard'); await shot('40-phone-dashboard-light', { full: true });
  await page.click('.menu-btn'); await page.waitForTimeout(400); await shot('41-phone-menu-light');
  await page.setViewportSize({ width: 1440, height: 900 });

  // ---------- 17. history & trash ----------
  await go('settings/history');
  check('history lists changes with undo buttons', (await page.locator('.history-row').count()) > 20 && (await page.locator('.history-row button', { hasText: 'Undo' }).count()) > 0);

  // ---------- 18. reset password with the recovery code ----------
  await page.click('button[aria-label="Sign out"]');
  await page.waitForSelector('text=Forgot your password?');
  await page.click('text=Forgot your password?');
  await page.fill('input[name=username]', 'owner');
  await page.fill('input[name=code]', recovery.toLowerCase());
  await page.fill('input[name=newPassword]', 'second password 2');
  await page.fill('input[name=newPassword2]', 'second password 2');
  await shot('42-reset-password-light');
  await page.click('button[type=submit]');
  await page.waitForSelector('[data-testid=recovery-code]');
  const recovery2 = (await page.innerText('[data-testid=recovery-code]')).trim();
  check('reset: new recovery code issued', recovery2 !== recovery && /^[A-Z2-9]{5}(-[A-Z2-9]{5}){3}$/.test(recovery2));
  await page.check('.auth-card input[type=checkbox]');
  await page.click('.auth-card .btn.primary');
  await page.waitForSelector('.sidebar');
  await page.click('button[aria-label="Sign out"]');
  await page.fill('input[name=username]', 'owner');
  await page.fill('input[name=password]', 'first password 1');
  await page.click('button[type=submit]');
  await page.waitForSelector('.form-error:not(:empty)');
  check('reset: old password rejected', true);
  await page.fill('input[name=password]', 'second password 2');
  await page.click('button[type=submit]');
  await page.waitForSelector('.sidebar');
  check('reset: new password signs in', true);
  await shot('43-login-light');

  // the deliberate wrong-password attempt above makes the browser log its 401 response; that one is expected
  const expected = consoleErrors.filter(e => e.includes('401') && e.includes('/api/auth/login'));
  const unexpected = consoleErrors.filter(e => !expected.includes(e));
  check('no browser console errors (besides the deliberate wrong-password 401)', unexpected.length === 0 && expected.length <= 1, unexpected.slice(0, 5).join(' | '));
} catch (e) {
  check('e2e run completed', false, e.stack || e.message);
  await page.screenshot({ path: path.join(SHOTS, 'zz-failure.png') }).catch(() => {});
} finally {
  await browser.close();
  server.kill();
  await new Promise(r => { server.once('exit', r); setTimeout(r, 3000); });
  const failed = results.filter(r => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed. Screenshots: ${SHOTS}`);
  if (consoleErrors.length) console.log('Browser console lines:\n' + consoleErrors.join('\n'));
  if (failed.length && serverLog.includes('Error')) console.log('Server log:\n' + serverLog.slice(-3000));
  try { fs.rmSync(DATA, { recursive: true, force: true }); fs.rmSync(WORK, { recursive: true, force: true }); } catch { /* temp files */ }
  process.exit(failed.length ? 1 : 0);
}
