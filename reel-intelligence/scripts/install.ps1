<#
.SYNOPSIS
  One-time setup of Reel Intelligence on Windows 11.

.DESCRIPTION
  1. Verifies the actual hardware (GPU, VRAM, driver, CPU, RAM).
  2. Installs missing prerequisites with winget: Python 3.12, Node.js LTS, FFmpeg, Ollama.
  3. Creates a Python virtual environment and installs pinned dependencies,
     plus NVIDIA cuBLAS/cuDNN runtime wheels when an NVIDIA GPU is present.
  4. Builds the web UI.
  5. Picks and pulls local models that fit the detected VRAM (keeps any Qwen model you already have).
  6. Pre-downloads the Whisper model and runs the self-test.

  Safe to re-run. Nothing is exposed to the network by this script.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\install.ps1
#>
[CmdletBinding()]
param(
  [switch]$SkipModels,
  [switch]$CpuOnly
)
$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
$Backend = Join-Path $Root "backend"
$Web = Join-Path $Root "web"
$Venv = Join-Path $Backend ".venv"
$Py = Join-Path $Venv "Scripts\python.exe"

function Step($msg) { Write-Host "`n==> $msg" -ForegroundColor Cyan }
function Ok($msg) { Write-Host "    $msg" -ForegroundColor Green }
function Warn($msg) { Write-Host "    $msg" -ForegroundColor Yellow }
function Have($cmd) { return [bool](Get-Command $cmd -ErrorAction SilentlyContinue) }
function Refresh-Path {
  $env:Path = [Environment]::GetEnvironmentVariable("Path", "Machine") + ";" + [Environment]::GetEnvironmentVariable("Path", "User")
}
function Winget-Install($id, $name) {
  Write-Host "    Installing $name ($id) with winget..."
  winget install --id $id -e --accept-source-agreements --accept-package-agreements --silent | Out-Host
  Refresh-Path
}

# ---------------------------------------------------------------- 1. hardware
Step "Verifying hardware"
$cpu = (Get-CimInstance Win32_Processor | Select-Object -First 1)
$ramGb = [math]::Round((Get-CimInstance Win32_ComputerSystem).TotalPhysicalMemory / 1GB, 1)
$os = (Get-CimInstance Win32_OperatingSystem).Caption
Ok "$os"
Ok "CPU : $($cpu.Name.Trim()) ($($cpu.NumberOfCores) cores / $($cpu.NumberOfLogicalProcessors) threads)"
Ok "RAM : $ramGb GB"
$gpuName = $null; $vramMb = 0
if (Have "nvidia-smi") {
  $q = (nvidia-smi --query-gpu=name,memory.total,driver_version,compute_cap --format=csv,noheader,nounits | Select-Object -First 1)
  if ($q) {
    $parts = $q.Split(",") | ForEach-Object { $_.Trim() }
    $gpuName = $parts[0]; $vramMb = [int]$parts[1]
    Ok "GPU : $gpuName, $([math]::Round($vramMb/1024,1)) GB VRAM, driver $($parts[2]), compute capability $($parts[3])"
    if ([double]$parts[3] -ge 12.0) {
      Ok "      Blackwell GPU detected: requires CTranslate2 >= 4.9.1 (pinned) and CUDA 12.8+ runtime (cuBLAS 12.9 installed below)."
    }
  }
} else {
  Warn "No NVIDIA GPU/driver detected (nvidia-smi missing). Transcription will run on CPU."
  $CpuOnly = $true
}

# ---------------------------------------------------------------- 2. prerequisites
Step "Checking prerequisites"
if (-not (Have "winget")) { throw "winget is required (App Installer from the Microsoft Store)." }

$pyCmd = $null
foreach ($v in @("3.12", "3.13", "3.11")) {
  try { $null = & py "-$v" -c "print(1)" 2>$null; if ($LASTEXITCODE -eq 0) { $pyCmd = @("py", "-$v"); break } } catch {}
}
if (-not $pyCmd) { Winget-Install "Python.Python.3.12" "Python 3.12"; $pyCmd = @("py", "-3.12") }
Ok "Python: $(& $pyCmd[0] $pyCmd[1] --version)"

if (-not (Have "node")) { Winget-Install "OpenJS.NodeJS.LTS" "Node.js LTS" }
Ok "Node  : $(node --version)"

if (-not (Have "ffmpeg")) { Winget-Install "Gyan.FFmpeg" "FFmpeg" }
if (-not (Have "ffmpeg")) {
  $ff = Get-ChildItem "$env:LOCALAPPDATA\Microsoft\WinGet\Packages" -Recurse -Filter ffmpeg.exe -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($ff) { [Environment]::SetEnvironmentVariable("RI_FFMPEG", $ff.FullName, "User"); $env:RI_FFMPEG = $ff.FullName
             [Environment]::SetEnvironmentVariable("RI_FFPROBE", (Join-Path $ff.DirectoryName "ffprobe.exe"), "User"); $env:RI_FFPROBE = (Join-Path $ff.DirectoryName "ffprobe.exe") }
}
Ok "FFmpeg: $((& ($(if ($env:RI_FFMPEG) { $env:RI_FFMPEG } else { 'ffmpeg' })) -version | Select-Object -First 1))"

if (-not (Have "ollama")) {
  $ol = "$env:LOCALAPPDATA\Programs\Ollama\ollama.exe"
  if (Test-Path $ol) { $env:Path += ";$(Split-Path $ol)" } else { Winget-Install "Ollama.Ollama" "Ollama" }
}
Ok "Ollama: $(ollama --version 2>$null)"

# ---------------------------------------------------------------- 3. python env
Step "Creating Python environment"
if (-not (Test-Path $Py)) { & $pyCmd[0] $pyCmd[1] -m venv $Venv }
& $Py -m pip install --upgrade pip --quiet
& $Py -m pip install -r (Join-Path $Backend "requirements.txt") --quiet
if (-not $CpuOnly) {
  Write-Host "    Installing NVIDIA CUDA 12 runtime libraries for GPU transcription (cuBLAS 12.9, cuDNN 9)..."
  & $Py -m pip install "nvidia-cublas-cu12==12.9.3.13" "nvidia-cudnn-cu12==9.28.1.4" --quiet
}
Ok "Python packages installed"

# ---------------------------------------------------------------- 4. web UI
Step "Building the web interface"
Push-Location $Web
npm ci --no-audit --no-fund | Out-Host
npm run build | Out-Host
Pop-Location
Ok "UI built to web\out"

# ---------------------------------------------------------------- 5. models
if (-not $SkipModels) {
  Step "Selecting local models for this hardware"
  try { Invoke-RestMethod http://127.0.0.1:11434/api/tags -TimeoutSec 3 | Out-Null } catch {
    Start-Process ollama -ArgumentList "serve" -WindowStyle Hidden; Start-Sleep 4
  }
  $installed = (Invoke-RestMethod http://127.0.0.1:11434/api/tags).models.name
  $rec = (& $Py -c "import sys; sys.path.insert(0, r'$Backend'); from reel_intel import hardware; import json; g=hardware.gpus(); print(json.dumps(hardware.recommended_pulls(g[0]['vram_total_mb'] if g else None)))") | ConvertFrom-Json
  $qwen = $installed | Where-Object { $_ -match "^qwen3(\.\d+)?[:-]" -or $_ -match "^qwen3-vl" }
  if ($qwen) { Ok "Found installed Qwen model(s): $($qwen -join ', ') - Reel Intelligence will auto-select the best fit." }
  $multimodal = $installed | Where-Object { $_ -match "^(qwen3\.[5-9]|qwen3-vl|qwen2\.5vl)" }
  if (-not $multimodal) {
    Write-Host "    Pulling $($rec.text) (Qwen 3.5 is natively multimodal: one model for text + vision)..."
    ollama pull $rec.text | Out-Host
  }
  if (-not ($installed | Where-Object { $_ -match "embed" })) {
    Write-Host "    Pulling $($rec.embed) for semantic search..."
    ollama pull $rec.embed | Out-Host
  }
  Step "Downloading the Whisper model (one-time, ~1.6 GB)"
  $env:PYTHONPATH = $Backend
  & $Py -c "from faster_whisper import WhisperModel; WhisperModel('large-v3-turbo', device='cpu', compute_type='int8'); print('large-v3-turbo ready')"
}

# ---------------------------------------------------------------- 6. self-test
Step "Running self-test"
$env:PYTHONPATH = $Backend
Push-Location $Backend
& $Py -m reel_intel doctor
Pop-Location

Write-Host "`nSetup complete." -ForegroundColor Green
Write-Host "Start the app with:  powershell -ExecutionPolicy Bypass -File scripts\start.ps1"
Write-Host "Your access token:   $(Get-Content (Join-Path $HOME 'ReelIntelligence\access-token.txt'))"
