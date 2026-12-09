'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const N = require('../src/lib/netallow');

test('allowlist: loopback, private LAN and Tailscale are allowed', () => {
  for (const ip of ['127.0.0.1', '127.5.6.7', '::1', '::ffff:127.0.0.1', '10.0.0.1', '10.255.255.255', '172.16.0.1', '172.31.255.254', '192.168.0.1', '192.168.1.4', '::ffff:192.168.1.4',
    '100.64.0.1', '100.100.100.100', '100.127.255.255', 'fd7a:115c:a1e0::1', 'fd7a:115c:a1e0:ab12:4843:cd96:6258:b240', '[fd7a:115c:a1e0::5]']) {
    assert.equal(N.isAllowedIp(ip), true, ip);
  }
});

test('allowlist: public and other addresses are refused', () => {
  for (const ip of ['8.8.8.8', '1.1.1.1', '172.15.255.255', '172.32.0.1', '192.169.0.1', '11.0.0.1', '100.63.255.255', '100.128.0.1', '169.254.1.1', '0.0.0.0', '255.255.255.255',
    '::ffff:8.8.8.8', '2001:4860:4860::8888', 'fe80::1', 'fd7a:115c:a1e1::1', 'fc00::1', '::', '', null, 'not-an-ip', '192.168.1']) {
    assert.equal(N.isAllowedIp(ip), false, String(ip));
  }
});

test('loopback and Tailscale detection', () => {
  assert.equal(N.isLoopback('::ffff:127.0.0.1'), true);
  assert.equal(N.isLoopback('192.168.1.4'), false);
  assert.equal(N.isTailscale('100.101.102.103'), true);
  assert.equal(N.isTailscale('fd7a:115c:a1e0::9'), true);
  assert.equal(N.isTailscale('10.0.0.1'), false);
});

test('Host header guard (DNS rebinding)', () => {
  const off = { port: 8810, phoneAccess: false }, on = { port: 8810, phoneAccess: true };
  assert.equal(N.isAllowedHost('127.0.0.1:8810', off), true);
  assert.equal(N.isAllowedHost('localhost:8810', off), true);
  assert.equal(N.isAllowedHost('[::1]:8810', off), true);
  assert.equal(N.isAllowedHost('192.168.1.4:8810', off), false);
  assert.equal(N.isAllowedHost('192.168.1.4:8810', on), true);
  assert.equal(N.isAllowedHost('100.101.1.2:8810', on), true);
  assert.equal(N.isAllowedHost('[fd7a:115c:a1e0::2]:8810', on), true);
  assert.equal(N.isAllowedHost('mypc.tail1234.ts.net:8810', on), true);
  assert.equal(N.isAllowedHost('mypc.tail1234.ts.net', on), true); // tailscale serve (https)
  assert.equal(N.isAllowedHost('evil.example:8810', on), false);
  assert.equal(N.isAllowedHost('8.8.8.8:8810', on), false);
  assert.equal(N.isAllowedHost('192.168.1.4:9999', on), false);
  assert.equal(N.isAllowedHost('127.0.0.1:8811', on), false);
  assert.equal(N.isAllowedHost('', on), false);
});

test('desktop addresses: LAN first, Tailscale detected, virtual adapters marked', () => {
  const list = N.localAddresses({
    'Ethernet 2': [{ address: '192.168.56.1', family: 'IPv4', internal: false }],
    'Wi-Fi': [{ address: 'fe80::1', family: 'IPv6', internal: false }, { address: '192.168.1.4', family: 'IPv4', internal: false }],
    Tailscale: [{ address: '100.88.1.2', family: 'IPv4', internal: false }],
    Loopback: [{ address: '127.0.0.1', family: 'IPv4', internal: true }],
    Weird: [{ address: '169.254.3.3', family: 'IPv4', internal: false }, { address: '8.8.8.8', family: 'IPv4', internal: false }],
  });
  assert.deepEqual(list.map(a => [a.kind, a.address, a.likelyVirtual]), [['lan', '192.168.1.4', false], ['lan', '192.168.56.1', true], ['tailscale', '100.88.1.2', false]]);
});

test('network guard middleware: 403 for outside addresses, 421 for foreign hosts', () => {
  const guard = N.networkGuard((h) => N.isAllowedHost(h, { port: 8810, phoneAccess: true }));
  const run = (ip, host) => {
    const out = { status: 200, next: false };
    const res = { status(c) { out.status = c; return this; }, type() { return this; }, send(b) { out.body = b; return this; } };
    guard({ socket: { remoteAddress: ip }, headers: { host } }, res, () => { out.next = true; });
    return out;
  };
  assert.equal(run('203.0.113.9', '192.168.1.4:8810').status, 403);
  assert.equal(run('::ffff:8.8.8.8', '192.168.1.4:8810').status, 403);
  assert.equal(run('2001:db8::1', '192.168.1.4:8810').status, 403);
  assert.equal(run('192.168.1.20', 'attacker.example:8810').status, 421);
  assert.equal(run('::ffff:192.168.1.20', '192.168.1.4:8810').next, true);
  assert.equal(run('100.90.1.1', 'mypc.tailabc.ts.net:8810').next, true);
  assert.equal(run('127.0.0.1', '127.0.0.1:8810').next, true);
});
