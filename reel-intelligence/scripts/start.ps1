<#
.SYNOPSIS
  Start Reel Intelligence.

.PARAMETER Lan
  Listen on all interfaces so devices on your home network (e.g. your iPhone on the same Wi-Fi)
  can connect directly. Without it, the app only listens on 127.0.0.1 - use Tailscale
  (scripts\tailscale.ps1) for private access from anywhere, with HTTPS.

.PARAMETER Port
  Port to listen on (default 8765).
#>
param([switch]$Lan, [int]$Port = 8765)
$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
$Backend = Join-Path $Root "backend"
$Py = Join-Path $Backend ".venv\Scripts\python.exe"
if (-not (Test-Path $Py)) { throw "Run scripts\install.ps1 first." }

# Make sure Ollama is running (it stays bound to 127.0.0.1 and is never exposed by this app).
try { Invoke-RestMethod http://127.0.0.1:11434/api/tags -TimeoutSec 2 | Out-Null } catch {
  if (Get-Command ollama -ErrorAction SilentlyContinue) { Start-Process ollama -ArgumentList "serve" -WindowStyle Hidden; Start-Sleep 3 }
}

$bind = if ($Lan) { "0.0.0.0" } else { "127.0.0.1" }
if ($Lan) {
  $rule = Get-NetFirewallRule -DisplayName "Reel Intelligence" -ErrorAction SilentlyContinue
  if (-not $rule) {
    Write-Host "Adding a Windows Firewall rule for port $Port on PRIVATE networks only (requires admin)..."
    Start-Process powershell -Verb RunAs -Wait -ArgumentList "-NoProfile -Command New-NetFirewallRule -DisplayName 'Reel Intelligence' -Direction Inbound -Protocol TCP -LocalPort $Port -Profile Private -Action Allow"
  }
}
$env:PYTHONPATH = $Backend
Push-Location $Backend
& $Py -m reel_intel serve --host $bind --port $Port
Pop-Location
