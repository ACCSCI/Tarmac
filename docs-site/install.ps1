param(
  [string]$InstallDir = ""
)

$ErrorActionPreference = "Stop"

$DefaultDir = Join-Path $env:LOCALAPPDATA "Tarmac"
if (-not $InstallDir) {
  if ([Environment]::UserInteractive) {
    $inputDir = Read-Host "Install location (press Enter for default: $DefaultDir)"
    $InstallDir = if ($inputDir.Trim()) { $inputDir.Trim() } else { $DefaultDir }
  } else {
    $InstallDir = $DefaultDir
  }
}

Write-Host ""
Write-Host "  TARMAC · Fleet & Agent Control Plane Installer" -ForegroundColor Yellow
Write-Host "  Install location: $InstallDir" -ForegroundColor Cyan
Write-Host ""

if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
  throw "git is required. Please install Git for Windows first."
}

if (-not (Get-Command bun -ErrorAction SilentlyContinue)) {
  Write-Host "Installing Bun runtime..."
  irm https://bun.sh/install.ps1 | iex
  $env:PATH = "$env:USERPROFILE\.bun\bin;$env:PATH"
}

$Parent = Split-Path -Parent $InstallDir
if ($Parent -and -not (Test-Path $Parent)) {
  New-Item -ItemType Directory -Force -Path $Parent | Out-Null
}

if (Test-Path (Join-Path $InstallDir ".git")) {
  Write-Host "Updating existing installation..."
  git -C $InstallDir pull --ff-only
} else {
  Write-Host "Cloning Tarmac into $InstallDir..."
  git clone --depth 1 "https://github.com/ACCSCI/Tarmac.git" $InstallDir
}

Push-Location $InstallDir
try {
  Write-Host "Installing dependencies..."
  bun install

  $BinDir = Join-Path $InstallDir "bin"
  New-Item -ItemType Directory -Force -Path $BinDir | Out-Null

  Write-Host "Compiling tarmac.exe & tarmac-agent.exe..."
  bun build packages/cli/src/index.ts --compile --outfile (Join-Path $BinDir "tarmac.exe")
  bun build packages/agent/src/index.ts --compile --outfile (Join-Path $BinDir "tarmac-agent.exe")

  $UserPath = [Environment]::GetEnvironmentVariable("Path", "User")
  if ($UserPath -notlike "*$BinDir*") {
    [Environment]::SetEnvironmentVariable("Path", "$UserPath;$BinDir", "User")
    $env:PATH = "$env:PATH;$BinDir"
  }
} finally {
  Pop-Location
}

Write-Host ""
Write-Host "Installed tarmac.exe & tarmac-agent.exe to $InstallDir\bin" -ForegroundColor Green
Write-Host "Next step (browser login like cf auth login):"
Write-Host "  tarmac auth login --url https://your-tarmac-domain" -ForegroundColor Yellow
Write-Host ""
