# Removes the firewall rule added by allow-phone-firewall.ps1. Needs administrator rights; asks for them if needed.
#   powershell -ExecutionPolicy Bypass -File scripts\remove-phone-firewall.ps1
param([int]$Port = 8810)

$RuleName = 'Monei Finance (phone)'
$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $isAdmin) {
  Start-Process powershell.exe -Verb RunAs -ArgumentList "-NoProfile -ExecutionPolicy Bypass -File `"$PSCommandPath`" -Port $Port"
  exit
}
$rules = Get-NetFirewallRule -DisplayName $RuleName -ErrorAction SilentlyContinue
if ($rules) { $rules | Remove-NetFirewallRule; Write-Host "Removed firewall rule '$RuleName'." }
else { Write-Host "There was no firewall rule named '$RuleName'." }
Write-Host ''
Read-Host 'Press Enter to close'
