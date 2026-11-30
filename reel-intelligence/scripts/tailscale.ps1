<#
.SYNOPSIS
  Private HTTPS access from your iPhone anywhere, via Tailscale (free personal plan).

.DESCRIPTION
  `tailscale serve` publishes the local app ONLY to devices signed in to your own tailnet,
  with an automatic HTTPS certificate (https://<pc-name>.<tailnet>.ts.net). It is not
  reachable from the public internet (this script never uses `tailscale funnel`).
  Ollama, your files and your repositories are not exposed: only the authenticated app is.
#>
param([int]$Port = 8765)
$ErrorActionPreference = "Stop"
if (-not (Get-Command tailscale -ErrorAction SilentlyContinue)) {
  winget install --id Tailscale.Tailscale -e --accept-source-agreements --accept-package-agreements
  $env:Path = [Environment]::GetEnvironmentVariable("Path", "Machine") + ";" + [Environment]::GetEnvironmentVariable("Path", "User")
}
$status = tailscale status --json | ConvertFrom-Json
if ($status.BackendState -ne "Running") { tailscale up }
tailscale serve --bg --https=443 "http://127.0.0.1:$Port"
$dns = ((tailscale status --json | ConvertFrom-Json).Self.DNSName).TrimEnd(".")
Write-Host "`nReel Intelligence is available privately at: https://$dns" -ForegroundColor Green
Write-Host "Install Tailscale on your iPhone, sign in with the same account, then open that URL."
Write-Host "To stop sharing: tailscale serve --https=443 off"
