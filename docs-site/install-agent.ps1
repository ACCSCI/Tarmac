param(
  [Parameter(Mandatory = $true)][string]$CoreUrl,
  [Parameter(Mandatory = $true)][string]$DeviceId,
  [Parameter(Mandatory = $true)][string]$AgentToken,
  [Parameter(Mandatory = $true)][string]$SigningSecret,
  [string]$Profile = "standard",
  [int]$AgentPort = 8788,
  [string]$DirectUrl = "",
  [switch]$AllowPublic
)

$ErrorActionPreference = "Stop"

$InstallDir = Join-Path $env:LOCALAPPDATA "TarmacAgent"
New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null

$ExePath = Join-Path $InstallDir "tarmac-agent.exe"
$LocalAgentExe = if ($PSScriptRoot) { Join-Path $PSScriptRoot "tarmac-agent.exe" } else { "" }
$ZipUrl = "https://github.com/ACCSCI/Tarmac/releases/latest/download/tarmac-windows-x64.zip"
$TmpZip = Join-Path $env:TEMP ("tarmac-agent-win-" + [guid]::NewGuid().ToString("N") + ".zip")
$TmpExt = Join-Path $env:TEMP ("tarmac-agent-ext-" + [guid]::NewGuid().ToString("N"))

Write-Host ""
Write-Host "  TARMAC AGENT · Windows Installer" -ForegroundColor Yellow
Write-Host "  Device: $DeviceId -> $CoreUrl" -ForegroundColor Cyan
Write-Host ""

$Downloaded = $false
if ($LocalAgentExe -and (Test-Path $LocalAgentExe)) {
  Stop-ScheduledTask -TaskName "TarmacAgent" -ErrorAction SilentlyContinue
  Get-Process -Name "tarmac-agent" -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
  Copy-Item $LocalAgentExe $ExePath -Force
  $Downloaded = $true
} elseif (Test-Path ".\tarmac-agent.exe") {
  Stop-ScheduledTask -TaskName "TarmacAgent" -ErrorAction SilentlyContinue
  Get-Process -Name "tarmac-agent" -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
  Copy-Item ".\tarmac-agent.exe" $ExePath -Force
  $Downloaded = $true
}

if (-not $Downloaded) {
  try {
    Write-Host "Downloading $ZipUrl..."
    Invoke-WebRequest -Uri $ZipUrl -OutFile $TmpZip -UseBasicParsing
    Expand-Archive -Path $TmpZip -DestinationPath $TmpExt -Force
    $AgentBin = Get-ChildItem -Path $TmpExt -Recurse -Filter "tarmac-agent.exe" | Select-Object -First 1
    if ($AgentBin) {
      Stop-ScheduledTask -TaskName "TarmacAgent" -ErrorAction SilentlyContinue
      Get-Process -Name "tarmac-agent" -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
      Copy-Item $AgentBin.FullName $ExePath -Force
      $Downloaded = $true
    }
  } catch {
    Write-Warning "Prebuilt release download unavailable: $($_.Exception.Message)"
  } finally {
    Remove-Item $TmpZip -Force -ErrorAction SilentlyContinue
    Remove-Item $TmpExt -Recurse -Force -ErrorAction SilentlyContinue
  }
}

if (-not $Downloaded -and -not (Test-Path $ExePath)) {
  if ((Get-Command bun -ErrorAction SilentlyContinue) -and (Get-Command git -ErrorAction SilentlyContinue)) {
    $SrcDir = Join-Path $env:TEMP ("tarmac-src-" + [guid]::NewGuid().ToString("N"))
    try {
      Write-Host "Falling back to source compile via bun..." -ForegroundColor Yellow
      git clone --depth 1 "https://github.com/ACCSCI/Tarmac.git" $SrcDir
      Push-Location $SrcDir
      bun install
      bun build packages/agent/src/index.ts --compile --outfile $ExePath
      Pop-Location
    } finally {
      if ((Get-Location).Path -eq $SrcDir) { Pop-Location }
      Remove-Item $SrcDir -Recurse -Force -ErrorAction SilentlyContinue
    }
  } else {
    throw "Failed to download prebuilt tarmac-agent.exe and bun/git fallback is unavailable."
  }
}

function ConvertTo-PsSingleQuoted([string]$s) {
  if ($null -eq $s) { return "" }
  return $s.Replace("'", "''")
}

$EnvScript = Join-Path $InstallDir "start-agent.ps1"
$ScriptBody = @"
`$env:TARMAC_CORE_URL = '$(ConvertTo-PsSingleQuoted $CoreUrl)'
`$env:TARMAC_DEVICE_ID = '$(ConvertTo-PsSingleQuoted $DeviceId)'
`$env:TARMAC_AGENT_TOKEN = '$(ConvertTo-PsSingleQuoted $AgentToken)'
`$env:TARMAC_SIGNING_SECRET = '$(ConvertTo-PsSingleQuoted $SigningSecret)'
`$env:TARMAC_PROFILE = '$(ConvertTo-PsSingleQuoted $Profile)'
`$env:TARMAC_AGENT_PORT = '$AgentPort'
`$env:TARMAC_DIRECT_URL = '$(ConvertTo-PsSingleQuoted $DirectUrl)'
`$SelfDir = Split-Path -Parent `$MyInvocation.MyCommand.Path
& "`$SelfDir\tarmac-agent.exe" 1>> "`$SelfDir\agent.log" 2>> "`$SelfDir\agent.err.log"
"@
Set-Content -Path $EnvScript -Value $ScriptBody -Encoding UTF8

$IsAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole(
  [Security.Principal.WindowsBuiltInRole]::Administrator
)

if ($IsAdmin) {
  try {
    $RuleName = "TarmacAgent-$AgentPort"
    Get-NetFirewallRule -DisplayName $RuleName -ErrorAction SilentlyContinue | Remove-NetFirewallRule -ErrorAction SilentlyContinue
    $RemoteRange = if ($AllowPublic) { "Any" } else { @("LocalSubnet", "100.64.0.0/10") }
    New-NetFirewallRule -DisplayName $RuleName -Direction Inbound -Protocol TCP -LocalPort $AgentPort -RemoteAddress $RemoteRange -Action Allow -Profile Any | Out-Null
    Write-Host "Configured Windows Firewall rule $RuleName (TCP $AgentPort)" -ForegroundColor Green
  } catch {
    Write-Warning "Could not update firewall rule automatically: $($_.Exception.Message)"
  }
} else {
  Write-Warning "Not running as Administrator; if another PC cannot reach port $AgentPort, run an elevated shell or open TCP $AgentPort in Windows Firewall."
}

Stop-ScheduledTask -TaskName "TarmacAgent" -ErrorAction SilentlyContinue
Get-Process -Name "tarmac-agent" -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue

$Action = New-ScheduledTaskAction -Execute "powershell.exe" -Argument "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$EnvScript`""
$Settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Days 0) -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)

$Registered = $false
if ($IsAdmin) {
  try {
    $TriggerStartup = New-ScheduledTaskTrigger -AtStartup
    $TriggerLogon = New-ScheduledTaskTrigger -AtLogOn
    $Principal = New-ScheduledTaskPrincipal -UserId $env:USERNAME -LogonType S4U -RunLevel Highest
    Register-ScheduledTask -TaskName "TarmacAgent" -Action $Action -Trigger @($TriggerStartup, $TriggerLogon) -Principal $Principal -Settings $Settings -Force | Out-Null
    $Registered = $true
  } catch {
    Write-Warning "S4U task registration failed, falling back to interactive logon trigger: $($_.Exception.Message)"
  }
}
if (-not $Registered) {
  $TriggerLogon = New-ScheduledTaskTrigger -AtLogOn
  Register-ScheduledTask -TaskName "TarmacAgent" -Action $Action -Trigger $TriggerLogon -Settings $Settings -Force | Out-Null
}

Start-ScheduledTask -TaskName "TarmacAgent"
Start-Sleep -Seconds 2
Write-Host "TarmacAgent installed and started ($InstallDir)." -ForegroundColor Green
