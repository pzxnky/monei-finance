'use strict';
// Which client addresses may talk to Monei when phone access is on:
// loopback, private LAN ranges and Tailscale. Everything else is refused.
const net = require('node:net');

const V4_RANGES = [
  ['127.0.0.0', 8],     // loopback
  ['10.0.0.0', 8],      // private
  ['172.16.0.0', 12],   // private
  ['192.168.0.0', 16],  // private
  ['100.64.0.0', 10],   // Tailscale (CGNAT range)
];
const V6_RANGES = [
  ['::1', 128],                 // loopback
  ['fd7a:115c:a1e0::', 48],     // Tailscale
];

function v4ToInt(ip) { return ip.split('.').reduce((n, o) => (n << 8 >>> 0) + Number(o), 0) >>> 0; }
function inV4(ip, [base, bits]) {
  const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
  return (v4ToInt(ip) & mask) === (v4ToInt(base) & mask);
}
function v6ToBigInt(ip) {
  let s = ip.toLowerCase().split('%')[0];
  if (s.includes('.')) { // embedded IPv4 tail
    const i = s.lastIndexOf(':');
    const v4 = v4ToInt(s.slice(i + 1));
    s = s.slice(0, i + 1) + (v4 >>> 16).toString(16) + ':' + (v4 & 0xffff).toString(16);
  }
  const [head, tail] = s.includes('::') ? s.split('::') : [s, null];
  const h = head ? head.split(':') : [];
  const t = tail ? tail.split(':') : [];
  const groups = tail === null ? h : [...h, ...Array(8 - h.length - t.length).fill('0'), ...t];
  return groups.reduce((n, g) => (n << 16n) + BigInt(parseInt(g || '0', 16)), 0n);
}
function inV6(ip, [base, bits]) {
  const shift = BigInt(128 - bits);
  return (v6ToBigInt(ip) >> shift) === (v6ToBigInt(base) >> shift);
}

/** Normalise "::ffff:192.168.1.4" to "192.168.1.4" and strip zone ids. */
function normalizeIp(ip) {
  if (!ip) return '';
  let s = String(ip).trim().replace(/^\[|\]$/g, '').split('%')[0];
  const m = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(s);
  if (m) s = m[1];
  return s;
}

function isAllowedIp(ip) {
  const s = normalizeIp(ip);
  const fam = net.isIP(s);
  if (fam === 4) return V4_RANGES.some(r => inV4(s, r));
  if (fam === 6) return V6_RANGES.some(r => inV6(s, r));
  return false;
}
function isLoopback(ip) {
  const s = normalizeIp(ip);
  return (net.isIP(s) === 4 && inV4(s, ['127.0.0.0', 8])) || s === '::1';
}
function isTailscale(ip) {
  const s = normalizeIp(ip);
  return (net.isIP(s) === 4 && inV4(s, ['100.64.0.0', 10])) || (net.isIP(s) === 6 && inV6(s, ['fd7a:115c:a1e0::', 48]));
}

/**
 * Host header check (DNS-rebinding guard). Loopback names always; when phone access is on,
 * any IP-literal host (an attacker's domain cannot resolve to an IP literal) and Tailscale
 * MagicDNS names (*.ts.net) on our port.
 */
function isAllowedHost(hostHeader, { port, phoneAccess }) {
  const h = String(hostHeader || '').toLowerCase();
  const m = /^(\[[0-9a-f:.]+\]|[^:]+)(?::(\d+))?$/.exec(h);
  if (!m) return false;
  const name = m[1].replace(/^\[|\]$/g, '');
  const p = m[2] ? Number(m[2]) : 80;
  if ((name === '127.0.0.1' || name === 'localhost' || name === '::1') && p === port) return true;
  if (!phoneAccess) return false;
  if (net.isIP(name) && p === port) return isAllowedIp(name);
  // Tailscale MagicDNS: "pc.tail1234.ts.net:8810", or HTTPS via `tailscale serve` (port 443 / none)
  if (/^[a-z0-9-]+(\.[a-z0-9-]+)*\.ts\.net$/.test(name) && (p === port || p === 80 || p === 443)) return true;
  return false;
}

/** Desktop addresses a phone can use: [{kind: 'lan'|'tailscale', address}] */
function localAddresses(interfaces = require('node:os').networkInterfaces()) {
  const out = [];
  for (const [name, list] of Object.entries(interfaces)) {
    for (const a of list || []) {
      if (a.internal || a.family !== 'IPv4' && a.family !== 4) continue;
      if (/^169\.254\./.test(a.address)) continue; // link-local
      if (isTailscale(a.address)) out.push({ kind: 'tailscale', address: a.address, interface: name });
      else if (isAllowedIp(a.address)) out.push({ kind: 'lan', address: a.address, interface: name });
    }
  }
  // likely Wi-Fi / Ethernet first; virtual adapters (VirtualBox, Hyper-V, WSL) last
  // (192.168.56.x is VirtualBox's host-only network; it is listed but marked)
  const virt = (a) => (/virtual|vbox|vmware|hyper-v|vethernet|wsl|docker/i.test(a.interface) || /^192\.168\.56\./.test(a.address) ? 1 : 0);
  const wifi = (a) => (/wi-?fi|wlan|wireless/i.test(a.interface) ? 0 : 1);
  for (const a of out) a.likelyVirtual = !!virt(a);
  return out.sort((a, b) => (a.kind === b.kind ? 0 : a.kind === 'lan' ? -1 : 1) || virt(a) - virt(b) || wifi(a) - wifi(b));
}

/** Express middleware: refuse clients outside the allowlist (403) and unknown Host headers (421). */
function networkGuard(hostOk) {
  return (req, res, next) => {
    if (!isAllowedIp(req.socket && req.socket.remoteAddress)) {
      return res.status(403).type('text').send('Forbidden: Monei Finance only accepts connections from this computer, your home network or Tailscale.');
    }
    if (!hostOk(req.headers.host)) return res.status(421).type('text').send('Misdirected request');
    next();
  };
}

module.exports = { networkGuard, isAllowedIp, isLoopback, isTailscale, isAllowedHost, normalizeIp, localAddresses };
