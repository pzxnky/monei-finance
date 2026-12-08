'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createApp } = require('../src/app');

function tempDir(name = 'monei-test') { return fs.mkdtempSync(path.join(os.tmpdir(), name + '-')); }

/** Fresh app on a random port with an HTTP client that keeps cookies + CSRF like the browser does. */
async function startApp() {
  const dir = tempDir();
  const ctxApp = createApp({ dataDir: dir, allowedHosts: [] });
  const server = await new Promise(res => { const s = ctxApp.app.listen(0, '127.0.0.1', () => res(s)); });
  const port = server.address().port;
  ctxApp.hosts.add(`127.0.0.1:${port}`); // allow this port's Host header
  const base = `http://127.0.0.1:${port}`;
  return { ...ctxApp, server, base, dir, client: () => makeClient(base), async stop() { server.close(); await ctxApp.close(); fs.rmSync(dir, { recursive: true, force: true }); } };
}

function makeClient(base) {
  let cookie = '', csrf = '';
  async function req(method, url, body, { raw = false, headers = {}, form } = {}) {
    const h = { 'X-Requested-With': 'monei', ...headers };
    if (cookie) h.Cookie = cookie;
    if (csrf) h['X-CSRF-Token'] = csrf;
    let payload;
    if (form) payload = form;
    else if (body !== undefined) { h['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
    const res = await fetch(base + url, { method, headers: h, body: payload });
    const sc = res.headers.get('set-cookie');
    if (sc) { const m = /monei_sid=([^;]*)/.exec(sc); cookie = m && m[1] ? `monei_sid=${m[1]}` : ''; }
    if (raw) return res;
    const ct = res.headers.get('content-type') || '';
    const data = ct.includes('json') ? await res.json() : await res.text();
    if (data && data.csrf) csrf = data.csrf;
    return { status: res.status, data, headers: res.headers };
  }
  return {
    get: (u, o) => req('GET', u, undefined, o), post: (u, b, o) => req('POST', u, b, o), put: (u, b, o) => req('PUT', u, b, o), del: (u, o) => req('DELETE', u, undefined, o),
    setCsrf: v => { csrf = v; }, get cookie() { return cookie; }, get csrf() { return csrf; }, clear() { cookie = ''; csrf = ''; },
  };
}

module.exports = { startApp, tempDir, makeClient };
