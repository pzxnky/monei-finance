'use strict';
// Windows helpers for phone access: firewall rule status, startup shortcut, running the helper scripts.
const fs = require('node:fs');
const path = require('node:path');
const { execFile, spawn } = require('node:child_process');

const ROOT = path.join(__dirname, '..', '..');
const RULE_NAME = 'Monei Finance (phone)';
const SCRIPTS = path.join(ROOT, 'scripts');

function startupDir() {
  return path.join(process.env.APPDATA || path.join(require('node:os').homedir(), 'AppData', 'Roaming'), 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup');
}
function startupInstalled(dir = startupDir()) { return fs.existsSync(path.join(dir, 'Monei Finance.lnk')); }

let fwCache = { t: 0, v: null };
/** true / false when known, null when it cannot be checked (not Windows, PowerShell error). */
function firewallRuleStatus() {
  if (process.platform !== 'win32') return Promise.resolve(null);
  if (Date.now() - fwCache.t < 10000) return Promise.resolve(fwCache.v);
  return new Promise(resolve => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `$r = Get-NetFirewallRule -DisplayName '${RULE_NAME}' -ErrorAction SilentlyContinue; if ($r) { ($r | Where-Object Enabled -eq 'True').Count } else { 0 }`],
      { timeout: 15000, windowsHide: true }, (err, stdout) => {
        const v = err ? null : Number(String(stdout).trim()) > 0;
        fwCache = { t: Date.now(), v };
        resolve(v);
      });
  });
}
function clearFirewallCache() { fwCache = { t: 0, v: null }; }

/** Opens the elevated firewall script (Windows shows a UAC prompt on the desktop). */
function runFirewallScript(action, port) {
  const script = path.join(SCRIPTS, action === 'remove' ? 'remove-phone-firewall.ps1' : 'allow-phone-firewall.ps1');
  const args = `-NoProfile -ExecutionPolicy Bypass -File "${script}" -Port ${Number(port)}`;
  spawn('powershell.exe', ['-NoProfile', '-Command', `Start-Process powershell.exe -Verb RunAs -ArgumentList '${args.replace(/'/g, "''")}'`], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
  clearFirewallCache();
}

/** Adds or removes the Startup-folder shortcut (no admin needed). Resolves with the new state. */
function runStartupScript(action, { dir } = {}) {
  const script = path.join(SCRIPTS, action === 'remove' ? 'remove-startup.ps1' : 'install-startup.ps1');
  const args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script];
  if (dir) args.push('-StartupDir', dir);
  return new Promise((resolve, reject) => {
    execFile('powershell.exe', args, { timeout: 30000, windowsHide: true }, (err, stdout, stderr) => {
      if (err) return reject(new Error((stderr || err.message).trim().split('\n')[0]));
      resolve(startupInstalled(dir || startupDir()));
    });
  });
}

module.exports = { RULE_NAME, startupDir, startupInstalled, firewallRuleStatus, runFirewallScript, runStartupScript, clearFirewallCache };
