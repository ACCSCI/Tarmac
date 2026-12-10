param(
  [string]$InstallDir = "",
  [switch]$SkillOnly,
  [switch]$SkipSkill
)

$ErrorActionPreference = "Stop"

function Install-TarmacSkill {
  $AgentsDir = Join-Path $HOME ".agents\skills\tarmac"
  $ClaudeRoot = Join-Path $HOME ".claude\skills"
  $ClaudeDir = Join-Path $ClaudeRoot "tarmac"
  $PagesSkillUrl = "https://accsci.github.io/Tarmac/skill/SKILL.md"
  $RawSkillUrl = "https://raw.githubusercontent.com/ACCSCI/Tarmac/main/docs-site/skill/SKILL.md"

  New-Item -ItemType Directory -Force -Path $AgentsDir | Out-Null
  New-Item -ItemType Directory -Force -Path $ClaudeRoot | Out-Null

  $TargetSkill = Join-Path $AgentsDir "SKILL.md"
  try {
    Invoke-WebRequest -Uri $PagesSkillUrl -OutFile $TargetSkill -UseBasicParsing
  } catch {
    Invoke-WebRequest -Uri $RawSkillUrl -OutFile $TargetSkill -UseBasicParsing
  }

  if (-not (Test-Path $ClaudeDir)) {
    try {
      cmd /c mklink /J "`"$ClaudeDir`"" "`"$AgentsDir`"" | Out-Null
    } catch {
      New-Item -ItemType Directory -Force -Path $ClaudeDir | Out-Null
      Copy-Item $TargetSkill (Join-Path $ClaudeDir "SKILL.md") -Force
    }
    if (-not (Test-Path $ClaudeDir)) {
      New-Item -ItemType Directory -Force -Path $ClaudeDir | Out-Null
      Copy-Item $TargetSkill (Join-Path $ClaudeDir "SKILL.md") -Force
    }
  } else {
    $Item = Get-Item $ClaudeDir -Force
    if (-not ($Item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
      Copy-Item $TargetSkill (Join-Path $ClaudeDir "SKILL.md") -Force
    }
  }

  Write-Host "Installed global Tarmac Agent Skill -> $TargetSkill" -ForegroundColor Green
  Write-Host "Synced Claude Skill directory     -> $ClaudeDir" -ForegroundColor Green
}

if ($SkillOnly) {
  Write-Host ""
  Write-Host "  TARMAC · Global AI Agent Skill Installer" -ForegroundColor Yellow
  Write-Host ""
  Install-TarmacSkill
  Write-Host ""
  return
}

$DefaultDir = Join-Path $HOME ".local"
if (-not $InstallDir) {
  $InstallDir = $DefaultDir
}

$BinDir = Join-Path $InstallDir "bin"
New-Item -ItemType Directory -Force -Path $BinDir | Out-Null

Write-Host ""
Write-Host "  TARMAC · Prebuilt Windows Installer (windows-x64)" -ForegroundColor Yellow
Write-Host "  Install location: $InstallDir" -ForegroundColor Cyan
Write-Host ""

$ZipUrl = "https://github.com/ACCSCI/Tarmac/releases/latest/download/tarmac-windows-x64.zip"
$TmpZip = Join-Path $env:TEMP ("tarmac-windows-x64-" + [guid]::NewGuid().ToString("N") + ".zip")
$TmpExtract = Join-Path $env:TEMP ("tarmac-extract-" + [guid]::NewGuid().ToString("N"))

$Downloaded = $false
try {
  Write-Host "Downloading $ZipUrl..."
  Invoke-WebRequest -Uri $ZipUrl -OutFile $TmpZip -UseBasicParsing
  Expand-Archive -Path $TmpZip -DestinationPath $TmpExtract -Force
  $CliBin = Get-ChildItem -Path $TmpExtract -Recurse -Filter "tarmac.exe" | Select-Object -First 1
  if (-not $CliBin) {
    throw "tarmac.exe not found inside downloaded archive"
  }
  Copy-Item $CliBin.FullName (Join-Path $BinDir "tarmac.exe") -Force
  $AgentBin = Get-ChildItem -Path $TmpExtract -Recurse -Filter "tarmac-agent.exe" | Select-Object -First 1
  if ($AgentBin) {
    Copy-Item $AgentBin.FullName (Join-Path $BinDir "tarmac-agent.exe") -Force
  }
  $Downloaded = $true
} catch {
  Write-Warning "Prebuilt release download unavailable: $($_.Exception.Message)"
} finally {
  Remove-Item $TmpZip -Force -ErrorAction SilentlyContinue
  Remove-Item $TmpExtract -Recurse -Force -ErrorAction SilentlyContinue
}

if (-not $Downloaded) {
  if ((Get-Command bun -ErrorAction SilentlyContinue) -and (Get-Command git -ErrorAction SilentlyContinue)) {
    $SrcDir = Join-Path $env:TEMP ("tarmac-cli-src-" + [guid]::NewGuid().ToString("N"))
    try {
      Write-Host "Falling back to source compile via bun..." -ForegroundColor Yellow
      git clone --depth 1 "https://github.com/ACCSCI/Tarmac.git" $SrcDir
      Push-Location $SrcDir
      bun install
      bun build packages/cli/src/index.ts --compile --outfile (Join-Path $BinDir "tarmac.exe")
      bun build packages/agent/src/index.ts --compile --outfile (Join-Path $BinDir "tarmac-agent.exe")
      Pop-Location
    } finally {
      if ((Get-Location).Path -eq $SrcDir) { Pop-Location }
      Remove-Item $SrcDir -Recurse -Force -ErrorAction SilentlyContinue
    }
  } else {
    throw "Prebuilt download failed and bun/git source fallback is unavailable."
  }
}

$UserPath = [Environment]::GetEnvironmentVariable("Path", "User")
if (-not $UserPath) {
  [Environment]::SetEnvironmentVariable("Path", $BinDir, "User")
  $env:PATH = "$env:PATH;$BinDir"
} elseif ($UserPath -notlike "*$BinDir*") {
  [Environment]::SetEnvironmentVariable("Path", "$UserPath;$BinDir", "User")
  $env:PATH = "$env:PATH;$BinDir"
}

Write-Host ""
Write-Host "Installed tarmac.exe & tarmac-agent.exe to $BinDir" -ForegroundColor Green

if (-not $SkipSkill) {
  Install-TarmacSkill
}

Write-Host ""
Write-Host "Next steps:"
Write-Host "  - Local Mode (zero auth when Tarmac Desktop runs): tarmac auth profiles" -ForegroundColor Cyan
Write-Host "  - Cloud Mode (browser login like cf auth login): tarmac auth login --profile cloud --url https://ops.example.com" -ForegroundColor Yellow
Write-Host ""
