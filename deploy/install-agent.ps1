param(
  [Parameter(Mandatory = $true)][string]$CoreUrl,
  [Parameter(Mandatory = $true)][string]$DeviceId,
  [Parameter(Mandatory = $true)][string]$AgentToken,
  [Parameter(Mandatory = $true)][string]$SigningSecret,
  [string]$Profile = "standard",
  [int]$AgentPort = 8788,
  [string]$DirectUrl = ""
)

$ErrorActionPreference = "Stop"

$InstallDir = Join-Path $env:LOCALAPPDATA "TarmacAgent"
New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null

$EnvScript = Join-Path $InstallDir "start-agent.ps1"
$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$LocalBin = Join-Path $PSScriptRoot "tarmac-agent.exe"
$CompiledBin = if (Test-Path $LocalBin) { $LocalBin } else { Join-Path $RepoRoot "dist\tarmac-agent.exe" }

Stop-ScheduledTask -TaskName "TarmacAgent" -ErrorAction SilentlyContinue
Get-Process -Name "tarmac-agent" -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue

if (Test-Path $CompiledBin) {
  Copy-Item $CompiledBin (Join-Path $InstallDir "tarmac-agent.exe") -Force
  $RunCmd = "& `"$InstallDir\tarmac-agent.exe`""
} else {
  $BunCmd = (Get-Command bun -ErrorAction Stop).Source
  $Entry = Join-Path $RepoRoot "packages\agent\src\index.ts"
  $RunCmd = "& `"$BunCmd`" `"$Entry`""
}

function ConvertTo-PsSingleQuoted([string]$s) {
  if ($null -eq $s) { return "" }
  return $s.Replace("'", "''")
}

@"
`$env:TARMAC_CORE_URL = '$(ConvertTo-PsSingleQuoted $CoreUrl)'
`$env:TARMAC_DEVICE_ID = '$(ConvertTo-PsSingleQuoted $DeviceId)'
`$env:TARMAC_AGENT_TOKEN = '$(ConvertTo-PsSingleQuoted $AgentToken)'
`$env:TARMAC_SIGNING_SECRET = '$(ConvertTo-PsSingleQuoted $SigningSecret)'
`$env:TARMAC_PROFILE = '$(ConvertTo-PsSingleQuoted $Profile)'
`$env:TARMAC_AGENT_PORT = '$AgentPort'
`$env:TARMAC_DIRECT_URL = '$(ConvertTo-PsSingleQuoted $DirectUrl)'
$RunCmd
"@ | Set-Content -Path $EnvScript -Encoding UTF8

$TaskName = "TarmacAgent"
$Action = New-ScheduledTaskAction -Execute "powershell.exe" -Argument "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$EnvScript`""
$TriggerStartup = New-ScheduledTaskTrigger -AtStartup
$TriggerLogon = New-ScheduledTaskTrigger -AtLogOn
$Settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Days 0) -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)

Register-ScheduledTask -TaskName $TaskName -Action $Action -Trigger @($TriggerStartup, $TriggerLogon) -Settings $Settings -Force | Out-Null
Start-ScheduledTask -TaskName $TaskName
Write-Host "TarmacAgent registered and started via Scheduled Task ($InstallDir)." -ForegroundColor Green
