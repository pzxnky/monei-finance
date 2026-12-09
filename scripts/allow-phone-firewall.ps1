# Allows phones on your home network (Private profile, local subnet) and on Tailscale (100.64.0.0/10)
# to reach Monei Finance on TCP 8810. Needs administrator rights; it asks for them if needed.
# Usage: right-click > Run with PowerShell, or:
#   powershell -ExecutionPolicy Bypass -File scripts\allow-phone-firewall.ps1 [-Port 8810]
param([int]$Port = 8810)

$ErrorActionPreference = 'Stop'
$RuleName = 'Monei Finance (phone)'

$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $isAdmin) {
  Write-Host 'Asking Windows for administrator rights to add the firewall rule...'
  Start-Process powershell.exe -Verb RunAs -ArgumentList "-NoProfile -ExecutionPolicy Bypass -File `"$PSCommandPath`" -Port $Port"
  exit
}

try {
  Get-NetFirewallRule -DisplayName $RuleName -ErrorAction SilentlyContinue | Remove-NetFirewallRule
  New-NetFirewallRule -DisplayName $RuleName `
    -Description 'Monei Finance: lets your phone open the app over the home network or Tailscale. Remove with scripts\remove-phone-firewall.ps1.' `
    -Direction Inbound -Action Allow -Protocol TCP -LocalPort $Port `
    -Profile Private `
    -RemoteAddress @('LocalSubnet', '100.64.0.0/10', 'fd7a:115c:a1e0::/48') | Out-Null
  Write-Host "Added firewall rule '$RuleName' for TCP $Port (Private networks: local subnet and Tailscale)."
  $public = Get-NetConnectionProfile | Where-Object NetworkCategory -eq 'Public'
  if ($public) {
    Write-Host ''
    Write-Host 'Note: these networks are set to Public, so the rule does not apply to them:' -ForegroundColor Yellow
    $public | ForEach-Object { Write-Host "  $($_.InterfaceAlias) ($($_.Name))" }
    Write-Host 'If one of them is your home Wi-Fi, set it to Private in Settings > Network & internet.'
  }
} catch {
  Write-Host "Could not add the rule: $($_.Exception.Message)" -ForegroundColor Red
}
Write-Host ''
Read-Host 'Press Enter to close'
