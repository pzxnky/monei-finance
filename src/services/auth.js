'use strict';
// Single-owner authentication: scrypt password hashes, recovery codes, DB-backed sessions, CSRF tokens.
const crypto = require('node:crypto');
const { promisify } = require('node:util');
const { HttpError, bad } = require('./validate');

const scrypt = promisify(crypto.scrypt);
const N = 1 << 15, r = 8, p = 1, KEYLEN = 32, MAXMEM = 64 * 1024 * 1024;

async function hashSecret(secret) {
  const salt = crypto.randomBytes(16);
  const key = await scrypt(String(secret).normalize('NFKC'), salt, KEYLEN, { N, r, p, maxmem: MAXMEM });
  return `scrypt$${N}$${r}$${p}$${salt.toString('base64')}$${key.toString('base64')}`;
}

async function verifySecret(secret, stored) {
  const parts = String(stored || '').split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [, n, rr, pp, saltB, keyB] = parts;
  const expected = Buffer.from(keyB, 'base64');
  const key = await scrypt(String(secret).normalize('NFKC'), Buffer.from(saltB, 'base64'), expected.length, { N: +n, r: +rr, p: +pp, maxmem: MAXMEM });
  return crypto.timingSafeEqual(key, expected);
}

const ALPH = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O/1/I
function newRecoveryCode() {
  const bytes = crypto.randomBytes(20);
  let s = '';
  for (let i = 0; i < 20; i++) s += ALPH[bytes[i] % 32];
  return s.match(/.{5}/g).join('-');
}
function normalizeRecovery(code) { return String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, ''); }

function sha256(s) { return crypto.createHash('sha256').update(s).digest('hex'); }

function checkPassword(pw) {
  if (typeof pw !== 'string' || pw.length < 8) throw bad('Password must be at least 8 characters');
  if (pw.length > 200) throw bad('Password is too long');
}
function checkUsername(u) {
  if (typeof u !== 'string' || !/^[A-Za-z0-9._@-]{3,40}$/.test(u.trim())) throw bad('Username must be 3-40 letters, numbers, dots, dashes or underscores');
  return u.trim();
}

/** Simple fixed-window limiter with lockout. */
class Limiter {
  constructor({ max = 5, windowMs = 15 * 60 * 1000, lockMs = 15 * 60 * 1000 } = {}) { Object.assign(this, { max, windowMs, lockMs }); this.map = new Map(); }
  check(key) {
    const e = this.map.get(key); const now = Date.now();
    if (e && e.lockedUntil > now) throw new HttpError(429, `Too many attempts. Try again in ${Math.ceil((e.lockedUntil - now) / 60000)} minute(s).`);
  }
  fail(key) {
    const now = Date.now();
    let e = this.map.get(key);
    if (!e || now - e.first > this.windowMs) e = { count: 0, first: now, lockedUntil: 0 };
    e.count++;
    if (e.count >= this.max) e.lockedUntil = now + this.lockMs;
    this.map.set(key, e);
  }
  reset(key) { this.map.delete(key); }
}

class Auth {
  constructor(db, ledger) {
    this.db = db; this.ledger = ledger;
    // 5 wrong passwords from one address -> that address waits 15 minutes.
    // Per-username limit is looser so someone else on the network cannot easily lock the owner out.
    this.loginLimiter = new Limiter({ max: 5, windowMs: 15 * 60000, lockMs: 15 * 60000 });
    this.userLimiter = new Limiter({ max: 20, windowMs: 15 * 60000, lockMs: 15 * 60000 });
    this.resetLimiter = new Limiter({ max: 5, windowMs: 15 * 60000, lockMs: 30 * 60000 });
  }

  hasUser() { return !!this.db.prepare('SELECT 1 FROM users LIMIT 1').get(); }
  user() { return this.db.prepare('SELECT id, username, created_at FROM users LIMIT 1').get(); }

  async signup(username, password) {
    username = checkUsername(username); checkPassword(password);
    if (this.hasUser()) throw new HttpError(403, 'An account already exists. Sign in instead.');
    const code = newRecoveryCode();
    const [pw, rc] = await Promise.all([hashSecret(password), hashSecret(normalizeRecovery(code))]);
    // re-check after the async hashing to close the race
    this.db.exec('BEGIN IMMEDIATE');
    try {
      if (this.db.prepare('SELECT 1 FROM users LIMIT 1').get()) throw new HttpError(403, 'An account already exists. Sign in instead.');
      const info = this.db.prepare('INSERT INTO users(username, pw_hash, recovery_hash) VALUES (?, ?, ?)').run(username, pw, rc);
      this.db.exec('COMMIT');
      return { userId: Number(info.lastInsertRowid), recoveryCode: code };
    } catch (e) { this.db.exec('ROLLBACK'); throw e; }
  }

  async login(username, password, ip) {
    const key = 'ip:' + ip, ukey = 'u:' + String(username || '').toLowerCase();
    this.loginLimiter.check(key); this.userLimiter.check(ukey);
    const u = this.db.prepare('SELECT * FROM users WHERE username = ? COLLATE NOCASE').get(String(username || '').trim());
    const ok = u ? await verifySecret(String(password || ''), u.pw_hash) : (await hashSecret('x'), false);
    if (!ok) { this.loginLimiter.fail(key); this.userLimiter.fail(ukey); throw new HttpError(401, 'Wrong username or password'); }
    this.loginLimiter.reset(key); this.userLimiter.reset(ukey);
    return u.id;
  }

  async resetPassword(username, recoveryCode, newPassword, ip) {
    checkPassword(newPassword);
    const key = 'reset:' + ip;
    this.resetLimiter.check(key);
    const u = this.db.prepare('SELECT * FROM users WHERE username = ? COLLATE NOCASE').get(String(username || '').trim());
    const ok = u ? await verifySecret(normalizeRecovery(recoveryCode), u.recovery_hash) : false;
    if (!ok) { this.resetLimiter.fail(key); throw new HttpError(401, 'Username or recovery code is wrong'); }
    this.resetLimiter.reset(key);
    const code = newRecoveryCode();
    const [pw, rc] = await Promise.all([hashSecret(newPassword), hashSecret(normalizeRecovery(code))]);
    this.db.prepare("UPDATE users SET pw_hash = ?, recovery_hash = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?").run(pw, rc, u.id);
    this.db.prepare('DELETE FROM sessions WHERE user_id = ?').run(u.id); // sign out everywhere
    return { userId: u.id, recoveryCode: code };
  }

  async changePassword(userId, current, next) {
    checkPassword(next);
    const u = this.db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
    if (!u || !(await verifySecret(String(current || ''), u.pw_hash))) throw new HttpError(401, 'Current password is wrong');
    this.db.prepare("UPDATE users SET pw_hash = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?").run(await hashSecret(next), userId);
  }

  async newRecoveryCode(userId, password) {
    const u = this.db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
    if (!u || !(await verifySecret(String(password || ''), u.pw_hash))) throw new HttpError(401, 'Password is wrong');
    const code = newRecoveryCode();
    this.db.prepare('UPDATE users SET recovery_hash = ? WHERE id = ?').run(await hashSecret(normalizeRecovery(code)), userId);
    return code;
  }

  async verifyPassword(userId, password) {
    const u = this.db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
    return !!u && verifySecret(String(password || ''), u.pw_hash);
  }

  createSession(userId, { ip = null, userAgent = null } = {}) {
    const token = crypto.randomBytes(32).toString('base64url');
    const csrf = crypto.randomBytes(24).toString('base64url');
    const now = Date.now();
    this.db.prepare('INSERT INTO sessions(token_hash, user_id, csrf, created_at, last_seen, ip, user_agent) VALUES (?, ?, ?, ?, ?, ?, ?)').run(sha256(token), userId, csrf, now, now, ip, userAgent);
    return { token, csrf };
  }

  /** Look up a session; expires it after the configured inactivity. touch=false for passive checks. */
  session(token, { touch = true } = {}) {
    if (!token) return null;
    const s = this.db.prepare('SELECT s.*, u.username FROM sessions s JOIN users u ON u.id = s.user_id WHERE token_hash = ?').get(sha256(token));
    if (!s) return null;
    const idleMs = this.ledger.settings().idle_minutes * 60000;
    const now = Date.now();
    if (now - s.last_seen > idleMs || now - s.created_at > 30 * 24 * 3600 * 1000) {
      this.db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(s.token_hash);
      return null;
    }
    if (touch && now - s.last_seen > 5000) this.db.prepare('UPDATE sessions SET last_seen = ? WHERE token_hash = ?').run(now, s.token_hash);
    return { userId: s.user_id, username: s.username, csrf: s.csrf, tokenHash: s.token_hash, lastSeen: s.last_seen };
  }

  /** Active sessions (newest activity first). id is a short prefix of the token hash, never the token. */
  listSessions(currentHash) {
    const idleMs = this.ledger.settings().idle_minutes * 60000;
    return this.db.prepare('SELECT token_hash, created_at, last_seen, ip, user_agent FROM sessions WHERE last_seen >= ? ORDER BY last_seen DESC').all(Date.now() - idleMs)
      .map(s => ({ id: s.token_hash.slice(0, 16), current: s.token_hash === currentHash, created_at: new Date(s.created_at).toISOString(), last_seen: new Date(s.last_seen).toISOString(), ip: s.ip, user_agent: s.user_agent }));
  }
  revokeSession(id, currentHash) {
    if (!/^[0-9a-f]{16}$/.test(String(id))) throw bad('Unknown session');
    const r = this.db.prepare("DELETE FROM sessions WHERE substr(token_hash, 1, 16) = ? AND token_hash <> ?").run(id, currentHash);
    return r.changes;
  }
  revokeOthers(currentHash) { return this.db.prepare('DELETE FROM sessions WHERE token_hash <> ?').run(currentHash).changes; }

  destroySession(token) { if (token) this.db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha256(token)); }
  purgeExpired() {
    const idleMs = this.ledger.settings().idle_minutes * 60000;
    this.db.prepare('DELETE FROM sessions WHERE last_seen < ?').run(Date.now() - idleMs);
  }
}

module.exports = { Auth, hashSecret, verifySecret, newRecoveryCode, normalizeRecovery, Limiter };
