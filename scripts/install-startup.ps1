# Starts Monei Finance in the background whenever you sign in to Windows (no admin needed).
# Creates a shortcut "Monei Finance" in your Startup folder that runs scripts\start-hidden.vbs.
#   powershell -ExecutionPolicy Bypass -File scripts\install-startup.ps1
# Remove it again with scripts\remove-startup.ps1.
param([string]$StartupDir = [Environment]::GetFolderPath('Startup'))

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$vbs = Join-Path $PSScriptRoot 'start-hidden.vbs'
$node = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $node) { throw 'Node.js was not found. Install it from https://nodejs.org first.' }
if (-not (Test-Path $StartupDir)) { New-Item -ItemType Directory -Force -Path $StartupDir | Out-Null }

$lnk = Join-Path $StartupDir 'Monei Finance.lnk'
$shell = New-Object -ComObject WScript.Shell
$s = $shell.CreateShortcut($lnk)
$s.TargetPath = Join-Path $env:WINDIR 'System32\wscript.exe'
$s.Arguments = "`"$vbs`" `"$node`""
$s.WorkingDirectory = $root
$s.WindowStyle = 7
$s.Description = 'Starts Monei Finance in the background (http://127.0.0.1:8810)'
$s.Save()
Write-Host "Monei Finance will start when you sign in to Windows. Shortcut: $lnk"
Write-Host "Logs: $(Join-Path $root 'data\logs')"
