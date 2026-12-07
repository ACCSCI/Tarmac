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

function firstLine(text: string): string | undefined {
  const line = text
    .split(/\r?\n/)
    .map((entry) => entry.trim())
    .find((entry) => entry.length > 0);
  return line ? line.slice(0, 200) : undefined;
}

// ---- Disk usage ----

function parseUnixDiskOutput(output: string): DiskUsage[] {
  const disks: DiskUsage[] = [];
  const lines = output.split(/\r?\n/).slice(1);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const parts = trimmed.split(/\s+/);
    if (parts.length < 6) continue;
    const blocks = Number(parts[1]);
    const used = Number(parts[2]);
    const available = Number(parts[3]);
    if (!Number.isFinite(blocks) || !Number.isFinite(used) || !Number.isFinite(available)) {
      continue;
    }
    const mount = parts.slice(5).join(' ') || parts[5];
    if (!mount) continue;
    const totalBytes = blocks * 1024;
    if (totalBytes <= 0) continue;
    const usedPercent =
      parts[4] && parts[4].endsWith('%')
        ? clampPercent(Number.parseFloat(parts[4]))
        : clampPercent((used / blocks) * 100);
    disks.push({
      mount,
      totalBytes,
      usedBytes: used * 1024,
      freeBytes: available * 1024,
      usedPercent,
    });
  }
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
    const cim = runCommand(
      `powershell -NoProfile -NonInteractive -Command "Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=3' | Select-Object DeviceID,FileSystem,Size,FreeSpace | ConvertTo-Json -Compress"`,
      10000,
    );
    if (cim.ok && cim.stdout.trim()) {
      const disks = parseWindowsDiskOutput(cim.stdout);
      if (disks.length > 0) return disks;
    }
    const psDrive = runCommand(
      `powershell -NoProfile -NonInteractive -Command "Get-PSDrive -PSProvider FileSystem | Select-Object Name,Used,Free | ConvertTo-Json -Compress"`,
      10000,
    );
    if (psDrive.ok && psDrive.stdout.trim()) {
      return parseWindowsDiskOutput(psDrive.stdout);
    }
    return [];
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

function readTrimmedFile(filePath: string): string | undefined {
  try {
    const text = readFileSync(filePath, 'utf8').trim();
    if (!text || /^(to be filled|default string|none|system product name)$/i.test(text)) {
      return undefined;
    }
    return text;
  } catch {
    return undefined;
  }
}

export function collectHardwareInfo(): HardwareInfo {
  if (cachedHardware) return cachedHardware;

  const cpus = os.cpus();
  const cpuModel = cpus[0]?.model?.replace(/\s+/g, ' ').trim() || undefined;
  const cpuCores = cpus.length > 0 ? cpus.length : undefined;

  let osPretty: string | undefined;
  let machineModel: string | undefined;

  if (process.platform === 'linux') {
    const osRelease = readTrimmedFile('/etc/os-release');
    if (osRelease) {
      const m = /^PRETTY_NAME="?([^"\n]+)"?/m.exec(osRelease);
      if (m?.[1]) osPretty = m[1].trim();
    }
    const product = readTrimmedFile('/sys/devices/virtual/dmi/id/product_name');
    const vendor = readTrimmedFile('/sys/devices/virtual/dmi/id/sys_vendor');
    machineModel = product && vendor && !product.toLowerCase().includes(vendor.toLowerCase())
      ? `${vendor} ${product}`
      : product;
  } else if (process.platform === 'win32') {
    const ps = runCommand(
      'powershell -NoProfile -Command "$os=(Get-CimInstance Win32_OperatingSystem).Caption; $cs=Get-CimInstance Win32_ComputerSystem; Write-Output ($os + \'|\' + $cs.Manufacturer + \' \' + $cs.Model)"',
      4000,
    );
    if (ps.ok && ps.stdout.trim()) {
      const [caption, model] = ps.stdout.trim().split('|');
      if (caption?.trim()) osPretty = caption.trim();
      if (model?.trim() && !/to be filled|default string/i.test(model)) {
        machineModel = model.replace(/\s+/g, ' ').trim();
      }
    }
  } else if (process.platform === 'darwin') {
    const ver = runCommand('sw_vers -productVersion', 2000);
    if (ver.ok && ver.stdout.trim()) osPretty = `macOS ${ver.stdout.trim()}`;
    const model = runCommand('sysctl -n hw.model', 2000);
    if (model.ok && model.stdout.trim()) machineModel = model.stdout.trim();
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
