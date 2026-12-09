// Phone access end-to-end check in Microsoft Edge (headless).
// Starts a throwaway server on port 8812, turns phone access on from the desktop (127.0.0.1),
// then uses the app from the desktop's LAN address in a phone-sized, touch-emulated browser.
// Usage: node scripts/e2e-phone.mjs   (screenshots in ./screenshots/phone-*)
import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const NET = require('../src/lib/netallow.js');

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 8812;
const LOCAL = `http://127.0.0.1:${PORT}`;
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'monei-phone-'));
const SHOTS = path.join(ROOT, 'screenshots');
fs.mkdirSync(SHOTS, { recursive: true });
const lan = NET.localAddresses().find(a => a.kind === 'lan' && !a.likelyVirtual) || NET.localAddresses()[0];
if (!lan) { console.error('No LAN address on this computer'); process.exit(1); }
const PHONE = `http://${lan.address}:${PORT}`;

const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`); };
const server = spawn(process.execPath, [path.join(ROOT, 'src', 'server.js')], { env: { ...process.env, MONEI_PORT: String(PORT), MONEI_DATA_DIR: DATA }, stdio: ['ignore', 'pipe', 'pipe'] });
let log = ''; server.stdout.on('data', d => { log += d; }); server.stderr.on('data', d => { log += d; });
for (let i = 0; i < 50; i++) { try { await fetch(LOCAL + '/api/auth/status'); break; } catch { await new Promise(r => setTimeout(r, 200)); } }
const reach = async (url) => { try { const r = await fetch(url, { signal: AbortSignal.timeout(3000) }); return r.status; } catch { return 0; } };

const browser = await chromium.launch({ channel: 'msedge', headless: true });
const errors = [];
const watch = (p, label) => { p.on('console', m => { if (m.type() === 'error') errors.push(`${label}: ${m.text()} @ ${m.location()?.url || ''}`); }); p.on('pageerror', e => errors.push(`${label}: ${e.message}`)); };
const shot = async (p, name, full = false) => { await p.evaluate(() => document.querySelectorAll('.toast').forEach(t => t.remove())); await p.waitForTimeout(400); await p.screenshot({ path: path.join(SHOTS, name + '.png'), fullPage: full }); };

try {
  // ---------- desktop: sign up, turn phone access on ----------
  const desk = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  watch(desk, 'desktop');
  check('before: LAN address refused while phone access is off', (await reach(PHONE + '/api/auth/status')) === 0, PHONE);
  await desk.goto(LOCAL);
  await desk.fill('input[name=username]', 'owner'); await desk.fill('input[name=password]', 'phone test pass'); await desk.fill('input[name=password2]', 'phone test pass');
  await desk.click('button[type=submit]');
  await desk.waitForSelector('[data-testid=recovery-code]');
  await desk.check('.auth-card input[type=checkbox]'); await desk.click('.auth-card .btn.primary');
  await desk.waitForSelector('.sidebar');
  await desk.evaluate(async () => {
    const st = await (await fetch('/api/auth/status')).json();
    const h = { 'Content-Type': 'application/json', 'X-Requested-With': 'monei', 'X-CSRF-Token': st.csrf };
    await fetch('/api/accounts', { method: 'POST', headers: h, body: JSON.stringify({ name: 'Cash', kind: 'cash', opening_balance: '1000' }) });
    await fetch('/api/accounts', { method: 'POST', headers: h, body: JSON.stringify({ name: 'GCash', kind: 'ewallet', opening_balance: '2500' }) });
  });
  await desk.goto(LOCAL + '/#/settings/phone');
  await desk.waitForSelector('.switch input');
  await shot(desk, 'phone-00-settings-off-desktop');
  await desk.locator('.switch input').check();
  await desk.waitForSelector('.badge.pos >> text=On: phones', { timeout: 15000 });
  check('desktop: phone access turned on live (no restart)', true);
  check('server now answers on the LAN address', (await reach(PHONE + '/api/auth/status')) === 200, PHONE);
  check('QR code shown for the LAN URL', (await desk.locator(`img.qr[alt="QR code for ${PHONE}"]`).count()) === 1);
  await shot(desk, 'phone-01-qr-screen-desktop', true);
  const svc = await desk.evaluate(async () => !!(await navigator.serviceWorker.getRegistration('/')));
  check('desktop (secure context 127.0.0.1): service worker registered', svc);

  // ---------- phone: LAN address, touch emulation ----------
  const pctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true,
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1' });
  const ph = await pctx.newPage();
  watch(ph, 'phone');
  await ph.goto(PHONE);
  await ph.waitForSelector('input[name=username]');
  await shot(ph, 'phone-02-login');
  await ph.fill('input[name=username]', 'owner'); await ph.fill('input[name=password]', 'phone test pass');
  await ph.click('button[type=submit]');
  await ph.waitForSelector('.sidebar');
  check('phone: signed in over the LAN address', ph.url().startsWith(PHONE));
  const man = await ph.evaluate(async () => { const r = await fetch('/manifest.webmanifest'); return { type: r.headers.get('content-type'), body: await r.json() }; });
  check('PWA manifest served (standalone, 192/512 + maskable icons)', /manifest\+json/.test(man.type) && man.body.display === 'standalone' && man.body.icons.length === 3, man.type);
  const appleIcon = await ph.evaluate(async () => (await fetch(document.querySelector('link[rel=apple-touch-icon]').href)).status);
  check('apple-touch-icon present for iOS Add to Home Screen', appleIcon === 200);

  // ---------- every page at 375 / 390 / 414: no horizontal scroll, tap targets >= 44px ----------
  const pages = ['dashboard', 'transactions', 'accounts', 'income', 'loans', 'budgets', 'recurring', 'goals', 'reports', 'import', 'settings/general', 'settings/categories', 'settings/rules', 'settings/templates', 'settings/backup', 'settings/phone', 'settings/security', 'settings/history', 'settings/trash'];
  const audit = () => ph.evaluate(() => {
    const docW = document.documentElement.clientWidth;
    const overflowX = document.documentElement.scrollWidth - docW;
    const bad = [];
    const sel = 'button, a[href], input:not([type=hidden]), select, textarea, .chip, label.check, [role=button]';
    for (const el of document.querySelectorAll(sel)) {
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      if (!r.width || !r.height || cs.visibility === 'hidden' || cs.opacity === '0' || el.closest('[hidden], .sidebar, .chat[hidden], .modal-back')) continue;
      if (el.matches('input[type=checkbox], input[type=radio], input[type=file]') && (el.closest('label') || cs.opacity === '0')) continue; // the label is the target
      if (el.matches('a') && cs.display === 'inline' && el.closest('p, li, .hint, .meta, .desc, .sub, small')) continue; // links inside text
      if (el.closest('.table-wrap') && el.matches('input[type=checkbox]')) continue;
      const box = el.closest('label.check, label.switch') || el;
      const br = box.getBoundingClientRect();
      if (Math.min(br.height, el.matches('input, select, textarea') ? br.height : Math.max(br.width, br.height)) < 44 || br.height < 40) bad.push(`${el.tagName.toLowerCase()}.${String(el.className).split(' ')[0]}:"${(el.innerText || el.getAttribute('aria-label') || el.placeholder || '').trim().slice(0, 24)}" ${Math.round(br.width)}x${Math.round(br.height)}`);
    }
    return { overflowX, bad };
  });
  const problems = [];
  for (const w of [375, 390, 414]) {
    await ph.setViewportSize({ width: w, height: 844 });
    for (const p of pages) {
      await ph.goto(PHONE + '/#/' + p); await ph.waitForSelector('.page-enter'); await ph.waitForTimeout(350);
      const a = await audit();
      if (a.overflowX > 0) problems.push(`${w}px ${p}: page scrolls sideways by ${a.overflowX}px`);
      for (const b of a.bad) problems.push(`${w}px ${p}: small target ${b}`);
    }
  }
  const uniq = [...new Set(problems.map(p => p.replace(/^\d+px /, '')))];
  check('phone: no horizontal page scroll on any page (375/390/414)', !problems.some(p => p.includes('sideways')), problems.filter(p => p.includes('sideways')).slice(0, 5).join(' | '));
  check('phone: tap targets at least 44px', !problems.some(p => p.includes('small target')), uniq.filter(p => p.includes('small')).slice(0, 12).join(' | '));
  await ph.setViewportSize({ width: 390, height: 844 });

  // ---------- add a transaction with a camera photo ----------
  const receipt = path.join(DATA, 'phone-receipt.png');
  {
    const p2 = await browser.newPage({ viewport: { width: 400, height: 420 } });
    const [y, m, d] = new Date().toISOString().slice(0, 10).split('-');
    await p2.setContent(`<body style="margin:0;background:#fff"><div style="font:18px/1.5 'Courier New',monospace;padding:28px;color:#111">MERCURY DRUG<br>OFFICIAL RECEIPT<br>Date: ${m}/${d}/${y}<br>PARACETAMOL 10S &nbsp; 85.00<br>VITAMIN C &nbsp;&nbsp;&nbsp;&nbsp;&nbsp; 302.75<br>TOTAL DUE &nbsp;&nbsp;&nbsp;&nbsp;&nbsp; 387.75<br>CASH &nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp; 500.00<br>CHANGE &nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp; 112.25</div></body>`);
    await p2.screenshot({ path: receipt }); await p2.close();
  }
  await ph.goto(PHONE + '/#/dashboard'); await ph.waitForSelector('.page-enter');
  await shot(ph, 'phone-03-dashboard', true);
  await ph.click('.topbar button[aria-label="Add from screenshot"]');
  await ph.waitForSelector('.phone-only');
  const capture = await ph.locator('input[capture=environment]').getAttribute('accept');
  check('phone: "Take a photo" opens the camera (accept=image/*, capture=environment)', capture === 'image/*');
  await shot(ph, 'phone-04-camera-choice');
  await ph.locator('input[capture=environment]').setInputFiles(receipt);
  await ph.waitForSelector('.review', { timeout: 60000 });
  await ph.waitForTimeout(400);
  const amt = await ph.locator('.modal input[name=amount]').inputValue();
  check('phone: receipt read on the desktop, review shown', amt === '387.75', amt);
  await shot(ph, 'phone-05-review');
  await ph.locator('.modal select[name=account_id]').selectOption({ label: 'GCash' });
  await ph.locator('.modal .modal-foot .btn.primary').click();
  await ph.waitForSelector('.modal', { state: 'detached' });

  // ---------- the transaction is on the desktop ----------
  await desk.goto(LOCAL + '/#/transactions?all=1'); await desk.waitForSelector('tbody tr');
  const row = desk.locator('tbody tr', { hasText: 'MERCURY DRUG' });
  check('desktop: transaction added on the phone is visible', (await row.count()) === 1);
  check('desktop: the phone photo is attached', (await row.locator('a[aria-label="View attachment"]').count()) === 1);
  const bal = await desk.evaluate(async () => (await (await fetch('/api/accounts')).json()).find(a => a.name === 'GCash').balance);
  check('desktop: GCash balance = 2,500.00 − 387.75', bal === 211225, String(bal));

  // ---------- chat with the on-screen keyboard (visual viewport shrinks) ----------
  await ph.goto(PHONE + '/#/transactions'); await ph.waitForSelector('.page-enter');
  await shot(ph, 'phone-06-transactions', true);
  await ph.click('.chat-fab');
  await ph.waitForSelector('.chat:not([hidden])');
  await ph.setViewportSize({ width: 390, height: 500 }); // keyboard open: ~340px taken
  await ph.waitForTimeout(300);
  const inputBox = await ph.locator('.chat-input input').boundingBox();
  check('chat: input stays visible above the keyboard', inputBox && inputBox.y + inputBox.height <= 500, inputBox && `${Math.round(inputBox.y)}`);
  await ph.fill('.chat-input input', 'how much did I spend this month?');
  await ph.press('.chat-input input', 'Enter');
  await ph.waitForSelector('.chat-log .msg.bot >> nth=1');
  await shot(ph, 'phone-07-chat-keyboard');
  await ph.setViewportSize({ width: 390, height: 844 });
  await ph.click('.chat-head button[aria-label="Close chat"]');

  for (const [p, n] of [['loans', 'phone-08-loans'], ['reports', 'phone-09-reports'], ['settings/phone', 'phone-10-settings-phone'], ['budgets', 'phone-11-budgets']]) { await ph.goto(PHONE + '/#/' + p); await ph.waitForSelector('.page-enter'); await shot(ph, n, true); }
  await ph.goto(PHONE + '/#/dashboard'); await ph.waitForSelector('.page-enter');
  await ph.click('.menu-btn'); await shot(ph, 'phone-12-menu');
  check('phone: changing phone access is refused from the phone', (await ph.evaluate(async () => { const st = await (await fetch('/api/auth/status')).json(); return (await fetch('/api/phone-access', { method: 'PUT', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'monei', 'X-CSRF-Token': st.csrf }, body: '{"enabled":false}' })).status; })) === 403);

  // ---------- service worker never stores financial data ----------
  const cached = await desk.evaluate(async () => { const out = []; for (const k of await caches.keys()) for (const r of await (await caches.open(k)).keys()) out.push(new URL(r.url).pathname); return out; });
  check('service worker cache holds only the app shell (no /api/)', cached.length > 0 && !cached.some(u => u.startsWith('/api/')), `${cached.length} files`);

  // ---------- devices: sign out the phone from the desktop ----------
  await desk.goto(LOCAL + '/#/settings/security'); await desk.waitForSelector('text=iPhone');
  await shot(desk, 'phone-13-devices-desktop');
  const devs = await desk.evaluate(async () => (await fetch('/api/sessions')).json());
  check('desktop: devices list shows the phone with its LAN address', devs.some(d => /iPhone/.test(d.user_agent) && d.ip === `${lan.address}`), devs.map(d => d.ip).join(','));
  await desk.click('text=Sign out other devices'); await desk.click('.modal .btn.primary');
  await desk.waitForTimeout(500);
  await ph.goto(PHONE + '/#/transactions');
  await ph.waitForSelector('input[name=username]');
  check('phone is signed out after "Sign out other devices"', true);

  // ---------- turn phone access off again ----------
  await desk.goto(LOCAL + '/#/settings/phone'); await desk.waitForSelector('.switch input');
  await desk.locator('.switch input').uncheck();
  await desk.waitForSelector('text=Off: only this computer', { timeout: 15000 });
  check('after turning off: LAN address refused again', (await reach(PHONE + '/api/auth/status')) === 0);
  check('after turning off: desktop still works', (await reach(LOCAL + '/api/auth/status')) === 200);
  const logs = fs.existsSync(path.join(DATA, 'logs', 'server.log')) ? fs.readFileSync(path.join(DATA, 'logs', 'server.log'), 'utf8') : '';
  check('server log written to data/logs/server.log', /Phone access ON/.test(logs) && /Phone access OFF/.test(logs));
  // expected: the deliberate refused PUT from the phone (403) and the phone's request after it was signed out (401)
  const unexpected = errors.filter(x => !(/status of 403/.test(x) && /phone-access/.test(x)) && !(/status of 401/.test(x) && /^phone:/.test(x)));
  check('no browser console errors (besides the deliberate 403/401 checks)', unexpected.length === 0, unexpected.slice(0, 4).join(' | '));
} catch (e) {
  check('run completed', false, e.stack || e.message);
} finally {
  await browser.close();
  server.kill();
  await new Promise(r => { server.once('exit', r); setTimeout(r, 3000); });
  try { fs.rmSync(DATA, { recursive: true, force: true }); } catch { /* temp */ }
  const failed = results.filter(r => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} checks passed. LAN URL used: ${PHONE}`);
  if (failed && /Error/.test(log)) console.log(log.slice(-2000));
  process.exit(failed ? 1 : 0);
}
