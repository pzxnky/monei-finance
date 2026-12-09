'use strict';
// Every browser module must parse; a syntax error only shows up as a failed page load otherwise.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

test('all browser JavaScript files parse', () => {
  const root = path.join(__dirname, '..', 'public');
  const files = [];
  const walk = (d) => { for (const f of fs.readdirSync(d)) { const p = path.join(d, f); if (fs.statSync(p).isDirectory()) walk(p); else if (f.endsWith('.js')) files.push(p); } };
  walk(root);
  assert.ok(files.length >= 15);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'monei-syntax-'));
  try {
    for (const f of files) {
      const copy = path.join(tmp, 'check.mjs'); // modules use import/export; check them as ES modules
      fs.copyFileSync(f, copy);
      try { execFileSync(process.execPath, ['--check', copy], { stdio: 'pipe' }); }
      catch (e) { assert.fail(`${path.relative(root, f)}: ${String(e.stderr).split('\n').slice(0, 5).join(' ')}`); }
    }
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});
