import os from 'node:os';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import type {
  AccessEndpoint,
  DiskUsage,
  GpuUsage,
  HardwareInfo,
  MetricsSnapshot,
  PortEntry,
  RuntimeCapability,
} from '@tarmac/shared';

interface CpuTimes {
  idle: number;
  total: number;
}

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function readCpuTimes(): CpuTimes {
  let idle = 0;
  let total = 0;
  for (const cpu of os.cpus()) {
    const t = cpu.times;
    idle += t.idle;
    total += t.user + t.nice + t.sys + t.idle + t.irq;
  }
  return { idle, total };
}

let previousCpuTimes: CpuTimes = readCpuTimes();

function clampPercent(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(100, Math.max(0, Math.round(value * 100) / 100));
}

function runCommand(
  command: string,
  timeoutMs = 5000,
): { ok: boolean; stdout: string; stderr: string } {
  try {
    const result = spawnSync(command, {
      shell: true,
      encoding: 'utf8',
      timeout: timeoutMs,
      windowsHide: true,
      maxBuffer: 8 * 1024 * 1024,
    });
    return {
      ok: result.status === 0,
      stdout: result.stdout ?? '',
      stderr: result.stderr ?? '',
    };
  } catch (error) {
    return {
      ok: false,
      stdout: '',
      stderr: error instanceof Error ? error.message : String(error),
    };
  }
}

function runPowerShellUtf8(
  script: string,
  timeoutMs = 5000,
): { ok: boolean; stdout: string; stderr: string } {
  try {
    const fullScript =
      `[Console]::OutputEncoding = [System.Text.Encoding]::UTF8\n` +
      `$OutputEncoding = [System.Text.Encoding]::UTF8\n` +
      script;
    const encoded = Buffer.from(fullScript, 'utf16le').toString('base64');
    const result = spawnSync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
      {
        encoding: 'utf8',
        timeout: timeoutMs,
        windowsHide: true,
        maxBuffer: 8 * 1024 * 1024,
      },
    );
    return {
      ok: result.status === 0,
      stdout: (result.stdout ?? '').replace(/^\uFEFF/, ''),
      stderr: (result.stderr ?? '').replace(/^\uFEFF/, ''),
    };
  } catch (error) {
    return {
      ok: false,
      stdout: '',
      stderr: error instanceof Error ? error.message : String(error),
    };
  }
}

function firstLine(text: string): string | undefined {
  const line = text
    .split(/\r?\n/)
    .map((entry) => entry.trim())
    .find((entry) => entry.length > 0);
  return line ? line.slice(0, 200) : undefined;
}

// ---- Disk usage ----

const IGNORED_UNIX_FS_TYPES = new Set([
  'tmpfs',
  'devtmpfs',
  'overlay',
  'overlayfs',
  'squashfs',
  'efivarfs',
  'proc',
  'sysfs',
  'cgroup',
  'cgroup2',
  'devpts',
  'mqueue',
  'hugetlbfs',
  'nsfs',
  'autofs',
  'tracefs',
  'debugfs',
  'pstore',
  'rpc_pipefs',
  'fuse.lxcfs',
  'devfs',
  'map',
]);

const IGNORED_UNIX_MOUNT_PREFIXES = [
  '/var/lib/docker/',
  '/var/lib/containerd/',
  '/var/lib/kubelet/',
  '/snap/',
  '/System/Volumes/VM',
  '/System/Volumes/Preboot',
  '/System/Volumes/Update',
  '/System/Volumes/xarts',
  '/System/Volumes/iSCPreboot',
  '/System/Volumes/Hardware',
];

const IGNORED_UNIX_MOUNT_ROOTS = ['/run', '/dev', '/sys', '/proc'];

function isIgnoredUnixDisk(mount: string, fsType?: string): boolean {
  if (fsType && IGNORED_UNIX_FS_TYPES.has(fsType.toLowerCase())) {
    return true;
  }
  for (const prefix of IGNORED_UNIX_MOUNT_PREFIXES) {
    if (mount.startsWith(prefix)) return true;
  }
  for (const root of IGNORED_UNIX_MOUNT_ROOTS) {
    if (mount === root || mount.startsWith(`${root}/`)) return true;
  }
  return false;
}

export function parseUnixDiskOutput(output: string): DiskUsage[] {
  const disks: DiskUsage[] = [];
  const seenMounts = new Set<string>();
  const lines = output.split(/\r?\n/);
  const header = lines[0]?.trim() ?? '';
  const hasTypeColumn = /^filesystem\s+type\b/i.test(header);
  const numOffset = hasTypeColumn ? 1 : 0;

  for (const line of lines.slice(1)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const parts = trimmed.split(/\s+/);
    if (parts.length < 6 + numOffset) continue;

    const fsType = hasTypeColumn ? parts[1] : undefined;
    const blocks = Number(parts[1 + numOffset]);
    const used = Number(parts[2 + numOffset]);
    const available = Number(parts[3 + numOffset]);
    if (!Number.isFinite(blocks) || !Number.isFinite(used) || !Number.isFinite(available)) {
      continue;
    }
    const mount = parts.slice(5 + numOffset).join(' ') || parts[5 + numOffset];
    if (!mount) continue;
    if (isIgnoredUnixDisk(mount, fsType)) continue;
    if (seenMounts.has(mount)) continue;

    const totalBytes = blocks * 1024;
    if (totalBytes <= 0) continue;
    const capPart = parts[4 + numOffset];
    const usedPercent =
      capPart && capPart.endsWith('%')
        ? clampPercent(Number.parseFloat(capPart))
        : clampPercent((used / blocks) * 100);
    seenMounts.add(mount);
    disks.push({
      mount,
      ...(fsType ? { fsType } : {}),
      totalBytes,
      usedBytes: used * 1024,
      freeBytes: available * 1024,
      usedPercent,
    });
  }

  disks.sort((a, b) => {
    if (a.mount === '/') return -1;
    if (b.mount === '/') return 1;
    return a.mount.localeCompare(b.mount);
  });
  return disks;
}

function parseWindowsDiskOutput(output: string): DiskUsage[] {
  const trimmed = output.trim();
  if (!trimmed) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return [];
  }
  const entries = Array.isArray(parsed) ? parsed : [parsed];
  const disks: DiskUsage[] = [];
  for (const entry of entries) {
    if (!entry || typeof entry !== 'object') continue;
    const record = entry as Record<string, unknown>;
    const mount =
      typeof record.DeviceID === 'string'
        ? record.DeviceID
        : typeof record.Name === 'string'
          ? record.Name
          : undefined;
    const fsType = typeof record.FileSystem === 'string' ? record.FileSystem : undefined;
    let totalBytes = Number(record.Size);
    let freeBytes = Number(record.FreeSpace);
    let usedBytes = Number(record.Used);

    if (!Number.isFinite(totalBytes) || totalBytes <= 0) {
      if (Number.isFinite(usedBytes) && Number.isFinite(freeBytes)) {
        totalBytes = usedBytes + freeBytes;
      }
    }
    if (!Number.isFinite(freeBytes)) freeBytes = totalBytes - usedBytes;
    if (!Number.isFinite(usedBytes)) usedBytes = totalBytes - freeBytes;
    if (!mount || !Number.isFinite(totalBytes) || totalBytes <= 0) continue;
    if (!Number.isFinite(usedBytes) || usedBytes < 0) usedBytes = 0;
    if (!Number.isFinite(freeBytes) || freeBytes < 0) freeBytes = 0;

    const normalizedMount = mount.endsWith(':') ? `${mount}\\` : mount;
    disks.push({
      mount: normalizedMount,
      fsType,
      totalBytes,
      usedBytes,
      freeBytes,
      usedPercent: clampPercent((usedBytes / totalBytes) * 100),
    });
  }
  return disks;
}

export function collectDisks(): DiskUsage[] {
  if (process.platform === 'win32') {
    const cim = runPowerShellUtf8(
      `Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=3' | Select-Object DeviceID,FileSystem,Size,FreeSpace | ConvertTo-Json -Compress`,
      10000,
    );
    if (cim.ok && cim.stdout.trim()) {
      const disks = parseWindowsDiskOutput(cim.stdout);
      if (disks.length > 0) return disks;
    }
    const psDrive = runPowerShellUtf8(
      `Get-PSDrive -PSProvider FileSystem | Select-Object Name,Used,Free | ConvertTo-Json -Compress`,
      10000,
    );
    if (psDrive.ok && psDrive.stdout.trim()) {
      return parseWindowsDiskOutput(psDrive.stdout);
    }
    return [];
  }

  const dfWithType = runCommand('df -kPT', 8000);
  if (dfWithType.ok && dfWithType.stdout.trim()) {
    const disks = parseUnixDiskOutput(dfWithType.stdout);
    if (disks.length > 0) return disks;
  }

  const df = runCommand('df -kP', 8000);
  if (df.ok && df.stdout.trim()) {
    return parseUnixDiskOutput(df.stdout);
  }
  return [];
}

// ---- GPU usage ----

const NVIDIA_SMI_QUERY =
  'nvidia-smi --query-gpu=index,name,memory.total,memory.used,memory.free,utilization.gpu,temperature.gpu --format=csv,noheader,nounits';

function parseMetricNumber(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const cleaned = value.trim().replace(/^\[/, '').replace(/\]$/, '');
  if (!cleaned || /^n\/?a$/i.test(cleaned)) return undefined;
  const parsed = Number(cleaned);
  return Number.isFinite(parsed) ? parsed : undefined;
}

export function parseNvidiaSmiOutput(output: string): GpuUsage[] {
  const gpus: GpuUsage[] = [];
  for (const line of output.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const parts = trimmed.split(',').map((part) => part.trim());
    if (parts.length < 5) continue;

    const index = Number(parts[0]);
    if (!Number.isInteger(index) || index < 0) continue;

    const memoryTotalMb = parseMetricNumber(parts[2]);
    if (memoryTotalMb === undefined) continue;

    const name = parts[1] && parts[1].length > 0 ? parts[1] : `GPU ${index}`;
    const memoryUsedMb = parseMetricNumber(parts[3]) ?? 0;
    const memoryFreeMb = parseMetricNumber(parts[4]) ?? 0;
    const utilization = parseMetricNumber(parts[5]);
    const temperatureC = parseMetricNumber(parts[6]);

    gpus.push({
      index,
      name,
      memoryTotalMb,
      memoryUsedMb: Math.max(0, memoryUsedMb),
      memoryFreeMb: Math.max(0, memoryFreeMb),
      ...(utilization !== undefined
        ? { utilizationPercent: clampPercent(utilization) }
        : {}),
      ...(temperatureC !== undefined ? { temperatureC } : {}),
    });
  }
  return gpus;
}

export function collectGpus(): GpuUsage[] {
  try {
    const result = runCommand(NVIDIA_SMI_QUERY, 5000);
    if (!result.ok || !result.stdout.trim()) return [];
    return parseNvidiaSmiOutput(result.stdout);
  } catch {
    return [];
  }
}

// ---- Hardware & OS model info (cached once per process) ----

let cachedHardware: HardwareInfo | null = null;

const PLACEHOLDER_HW_PATTERN =
  /to be filled|default string|system product name|system manufacturer|base board|o\.e\.m\.|not specified|not applicable|invalid|^none$|^n\/a$|^unknown$/i;

function isPlaceholderHardwareValue(value?: string): boolean {
  const cleaned = value?.replace(/\s+/g, ' ').trim();
  if (!cleaned) return true;
  return PLACEHOLDER_HW_PATTERN.test(cleaned);
}

function cleanHardwareValue(value?: string): string | undefined {
  const cleaned = value?.replace(/\0/g, '').replace(/\s+/g, ' ').trim();
  if (!cleaned || isPlaceholderHardwareValue(cleaned)) return undefined;
  return cleaned;
}

function combineVendorModel(vendor?: string, product?: string): string | undefined {
  const v = cleanHardwareValue(vendor);
  const p = cleanHardwareValue(product);
  if (p && v && !p.toLowerCase().includes(v.toLowerCase())) {
    return `${v} ${p}`;
  }
  return p ?? v;
}

function readTrimmedFile(filePath: string): string | undefined {
  try {
    const text = readFileSync(filePath, 'utf8').replace(/\0/g, '').trim();
    if (!text) return undefined;
    return text;
  } catch {
    return undefined;
  }
}

export function parseLinuxCpuInfo(content: string): string | undefined {
  for (const field of ['model name', 'Hardware', 'Processor', 'cpu model']) {
    const regex = new RegExp(`^${field}\\s*:\\s*(.+)$`, 'mi');
    const match = regex.exec(content);
    const cleaned = cleanHardwareValue(match?.[1]);
    if (cleaned) return cleaned;
  }
  return undefined;
}

export function parseWindowsHardwareOutput(output: string): {
  osPretty?: string;
  machineModel?: string;
  cpuModel?: string;
} {
  const cleaned = output.replace(/^\uFEFF/, '').trim();
  if (!cleaned) return {};
  const [caption, csModel, bbModel, psCpu] = cleaned.split('|');
  const osPretty = caption?.trim() || undefined;
  const machineModel = cleanHardwareValue(csModel) ?? cleanHardwareValue(bbModel);
  const cpuModel = cleanHardwareValue(psCpu);
  return {
    ...(osPretty ? { osPretty } : {}),
    ...(machineModel ? { machineModel } : {}),
    ...(cpuModel ? { cpuModel } : {}),
  };
}

export function resetHardwareCache(): void {
  cachedHardware = null;
}

export function collectHardwareInfo(): HardwareInfo {
  if (cachedHardware) return cachedHardware;

  const cpus = os.cpus();
  let cpuModel = cleanHardwareValue(cpus[0]?.model);
  const cpuCores = cpus.length > 0 ? cpus.length : undefined;

  let osPretty: string | undefined;
  let machineModel: string | undefined;

  if (process.platform === 'linux') {
    const osRelease = readTrimmedFile('/etc/os-release');
    if (osRelease) {
      const pretty = /^PRETTY_NAME="?([^"\n]+)"?/m.exec(osRelease)?.[1]?.trim();
      if (pretty) {
        osPretty = pretty;
      } else {
        const name = /^NAME="?([^"\n]+)"?/m.exec(osRelease)?.[1]?.trim();
        const ver = /^VERSION_ID="?([^"\n]+)"?/m.exec(osRelease)?.[1]?.trim();
        if (name) osPretty = ver ? `${name} ${ver}` : name;
      }
    }
    if (!cpuModel) {
      const cpuInfo = readTrimmedFile('/proc/cpuinfo');
      if (cpuInfo) cpuModel = parseLinuxCpuInfo(cpuInfo);
    }
    machineModel =
      combineVendorModel(
        readTrimmedFile('/sys/devices/virtual/dmi/id/sys_vendor'),
        readTrimmedFile('/sys/devices/virtual/dmi/id/product_name'),
      ) ??
      combineVendorModel(
        readTrimmedFile('/sys/devices/virtual/dmi/id/board_vendor'),
        readTrimmedFile('/sys/devices/virtual/dmi/id/board_name'),
      ) ??
      cleanHardwareValue(readTrimmedFile('/proc/device-tree/model'));
  } else if (process.platform === 'win32') {
    const ps = runPowerShellUtf8(
      [
        '$os = (Get-CimInstance Win32_OperatingSystem | Select-Object -First 1).Caption',
        '$cs = Get-CimInstance Win32_ComputerSystem | Select-Object -First 1',
        '$bb = Get-CimInstance Win32_BaseBoard | Select-Object -First 1',
        '$cpu = (Get-CimInstance Win32_Processor | Select-Object -First 1).Name',
        '$csStr = (($cs.Manufacturer + " " + $cs.Model) -replace "\\s+", " ").Trim()',
        '$bbStr = (($bb.Manufacturer + " " + $bb.Product) -replace "\\s+", " ").Trim()',
        'Write-Output ($os + "|" + $csStr + "|" + $bbStr + "|" + $cpu)',
      ].join('\n'),
      4000,
    );
    if (ps.ok && ps.stdout.trim()) {
      const parsed = parseWindowsHardwareOutput(ps.stdout);
      osPretty = parsed.osPretty;
      machineModel = parsed.machineModel;
      if (!cpuModel && parsed.cpuModel) {
        cpuModel = parsed.cpuModel;
      }
    }
  } else if (process.platform === 'darwin') {
    const ver = runCommand('sw_vers -productVersion', 2000);
    if (ver.ok && ver.stdout.trim()) osPretty = `macOS ${ver.stdout.trim()}`;
    const model = runCommand('sysctl -n hw.model', 2000);
    if (model.ok) machineModel = cleanHardwareValue(model.stdout);
    if (!cpuModel) {
      const brand = runCommand('sysctl -n machdep.cpu.brand_string', 2000);
      if (brand.ok) cpuModel = cleanHardwareValue(brand.stdout);
    }
  }

  cachedHardware = {
    ...(cpuModel ? { cpuModel } : {}),
    ...(cpuCores ? { cpuCores } : {}),
    ...(osPretty ? { osPretty } : {}),
    ...(machineModel ? { machineModel } : {}),
  };
  return cachedHardware;
}

// ---- Metrics ----

export async function collectMetrics(sampleMs = 100): Promise<MetricsSnapshot> {
  const before = previousCpuTimes;
  if (sampleMs > 0) {
    await delay(sampleMs);
  }
  const after = readCpuTimes();
  previousCpuTimes = after;

  const totalDiff = after.total - before.total;
  const idleDiff = after.idle - before.idle;
  const cpuPercent =
    totalDiff > 0 ? clampPercent(((totalDiff - idleDiff) / totalDiff) * 100) : 0;

  const memoryTotalBytes = os.totalmem();
  const memoryFreeBytes = os.freemem();
  const memoryUsedBytes = Math.max(0, memoryTotalBytes - memoryFreeBytes);

  const loadAvg = os.loadavg();
  const loadAvg1m = Number.isFinite(loadAvg[0]) ? loadAvg[0] : undefined;

  return {
    cpuPercent,
    memoryTotalBytes,
    memoryUsedBytes,
    memoryPercent:
      memoryTotalBytes > 0
        ? clampPercent((memoryUsedBytes / memoryTotalBytes) * 100)
        : 0,
    loadAvg1m,
    uptimeSeconds: os.uptime(),
    disks: collectDisks(),
    gpus: collectGpus(),
    hardware: collectHardwareInfo(),
    collectedAt: new Date().toISOString(),
  };
}

// ---- Runtime capabilities ----

const RUNTIME_PROBES: Array<{ name: string; command: string }> = [
  { name: 'bun', command: 'bun --version' },
  { name: 'node', command: 'node --version' },
  { name: 'python', command: 'python --version' },
  { name: 'python3', command: 'python3 --version' },
  { name: 'docker', command: 'docker --version' },
  { name: 'git', command: 'git --version' },
  { name: 'tailscale', command: 'tailscale version' },
];

export function probeCapabilities(): RuntimeCapability[] {
  return RUNTIME_PROBES.map(({ name, command }) => {
    const result = runCommand(command, 5000);
    const version = firstLine(result.stdout) ?? firstLine(result.stderr);
    return {
      name,
      available: result.ok,
      ...(result.ok && version ? { version } : {}),
    };
  });
}

let cachedCapabilities: RuntimeCapability[] | null = null;

export function getCapabilities(refresh = false): RuntimeCapability[] {
  if (refresh || cachedCapabilities === null) {
    cachedCapabilities = probeCapabilities();
  }
  return cachedCapabilities;
}

// ---- Listening ports ----

interface AddressPort {
  address: string;
  port: number;
}

function parseAddressPort(value: string): AddressPort | undefined {
  const trimmed = value.trim();
  const lastColon = trimmed.lastIndexOf(':');
  if (lastColon < 0) return undefined;
  const port = Number(trimmed.slice(lastColon + 1));
  if (!Number.isInteger(port) || port <= 0 || port > 65535) return undefined;
  let address = trimmed.slice(0, lastColon);
  if (address.startsWith('[') && address.endsWith(']')) {
    address = address.slice(1, -1);
  }
  if (!address) address = '0.0.0.0';
  return { address, port };
}

export function parseWindowsNetstatOutput(output: string): PortEntry[] {
  const entries: PortEntry[] = [];
  for (const line of output.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const parts = trimmed.split(/\s+/);
    if (parts.length < 5) continue;
    if (parts[0]?.toUpperCase() !== 'TCP') continue;
    if (parts[3]?.toUpperCase() !== 'LISTENING') continue;
    const local = parts[1];
    if (!local) continue;
    const parsed = parseAddressPort(local);
    if (!parsed) continue;
    const pid = Number(parts[4]);
    entries.push({
      protocol: 'tcp',
      address: parsed.address,
      port: parsed.port,
      ...(Number.isInteger(pid) && pid > 0 ? { pid } : {}),
    });
  }
  return dedupePorts(entries);
}

export function parseSsOutput(output: string): PortEntry[] {
  const entries: PortEntry[] = [];
  for (const line of output.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const parts = trimmed.split(/\s+/);
    if (parts.length < 5) continue;
    const netid = parts[0]?.toLowerCase();
    if (netid !== 'tcp' && netid !== 'udp') continue;
    const local = parts[4];
    if (!local) continue;
    const parsed = parseAddressPort(local);
    if (!parsed) continue;
    const processMatch = trimmed.match(/users:\(\("([^"]+)",pid=(\d+)/);
    const pid = processMatch ? Number(processMatch[2]) : undefined;
    entries.push({
      protocol: netid,
      address: parsed.address,
      port: parsed.port,
      ...(processMatch ? { processName: processMatch[1] } : {}),
      ...(pid !== undefined && Number.isInteger(pid) ? { pid } : {}),
    });
  }
  return dedupePorts(entries);
}

function parseLsofOutput(output: string): PortEntry[] {
  const entries: PortEntry[] = [];
  for (const line of output.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const parts = trimmed.split(/\s+/);
    if (parts.length < 9) continue;
    if (parts[3]?.toUpperCase() !== 'TCP') continue;
    const name = parts.slice(8).join(' ');
    const cleaned = name.replace(/\s*\(LISTEN\)\s*$/i, '');
    const parsed = parseAddressPort(cleaned);
    if (!parsed) continue;
    const pid = Number(parts[1]);
    entries.push({
      protocol: 'tcp',
      address: parsed.address,
      port: parsed.port,
      processName: parts[0],
      ...(Number.isInteger(pid) ? { pid } : {}),
    });
  }
  return dedupePorts(entries);
}

function parseGenericNetstatOutput(output: string): PortEntry[] {
  const entries: PortEntry[] = [];
  for (const line of output.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const parts = trimmed.split(/\s+/);
    if (parts.length < 4) continue;
    const protocol = parts[0]?.toLowerCase();
    if (protocol !== 'tcp' && protocol !== 'udp') continue;
    const local = parts[3];
    if (!local) continue;
    const parsed = parseAddressPort(local);
    if (!parsed) continue;
    entries.push({ protocol, address: parsed.address, port: parsed.port });
  }
  return dedupePorts(entries);
}

function dedupePorts(entries: PortEntry[]): PortEntry[] {
  const seen = new Set<string>();
  const result: PortEntry[] = [];
  for (const entry of entries) {
    const key = `${entry.protocol}:${entry.address}:${entry.port}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(entry);
  }
  result.sort((a, b) => a.port - b.port);
  return result;
}

export function listListeningPorts(): PortEntry[] {
  if (process.platform === 'win32') {
    const netstat = runCommand('netstat -ano -p tcp', 10000);
    if (netstat.ok || netstat.stdout.trim()) {
      return parseWindowsNetstatOutput(netstat.stdout);
    }
    return [];
  }

  const ss = runCommand('ss -tulnp', 10000);
  if (ss.ok && ss.stdout.trim()) {
    const ports = parseSsOutput(ss.stdout);
    if (ports.length > 0) return ports;
  }

  const lsof = runCommand('lsof -nP -iTCP -sTCP:LISTEN', 10000);
  if (lsof.ok && lsof.stdout.trim()) {
    const ports = parseLsofOutput(lsof.stdout);
    if (ports.length > 0) return ports;
  }

  const netstat = runCommand('netstat -tulnp', 10000);
  if (netstat.ok && netstat.stdout.trim()) {
    return parseGenericNetstatOutput(netstat.stdout);
  }

  return [];
}

// ---- Network / endpoints ----

export function detectTailscaleIp(): string | undefined {
  const result = runCommand('tailscale ip -4', 5000);
  if (!result.ok) return undefined;
  const line = result.stdout
    .split(/\r?\n/)
    .map((entry) => entry.trim())
    .find((entry) => /^\d{1,3}(\.\d{1,3}){3}$/.test(entry));
  return line;
}

export function detectLanIps(): string[] {
  const ips: string[] = [];
  const interfaces = os.networkInterfaces();
  for (const addresses of Object.values(interfaces)) {
    if (!addresses) continue;
    for (const info of addresses) {
      const isIpv4 = info.family === 'IPv4' || (info.family as unknown as number) === 4;
      if (!isIpv4 || info.internal) continue;
      if (!ips.includes(info.address)) ips.push(info.address);
    }
  }
  return ips;
}

export interface AccessEndpointOptions {
  port: number;
  directUrl?: string;
}

export function detectAccessEndpoints(options: AccessEndpointOptions): AccessEndpoint[] {
  const endpoints: AccessEndpoint[] = [];
  const { port, directUrl } = options;

  if (directUrl) {
    endpoints.push({ type: 'agent', address: directUrl, label: 'direct' });
  }
  endpoints.push({
    type: 'agent',
    address: `http://127.0.0.1:${port}`,
    port,
    label: 'local',
  });

  for (const ip of detectLanIps()) {
    endpoints.push({ type: 'custom', address: ip, label: 'lan' });
  }

  const tailscaleIp = detectTailscaleIp();
  if (tailscaleIp) {
    endpoints.push({ type: 'tailscale', address: tailscaleIp, label: 'tailscale' });
  }

  return endpoints;
}
