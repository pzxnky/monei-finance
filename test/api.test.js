'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, makeClient } = require('./helpers');

test('auth: signup once, login, logout, reset with recovery code, protected routes', async () => {
  const s = await startApp();
  try {
    const c = s.client();
    let r = await c.get('/api/auth/status');
    assert.deepEqual([r.data.hasUser, r.data.loggedIn], [false, false]);

    // protected routes need a session
    for (const u of ['/api/bootstrap', '/api/transactions', '/api/accounts', '/api/dashboard', '/api/backup', '/api/attachments/1', '/api/export/transactions?format=csv']) {
      r = await c.get(u);
      assert.equal(r.status, 401, u);
    }
    r = await c.post('/api/transactions', { date: '2026-01-01' });
    assert.equal(r.status, 401);

    // validation
    r = await c.post('/api/auth/signup', { username: 'me', password: 'short' });
    assert.equal(r.status, 400);
    r = await c.post('/api/auth/signup', { username: 'owner', password: 'correct horse' });
    assert.equal(r.status, 200);
    const code1 = r.data.recoveryCode;
    assert.match(code1, /^[A-Z2-9]{5}(-[A-Z2-9]{5}){3}$/);
    assert.match(r.headers.get('set-cookie'), /HttpOnly/);
    assert.match(r.headers.get('set-cookie'), /SameSite=Strict/);

    // signup is closed after the first account
    const other = s.client();
    r = await other.post('/api/auth/signup', { username: 'intruder', password: 'whatever123' });
    assert.equal(r.status, 403);
    r = await other.get('/api/auth/status');
    assert.deepEqual([r.data.hasUser, r.data.loggedIn], [true, false]);

    // logged in session works; csrf required for writes
    r = await c.get('/api/bootstrap');
    assert.equal(r.status, 200);
    assert.equal(r.data.username, 'owner');
    const realCsrf = c.csrf;
    c.setCsrf('nope');
    r = await c.post('/api/accounts', { name: 'Cash', kind: 'cash' });
    assert.equal(r.status, 403);
    c.setCsrf(realCsrf);
    r = await c.post('/api/accounts', { name: 'Cash', kind: 'cash', opening_balance: '1,000' });
    assert.equal(r.status, 200);
    assert.equal(r.data.row.opening_balance, 100000);

    // requests without the custom header are refused (blocks cross-site form posts)
    let raw = await fetch(s.base + '/api/accounts', { method: 'POST', headers: { Cookie: c.cookie, 'X-CSRF-Token': realCsrf, 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal(raw.status, 403);
    // foreign Origin refused
    raw = await fetch(s.base + '/api/accounts', { method: 'POST', headers: { Cookie: c.cookie, 'X-CSRF-Token': realCsrf, 'X-Requested-With': 'monei', Origin: 'http://evil.example', 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal(raw.status, 403);
    // DNS rebinding guard
    const st = await new Promise((res, rej) => require('node:http').get(s.base + '/api/auth/status', { headers: { Host: 'evil.example:8810' } }, r2 => { r2.resume(); res(r2.statusCode); }).on('error', rej));
    assert.equal(st, 421);
    // security headers
    raw = await fetch(s.base + '/');
    assert.match(raw.headers.get('content-security-policy'), /script-src 'self'/);
    assert.equal(raw.headers.get('x-frame-options'), 'DENY');

    // logout
    r = await c.post('/api/auth/logout', {});
    r = await c.get('/api/bootstrap');
    assert.equal(r.status, 401);

    // wrong password, then login
    r = await c.post('/api/auth/login', { username: 'owner', password: 'wrong password' });
    assert.equal(r.status, 401);
    r = await c.post('/api/auth/login', { username: 'OWNER', password: 'correct horse' });
    assert.equal(r.status, 200);

    // reset with a wrong code fails, right code works and issues a new code
    const anon = s.client();
    r = await anon.post('/api/auth/reset', { username: 'owner', recoveryCode: 'AAAAA-AAAAA-AAAAA-AAAAA', newPassword: 'new password 1' });
    assert.equal(r.status, 401);
    r = await anon.post('/api/auth/reset', { username: 'owner', recoveryCode: code1.toLowerCase().replace(/-/g, ' '), newPassword: 'new password 1' });
    assert.equal(r.status, 200);
    const code2 = r.data.recoveryCode;
    assert.notEqual(code2, code1);
    // the old session was signed out everywhere, old code no longer works
    r = await c.get('/api/bootstrap');
    assert.equal(r.status, 401);
    r = await s.client().post('/api/auth/reset', { username: 'owner', recoveryCode: code1, newPassword: 'another pass 2' });
    assert.equal(r.status, 401);
    r = await s.client().post('/api/auth/login', { username: 'owner', password: 'correct horse' });
    assert.equal(r.status, 401);
    r = await anon.get('/api/bootstrap');
    assert.equal(r.status, 200);

    // change password when logged in
    r = await anon.post('/api/auth/password', { current: 'bad', next: 'changed pass 3' });
    assert.equal(r.status, 401);
    r = await anon.post('/api/auth/password', { current: 'new password 1', next: 'changed pass 3' });
    assert.equal(r.status, 200);
    r = await s.client().post('/api/auth/login', { username: 'owner', password: 'changed pass 3' });
    assert.equal(r.status, 200);
  } finally { await s.stop(); }
});

test('login rate limit locks after repeated failures', async () => {
  const s = await startApp();
  try {
    const c = s.client();
    await c.post('/api/auth/signup', { username: 'owner', password: 'correct horse' });
    const x = s.client();
    let last;
    for (let i = 0; i < 6; i++) last = await x.post('/api/auth/login', { username: 'owner', password: 'nope nope ' + i });
    assert.equal(last.status, 429);
    const r = await x.post('/api/auth/login', { username: 'owner', password: 'correct horse' });
    assert.equal(r.status, 429); // still locked even with the right password
  } finally { await s.stop(); }
});

test('idle sessions expire', async () => {
  const s = await startApp();
  try {
    const c = s.client();
    await c.post('/api/auth/signup', { username: 'owner', password: 'correct horse' });
    assert.equal((await c.get('/api/bootstrap')).status, 200);
    s.db.prepare('UPDATE sessions SET last_seen = ?').run(Date.now() - 31 * 60 * 1000);
    assert.equal((await c.get('/api/bootstrap')).status, 401);
  } finally { await s.stop(); }
});

test('API flows: transactions, chat confirm + undo, import, templates, backup round trip', async () => {
  const s = await startApp();
  try {
    const c = s.client();
    await c.post('/api/auth/signup', { username: 'owner', password: 'correct horse' });
    const cash = (await c.post('/api/accounts', { name: 'Cash', kind: 'cash', opening_balance: 100000 })).data.row;
    const gcash = (await c.post('/api/accounts', { name: 'GCash', kind: 'ewallet' })).data.row;
    let r = await c.post('/api/transactions', { date: '2026-03-01', type: 'expense', amount: '250', account_id: cash.id, merchant: 'Jollibee', tags: 'work, #lunch' });
    assert.equal(r.status, 200);
    assert.equal(r.data.row.tags, 'work,lunch');
    r = await c.post('/api/transactions', { date: 'nope', type: 'expense', amount: '250', account_id: cash.id });
    assert.equal(r.status, 400);
    r = await c.get('/api/transactions?q=jolli&min=200&max=300');
    assert.equal(r.data.total, 1);
    r = await c.get('/api/transactions?tag=lunch');
    assert.equal(r.data.total, 1);

    // chat: plan does not write; execute writes; undo reverts
    r = await c.post('/api/chat', { text: 'transfer 300 from cash to gcash yesterday' });
    assert.equal(r.data.kind, 'confirm');
    assert.equal((await c.get('/api/transactions')).data.total, 1);
    r = await c.post('/api/chat/execute', { action: r.data.action });
    assert.equal(r.data.kind, 'done');
    const accs = (await c.get('/api/accounts')).data;
    assert.equal(accs.find(a => a.id === gcash.id).balance, 30000);
    await c.post('/api/undo', { batch: r.data.batch });
    assert.equal((await c.get('/api/accounts')).data.find(a => a.id === gcash.id).balance, 0);
    r = await c.post('/api/chat', { text: 'how much did I spend on food in march 2026?' });
    assert.match(r.data.text, /₱250\.00/);
    r = await c.post('/api/chat', { text: 'gibberish words' });
    assert.equal(r.data.kind, 'help');
    // forged chat action is still validated
    r = await c.post('/api/chat/execute', { action: { intent: 'add_transaction', type: 'expense', amount: -5, date: '2026-03-01', account_id: cash.id } });
    assert.equal(r.status, 400);

    // CSV import with mapping memory and duplicate flags
    const csv = 'Date,Details,Amount\n2026-03-01,Jollibee,-250.00\n2026-03-02,Allowance,"2,000.00"\n2026-03-03,Grab,-180\n';
    const fd = new FormData(); fd.append('file', new Blob([csv], { type: 'text/csv' }), 'bank.csv');
    r = await c.post('/api/import/upload', undefined, { form: fd });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    const cfg = { ...r.data.config, default_account_id: cash.id };
    r = await c.post('/api/import/preview', { upload_id: r.data.upload_id, config: cfg });
    assert.deepEqual(r.data.rows.map(x => x.duplicate), [true, false, false]);
    const uid = (await (async () => { const f = new FormData(); f.append('file', new Blob([csv]), 'bank.csv'); return c.post('/api/import/upload', undefined, { form: f }); })()).data.upload_id;
    r = await c.post('/api/import/commit', { upload_id: uid, config: cfg, include: [2, 3], save_mapping: { name: 'My bank' } });
    assert.equal(r.data.created, 2);
    const f2 = new FormData(); f2.append('file', new Blob([csv]), 'bank2.csv');
    r = await c.post('/api/import/upload', undefined, { form: f2 });
    assert.equal(r.data.matched_mapping.name, 'My bank');

    // custom template export
    r = await c.post('/api/templates', { name: 'Mine', config: { columns: [{ field: 'date', label: 'When' }, { field: 'merchant', label: 'What' }, { field: 'amount', label: 'Pesos' }], date_format: 'DD/MM/YYYY', number: { thousands: true, decimals: 2, symbol: true, negative: 'parens' }, group_by: 'month', subtotals: true } });
    const tpl = r.data.row;
    const res = await c.get(`/api/export/transactions?format=csv&template_id=${tpl.id}`, { raw: true });
    const text = await res.text();
    assert.match(text, /When,What,Pesos/);
    assert.match(text, /01\/03\/2026,Jollibee,\(₱250\.00\)/);
    assert.match(text, /March 2026/);
    assert.match(text, /Total,,"₱1,570\.00"/); // 2000 - 250 - 180
    for (const f of ['xlsx', 'pdf', 'json']) assert.equal((await c.get(`/api/export/transactions?format=${f}&template_id=${tpl.id}`, { raw: true })).status, 200, f);

    // backup round trip (plain + encrypted)
    const backup = await (await c.get('/api/backup', { raw: true })).text();
    await c.post('/api/transactions', { date: '2026-03-09', type: 'expense', amount: '1', account_id: cash.id });
    const fb = new FormData(); fb.append('file', new Blob([backup]), 'b.json'); fb.append('confirm', 'REPLACE');
    r = await c.post('/api/backup/restore', undefined, { form: fb });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal((await c.get('/api/transactions')).data.total, 3);
    const enc = Buffer.from(await (await c.post('/api/backup/encrypted', { password: 'backup pass' }, { raw: true })).arrayBuffer());
    assert.ok(!enc.toString().includes('Jollibee'));
    let fe = new FormData(); fe.append('file', new Blob([enc]), 'b.moneibak'); fe.append('confirm', 'REPLACE'); fe.append('password', 'wrong pass');
    assert.equal((await c.post('/api/backup/restore', undefined, { form: fe })).status, 400);
    fe = new FormData(); fe.append('file', new Blob([enc]), 'b.moneibak'); fe.append('confirm', 'REPLACE'); fe.append('password', 'backup pass');
    assert.equal((await c.post('/api/backup/restore', undefined, { form: fe })).status, 200);
    // the login survives a restore
    assert.equal((await c.get('/api/bootstrap')).status, 200);

    // attachments are only served to a session
    const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6300010000050001a5f645400000000049454e44ae426082', 'hex');
    const fa = new FormData(); fa.append('file', new Blob([png], { type: 'image/png' }), 'x.png');
    r = await c.post('/api/attachments', undefined, { form: fa });
    assert.equal(r.status, 200);
    assert.equal((await c.get(`/api/attachments/${r.data.id}`, { raw: true })).status, 200);
    assert.equal((await makeClient(s.base).get(`/api/attachments/${r.data.id}`)).status, 401);
    const bad = new FormData(); bad.append('file', new Blob(['<script>alert(1)</script>'], { type: 'image/png' }), 'x.png');
    assert.equal((await c.post('/api/attachments', undefined, { form: bad })).status, 400);
  } finally { await s.stop(); }
});

test('devices: sessions list, sign out one / others; phone access changes only from this PC', async () => {
  const s = await startApp();
  try {
    const a = s.client();
    await a.post('/api/auth/signup', { username: 'owner', password: 'correct horse' }, { headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0) Edg/140' } });
    const b = s.client();
    await b.post('/api/auth/login', { username: 'owner', password: 'correct horse' }, { headers: { 'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0) Safari/604.1' } });
    const c = s.client();
    await c.post('/api/auth/login', { username: 'owner', password: 'correct horse' });
    let list = (await a.get('/api/sessions')).data;
    assert.equal(list.length, 3);
    assert.equal(list.filter(x => x.current).length, 1);
    assert.ok(list.some(x => /iPhone/.test(x.user_agent)));
    assert.ok(list.every(x => x.ip === '127.0.0.1' && /^[0-9a-f]{16}$/.test(x.id)));
    // sign out one specific device
    const phone = list.find(x => /iPhone/.test(x.user_agent));
    assert.equal((await a.del('/api/sessions/' + phone.id)).data.revoked, 1);
    assert.equal((await b.get('/api/bootstrap')).status, 401);
    // the current session cannot be revoked through the id route
    const me = list.find(x => x.current);
    assert.equal((await a.del('/api/sessions/' + me.id)).data.revoked, 0);
    // sign out all others
    assert.equal((await a.post('/api/sessions/revoke-others', {})).data.revoked, 1);
    assert.equal((await c.get('/api/bootstrap')).status, 401);
    assert.equal((await a.get('/api/bootstrap')).status, 200);
    // phone access: status, QR codes, and the setting is saved (no live re-listen in tests)
    let pa = (await a.get('/api/phone-access')).data;
    assert.equal(pa.enabled, false); assert.equal(pa.active, false); assert.equal(pa.fromThisPc, true);
    for (const x of pa.addresses) { assert.match(x.url, /^http:\/\/[\d.]+:\d+$/); assert.match(x.qr, /^data:image\/svg\+xml;base64,/); }
    const r = await a.put('/api/phone-access', { enabled: true });
    assert.deepEqual([r.data.enabled, r.data.restartRequired], [true, true]);
    pa = (await a.get('/api/phone-access')).data;
    assert.equal(pa.enabled, true);
    assert.equal(s.db.prepare("SELECT value FROM settings WHERE key = 'phone_access'").get().value, '1');
    // with phone access active, LAN Host headers are accepted
    s.network.active = true;
    const st = await new Promise((res, rej) => require('node:http').get(s.base + '/api/auth/status', { headers: { Host: `192.168.1.4:${s.network.port}` } }, r2 => { r2.resume(); res(r2.statusCode); }).on('error', rej));
    assert.equal(st, 200);
  } finally { await s.stop(); }
});

test('login lockout is per address: 5 failures -> 15 minutes', async () => {
  const s = await startApp();
  try {
    await s.client().post('/api/auth/signup', { username: 'owner', password: 'correct horse' });
    const lim = s.auth.loginLimiter;
    assert.equal(lim.max, 5); assert.equal(lim.lockMs, 15 * 60000);
    const x = s.client();
    for (let i = 0; i < 4; i++) assert.equal((await x.post('/api/auth/login', { username: 'owner', password: 'bad ' + i })).status, 401);
    assert.equal((await x.post('/api/auth/login', { username: 'owner', password: 'correct horse' })).status, 200); // success resets the count
    for (let i = 0; i < 5; i++) await x.post('/api/auth/login', { username: 'owner', password: 'bad ' + i });
    const r = await x.post('/api/auth/login', { username: 'owner', password: 'correct horse' });
    assert.equal(r.status, 429);
    assert.match(r.data.error, /15 minute/);
  } finally { await s.stop(); }
});
