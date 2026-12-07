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

$BinDir = Join-Path $InstallDir "bin"
New-Item -ItemType Directory -Force -Path $BinDir | Out-Null

Write-Host ""
Write-Host "  TARMAC · Prebuilt Windows Installer (windows-x64)" -ForegroundColor Yellow
Write-Host "  Install location: $InstallDir" -ForegroundColor Cyan
Write-Host ""

$ZipUrl = "https://github.com/ACCSCI/Tarmac/releases/latest/download/tarmac-windows-x64.zip"
$TmpZip = Join-Path $env:TEMP "tarmac-windows-x64.zip"
$TmpExtract = Join-Path $env:TEMP "tarmac-extract-$(Get-Random)"

try {
  Write-Host "Downloading $ZipUrl..."
  Invoke-WebRequest -Uri $ZipUrl -OutFile $TmpZip -UseBasicParsing
  Expand-Archive -Path $TmpZip -DestinationPath $TmpExtract -Force
  Copy-Item (Join-Path $TmpExtract "tarmac.exe") (Join-Path $BinDir "tarmac.exe") -Force
  Copy-Item (Join-Path $TmpExtract "tarmac-agent.exe") (Join-Path $BinDir "tarmac-agent.exe") -Force
} finally {
  Remove-Item $TmpZip -Force -ErrorAction SilentlyContinue
  Remove-Item $TmpExtract -Recurse -Force -ErrorAction SilentlyContinue
}

$UserPath = [Environment]::GetEnvironmentVariable("Path", "User")
if ($UserPath -notlike "*$BinDir*") {
  [Environment]::SetEnvironmentVariable("Path", "$UserPath;$BinDir", "User")
  $env:PATH = "$env:PATH;$BinDir"
}

Write-Host ""
Write-Host "Installed tarmac.exe & tarmac-agent.exe to $BinDir" -ForegroundColor Green
Write-Host "Next step (browser login like cf auth login):"
Write-Host "  tarmac auth login --url https://your-tarmac-domain" -ForegroundColor Yellow
Write-Host ""
