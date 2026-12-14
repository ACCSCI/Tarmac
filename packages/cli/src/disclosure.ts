import { TarmacApiError } from './client.ts';

export const DEFAULT_MAX_OUTPUT_BYTES = 16_384;
export const DEFAULT_INSPECT_PORT_LIMIT = 25;

export interface TruncatedTextResult {
  text: string;
  truncated: boolean;
  totalBytes: number;
  shownBytes: number;
}

export interface ClassifiedError {
  code: string;
  exitCode: number;
  status?: number;
  error: string;
  hint?: string;
}

const VALID_INSPECT_SECTIONS = new Set([
  'hardware',
  'metrics',
  'disks',
  'gpus',
  'ports',
  'capabilities',
  'endpoints',
  'notes',
]);

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/** Build a compact, token-efficient summary of a device for fleet listings. */
export function summarizeDevice(device: Record<string, unknown>): Record<string, unknown> {
  const metrics = asRecord(device.metrics);
  const hardware = asRecord(metrics?.hardware);
  const disks = Array.isArray(metrics?.disks) ? metrics.disks : [];
  const rawPrimaryDisk = asRecord(disks[0]);
  const rawGpus = Array.isArray(metrics?.gpus) ? metrics.gpus : [];
  const ports = Array.isArray(device.ports) ? device.ports : [];

  const primaryDisk = rawPrimaryDisk
    ? {
        mount: rawPrimaryDisk.mount ?? null,
        usedPercent: rawPrimaryDisk.usedPercent ?? null,
        freeBytes: rawPrimaryDisk.freeBytes ?? null,
        totalBytes: rawPrimaryDisk.totalBytes ?? null,
      }
    : null;

  const gpus = rawGpus
    .map((entry) => asRecord(entry))
    .filter((gpu): gpu is Record<string, unknown> => gpu !== undefined)
    .map((gpu) => ({
      index: gpu.index ?? 0,
      name: gpu.name ?? 'GPU',
      memoryFreeMb: gpu.memoryFreeMb ?? null,
      memoryTotalMb: gpu.memoryTotalMb ?? null,
      utilizationPercent: gpu.utilizationPercent ?? null,
    }));

  return {
    id: device.id ?? null,
    name: device.name ?? null,
    status: device.status ?? null,
    os: device.os ?? null,
    arch: device.arch ?? null,
    profile: device.profile ?? null,
    directUrl: device.directUrl ?? null,
    agentVersion: device.agentVersion ?? null,
    updateAvailable: Boolean(device.updateAvailable),
    ...(device.updateAvailable && device.coreVersion ? { coreVersion: device.coreVersion } : {}),
    ...(device.pendingUpgrade ? { pendingUpgrade: device.pendingUpgrade } : {}),
    ...(hardware?.osPretty ? { osPretty: hardware.osPretty } : {}),
    ...(hardware?.cpuModel ? { cpuModel: hardware.cpuModel } : {}),
    cpuPercent: metrics?.cpuPercent ?? null,
    memoryPercent: metrics?.memoryPercent ?? null,
    primaryDisk,
    diskCount: disks.length,
    gpus,
    portCount: ports.length,
    ...(device.serviceCount !== undefined ? { serviceCount: device.serviceCount } : {}),
    lastSeenAt: device.lastSeenAt ?? null,
  };
}

/** Apply progressive disclosure to `devices inspect` via `--full` or `--include`. */
export function formatDeviceInspect(
  device: Record<string, unknown>,
  options: { full?: boolean; include?: string[] } = {},
): Record<string, unknown> {
  if (options.full) {
    return device;
  }

  const rawInclude = (options.include ?? [])
    .map((item) => item.trim().toLowerCase())
    .filter((item) => item.length > 0);

  if (rawInclude.length > 0) {
    const unknown = rawInclude.filter((item) => !VALID_INSPECT_SECTIONS.has(item));
    if (unknown.length > 0) {
      throw new Error(
        `Unknown --include section(s): ${unknown.join(', ')}. Valid sections: ${[...VALID_INSPECT_SECTIONS].join(', ')}`,
      );
    }

    const wanted = new Set(rawInclude);
    const metrics = asRecord(device.metrics);
    const base: Record<string, unknown> = {
      id: device.id ?? null,
      name: device.name ?? null,
      hostname: device.hostname ?? null,
      status: device.status ?? null,
      os: device.os ?? null,
      arch: device.arch ?? null,
      profile: device.profile ?? null,
      directUrl: device.directUrl ?? null,
      agentVersion: device.agentVersion ?? null,
      ...(device.coreVersion !== undefined ? { coreVersion: device.coreVersion } : {}),
      ...(device.updateAvailable !== undefined ? { updateAvailable: device.updateAvailable } : {}),
      ...(device.supportsSelfUpdate !== undefined
        ? { supportsSelfUpdate: device.supportsSelfUpdate }
        : {}),
      ...(device.pendingUpgrade ? { pendingUpgrade: device.pendingUpgrade } : {}),
      lastSeenAt: device.lastSeenAt ?? null,
    };

    if (wanted.has('hardware')) base.hardware = metrics?.hardware ?? null;
    if (wanted.has('metrics')) base.metrics = metrics ?? null;
    if (wanted.has('disks')) base.disks = Array.isArray(metrics?.disks) ? metrics.disks : [];
    if (wanted.has('gpus')) base.gpus = Array.isArray(metrics?.gpus) ? metrics.gpus : [];
    if (wanted.has('ports')) base.ports = Array.isArray(device.ports) ? device.ports : [];
    if (wanted.has('capabilities')) {
      base.capabilities = Array.isArray(device.capabilities) ? device.capabilities : [];
    }
    if (wanted.has('endpoints')) {
      base.accessEndpoints = Array.isArray(device.accessEndpoints) ? device.accessEndpoints : [];
    }
    if (wanted.has('notes')) base.notes = device.notes ?? null;
    return base;
  }

  const ports = Array.isArray(device.ports) ? device.ports : [];
  if (ports.length <= DEFAULT_INSPECT_PORT_LIMIT) {
    return device;
  }

  const target = typeof device.name === 'string' && device.name ? device.name : String(device.id ?? '<device>');
  return {
    ...device,
    ports: ports.slice(0, DEFAULT_INSPECT_PORT_LIMIT),
    portsTotal: ports.length,
    portsTruncated: true,
    portsHint: `Run \`tarmac ports list --device ${target} --json\` or pass --full for all ${ports.length} ports.`,
  };
}

function sliceUtf8Start(text: string, maxBytes: number): string {
  const buf = Buffer.from(text, 'utf8');
  if (buf.byteLength <= maxBytes) return text;
  let end = maxBytes;
  while (end > 0 && (buf[end]! & 0xc0) === 0x80) {
    end -= 1;
  }
  return buf.subarray(0, end).toString('utf8');
}

function sliceUtf8End(text: string, maxBytes: number): string {
  const buf = Buffer.from(text, 'utf8');
  if (buf.byteLength <= maxBytes) return text;
  let start = buf.byteLength - maxBytes;
  while (start < buf.byteLength && (buf[start]! & 0xc0) === 0x80) {
    start += 1;
  }
  return buf.subarray(start).toString('utf8');
}

/** Bound large text payloads cleanly along UTF-8 boundaries. */
export function truncateTextOutput(
  text: string,
  maxBytes: number,
  mode: 'tail' | 'head-tail' = 'tail',
): TruncatedTextResult {
  const totalBytes = Buffer.byteLength(text, 'utf8');
  if (maxBytes <= 0 || totalBytes <= maxBytes) {
    return { text, truncated: false, totalBytes, shownBytes: totalBytes };
  }

  if (mode === 'tail') {
    const shown = sliceUtf8End(text, maxBytes);
    const shownBytes = Buffer.byteLength(shown, 'utf8');
    return { text: shown, truncated: true, totalBytes, shownBytes };
  }

  const headBudget = Math.max(1, Math.floor(maxBytes * 0.4));
  const tailBudget = Math.max(1, maxBytes - headBudget);
  const head = sliceUtf8Start(text, headBudget);
  const tail = sliceUtf8End(text, tailBudget);
  const omitted = Math.max(0, totalBytes - Buffer.byteLength(head, 'utf8') - Buffer.byteLength(tail, 'utf8'));
  const combined = `${head}\n... [truncated ${omitted} bytes; pass --full or higher --max-bytes] ...\n${tail}`;
  return {
    text: combined,
    truncated: true,
    totalBytes,
    shownBytes: Buffer.byteLength(combined, 'utf8'),
  };
}

/** Extract clean message and structured code/exitCode/hint for CLI and MCP errors. */
export function classifyError(error: unknown): ClassifiedError {
  let message: string;
  if (error instanceof TarmacApiError) {
    message = error.message;
    if (error.status === 401) {
      return {
        code: 'AUTH_REQUIRED',
        exitCode: 2,
        status: 401,
        error: message,
        hint: 'Run `tarmac auth login --profile cloud --url <url>` or check active profile with `tarmac auth profiles --json`.',
      };
    }
    if (error.status === 403) {
      return {
        code: 'FORBIDDEN',
        exitCode: 3,
        status: 403,
        error: message,
        hint: 'Current token lacks required device/action/secret permissions. Check `tarmac auth whoami --json`.',
      };
    }
    if (error.status === 404) {
      const isAgentEndpoint =
        message.includes('/self-update') ||
        message.startsWith('Agent returned 404') ||
        message === '404 Not Found';
      return {
        code: isAgentEndpoint ? 'AGENT_OUTDATED_OR_NOT_FOUND' : 'NOT_FOUND',
        exitCode: 4,
        status: 404,
        error: message,
        hint: isAgentEndpoint
          ? 'The target agent returned 404 and may be running an older version. Upgrade it via `tarmac devices upgrade <idOrName>`.'
          : 'Verify the target ID or name with `tarmac devices list --json` or `tarmac services list --json`.',
      };
    }
    if (error.status === 400 || error.status === 422) {
      return {
        code: 'VALIDATION_ERROR',
        exitCode: 2,
        status: error.status,
        error: message,
      };
    }
    if (error.status === 0) {
      return {
        code: 'UNREACHABLE',
        exitCode: 5,
        status: 0,
        error: message,
        hint: 'Verify Tarmac Core/Agent is running, Tailscale/LAN is connected, and firewall allows port 8788.',
      };
    }
    return {
      code: 'API_ERROR',
      exitCode: 1,
      status: error.status,
      error: message,
    };
  }

  if (error && typeof error === 'object' && 'issues' in error) {
    const issues = (error as { issues?: unknown }).issues;
    return {
      code: 'VALIDATION_ERROR',
      exitCode: 2,
      error: issues ? `Validation failed: ${JSON.stringify(issues)}` : 'Validation failed',
      hint: 'Pass `--help` or run `tarmac schema <command> --json` to inspect valid flags.',
    };
  }

  message = error instanceof Error ? error.message : String(error);
  if (
    message.startsWith('Missing ') ||
    message.startsWith('Usage:') ||
    message.startsWith('Invalid ') ||
    message.startsWith('Unknown ')
  ) {
    return {
      code: 'USAGE_ERROR',
      exitCode: 2,
      error: message,
      hint: 'Pass `--help` on the command (e.g. `tarmac services deploy --help`) or run `tarmac schema --json`.',
    };
  }
  if (message.startsWith('Device not found') || message.startsWith('Service not found')) {
    return {
      code: 'NOT_FOUND',
      exitCode: 4,
      error: message,
      hint: 'List available targets via `tarmac devices list --json`.',
    };
  }
  return {
    code: 'ERROR',
    exitCode: 1,
    error: message,
  };
}
