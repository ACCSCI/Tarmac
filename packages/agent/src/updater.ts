import { spawn, spawnSync } from 'node:child_process';
import { chmod, mkdtemp, readdir, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { buildReleaseArchiveUrl, type AgentSelfUpdateRequest } from '@tarmac/shared';

export interface SelfUpdateResult {
  ok: true;
  scheduled: true;
  targetPath: string;
  targetVersion: string;
  downloadUrl?: string;
  detectedVersion?: string;
}

function shQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

function psQuote(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

/** Return true when running from a compiled tarmac-agent binary rather than bun/node dev runtime. */
export function isCompiledAgentBinary(execPath = process.execPath): boolean {
  const name = basename(execPath).toLowerCase();
  return name !== 'bun' && name !== 'bun.exe' && name !== 'node' && name !== 'node.exe';
}

/** Build a detached POSIX shell script that atomically swaps the binary and restarts the service. */
export function buildUnixSwapScript(
  stagedPath: string,
  targetPath: string,
  osPlatform: 'linux' | 'darwin',
  currentPid = process.pid,
  stageRoot = dirname(stagedPath),
): string {
  const targetDir = dirname(targetPath);
  const restartBlock =
    osPlatform === 'darwin'
      ? `UID_NUM="$(id -u)"
PLIST="$HOME/Library/LaunchAgents/com.tarmac.agent.plist"
if launchctl kickstart -k "gui/\${UID_NUM}/com.tarmac.agent" >/dev/null 2>&1; then
  true
elif [ -f "$PLIST" ]; then
  launchctl bootout "gui/\${UID_NUM}" "$PLIST" >/dev/null 2>&1 || true
  launchctl bootstrap "gui/\${UID_NUM}" "$PLIST" >/dev/null 2>&1 || launchctl load -w "$PLIST" >/dev/null 2>&1 || true
else
  kill "$OLD_PID" >/dev/null 2>&1 || true
  sleep 1
  nohup "$TARGET" >/dev/null 2>&1 &
fi`
      : `if command -v systemctl >/dev/null 2>&1 && { $SUDO systemctl is-enabled tarmac-agent >/dev/null 2>&1 || [ -f /etc/systemd/system/tarmac-agent.service ]; }; then
  $SUDO systemctl restart tarmac-agent
elif command -v systemctl >/dev/null 2>&1 && { systemctl --user is-enabled tarmac-agent >/dev/null 2>&1 || [ -f "$HOME/.config/systemd/user/tarmac-agent.service" ]; }; then
  systemctl --user restart tarmac-agent
else
  kill "$OLD_PID" >/dev/null 2>&1 || true
  sleep 1
  nohup "$TARGET" >/dev/null 2>&1 &
fi`;

  return `#!/usr/bin/env bash
set -euo pipefail
STAGED=${shQuote(stagedPath)}
TARGET=${shQuote(targetPath)}
TARGET_DIR=${shQuote(targetDir)}
STAGE_ROOT=${shQuote(stageRoot)}
OLD_PID=${Math.trunc(currentPid)}

sleep 1
SUDO=""
if [ ! -w "$TARGET_DIR" ]; then
  if command -v sudo >/dev/null 2>&1; then
    SUDO="sudo -n"
  else
    echo "Target directory is not writable and sudo is unavailable: $TARGET_DIR" >&2
    exit 1
  fi
fi

$SUDO cp "$STAGED" "\${TARGET}.new"
$SUDO chmod 755 "\${TARGET}.new"
$SUDO mv -f "\${TARGET}.new" "$TARGET"

${restartBlock}

rm -rf "$STAGE_ROOT" >/dev/null 2>&1 || true
`;
}

/** Build a detached Windows PowerShell script that stops TarmacAgent, swaps tarmac-agent.exe, and restarts. */
export function buildWindowsSwapScript(
  stagedPath: string,
  targetPath: string,
  currentPid = process.pid,
  stageRoot = dirname(stagedPath),
): string {
  return `$ErrorActionPreference = 'Stop'
$Staged = ${psQuote(stagedPath)}
$Target = ${psQuote(targetPath)}
$StageRoot = ${psQuote(stageRoot)}
$OldPid = ${Math.trunc(currentPid)}

Start-Sleep -Seconds 2
Stop-ScheduledTask -TaskName 'TarmacAgent' -ErrorAction SilentlyContinue
if ($OldPid -gt 0) {
  Stop-Process -Id $OldPid -Force -ErrorAction SilentlyContinue
}

$Copied = $false
for ($i = 0; $i -lt 15; $i++) {
  try {
    Copy-Item -LiteralPath $Staged -Destination $Target -Force
    $Copied = $true
    break
  } catch {
    Start-Sleep -Seconds 1
  }
}
if (-not $Copied) {
  throw "Failed to overwrite $Target after waiting for file unlock"
}

$Task = Get-ScheduledTask -TaskName 'TarmacAgent' -ErrorAction SilentlyContinue
$StartScript = Join-Path (Split-Path -Parent $Target) 'start-agent.ps1'
if ($Task) {
  Start-ScheduledTask -TaskName 'TarmacAgent'
} elseif (Test-Path $StartScript) {
  Start-Process -FilePath 'powershell.exe' -ArgumentList @('-NoProfile', '-WindowStyle', 'Hidden', '-ExecutionPolicy', 'Bypass', '-File', $StartScript) -WindowStyle Hidden
} else {
  Start-Process -FilePath $Target -WindowStyle Hidden
}

Remove-Item -LiteralPath $StageRoot -Recurse -Force -ErrorAction SilentlyContinue
`;
}

async function findBinaryRecursive(dir: string, targetNames: string[]): Promise<string | null> {
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isFile() && targetNames.includes(entry.name)) {
      return full;
    }
    if (entry.isDirectory()) {
      const nested = await findBinaryRecursive(full, targetNames);
      if (nested) return nested;
    }
  }
  return null;
}

function probeBinaryVersion(binaryPath: string): string | undefined {
  try {
    const res = spawnSync(binaryPath, ['--version'], {
      timeout: 5000,
      encoding: 'utf8',
      windowsHide: true,
    });
    if (res.status === 0 && typeof res.stdout === 'string') {
      const match = /tarmac-agent\s+([^\s]+)/i.exec(res.stdout.trim());
      return match?.[1] ?? (res.stdout.trim() || undefined);
    }
  } catch {
    // Best-effort version probe only
  }
  return undefined;
}

/** Download/stage the replacement tarmac-agent binary and schedule a detached swap + restart. */
export async function scheduleAgentSelfUpdate(
  request: AgentSelfUpdateRequest,
  deps: { execPath?: string; platform?: NodeJS.Platform; arch?: string } = {},
): Promise<SelfUpdateResult> {
  const targetPath = deps.execPath ?? process.execPath;
  const platform = deps.platform ?? process.platform;
  const arch = deps.arch ?? process.arch;

  if (!isCompiledAgentBinary(targetPath)) {
    throw new Error(
      `Self-update requires running compiled tarmac-agent binary (current runtime: ${basename(targetPath)})`,
    );
  }

  const targetVersion = request.targetVersion?.trim() || 'latest';
  let downloadUrl = request.downloadUrl?.trim();
  const stageDir = await mkdtemp(join(tmpdir(), 'tarmac-agent-upgrade-'));
  const expectedBinName = platform === 'win32' ? 'tarmac-agent.exe' : 'tarmac-agent';
  let stagedBinary = request.stagedBinaryPath?.trim();

  if (!stagedBinary) {
    if (!downloadUrl) {
      downloadUrl = buildReleaseArchiveUrl(platform, arch, targetVersion) ?? undefined;
      if (!downloadUrl) {
        throw new Error(`No release archive mapping for ${platform}/${arch}`);
      }
    }

    const parsedUrl = new URL(downloadUrl);
    if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
      throw new Error('downloadUrl must use http or https protocol');
    }

    const res = await fetch(downloadUrl, { redirect: 'follow' });
    if (!res.ok) {
      throw new Error(`Failed to download ${downloadUrl}: HTTP ${res.status}`);
    }
    const archiveBytes = new Uint8Array(await res.arrayBuffer());
    const isZip = downloadUrl.toLowerCase().endsWith('.zip') || platform === 'win32';
    const archivePath = join(stageDir, isZip ? 'tarmac-agent.zip' : 'tarmac-agent.tar.gz');
    await writeFile(archivePath, archiveBytes);

    const extractDir = join(stageDir, 'extracted');
    if (platform === 'win32' && isZip) {
      const ps = `Expand-Archive -LiteralPath ${psQuote(archivePath)} -DestinationPath ${psQuote(extractDir)} -Force`;
      const extRes = spawnSync('powershell', ['-NoProfile', '-Command', ps], {
        encoding: 'utf8',
        windowsHide: true,
      });
      if (extRes.status !== 0) {
        throw new Error(`Failed to extract release zip: ${extRes.stderr || extRes.stdout}`.trim());
      }
    } else {
      const mkdirRes = spawnSync('mkdir', ['-p', extractDir]);
      if (mkdirRes.status !== 0) {
        throw new Error('Failed to create extraction directory');
      }
      const tarRes = spawnSync('tar', ['-xzf', archivePath, '-C', extractDir], {
        encoding: 'utf8',
      });
      if (tarRes.status !== 0) {
        throw new Error(`Failed to extract tar.gz: ${tarRes.stderr || tarRes.stdout}`.trim());
      }
    }

    const found = await findBinaryRecursive(extractDir, [expectedBinName]);
    if (!found) {
      throw new Error(`${expectedBinName} not found inside downloaded release archive`);
    }
    stagedBinary = found;
  }

  const info = await stat(stagedBinary).catch(() => null);
  if (!info || !info.isFile()) {
    throw new Error(`Staged agent binary not found: ${stagedBinary}`);
  }
  const minBytes = request.stagedBinaryPath ? 1 : 100_000;
  if (info.size < minBytes) {
    throw new Error(`Staged agent binary looks invalid or truncated (${info.size} bytes)`);
  }

  if (platform !== 'win32') {
    await chmod(stagedBinary, 0o755);
  }

  const detectedVersion = request.stagedBinaryPath ? undefined : probeBinaryVersion(stagedBinary);

  if (platform === 'win32') {
    const scriptPath = join(stageDir, 'swap-agent.ps1');
    await writeFile(
      scriptPath,
      buildWindowsSwapScript(stagedBinary, targetPath, process.pid, stageDir),
      'utf8',
    );
    const child = spawn(
      'powershell.exe',
      ['-NoProfile', '-WindowStyle', 'Hidden', '-ExecutionPolicy', 'Bypass', '-File', scriptPath],
      { detached: true, stdio: 'ignore', windowsHide: true },
    );
    child.unref();
  } else {
    const osName: 'linux' | 'darwin' = platform === 'darwin' ? 'darwin' : 'linux';
    const scriptPath = join(stageDir, 'swap-agent.sh');
    await writeFile(
      scriptPath,
      buildUnixSwapScript(stagedBinary, targetPath, osName, process.pid, stageDir),
      'utf8',
    );
    await chmod(scriptPath, 0o755);
    const child = spawn('bash', [scriptPath], {
      detached: true,
      stdio: 'ignore',
    });
    child.unref();
  }

  return {
    ok: true,
    scheduled: true,
    targetPath,
    targetVersion,
    ...(downloadUrl ? { downloadUrl } : {}),
    ...(detectedVersion ? { detectedVersion } : {}),
  };
}
