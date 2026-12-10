'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const express = require('express');
const multer = require('multer');

const { openDb } = require('./db');
const { Repo } = require('./services/repo');
const { Ledger } = require('./services/ledger');
const { Finance } = require('./services/finance');
const { Auth } = require('./services/auth');
const { Chat } = require('./services/chat');
const { OCR } = require('./services/ocr');
const { HttpError, bad, validate } = require('./services/validate');
const importer = require('./services/importer');
const X = require('./services/exporter');
const ST = require('./services/statements');
const D = require('./lib/dates');
const L = require('./lib/loans');
const { parseReceipt } = require('./lib/ocrparse');
const { formatCents } = require('./lib/money');
const NET = require('./lib/netallow');
const QRCode = require('qrcode');
const SYS = require('./services/system');
const { Documents, KINDS: DOC_KINDS } = require('./services/documents');
const { Bills } = require('./services/bills');
const BX = require('./services/billsexport');

const ROOT = path.join(__dirname, '..');
const COOKIE = 'monei_sid';

function createApp({ dataDir = path.join(ROOT, 'data'), port = 8810, allowedHosts, phoneAccessActive = false, applyNetwork } = {}) {
  const db = openDb(dataDir);
  const repo = new Repo(db);
  const ledger = new Ledger(db);
  const finance = new Finance(repo, ledger);
  const auth = new Auth(db, ledger);
  let documents = null; let bills = null;
  const chat = new Chat({ ledger, finance, repo, get documents() { return documents; }, get bills() { return bills; } });
  const ocr = new OCR(dataDir);
  const uploads = new importer.UploadStore();
  documents = new Documents({ db, repo, ledger, finance, dataDir });
  bills = new Bills({ db, repo, ledger, finance, documents });
  const hosts = new Set(allowedHosts || []); // extra Host values (tests)
  // network.active: whether the server currently listens on all interfaces (phone access applied)
  const network = { port, active: !!phoneAccessActive };
  const hostOk = (h) => hosts.has(String(h || '').toLowerCase()) || NET.isAllowedHost(h, { port: network.port, phoneAccess: network.active });

  const app = express();
  app.disable('x-powered-by');
  app.set('etag', false);
  app.set('query parser', 'simple');

  // ---------- security ----------
  // only loopback, private LAN and Tailscale clients (403 otherwise); only our own Host names (DNS-rebinding guard)
  app.use(NET.networkGuard(hostOk));
  app.use((req, res, next) => {
    res.set({
      'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
      'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY',
      'Cross-Origin-Resource-Policy': 'same-origin',
      'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
    });
    // browsers only honour COOP on trustworthy origins (localhost / https); on plain-http LAN it just logs a warning
    if (NET.isLoopback(req.socket.remoteAddress) || req.secure) res.set('Cross-Origin-Opener-Policy', 'same-origin');
    next();
  });

  app.use('/api', (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      // custom header forces a CORS preflight, so other sites cannot forge these requests
      if (req.get('X-Requested-With') !== 'monei') return next(new HttpError(403, 'Missing request header'));
      const origin = req.get('Origin');
      const oHost = origin ? origin.replace(/^https?:\/\//, '').toLowerCase() : null;
      if (origin && (!hostOk(oHost) || oHost !== String(req.headers.host || '').toLowerCase())) return next(new HttpError(403, 'Bad origin'));
    }
    next();
  });
  app.use('/api', express.json({ limit: '2mb' }));

  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 25 * 1024 * 1024, files: 1 } });
  const bigUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 300 * 1024 * 1024, files: 1 } });

  function cookieToken(req) {
    const m = /(?:^|;\s*)monei_sid=([^;]+)/.exec(req.headers.cookie || '');
    return m ? decodeURIComponent(m[1]) : null;
  }
  function setCookie(res, token) {
    res.set('Set-Cookie', `${COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Strict`);
  }
  function clearCookie(res) { res.set('Set-Cookie', `${COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0`); }

  const clientInfo = (req) => ({ ip: NET.normalizeIp(NET.normalizeIp(req.socket.remoteAddress)), userAgent: String(req.get('User-Agent') || '').slice(0, 300) });
  const wrap = fn => (req, res, next) => { try { const r = fn(req, res, next); if (r && r.catch) r.catch(next); } catch (e) { next(e); } };
  const actx = req => ({ username: req.session.username });

  // ---------- auth routes (public) ----------
  app.get('/api/auth/status', (req, res) => {
    const s = auth.session(cookieToken(req), { touch: false });
    res.json({ hasUser: auth.hasUser(), loggedIn: !!s, username: s ? s.username : null, csrf: s ? s.csrf : null, idleMinutes: ledger.settings().idle_minutes });
  });
  app.post('/api/auth/signup', wrap(async (req, res) => {
    const { username, password } = req.body || {};
    const r = await auth.signup(username, password);
    const s = auth.createSession(r.userId, clientInfo(req));
    setCookie(res, s.token);
    res.json({ ok: true, recoveryCode: r.recoveryCode, csrf: s.csrf, username: String(username).trim() });
  }));
  app.post('/api/auth/login', wrap(async (req, res) => {
    const { username, password } = req.body || {};
    const id = await auth.login(username, password, NET.normalizeIp(req.socket.remoteAddress));
    const s = auth.createSession(id, clientInfo(req));
    setCookie(res, s.token);
    res.json({ ok: true, csrf: s.csrf, username: auth.user().username });
  }));
  app.post('/api/auth/reset', wrap(async (req, res) => {
    const { username, recoveryCode, newPassword } = req.body || {};
    const r = await auth.resetPassword(username, recoveryCode, newPassword, NET.normalizeIp(req.socket.remoteAddress));
    const s = auth.createSession(r.userId, clientInfo(req));
    setCookie(res, s.token);
    res.json({ ok: true, recoveryCode: r.recoveryCode, csrf: s.csrf, username: auth.user().username });
  }));
  app.post('/api/auth/logout', (req, res) => { auth.destroySession(cookieToken(req)); clearCookie(res); res.json({ ok: true }); });

  // ---------- session gate ----------
  app.use('/api', (req, res, next) => {
    const s = auth.session(cookieToken(req));
    if (!s) return next(new HttpError(401, 'Please sign in'));
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      const t = req.get('X-CSRF-Token') || '';
      const a = Buffer.from(t), b = Buffer.from(s.csrf);
      if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return next(new HttpError(403, 'Security token mismatch. Reload the page.'));
    }
    req.session = s;
    next();
  });

  app.post('/api/auth/password', wrap(async (req, res) => { await auth.changePassword(req.session.userId, req.body.current, req.body.next); res.json({ ok: true }); }));
  app.post('/api/auth/recovery', wrap(async (req, res) => { res.json({ recoveryCode: await auth.newRecoveryCode(req.session.userId, req.body.password) }); }));
  app.post('/api/auth/ping', (req, res) => res.json({ ok: true }));

  // ---------- devices / sessions ----------
  app.get('/api/sessions', (req, res) => res.json(auth.listSessions(req.session.tokenHash)));
  app.post('/api/sessions/revoke-others', (req, res) => { const n = auth.revokeOthers(req.session.tokenHash); repo.audit({ ...actx(req), batch: null }, 'sessions', null, 'revoke', null, { count: n }, 'Signed out other devices'); res.json({ revoked: n }); });
  app.delete('/api/sessions/:id', wrap((req, res) => res.json({ revoked: auth.revokeSession(req.params.id, req.session.tokenHash) })));

  // ---------- phone access ----------
  const fromThisPc = (req) => NET.isLoopback(req.socket.remoteAddress);
  const onlyThisPc = (req) => { if (!fromThisPc(req)) throw new HttpError(403, 'This can only be changed on the computer running Monei Finance'); };
  app.get('/api/phone-access', wrap(async (req, res) => {
    const enabled = ledger.settings().phone_access === '1';
    const addrs = NET.localAddresses();
    const addresses = await Promise.all(addrs.map(async a => {
      const url = `http://${a.address}:${network.port}`;
      const svg = await QRCode.toString(url, { type: 'svg', margin: 1, errorCorrectionLevel: 'M', color: { dark: '#111111', light: '#ffffff' } });
      return { ...a, url, qr: 'data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64') };
    }));
    res.json({ enabled, active: network.active, canApply: !!applyNetwork, port: network.port, addresses, fromThisPc: fromThisPc(req),
      firewall: await SYS.firewallRuleStatus(), firewallRule: SYS.RULE_NAME, startup: SYS.startupInstalled(), platform: process.platform });
  }));
  app.put('/api/phone-access', wrap(async (req, res) => {
    onlyThisPc(req);
    const enabled = req.body && req.body.enabled === true;
    db.prepare("INSERT INTO settings(key, value) VALUES ('phone_access', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(enabled ? '1' : '0');
    repo.audit({ ...actx(req), batch: null }, 'settings', null, 'update', null, { phone_access: enabled }, enabled ? 'Turned phone access on' : 'Turned phone access off');
    const willApply = !!applyNetwork && enabled !== network.active;
    res.json({ enabled, applying: willApply, restartRequired: !applyNetwork && enabled !== network.active });
    if (willApply) res.on('finish', () => setTimeout(() => applyNetwork(enabled).catch(e => console.error('Could not change listening mode:', e.message)), 150));
  }));
  app.post('/api/phone-access/firewall', wrap((req, res) => {
    onlyThisPc(req);
    if (process.platform !== 'win32') throw bad('The firewall helper is for Windows');
    SYS.runFirewallScript(req.body.action === 'remove' ? 'remove' : 'add', network.port);
    res.json({ ok: true, message: 'Windows will ask for permission on the desktop. Approve it, then refresh this page.' });
  }));
  app.post('/api/startup', wrap(async (req, res) => {
    onlyThisPc(req);
    if (process.platform !== 'win32') throw bad('Start with Windows is for Windows');
    const installed = await SYS.runStartupScript(req.body.action === 'remove' ? 'remove' : 'install');
    repo.audit({ ...actx(req), batch: null }, 'settings', null, 'update', null, { start_with_windows: installed }, installed ? 'Start with Windows turned on' : 'Start with Windows turned off');
    res.json({ installed });
  }));

  // ---------- bootstrap & settings ----------
  app.get('/api/bootstrap', wrap((req, res) => {
    finance.processDue(D.todayISO(), actx(req));
    res.json({
      username: req.session.username, settings: ledger.settings(), accounts: ledger.accounts(), categories: ledger.categories(),
      sources: ledger.incomeSources(), loans: ledger.loans().map(l => ({ id: l.id, name: l.name, counterparty: l.counterparty, direction: l.direction })),
      tags: ledger.tags(), today: D.todayISO(), templates: repo.list('templates').map(t => ({ ...t, config: JSON.parse(t.config) })),
    });
  }));
  const SETTING_KEYS = { currency_code: /^[A-Z]{3}$/, currency_symbol: /^.{1,4}$/u, locale: /^[a-zA-Z]{2,3}(-[a-zA-Z]{2,4})?$/, date_order: /^(MDY|DMY)$/, idle_minutes: /^([5-9]|[1-9]\d|1[0-9]\d|2[0-3]\d|240)$/, default_account_id: /^\d*$/, display_name: /^.{0,60}$/u };
  app.get('/api/settings', (req, res) => res.json(ledger.settings()));
  app.put('/api/settings', wrap((req, res) => {
    const set = db.prepare('INSERT INTO settings(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
    for (const [k, v] of Object.entries(req.body || {})) {
      if (!SETTING_KEYS[k]) throw bad(`Unknown setting ${k}`);
      const sv = String(v ?? '').trim();
      if (!SETTING_KEYS[k].test(sv)) throw bad(`Invalid value for ${k.replace(/_/g, ' ')}`);
      set.run(k, sv);
    }
    repo.audit({ ...actx(req), batch: null }, 'settings', null, 'update', null, req.body, 'Changed settings');
    res.json(ledger.settings());
  }));

  // ---------- generic simple CRUD ----------
  function crud(base, entity, { create, update, remove } = {}) {
    app.get(`/api/${base}`, (req, res) => res.json(repo.list(entity)));
    app.post(`/api/${base}`, wrap((req, res) => res.json(create ? create(req.body, actx(req)) : { row: repo.create(entity, req.body, actx(req)) })));
    app.put(`/api/${base}/:id`, wrap((req, res) => res.json(update ? update(+req.params.id, req.body, actx(req)) : { row: repo.update(entity, +req.params.id, req.body, actx(req)) })));
    app.delete(`/api/${base}/:id`, wrap((req, res) => {
      if (remove) return res.json(remove(+req.params.id, actx(req)));
      const ctx = finance.ctx(actx(req)); repo.remove(entity, +req.params.id, ctx); res.json({ ok: true, batch: ctx.batch });
    }));
  }
  const withBatch = (fn) => (data, ctx) => { const c = finance.ctx(ctx); const row = fn(data, c); return { row, batch: c.batch }; };

  // accounts
  app.get('/api/accounts', (req, res) => res.json(ledger.accounts()));
  app.post('/api/accounts', wrap((req, res) => {
    const c = finance.ctx(actx(req));
    const row = repo.create('accounts', req.body, { ...c, summary: `Added account ${req.body.name || ''}` });
    res.json({ row, batch: c.batch });
  }));
  app.put('/api/accounts/:id', wrap((req, res) => { const c = finance.ctx(actx(req)); res.json({ row: repo.update('accounts', +req.params.id, req.body, { ...c, summary: 'Edited account' }), batch: c.batch }); }));
  app.delete('/api/accounts/:id', wrap((req, res) => res.json(finance.deleteAccount(+req.params.id, actx(req)))));

  // categories & rules
  app.get('/api/categories', (req, res) => res.json(ledger.categories()));
  crud('categories', 'categories', { create: withBatch((d, c) => repo.create('categories', d, c)), update: (id, d, c0) => { const c = finance.ctx(c0); return { row: repo.update('categories', id, d, c), batch: c.batch }; }, remove: (id, c) => finance.deleteCategory(id, c) });
  app.get('/api/rules', (req, res) => res.json(db.prepare(`SELECT r.*, c.name AS category_name FROM rules r JOIN categories c ON c.id = r.category_id WHERE r.deleted_at IS NULL ORDER BY r.source = 'default', LOWER(r.pattern)`).all()));
  crud('rules', 'rules', { create: withBatch((d, c) => repo.create('rules', { ...d, source: d.source === 'learned' ? 'learned' : 'user' }, c)) });
  app.post('/api/categorize', (req, res) => res.json({ category_id: finance.suggestCategory(String(req.body.text || ''), req.body.kind === 'income' ? 'income' : 'expense') }));

  // transactions
  app.get('/api/transactions', wrap((req, res) => {
    const q = { ...req.query };
    for (const k of ['min', 'max']) if (q[k] !== undefined && q[k] !== '') { const c = require('./lib/money').parseMoney(q[k]); q[k] = c == null ? undefined : c; }
    res.json(ledger.transactions(q));
  }));
  app.get('/api/transactions/:id', wrap((req, res) => {
    const r = ledger.transactions({ ids: [+req.params.id], limit: 1 }).rows[0] || ledger.transactions({ ids: [+req.params.id], limit: 1, deleted: true }).rows[0];
    if (!r) throw new HttpError(404, 'Transaction not found');
    res.json(r);
  }));
  app.post('/api/transactions', wrap((req, res) => res.json(finance.createTransaction(req.body, actx(req)))));
  app.put('/api/transactions/:id', wrap((req, res) => res.json(finance.updateTransaction(+req.params.id, req.body, actx(req)))));
  app.delete('/api/transactions/:id', wrap((req, res) => res.json(finance.deleteTransaction(+req.params.id, actx(req)))));
  app.post('/api/transactions/bulk', wrap((req, res) => res.json(finance.bulk(req.body.ids, req.body.action, req.body.patch || {}, actx(req)))));
  app.post('/api/transactions/check-duplicate', wrap((req, res) => {
    const c = require('./lib/money').parseMoney(req.body.amount);
    res.json({ duplicates: c ? finance.findDuplicates({ date: req.body.date, amount: c, type: req.body.type, merchant: req.body.merchant }, req.body.id) : [] });
  }));

  // attachments + OCR
  const MAGIC = [['image/png', b => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), 'png'],
    ['image/jpeg', b => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff, 'jpg'], ['image/gif', b => b.subarray(0, 4).toString() === 'GIF8', 'gif'],
    ['image/webp', b => b.subarray(0, 4).toString() === 'RIFF' && b.subarray(8, 12).toString() === 'WEBP', 'webp'], ['image/bmp', b => b.subarray(0, 2).toString() === 'BM', 'bmp'],
    ['application/pdf', b => b.subarray(0, 5).toString() === '%PDF-', 'pdf']];
  function saveAttachment(file) {
    if (!file) throw bad('No file uploaded');
    const kind = MAGIC.find(([, test]) => test(file.buffer));
    if (!kind) throw bad('Only PNG, JPEG, GIF, WEBP, BMP images or PDF files can be attached');
    const stored = crypto.randomBytes(16).toString('hex') + '.' + kind[2];
    fs.writeFileSync(path.join(dataDir, 'uploads', stored), file.buffer, { flag: 'wx' });
    const info = db.prepare('INSERT INTO attachments(stored_name, original_name, mime, size) VALUES (?, ?, ?, ?)').run(stored, String(file.originalname || '').slice(0, 200), kind[0], file.size);
    return { id: Number(info.lastInsertRowid), stored, mime: kind[0] };
  }
  app.post('/api/attachments', upload.single('file'), wrap((req, res) => { const a = saveAttachment(req.file); res.json({ id: a.id, mime: a.mime }); }));
  app.get('/api/attachments/:id', wrap((req, res) => {
    const a = db.prepare('SELECT * FROM attachments WHERE id = ?').get(+req.params.id);
    if (!a) throw new HttpError(404, 'Attachment not found');
    const p = path.join(dataDir, 'uploads', path.basename(a.stored_name));
    if (!fs.existsSync(p)) throw new HttpError(404, 'File is missing');
    res.set({ 'Content-Type': a.mime, 'Content-Disposition': `inline; filename="attachment-${a.id}.${a.stored_name.split('.').pop()}"`, 'Cache-Control': 'private, max-age=3600' });
    res.sendFile(p);
  }));
  app.post('/api/ocr', upload.single('file'), wrap(async (req, res) => {
    const a = saveAttachment(req.file);
    if (!a.mime.startsWith('image/')) throw bad('OCR needs an image (screenshot or photo). For PDF statements use Import.');
    const r = await ocr.recognize(path.join(dataDir, 'uploads', a.stored));
    db.prepare('UPDATE attachments SET ocr_text = ? WHERE id = ?').run(r.text, a.id);
    const s = ledger.settings();
    const parsed = parseReceipt(r.text, { today: D.todayISO(), order: s.date_order });
    const kind = parsed.type;
    const category_id = finance.suggestCategory([parsed.merchant, r.text.split('\n').slice(0, 6).join(' ')].join(' '), kind) || finance.fallbackCategory(kind);
    // which account? look for e-wallet / bank names in the text
    const accs = ledger.accounts().filter(x => !x.archived);
    const lower = r.text.toLowerCase();
    const acc = accs.find(x => x.name.length >= 3 && lower.includes(x.name.toLowerCase())) || accs.find(x => x.id === finance.defaultAccountId());
    res.json({ attachment_id: a.id, text: r.text, confidence: r.confidence, suggestion: { ...parsed, category_id, account_id: acc ? acc.id : null, date: parsed.date || D.todayISO() } });
  }));

  // dashboard & reports
  app.get('/api/dashboard', wrap((req, res) => {
    const today = D.todayISO();
    finance.processDue(today, actx(req));
    const from = D.isISODate(req.query.from) ? req.query.from : D.monthStart(today);
    const to = D.isISODate(req.query.to) ? req.query.to : D.monthEnd(today);
    const endKey = to.slice(0, 7);
    const startKey = D.monthKey(D.addMonths(endKey + '-01', -11));
    const prevLen = D.diffDays(from, to) + 1;
    const prev = ledger.summary({ from: D.addDays(from, -prevLen), to: D.addDays(from, -1) });
    const allowance = ledger.primaryAllowance();
    let allowanceInfo = null;
    if (allowance) {
      const st = ledger.incomeStatus({ from: D.monthStart(today), to: D.monthEnd(today), today }).find(s => s.id === allowance.id);
      allowanceInfo = st;
    }
    res.json({
      today, from, to, netWorth: ledger.netWorth(today), accounts: ledger.accounts(), summary: ledger.summary({ from, to }), previous: { income: prev.income, expense: prev.expense, net: prev.net },
      monthly: ledger.monthly({ fromKey: startKey, toKey: endKey }), netWorthSeries: ledger.netWorthSeries(startKey, endKey),
      budgets: ledger.budgets(to.slice(0, 7)), upcoming: ledger.upcoming(today, 30), recent: ledger.transactions({ limit: 8, sort: 'date', dir: 'desc' }).rows,
      loans: ledger.loans({ today }).map(l => ({ id: l.id, name: l.name, counterparty: l.counterparty, direction: l.direction, principal: l.principal, balance: l.status.balance, nextDueDate: l.status.nextDueDate, nextDueAmount: l.status.nextDueAmount, overdueAmount: l.status.overdueAmount, totalPaid: l.status.totalPaid })),
      income: ledger.incomeStatus({ from, to, today }), allowance: allowanceInfo, goals: ledger.goals(),
      bills: (() => { const bp = bills.plan(today); if (!bp.months.length) return null; const items = bp.months.flatMap(m => m.weeks.flatMap(w => w.items)); return { summary: bp.summary, lenders: bp.lenders.filter(l => l.remaining).slice(0, 6), upcoming: items.filter(i => i.status !== 'paid' && i.due_date >= today).slice(0, 6) }; })(),
    });
  }));

  function reportData(q) {
    const today = D.todayISO();
    const period = q.period === 'year' ? 'year' : q.period === 'custom' ? 'custom' : 'month';
    let from, to;
    if (period === 'year') { const y = /^\d{4}$/.test(q.key) ? q.key : today.slice(0, 4); from = `${y}-01-01`; to = `${y}-12-31`; }
    else if (period === 'custom') { from = q.from; to = q.to; if (!D.isISODate(from) || !D.isISODate(to) || from > to) throw bad('Choose a valid date range'); }
    else { const k = /^\d{4}-\d{2}$/.test(q.key) ? q.key : today.slice(0, 7); ({ from, to } = D.monthRange(k)); }
    const s = ledger.summary({ from, to });
    const months = ledger.monthly({ fromKey: from.slice(0, 7), toKey: to.slice(0, 7) });
    const prevFrom = period === 'year' ? `${+from.slice(0, 4) - 1}-01-01` : D.monthRange(D.prevMonthKey(from.slice(0, 7))).from;
    const prevTo = period === 'year' ? `${+from.slice(0, 4) - 1}-12-31` : D.monthRange(D.prevMonthKey(from.slice(0, 7))).to;
    const prev = period === 'custom' ? null : ledger.summary({ from: prevFrom, to: prevTo });
    return { period, from, to, label: ST.periodLabel(from, to), summary: s, months, previous: prev && { income: prev.income, expense: prev.expense, net: prev.net, byCategory: prev.byCategory },
      opening: ledger.balanceAt(D.addDays(from, -1)), closing: ledger.balanceAt(to), budgets: period === 'month' ? ledger.budgets(from.slice(0, 7)) : null,
      topMerchants: db.prepare("SELECT merchant, COUNT(*) n, SUM(amount) total FROM transactions WHERE deleted_at IS NULL AND type = 'expense' AND date >= ? AND date <= ? AND merchant IS NOT NULL GROUP BY LOWER(merchant) ORDER BY total DESC LIMIT 8").all(from, to) };
  }
  app.get('/api/reports', wrap((req, res) => res.json(reportData(req.query))));
  app.get('/api/reports/pdf', wrap(async (req, res) => {
    const r = reportData(req.query);
    const sym0 = ledger.settings().currency_symbol || '₱';
    const buf = await X.pdfBuffer((doc, fonts) => {
      const sym = fonts.peso ? sym0 : (sym0 === '₱' ? 'PHP ' : sym0);
      const m = c => formatCents(c, { symbol: sym });
      doc.font(fonts.bold).fontSize(20).fillColor('#18181b').text(`${r.period === 'year' ? 'Yearly' : r.period === 'month' ? 'Monthly' : ''} report`.trim());
      doc.font(fonts.body).fontSize(11).fillColor('#3f3f46').text(r.label).moveDown(0.8);
      X.pdfTable(doc, fonts, [{ label: 'Summary', width: 3 }, { label: 'Amount', width: 1.4, align: 'right' }], [
        ['Income', m(r.summary.income)], ['Expenses', m(r.summary.expense)], ['Net', m(r.summary.net)], ['Balance at start', m(r.opening)], ['Balance at end', m(r.closing)]], { fontSize: 10 });
      doc.moveDown(0.8);
      if (r.months.length > 1) {
        X.pdfTable(doc, fonts, [{ label: 'Month', width: 2 }, { label: 'Income', width: 1.3, align: 'right' }, { label: 'Expenses', width: 1.3, align: 'right' }, { label: 'Net', width: 1.3, align: 'right' }],
          [...r.months.map(x => [D.monthLabel(x.month), m(x.income), m(x.expense), m(x.net)]), ['Total', m(r.summary.income), m(r.summary.expense), m(r.summary.net)]], { bold: new Set([r.months.length]), fontSize: 9 });
        doc.moveDown(0.8);
      }
      X.pdfTable(doc, fonts, [{ label: 'Spending by category', width: 3 }, { label: 'Amount', width: 1.3, align: 'right' }, { label: 'Share', width: 0.8, align: 'right' }],
        r.summary.byCategory.map(c => [c.name, m(c.amount), (c.share * 100).toFixed(1) + '%']), { fontSize: 9 });
      if (r.budgets && r.budgets.rows.length) {
        doc.moveDown(0.8);
        X.pdfTable(doc, fonts, [{ label: 'Budget', width: 2.5 }, { label: 'Budgeted', width: 1.2, align: 'right' }, { label: 'Spent', width: 1.2, align: 'right' }, { label: 'Left', width: 1.2, align: 'right' }],
          r.budgets.rows.map(b => [b.category_name, m(b.amount), m(b.spent), m(b.remaining)]), { fontSize: 9 });
      }
    }, { title: `Report ${r.label}` });
    sendFile(res, buf, 'application/pdf', `report-${r.from}-to-${r.to}.pdf`);
  }));

  // budgets
  app.get('/api/budgets', wrap((req, res) => res.json(ledger.budgets(/^\d{4}-\d{2}$/.test(req.query.month) ? req.query.month : D.todayISO().slice(0, 7)))));
  app.put('/api/budgets', wrap((req, res) => res.json(finance.setBudget(req.body, actx(req)))));
  app.delete('/api/budgets/:id', wrap((req, res) => { const c = finance.ctx(actx(req)); repo.remove('budgets', +req.params.id, c); res.json({ ok: true, batch: c.batch }); }));

  // loans
  app.get('/api/loans', wrap((req, res) => res.json(ledger.loans())));
  app.get('/api/loans/:id', wrap((req, res) => { const l = ledger.loan(+req.params.id); if (!l || l.deleted_at) throw new HttpError(404, 'Loan not found'); res.json(l); }));
  app.post('/api/loans/preview', wrap((req, res) => {
    const l = validate('loans', { name: 'preview', counterparty: 'x', direction: 'owe', ...req.body }, db);
    if (l.interest_type === 'amortized' && !l.term_months) throw bad('An amortized loan needs a term in months');
    const sched = L.schedule(l);
    res.json({ schedule: sched, payment: sched[0]?.payment ?? null, totalInterest: sched.reduce((s, r) => s + r.interest, 0), totalPaid: sched.reduce((s, r) => s + r.payment, 0) });
  }));
  app.post('/api/loans', wrap((req, res) => res.json(finance.createLoan(req.body, actx(req)))));
  app.put('/api/loans/:id', wrap((req, res) => res.json(finance.updateLoan(+req.params.id, req.body, actx(req)))));
  app.delete('/api/loans/:id', wrap((req, res) => res.json(finance.deleteLoan(+req.params.id, actx(req)))));
  app.post('/api/loans/:id/payments', wrap((req, res) => res.json(finance.recordLoanPayment(+req.params.id, req.body, actx(req)))));
  app.put('/api/loan-payments/:id', wrap((req, res) => res.json(finance.updateLoanPayment(+req.params.id, req.body, actx(req)))));
  app.delete('/api/loan-payments/:id', wrap((req, res) => res.json(finance.deleteLoanPayment(+req.params.id, actx(req)))));

  // recurring
  app.get('/api/recurring', (req, res) => res.json(ledger.recurring()));
  app.post('/api/recurring', wrap((req, res) => res.json(finance.createRecurring(req.body, actx(req)))));
  app.put('/api/recurring/:id', wrap((req, res) => res.json(finance.updateRecurring(+req.params.id, req.body, actx(req)))));
  app.delete('/api/recurring/:id', wrap((req, res) => { const c = finance.ctx(actx(req)); repo.remove('recurring', +req.params.id, c); res.json({ ok: true, batch: c.batch }); }));
  app.post('/api/recurring/:id/record', wrap((req, res) => res.json(finance.recordRecurring(+req.params.id, req.body || {}, actx(req)))));
  app.post('/api/recurring/:id/skip', wrap((req, res) => res.json(finance.skipRecurring(+req.params.id, actx(req)))));

  // income sources
  app.get('/api/income', wrap((req, res) => {
    const today = D.todayISO();
    const from = D.isISODate(req.query.from) ? req.query.from : D.monthStart(today);
    const to = D.isISODate(req.query.to) ? req.query.to : D.monthEnd(today);
    res.json({ from, to, sources: ledger.incomeStatus({ from, to, today }) });
  }));
  app.post('/api/income', wrap((req, res) => res.json(finance.saveIncomeSource(null, req.body, actx(req)))));
  app.put('/api/income/:id', wrap((req, res) => res.json(finance.saveIncomeSource(+req.params.id, req.body, actx(req)))));
  app.delete('/api/income/:id', wrap((req, res) => { const c = finance.ctx(actx(req)); repo.remove('income_sources', +req.params.id, c); res.json({ ok: true, batch: c.batch }); }));
  app.post('/api/income/:id/receive', wrap((req, res) => res.json(finance.receiveIncome(+req.params.id, req.body || {}, actx(req)))));

  // goals
  app.get('/api/goals', (req, res) => res.json(ledger.goals()));
  crud('goals', 'goals', { create: withBatch((d, c) => repo.create('goals', d, c)) });
  app.get('/api/goals/:id/contributions', (req, res) => res.json(ledger.goalContributions(+req.params.id)));
  app.post('/api/goals/:id/contributions', wrap((req, res) => { const c = finance.ctx(actx(req)); res.json({ row: repo.create('goal_contributions', { ...req.body, goal_id: +req.params.id }, c), batch: c.batch }); }));
  app.delete('/api/goal-contributions/:id', wrap((req, res) => { const c = finance.ctx(actx(req)); repo.remove('goal_contributions', +req.params.id, c); res.json({ ok: true, batch: c.batch }); }));

  // templates
  app.get('/api/templates', (req, res) => res.json(repo.list('templates').map(t => ({ ...t, config: JSON.parse(t.config) }))));
  app.post('/api/templates', wrap((req, res) => { const c = finance.ctx(actx(req)); const cfg = X.normalizeTemplate(req.body.config); res.json({ row: repo.create('templates', { name: req.body.name, config: cfg }, c), batch: c.batch }); }));
  app.put('/api/templates/:id', wrap((req, res) => { const c = finance.ctx(actx(req)); const patch = { ...req.body }; if (patch.config) patch.config = X.normalizeTemplate(patch.config); res.json({ row: repo.update('templates', +req.params.id, patch, c), batch: c.batch }); }));
  app.delete('/api/templates/:id', wrap((req, res) => { const c = finance.ctx(actx(req)); repo.remove('templates', +req.params.id, c); res.json({ ok: true, batch: c.batch }); }));
  app.get('/api/template-fields', (req, res) => res.json({ fields: Object.entries(X.FIELDS).map(([k, f]) => ({ field: k, label: f.label, kind: f.kind })), default: X.DEFAULT_TEMPLATE }));

  // exports
  function sendFile(res, buf, type, name) {
    res.set({ 'Content-Type': type, 'Content-Disposition': `attachment; filename="${name.replace(/[^\w.-]+/g, '_')}"` });
    res.send(Buffer.isBuffer(buf) ? buf : Buffer.from(buf));
  }
  function templateConfig(q) {
    if (q.template_id) { const t = repo.get('templates', +q.template_id); if (!t) throw new HttpError(404, 'Template not found'); return { cfg: JSON.parse(t.config), name: t.name }; }
    if (q.config) return { cfg: JSON.parse(q.config), name: 'export' };
    return { cfg: X.DEFAULT_TEMPLATE, name: 'transactions' };
  }
  app.get('/api/export/transactions', wrap(async (req, res) => {
    const q = { ...req.query, limit: 10000 };
    for (const k of ['min', 'max']) if (q[k] !== undefined && q[k] !== '') q[k] = require('./lib/money').parseMoney(q[k]);
    const rows = ledger.transactions(q).rows;
    const { cfg, name } = templateConfig(req.query);
    const sym = ledger.settings().currency_symbol || '₱';
    const stamp = D.todayISO();
    const fmt = req.query.format || 'csv';
    if (fmt === 'csv') return sendFile(res, X.templateCSV(rows, cfg, sym), 'text/csv; charset=utf-8', `${name}-${stamp}.csv`);
    if (fmt === 'xlsx') return sendFile(res, await X.templateXLSX(rows, cfg, sym), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', `${name}-${stamp}.xlsx`);
    if (fmt === 'pdf') return sendFile(res, await X.templatePDF(rows, cfg, sym, 'Transactions'), 'application/pdf', `${name}-${stamp}.pdf`);
    if (fmt === 'json') return sendFile(res, JSON.stringify(rows, null, 2), 'application/json', `transactions-${stamp}.json`);
    throw bad('Unknown format');
  }));
  app.get('/api/export/everything.xlsx', wrap(async (req, res) => sendFile(res, await X.everythingXLSX(db), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', `monei-everything-${D.todayISO()}.xlsx`)));
  app.get('/api/backup', wrap((req, res) => {
    repo.audit({ ...actx(req), batch: null }, 'backup', null, 'export', null, null, 'Downloaded backup');
    sendFile(res, JSON.stringify(X.exportAll(db, dataDir)), 'application/json', `monei-backup-${D.todayISO()}.json`);
  }));
  app.post('/api/backup/encrypted', wrap((req, res) => {
    repo.audit({ ...actx(req), batch: null }, 'backup', null, 'export', null, null, 'Downloaded encrypted backup');
    sendFile(res, X.encryptBackup(X.exportAll(db, dataDir), String(req.body.password || '')), 'application/octet-stream', `monei-backup-${D.todayISO()}.moneibak`);
  }));
  app.post('/api/backup/restore', bigUpload.single('file'), wrap(async (req, res) => {
    if (!req.file) throw bad('Choose a backup file');
    if (req.body.confirm !== 'REPLACE') throw bad('Type REPLACE to confirm restoring (it replaces all current data)');
    const data = X.decryptBackup(req.file.buffer, req.body.password);
    // keep a safety copy of the current data before replacing it
    const safety = path.join(dataDir, 'backups'); fs.mkdirSync(safety, { recursive: true });
    fs.writeFileSync(path.join(safety, `before-restore-${Date.now()}.json`), JSON.stringify(X.exportAll(db, dataDir)));
    const counts = X.importAll(db, dataDir, data);
    repo.audit({ ...actx(req), batch: null }, 'backup', null, 'restore', null, counts, 'Restored a backup');
    res.json({ ok: true, counts });
  }));

  // statements
  app.get('/api/statements/generate', wrap(async (req, res) => {
    const q = req.query;
    let from = q.from, to = q.to;
    if (q.period === 'month' && /^\d{4}-\d{2}$/.test(q.key)) ({ from, to } = D.monthRange(q.key));
    if (q.period === 'year' && /^\d{4}$/.test(q.key)) { from = q.key + '-01-01'; to = q.key + '-12-31'; }
    const accountIds = q.accounts ? String(q.accounts).split(',').map(Number).filter(Number.isInteger) : null;
    const s = ledger.settings();
    const data = ST.statementData(ledger, { from, to, accountIds: accountIds && accountIds.length ? accountIds : null, owner: s.display_name || req.session.username });
    const cfg = q.template_id ? JSON.parse(repo.mustGet('templates', +q.template_id).config) : null;
    const base = `statement-${from}-to-${to}`;
    if (q.format === 'docx') return sendFile(res, await ST.statementDOCX(data, cfg), 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', base + '.docx');
    if (q.format === 'pdf') return sendFile(res, await ST.statementPDF(data, cfg), 'application/pdf', base + '.pdf');
    return sendFile(res, await ST.statementXLSX(data, cfg), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', base + '.xlsx');
  }));

  // import
  function importEnv() {
    const s = ledger.settings();
    return {
      categories: ledger.categories(), accounts: ledger.accounts(), rules: ledger.rules(), dateOrder: s.date_order,
      categorize: (text, kind) => finance.suggestCategory(text, kind) || finance.fallbackCategory(kind),
      existing: db.prepare('SELECT id, date, amount, type, merchant FROM transactions WHERE deleted_at IS NULL').all(),
    };
  }
  app.post('/api/import/upload', upload.single('file'), wrap(async (req, res) => {
    if (!req.file) throw bad('Choose a file');
    const table = await importer.parseFile(req.file.buffer, req.file.originalname, { sheet: +req.body.sheet || 0 });
    if (!table.rows.length) throw bad('The file has no rows');
    const id = uploads.put({ table, filename: req.file.originalname });
    const headers = importer.headersOf(table, table.headerRow);
    const sig = importer.signature(headers);
    const mappings = repo.list('import_mappings').map(m => ({ ...m, config: JSON.parse(m.config) }));
    const saved = mappings.find(m => m.signature === sig);
    const config = saved ? { ...saved.config, header_row: table.headerRow } : { ...importer.guessMapping(headers), header_row: table.headerRow };
    if (!config.default_account_id) config.default_account_id = finance.defaultAccountId();
    res.json({ upload_id: id, kind: table.kind, sheets: table.sheets, filename: req.file.originalname, headers, rows: table.rows.slice(0, 200), total_rows: table.rows.length, config, matched_mapping: saved ? { id: saved.id, name: saved.name } : null, mappings: mappings.map(m => ({ id: m.id, name: m.name, config: m.config })) });
  }));
  app.post('/api/import/preview', wrap((req, res) => {
    const { table } = uploads.get(req.body.upload_id);
    const rows = importer.applyMapping(table, req.body.config || {}, importEnv());
    res.json({ headers: importer.headersOf(table, req.body.config?.header_row ?? -1), rows, counts: { total: rows.length, errors: rows.filter(r => r.errors.length).length, duplicates: rows.filter(r => r.duplicate).length } });
  }));
  app.post('/api/import/commit', wrap((req, res) => {
    const { table, filename, doc } = uploads.get(req.body.upload_id);
    const config = req.body.config || {};
    const rows = importer.applyMapping(table, config, importEnv());
    const allowanceSrc = ledger.primaryAllowance();
    const include = new Set((req.body.include || []).map(Number));
    const overrides = req.body.overrides || {};
    const ctx = finance.ctx({ ...actx(req), summary: `Imported ${filename}` });
    const batchTag = 'imp-' + ctx.batch;
    let created = 0;
    repo.tx(() => {
      for (const r of rows) {
        if (!include.has(r.index)) continue;
        // edits made in the review screen (date, description, amount, type, category, account)
        const o = overrides[r.index] || {};
        const t = { date: o.date ?? r.date, type: o.type ?? r.type, amount: o.amount ?? r.amount, account_id: o.account_id ?? r.account_id, category_id: o.category_id ?? r.category_id, merchant: o.merchant ?? r.merchant };
        if (!t.date || t.amount == null) throw bad(`Row ${r.index + 1}: ${r.errors.join('; ') || 'missing date or amount'}`);
        if (o.type && o.type !== r.type && o.category_id == null) t.category_id = null; // pick a category of the new kind
        const text = [t.merchant, r.notes, (table.rows[r.index] || []).join(' ')].join(' ');
        const income_source_id = t.type === 'income' && allowanceSrc && /\b(allowance|baon)\b/i.test(text) ? allowanceSrc.id : null;
        finance.createTransaction({ ...t, notes: r.notes, tags: r.tags, income_source_id, source: doc ? 'document' : 'import', import_batch: batchTag,
          document_id: doc ? doc.id : null, document_ref: doc && doc.refs ? doc.refs[r.index] || null : null }, ctx);
        created++;
      }
      if (req.body.save_mapping && req.body.save_mapping.name) {
        const headers = importer.headersOf(table, config.header_row ?? -1);
        const sig = importer.signature(headers);
        const existing = db.prepare('SELECT id FROM import_mappings WHERE deleted_at IS NULL AND (signature = ? OR LOWER(name) = LOWER(?))').get(sig, req.body.save_mapping.name);
        if (existing) repo.update('import_mappings', existing.id, { name: req.body.save_mapping.name, config, signature: sig }, ctx);
        else repo.create('import_mappings', { name: req.body.save_mapping.name, config, signature: sig }, ctx);
      }
    });
    uploads.drop(req.body.upload_id);
    res.json({ created, batch: ctx.batch });
  }));
  // documents
  app.get('/api/documents', wrap((req, res) => res.json(documents.list(req.query))));
  app.get('/api/documents/meta', wrap((req, res) => res.json(documents.folders())));
  app.post('/api/documents', upload.single('file'), wrap(async (req, res) => {
    if (!req.file) throw bad('Choose a file');
    const name = Buffer.from(req.file.originalname || 'document', 'latin1').toString('utf8');
    res.json(await documents.upload(req.file.buffer, /[\uFFFD]/.test(name) ? req.file.originalname : name, actx(req)));
  }));
  app.post('/api/documents/file', wrap(async (req, res) => res.json(await documents.fileAll(Array.isArray(req.body.ids) ? req.body.ids.map(Number) : null, actx(req), { dryRun: !!req.body.dryRun }))));
  app.get('/api/documents/:id', wrap(async (req, res) => res.json(await documents.detail(+req.params.id))));
  app.put('/api/documents/:id', wrap((req, res) => res.json(documents.override(+req.params.id, req.body || {}, actx(req)))));
  app.delete('/api/documents/:id', wrap((req, res) => { const c = finance.ctx(actx(req)); documents.get(+req.params.id); repo.remove('documents', +req.params.id, { ...c, summary: 'Deleted document' }); res.json({ ok: true, batch: c.batch }); }));
  function sendVersion(res, d, v) {
    const ext = d.kind; const base = d.original_name.replace(/\.[^.]+$/, '');
    const name = v.version_no === 1 ? d.original_name : `${base} (v${v.version_no}).${ext}`;
    res.set({ 'Content-Type': DOC_KINDS[d.kind], 'Content-Disposition': `attachment; filename="${name.replace(/[^\w .()-]+/g, '_')}"; filename*=UTF-8''${encodeURIComponent(name)}`, 'Cache-Control': 'no-store' });
    res.send(documents.fileOf(v));
  }
  app.get('/api/documents/:id/download', wrap((req, res) => { const d = documents.get(+req.params.id); sendVersion(res, d, documents.current(d)); }));
  app.get('/api/documents/:id/versions/:vid/download', wrap((req, res) => { const d = documents.get(+req.params.id); sendVersion(res, d, documents.version(d.id, +req.params.vid)); }));
  app.post('/api/documents/:id/versions/:vid/restore', wrap(async (req, res) => res.json(await documents.restore(+req.params.id, +req.params.vid, actx(req)))));
  app.put('/api/documents/:id/content', wrap(async (req, res) => res.json(await documents.saveEdits(+req.params.id, req.body || {}, actx(req)))));
  app.post('/api/documents/:id/actions/preview', wrap(async (req, res) => { const { action, ...opts } = req.body || {}; res.json(await documents.preview(+req.params.id, action, opts)); }));
  app.post('/api/documents/:id/actions/apply', wrap(async (req, res) => { const { action, base_version, ...opts } = req.body || {}; res.json(await documents.applyAction(+req.params.id, action, opts, base_version, actx(req))); }));
  app.post('/api/documents/:id/extract', wrap(async (req, res) => {
    const x = await documents.extract(+req.params.id, req.body.source, uploads);
    const headers = importer.headersOf(x.table, 0);
    const sig = importer.signature(headers);
    const mappings = repo.list('import_mappings').map(m => ({ ...m, config: JSON.parse(m.config) }));
    const saved = mappings.find(m => m.signature === sig);
    const config = saved ? { ...saved.config, header_row: 0 } : { ...x.defaultConfig };
    if (!config.default_account_id) config.default_account_id = finance.defaultAccountId();
    res.json({ upload_id: x.upload_id, kind: 'document', filename: documents.get(+req.params.id).original_name, headers, rows: x.table.rows.slice(0, 200), total_rows: x.table.rows.length, config,
      matched_mapping: saved ? { id: saved.id, name: saved.name } : null, mappings: mappings.map(m => ({ id: m.id, name: m.name, config: m.config })), source: x.source, sources: x.sources, document_id: +req.params.id });
  }));
  // bills & loans plan
  app.get('/api/bills', wrap((req, res) => res.json({ ...bills.plan(), debts: bills.debts() })));
  app.put('/api/bills/settings', wrap((req, res) => res.json(bills.setCarry(!!req.body.carry))));
  app.put('/api/bills/weeks', wrap((req, res) => res.json(bills.setBalance(req.body || {}, actx(req)))));
  app.post('/api/bills/items', wrap((req, res) => res.json(bills.addItem(req.body || {}, actx(req)))));
  app.put('/api/bills/items/:id', wrap((req, res) => res.json(bills.updateItem(+req.params.id, req.body || {}, actx(req)))));
  app.delete('/api/bills/items/:id', wrap((req, res) => res.json(bills.deleteItem(+req.params.id, actx(req)))));
  app.post('/api/bills/items/:id/pay', wrap((req, res) => res.json(bills.pay(+req.params.id, req.body || {}, actx(req)))));
  app.post('/api/bills/items/:id/unpay', wrap((req, res) => res.json(bills.unpay(+req.params.id, actx(req)))));
  app.post('/api/bills/flags/:id', wrap((req, res) => res.json(bills.resolveFlag(+req.params.id, req.body.resolved !== false, actx(req)))));
  app.put('/api/bills/debts', wrap((req, res) => res.json(bills.setDebtBalance(req.body.lender, req.body.balance, actx(req)))));
  app.post('/api/bills/split/preview', wrap((req, res) => res.json(bills.splitPreview(req.body || {}))));
  app.post('/api/bills/split', wrap((req, res) => res.json(bills.splitApply(req.body || {}, actx(req)))));
  app.post('/api/bills/import/preview', wrap(async (req, res) => res.json(await bills.importPreview(+req.body.document_id))));
  app.post('/api/bills/import', wrap(async (req, res) => res.json(await bills.importCommit(+req.body.document_id, actx(req)))));
  app.post('/api/bills/docx', wrap(async (req, res) => res.json(await bills.cleanDocx(+req.body.document_id, actx(req)))));
  app.get('/api/bills/export', wrap(async (req, res) => {
    const plan = bills.plan();
    const sym = ledger.settings().currency_symbol || '₱';
    const stamp = D.todayISO();
    if (req.query.format === 'pdf') return sendFile(res, await BX.billsPDF(plan, { symbol: sym }), 'application/pdf', `bills-plan-${stamp}.pdf`);
    return sendFile(res, await BX.billsXLSX(plan, { symbol: sym }), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', `bills-plan-${stamp}.xlsx`);
  }));
  app.get('/api/import-mappings', (req, res) => res.json(repo.list('import_mappings').map(m => ({ ...m, config: JSON.parse(m.config) }))));
  app.delete('/api/import-mappings/:id', wrap((req, res) => { const c = finance.ctx(actx(req)); repo.remove('import_mappings', +req.params.id, c); res.json({ ok: true, batch: c.batch }); }));

  // chat
  app.post('/api/chat', wrap(async (req, res) => res.json(await chat.plan(req.body.text))));
  app.post('/api/chat/execute', wrap(async (req, res) => res.json(await chat.execute(req.body.action, actx(req)))));

  // undo, history, trash
  app.post('/api/undo', wrap((req, res) => res.json(req.body.batch ? repo.undoBatch(String(req.body.batch), actx(req)) : repo.undoLast(actx(req)))));
  app.get('/api/history', (req, res) => res.json(ledger.history(req.query)));
  app.get('/api/trash', (req, res) => res.json(ledger.trash()));
  app.post('/api/trash/restore', wrap((req, res) => {
    const c = finance.ctx(actx(req));
    const row = repo.restore(String(req.body.entity), +req.body.id, { ...c, summary: 'Restored from trash' });
    res.json({ row, batch: c.batch });
  }));
  app.post('/api/trash/purge', wrap((req, res) => { repo.purge(String(req.body.entity), +req.body.id, actx(req)); res.json({ ok: true }); }));

  app.use('/api', (req, res, next) => next(new HttpError(404, 'Not found')));

  // ---------- static ----------
  const nm = p => path.join(ROOT, 'node_modules', p);
  app.get('/vendor/chart.umd.min.js', (req, res) => res.sendFile(nm('chart.js/dist/chart.umd.min.js')));
  app.get('/fonts/:file', (req, res, next) => {
    const f = path.basename(req.params.file);
    const m = /^ibm-plex-(sans|mono)-(latin|latin-ext)-(400|500|600)-normal\.woff2$/.exec(f);
    if (!m) return next();
    res.set('Cache-Control', 'public, max-age=31536000, immutable');
    res.sendFile(nm(`@fontsource/ibm-plex-${m[1]}/files/${f}`));
  });
  const iconsJs = buildIcons();
  app.get('/js/icons.js', (req, res) => res.type('application/javascript').send(iconsJs));
  app.use(express.static(path.join(ROOT, 'public'), { index: 'index.html', extensions: ['html'] }));

  // ---------- errors ----------
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    let status = err.status || err.statusCode || 500;
    let message = err.message;
    if (err.code === 'LIMIT_FILE_SIZE') { status = 413; message = 'File is too large'; }
    if (err.type === 'entity.parse.failed') { status = 400; message = 'Invalid JSON'; }
    if (/FOREIGN KEY|CHECK constraint|UNIQUE constraint/.test(String(err.message)) && status === 500) { status = 400; message = 'That change conflicts with existing data'; }
    if (status >= 500) { console.error(err); message = 'Something went wrong on the server. Your data was not changed.'; }
    if (req.path.startsWith('/api')) res.status(status).json({ error: message, details: err.details });
    else res.status(status).type('text').send(message);
  });

  const timer = setInterval(() => { try { auth.purgeExpired(); } catch { /* ignore */ } }, 10 * 60 * 1000);
  timer.unref();

  return { app, db, repo, ledger, finance, auth, chat, ocr, hosts, network, documents, bills, close: async () => { clearInterval(timer); await ocr.close(); db.close(); } };
}

const ICONS = ['layout-dashboard', 'arrow-left-right', 'landmark', 'handshake', 'piggy-bank', 'target', 'chart-column', 'file-up', 'settings', 'history', 'trash-2', 'calendar-clock',
  'message-square', 'banknote', 'wallet', 'plus', 'search', 'x', 'check', 'chevron-down', 'chevron-right', 'chevron-left', 'sun', 'moon', 'log-out', 'pencil', 'undo-2',
  'download', 'upload', 'image', 'file-text', 'filter', 'send', 'circle-alert', 'info', 'arrow-up-right', 'arrow-down-left', 'repeat', 'utensils', 'shopping-basket', 'bus',
  'receipt', 'house', 'shopping-bag', 'heart-pulse', 'graduation-cap', 'clapperboard', 'sparkle', 'gift', 'plane', 'badge-percent', 'circle-dashed', 'briefcase', 'store',
  'percent', 'credit-card', 'smartphone', 'building-2', 'coins', 'menu', 'more-horizontal', 'copy', 'printer', 'lock', 'key-round', 'clipboard-paste', 'calendar', 'tag',
  'arrow-up', 'arrow-down', 'grip-vertical', 'eye', 'rotate-ccw', 'square-check', 'square', 'list', 'circle-check', 'clock', 'trending-up', 'trending-down', 'scan-text', 'file-spreadsheet', 'shield-check', 'camera', 'monitor', 'power', 'refresh-cw', 'qr-code', 'folder', 'folder-open'];
function buildIcons() {
  const dir = path.join(ROOT, 'node_modules', 'lucide-static', 'icons');
  const out = {};
  for (const name of ICONS) {
    const f = path.join(dir, name + '.svg');
    if (!fs.existsSync(f)) continue;
    const svg = fs.readFileSync(f, 'utf8');
    out[name] = (svg.match(/<(path|circle|rect|line|polyline|polygon|ellipse)\b[^>]*\/>/g) || []).join('');
  }
  return 'export const ICONS = ' + JSON.stringify(out) + ';\n';
}

module.exports = { createApp };
