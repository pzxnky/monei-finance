# Stops Monei Finance from starting when you sign in to Windows.
#   powershell -ExecutionPolicy Bypass -File scripts\remove-startup.ps1
# (A copy that is running now keeps running until you restart or end node.exe.)
param([string]$StartupDir = [Environment]::GetFolderPath('Startup'))

$lnk = Join-Path $StartupDir 'Monei Finance.lnk'
if (Test-Path $lnk) { Remove-Item $lnk -Force; Write-Host 'Removed: Monei Finance no longer starts with Windows.' }
else { Write-Host 'Monei Finance was not set to start with Windows.' }
