'use strict';
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { DatabaseSync } = require('node:sqlite');
const { createApp } = require('./app');

const PORT = Number(process.env.MONEI_PORT) || 8810;
const dataDir = process.env.MONEI_DATA_DIR ? path.resolve(process.env.MONEI_DATA_DIR) : path.join(__dirname, '..', 'data');

// ---------- logging to data/logs/server.log (kept small: rotated at 5 MB) ----------
const logDir = path.join(dataDir, 'logs');
fs.mkdirSync(logDir, { recursive: true });
const logFile = path.join(logDir, 'server.log');
function writeLog(level, args) {
  try {
    if (fs.existsSync(logFile) && fs.statSync(logFile).size > 5 * 1024 * 1024) fs.renameSync(logFile, logFile + '.1');
    const line = `${new Date().toISOString()} ${level} ${args.map(a => (a instanceof Error ? a.stack : typeof a === 'string' ? a : JSON.stringify(a))).join(' ')}\n`;
    fs.appendFileSync(logFile, line);
  } catch { /* logging must never crash the app */ }
}
for (const [name, level] of [['log', 'INFO'], ['warn', 'WARN'], ['error', 'ERROR']]) {
  const orig = console[name].bind(console);
  console[name] = (...a) => { writeLog(level, a); orig(...a); };
}
process.on('uncaughtException', (e) => { console.error('Uncaught', e); });
process.on('unhandledRejection', (e) => { console.error('Unhandled rejection', e); });

// ---------- phone access: loopback only, or all interfaces (filtered by the IP allowlist) ----------
function phoneAccessSetting() {
  try {
    const db = new DatabaseSync(path.join(dataDir, 'monei.db'));
    try { return (db.prepare("SELECT value FROM settings WHERE key = 'phone_access'").get() || {}).value === '1'; } finally { db.close(); }
  } catch { return false; }
}
const hostFor = (phone) => (phone ? '::' : '127.0.0.1'); // '::' is dual-stack: IPv4 and IPv6 on every interface

let server = null;
let active = phoneAccessSetting();

function listen(phone) {
  return new Promise((resolve, reject) => {
    const s = http.createServer(appObj.app);
    s.keepAliveTimeout = 5000;
    s.once('error', reject);
    s.listen(PORT, hostFor(phone), () => { s.off('error', reject); resolve(s); });
  });
}
async function applyNetwork(phone) {
  if (phone === active) return;
  const old = server;
  await new Promise(r => { old.close(() => r()); old.closeAllConnections(); });
  try {
    server = await listen(phone);
    active = phone;
  } catch (e) {
    server = await listen(active); // fall back to the previous mode
    throw e;
  }
  appObj.network.active = active;
  console.log(active ? `Phone access ON: listening on all interfaces, port ${PORT} (only this PC, private networks and Tailscale are accepted)` : `Phone access OFF: listening on 127.0.0.1:${PORT} only`);
}

const appObj = createApp({ dataDir, port: PORT, phoneAccessActive: active, applyNetwork });

listen(active).then((s) => {
  server = s;
  console.log(`Monei Finance is running at http://127.0.0.1:${PORT}`);
  console.log(`Data folder: ${dataDir}`);
  if (active) console.log('Phone access is ON (all interfaces; only this PC, private networks and Tailscale are accepted)');
}).catch((e) => {
  if (e.code === 'EADDRINUSE') console.error(`Port ${PORT} is already in use. Is Monei Finance already running? Open http://127.0.0.1:${PORT}`);
  else console.error(e);
  process.exit(1);
});

let stopping = false;
async function stop() {
  if (stopping) return; stopping = true;
  if (server) server.close();
  try { await appObj.close(); } catch { /* ignore */ }
  process.exit(0);
}
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
