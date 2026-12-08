// Quick browser smoke test: signs up on a throwaway instance and visits every page, printing console errors.
// Usage: node scripts/smoke.mjs http://127.0.0.1:8811
import { chromium } from 'playwright-core';

const base = process.argv[2] || 'http://127.0.0.1:8811';
const browser = await chromium.launch({ channel: 'msedge', headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];
page.on('console', m => { if (m.type() === 'error' || m.type() === 'warning') errors.push(`[${m.type()}] ${m.text()}`); });
page.on('pageerror', e => errors.push('[pageerror] ' + e.message));
page.on('requestfailed', r => errors.push('[requestfailed] ' + r.url() + ' ' + r.failure()?.errorText));
page.on('response', r => { if (r.status() >= 400) errors.push(`[http ${r.status()}] ${r.url()}`); });
await page.goto(base);
await page.waitForSelector('.auth-card');
if (await page.$('input[name=password2]')) {
  await page.fill('input[name=username]', 'owner');
  await page.fill('input[name=password]', 'correct horse');
  await page.fill('input[name=password2]', 'correct horse');
  await page.click('button[type=submit]');
  await page.waitForSelector('[data-testid=recovery-code]');
  await page.check('.auth-card input[type=checkbox]');
  await page.click('.auth-card .btn.primary');
} else {
  await page.fill('input[name=username]', 'owner');
  await page.fill('input[name=password]', 'correct horse');
  await page.click('button[type=submit]');
}
await page.waitForSelector('.sidebar');
for (const p of ['dashboard', 'transactions', 'accounts', 'income', 'loans', 'budgets', 'recurring', 'goals', 'reports', 'import', 'settings/general', 'settings/categories', 'settings/rules', 'settings/templates', 'settings/backup', 'settings/security', 'settings/history', 'settings/trash']) {
  await page.goto(base + '/#/' + p);
  await page.waitForTimeout(400);
  const warn = await page.$('.callout.warn');
  if (warn) errors.push(`[page ${p}] ` + await warn.innerText());
}
console.log(errors.length ? errors.join('\n') : 'no console errors');
await browser.close();
