import { readFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import {
  AgentDeployServiceRequestSchema,
  CreateServiceRequestSchema,
  CreateTaskRequestSchema,
  RegisterDeviceRequestSchema,
  TARMAC_VERSION,
  UpdateDeviceRequestSchema,
  UpsertSecretRequestSchema,
  type ServiceRunner,
  type UpdateServiceRequest,
} from '@tarmac/shared';
import {
  TarmacClient,
  directDeployService,
  directExec,
  directFsPush,
  directServiceAction,
  directServiceLogs,
  resolveDeviceId,
  resolveDeviceRecord,
  runTaskNow,
  upgradeDeviceTarget,
} from './client.ts';
import { resolveConfig } from './config.ts';
import {
  DEFAULT_MAX_OUTPUT_BYTES,
  classifyError,
  formatDeviceInspect,
  summarizeDevice,
  truncateTextOutput,
} from './disclosure.ts';

const PROTOCOL_VERSION = '2024-11-05';
const SERVER_INFO = { name: 'tarmac-mcp', version: TARMAC_VERSION };

interface McpTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

type Args = Record<string, unknown>;

function objectSchema(
  properties: Record<string, unknown>,
  required: string[] = [],
): Record<string, unknown> {
  return {
    type: 'object',
    properties,
    ...(required.length > 0 ? { required } : {}),
    additionalProperties: false,
  };
}

export const TOOLS: McpTool[] = [
  {
    name: 'overview',
    description: 'Get control-plane overview: device/service/secret/token counts and recent audit.',
    inputSchema: objectSchema({}),
  },
  {
    name: 'devices_list',
    description:
      'List registered devices. Returns compact summaries by default (CPU/RAM/primary disk/GPU/counts); pass full=true or call devices_inspect for full ports and telemetry.',
    inputSchema: objectSchema({
      full: { type: 'boolean', description: 'Return full uncondensed device payloads (default false)' },
    }),
  },
  {
    name: 'devices_inspect',
    description:
      'Inspect a device by ID or name. Supports include filter for progressive disclosure and full=true for >25 ports.',
    inputSchema: objectSchema(
      {
        deviceId: { type: 'string', description: 'Device ID or name' },
        include: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional sections to include (hardware, metrics, disks, gpus, ports, capabilities, endpoints, notes)',
        },
        full: { type: 'boolean', description: 'Include all ports without summary cap' },
      },
      ['deviceId'],
    ),
  },
  {
    name: 'devices_register',
    description: 'Register a new Linux/Windows/macOS device and return its agent credentials.',
    inputSchema: objectSchema(
      {
        name: { type: 'string', description: 'Unique device name' },
        os: { type: 'string', description: 'OS identifier (linux, win32, darwin)' },
        profile: { type: 'string', enum: ['eco', 'standard', 'full'], description: 'Telemetry profile tier' },
        sleepPolicy: { type: 'string', enum: ['always_on', 'allow_sleep'], description: 'Sleep policy' },
        directUrl: { type: 'string', description: 'Agent URL (e.g. http://100.x.y.z:8788)' },
      },
      ['name'],
    ),
  },
  {
    name: 'devices_update',
    description: 'Update telemetry profile, offline alert toggle, or direct URL on a device.',
    inputSchema: objectSchema(
      {
        deviceId: { type: 'string', description: 'Device ID or name' },
        profile: { type: 'string', enum: ['eco', 'standard', 'full'], description: 'Telemetry profile tier' },
        offlineAlert: { type: 'boolean', description: 'Enable/disable offline email/webhook alerts' },
        sleepPolicy: { type: 'string', enum: ['always_on', 'allow_sleep'], description: 'Sleep policy' },
        directUrl: { type: 'string', description: 'Agent direct URL' },
      },
      ['deviceId'],
    ),
  },
  {
    name: 'devices_delete',
    description: 'Delete a registered device from the control plane.',
    inputSchema: objectSchema(
      { deviceId: { type: 'string', description: 'Device ID or name' } },
      ['deviceId'],
    ),
  },
  {
    name: 'devices_upgrade',
    description:
      'Upgrade tarmac-agent on a device (accepts ID or name) via direct self-update, legacy fallback, or heartbeat queue.',
    inputSchema: objectSchema(
      {
        deviceId: { type: 'string', description: 'Device ID or name' },
        version: { type: 'string', description: 'Target version tag (default: current Core version)' },
        downloadUrl: { type: 'string', description: 'Optional custom archive URL (.tar.gz or .zip)' },
        binaryPath: { type: 'string', description: 'Optional local binary file path to push directly' },
        queue: { type: 'boolean', description: 'Queue upgrade in Core for next heartbeat instead of calling agent directly' },
      },
      ['deviceId'],
    ),
  },
  {
    name: 'ports_list',
    description: 'List all listening ports reported by a device (accepts device ID or name).',
    inputSchema: objectSchema({ deviceId: { type: 'string', description: 'Device ID or name' } }, ['deviceId']),
  },
  {
    name: 'services_list',
    description: 'List managed services, optionally filtered by device ID or name.',
    inputSchema: objectSchema({ deviceId: { type: 'string', description: 'Optional device ID or name' } }),
  },
  {
    name: 'services_deploy',
    description:
      'Register/update a service in Core and deploy it directly to a device (ID or name). Injects secretRefs into the runtime env.',
    inputSchema: objectSchema(
      {
        deviceId: { type: 'string', description: 'Target device ID or name' },
        name: { type: 'string', description: 'Service name' },
        runner: {
          type: 'string',
          enum: ['process', 'docker', 'compose', 'systemd', 'winservice'],
          description: 'Service runner (default process)',
        },
        command: { type: 'string', description: 'Command for the process runner' },
        cwd: { type: 'string', description: 'Working directory' },
        unitName: { type: 'string', description: 'Systemd / Windows service / docker unit name' },
        composeFile: { type: 'string', description: 'Docker compose file path' },
        ports: { type: 'array', items: { type: 'number' }, description: 'Ports to expose' },
        autoPort: { type: 'boolean', description: 'Automatically allocate a free port on the device when ports is omitted' },
        secretRefs: {
          type: 'array',
          items: { type: 'string' },
          description: 'Secret keys/scopes to inject',
        },
        env: { type: 'object', description: 'Extra environment variables' },
        autoRecover: { type: 'boolean', description: 'Auto-restart on failure' },
        maxRestarts: { type: 'number', description: 'Maximum restart attempts' },
        alertOnDown: { type: 'boolean', description: 'Alert when the service goes down' },
      },
      ['deviceId', 'name'],
    ),
  },
  {
    name: 'services_delete',
    description: 'Delete a managed service record from the control plane.',
    inputSchema: objectSchema(
      { serviceId: { type: 'string', description: 'Service ID' } },
      ['serviceId'],
    ),
  },
  {
    name: 'services_action',
    description: 'Start, stop or restart a managed service on a device (ID or name).',
    inputSchema: objectSchema(
      {
        deviceId: { type: 'string', description: 'Device ID or name' },
        serviceName: { type: 'string', description: 'Service name' },
        action: { type: 'string', enum: ['start', 'stop', 'restart'], description: 'Action' },
      },
      ['deviceId', 'serviceName', 'action'],
    ),
  },
  {
    name: 'services_logs',
    description: 'Fetch bounded recent log lines for a managed service (default 16KB tail cap; pass maxBytes=0 for unlimited).',
    inputSchema: objectSchema(
      {
        deviceId: { type: 'string', description: 'Device ID or name' },
        serviceName: { type: 'string', description: 'Service name' },
        tail: { type: 'number', description: 'Number of lines (default 200)' },
        maxBytes: { type: 'number', description: 'Max UTF-8 bytes returned (default 16384; 0 disables truncation)' },
      },
      ['deviceId', 'serviceName'],
    ),
  },
  {
    name: 'secrets_list',
    description: 'List secret metadata (never plaintext), optionally by scope.',
    inputSchema: objectSchema({ scope: { type: 'string', description: 'Optional scope prefix' } }),
  },
  {
    name: 'secrets_set',
    description: 'Store or update an AES-256-GCM encrypted secret in Vault.',
    inputSchema: objectSchema(
      {
        key: { type: 'string', description: 'Secret key (e.g. prod/api_key)' },
        value: { type: 'string', description: 'Secret value' },
        scope: { type: 'string', description: 'Access scope (default global)' },
        deviceId: { type: 'string', description: 'Optional device ID or name' },
        description: { type: 'string', description: 'Optional description' },
      },
      ['key', 'value'],
    ),
  },
  {
    name: 'secrets_get',
    description: 'Read a decrypted secret value (requires a token with read access).',
    inputSchema: objectSchema({ key: { type: 'string', description: 'Secret key' } }, ['key']),
  },
  {
    name: 'tasks_list',
    description: 'List automation tasks, optionally filtered by device ID or name.',
    inputSchema: objectSchema({ deviceId: { type: 'string', description: 'Optional device ID or name' } }),
  },
  {
    name: 'tasks_create',
    description: 'Create a manual or Cron automation task on a device (ID or name).',
    inputSchema: objectSchema(
      {
        deviceId: { type: 'string', description: 'Device ID or name' },
        name: { type: 'string', description: 'Task name' },
        command: { type: 'string', description: 'Command to run' },
        cwd: { type: 'string', description: 'Working directory' },
        scheduleCron: { type: 'string', description: '5-field cron schedule (omit for manual only)' },
        secretRefs: { type: 'array', items: { type: 'string' }, description: 'Secret keys/scopes to inject' },
        timeoutSeconds: { type: 'number', description: 'Timeout seconds (default 120)' },
        enabled: { type: 'boolean', description: 'Enable task (default true)' },
        alertOnFailure: { type: 'boolean', description: 'Alert when execution fails (default true)' },
      },
      ['deviceId', 'name', 'command'],
    ),
  },
  {
    name: 'tasks_runs',
    description: 'List execution history for an automation task.',
    inputSchema: objectSchema(
      {
        taskId: { type: 'string', description: 'Task id' },
        limit: { type: 'number', description: 'Max runs (default 20)' },
      },
      ['taskId'],
    ),
  },
  {
    name: 'tasks_run',
    description: 'Run a task immediately on its device and record the manual run.',
    inputSchema: objectSchema({ taskId: { type: 'string', description: 'Task id' } }, ['taskId']),
  },
  {
    name: 'fs_push',
    description: 'Push a local file directly to a device Agent (ID or name).',
    inputSchema: objectSchema(
      {
        deviceId: { type: 'string', description: 'Target device ID or name' },
        localPath: { type: 'string', description: 'Local file path to read and push' },
        remotePath: { type: 'string', description: 'Destination path on remote device' },
      },
      ['deviceId', 'localPath', 'remotePath'],
    ),
  },
  {
    name: 'exec_command',
    description: 'Execute a shell command on a device (ID or name) with optional secret injection.',
    inputSchema: objectSchema(
      {
        deviceId: { type: 'string', description: 'Target device ID or name' },
        command: { type: 'string', description: 'Command to run' },
        cwd: { type: 'string', description: 'Working directory' },
        timeoutSeconds: { type: 'number', description: 'Timeout in seconds (default 60)' },
        maxBytes: { type: 'number', description: 'Max stdout/stderr bytes (default 16384; 0 disables truncation)' },
        secretRefs: {
          type: 'array',
          items: { type: 'string' },
          description: 'Secret keys/scopes to inject',
        },
      },
      ['deviceId', 'command'],
    ),
  },
  {
    name: 'alerts_list',
    description: 'List recent alert events.',
    inputSchema: objectSchema({ limit: { type: 'number', description: 'Max events (default 30)' } }),
  },
  {
    name: 'alerts_test',
    description: 'Trigger and record a test alert through the configured email/webhook channels.',
    inputSchema: objectSchema({}),
  },
  {
    name: 'alerts_settings_get',
    description: 'Get active alert recipient email(s) and Webhook notification settings.',
    inputSchema: objectSchema({}),
  },
  {
    name: 'alerts_settings_set',
    description: 'Configure alert recipient email(s) and optional Webhook URL online (empty string clears override).',
    inputSchema: objectSchema({
      emailTo: { type: ['string', 'null'], description: 'Comma-separated email recipients, or null/"" to clear override' },
      webhookUrl: { type: ['string', 'null'], description: 'Webhook URL (http/https), or null/"" to clear override' },
    }),
  },
];

function asArgs(value: unknown): Args {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as Args;
  }
  return {};
}

function requireString(args: Args, key: string): string {
  const value = args[key];
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`Missing required argument: ${key}`);
  }
  return value;
}

function optionalString(args: Args, key: string): string | undefined {
  const value = args[key];
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function optionalNumber(args: Args, key: string): number | undefined {
  const value = args[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim().length > 0) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  throw new Error(`Invalid number argument: ${key}`);
}

function optionalInteger(args: Args, key: string, fallback?: number): number | undefined {
  const value = optionalNumber(args, key);
  if (value === undefined) return fallback;
  if (!Number.isInteger(value)) throw new Error(`Invalid integer argument: ${key}`);
  return value;
}

function optionalBoolean(args: Args, key: string): boolean | undefined {
  const value = args[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value === 'boolean') return value;
  if (value === 'true' || value === '1') return true;
  if (value === 'false' || value === '0') return false;
  throw new Error(`Invalid boolean argument: ${key}`);
}

function optionalStringArray(args: Args, key: string): string[] | undefined {
  const value = args[key];
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value)) throw new Error(`Invalid string array argument: ${key}`);
  return value.filter((entry): entry is string => typeof entry === 'string');
}

function optionalNumberArray(args: Args, key: string): number[] | undefined {
  const value = args[key];
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value)) throw new Error(`Invalid number array argument: ${key}`);
  return value.map((entry) => {
    const parsed = typeof entry === 'number' ? entry : Number(entry);
    if (!Number.isFinite(parsed)) throw new Error(`Invalid number in argument: ${key}`);
    return parsed;
  });
}

function optionalStringRecord(args: Args, key: string): Record<string, string> | undefined {
  const value = args[key];
  if (value === undefined || value === null) return undefined;
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`Invalid object argument: ${key}`);
  }
  const result: Record<string, string> = {};
  for (const [entryKey, entryValue] of Object.entries(value as Record<string, unknown>)) {
    if (typeof entryValue === 'string') result[entryKey] = entryValue;
  }
  return result;
}

const SERVICE_RUNNERS: ServiceRunner[] = [
  'process',
  'docker',
  'compose',
  'systemd',
  'winservice',
];

function parseRunner(value: string | undefined): ServiceRunner {
  if (value === undefined) return 'process';
  if (!SERVICE_RUNNERS.includes(value as ServiceRunner)) {
    throw new Error(`Invalid runner "${value}". Expected one of: ${SERVICE_RUNNERS.join(', ')}`);
  }
  return value as ServiceRunner;
}

function extractServiceId(value: unknown): string | undefined {
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    if (record.service && typeof record.service === 'object') {
      const id = (record.service as Record<string, unknown>).id;
      if (typeof id === 'string') return id;
    }
    if (typeof record.id === 'string') return record.id;
  }
  return undefined;
}

function unwrapArray(value: unknown, key: string): Array<Record<string, unknown>> {
  if (Array.isArray(value)) {
    return value.filter((entry): entry is Record<string, unknown> => Boolean(entry) && typeof entry === 'object');
  }
  if (value && typeof value === 'object') {
    const nested = (value as Record<string, unknown>)[key];
    if (Array.isArray(nested)) {
      return nested.filter((entry): entry is Record<string, unknown> => Boolean(entry) && typeof entry === 'object');
    }
  }
  return [];
}

async function issueDirectTicket(
  client: TarmacClient,
  body: {
    deviceId: string;
    action: 'read' | 'deploy' | 'exec' | 'restart' | 'task' | 'fs';
    secretRefs: string[];
    ttlSeconds: number;
  },
): Promise<{ ticket: string; directUrl: string; injectedEnv: Record<string, string> }> {
  const ticket = await client.issueTicket(body);
  if (!ticket || typeof ticket.ticket !== 'string' || typeof ticket.directUrl !== 'string') {
    throw new Error('Core returned an invalid ticket response');
  }
  return {
    ticket: ticket.ticket,
    directUrl: ticket.directUrl,
    injectedEnv: ticket.injectedEnv ?? {},
  };
}

async function deployService(args: Args, client: TarmacClient): Promise<unknown> {
  const deviceId = await resolveDeviceId(client, requireString(args, 'deviceId'));
  const name = requireString(args, 'name');
  const runner = parseRunner(optionalString(args, 'runner'));
  const command = optionalString(args, 'command');
  const cwd = optionalString(args, 'cwd');
  const unitName = optionalString(args, 'unitName');
  const composeFile = optionalString(args, 'composeFile');
  let ports = optionalNumberArray(args, 'ports') ?? [];
  const autoPort = optionalBoolean(args, 'autoPort') ?? false;
  if (autoPort && ports.length === 0) {
    ports = [await client.suggestPort(deviceId)];
  }
  const secretRefs = optionalStringArray(args, 'secretRefs') ?? [];
  const env = optionalStringRecord(args, 'env') ?? {};
  const autoRecover = optionalBoolean(args, 'autoRecover') ?? true;
  const maxRestarts = optionalInteger(args, 'maxRestarts', 5) ?? 5;
  const alertOnDown = optionalBoolean(args, 'alertOnDown') ?? true;

  const createBody = CreateServiceRequestSchema.parse({
    deviceId,
    name,
    runner,
    ...(command ? { command } : {}),
    ...(cwd ? { cwd } : {}),
    ...(unitName ? { unitName } : {}),
    ...(composeFile ? { composeFile } : {}),
    ports,
    secretRefs,
    autoRecover,
    maxRestarts,
    alertOnDown,
  });

  // Sync registration in Core when listServices / createService are supported
  let registeredId: string | undefined;
  if (typeof client.listServices === 'function' && typeof client.createService === 'function') {
    const existingRows = unwrapArray(await client.listServices(deviceId), 'services');
    const existing = existingRows.find((row) => row.name === name);
    const existingId = existing && typeof existing.id === 'string' ? existing.id : undefined;
    if (existingId && typeof client.updateService === 'function') {
      const updateBody = { ...createBody } as Record<string, unknown>;
      delete updateBody.deviceId;
      const updated = await client.updateService(existingId, updateBody as UpdateServiceRequest);
      registeredId = extractServiceId(updated) ?? existingId;
    } else if (!existingId) {
      const created = await client.createService(createBody);
      registeredId = extractServiceId(created);
    }
  }

  const ticket = await issueDirectTicket(client, {
    deviceId,
    action: 'deploy',
    secretRefs,
    ttlSeconds: 120,
  });

  const request = AgentDeployServiceRequestSchema.parse({
    ...(registeredId ? { id: registeredId } : {}),
    name,
    runner,
    ...(command ? { command } : {}),
    ...(cwd ? { cwd } : {}),
    ...(unitName ? { unitName } : {}),
    ...(composeFile ? { composeFile } : {}),
    ports,
    env: { ...env, ...ticket.injectedEnv },
    autoRecover,
    maxRestarts,
    alertOnDown,
  });

  return directDeployService(ticket.directUrl, ticket.ticket, request);
}

async function serviceAction(args: Args, client: TarmacClient): Promise<unknown> {
  const deviceId = await resolveDeviceId(client, requireString(args, 'deviceId'));
  const serviceName = requireString(args, 'serviceName');
  const action = requireString(args, 'action');
  if (action !== 'start' && action !== 'stop' && action !== 'restart') {
    throw new Error('action must be one of: start, stop, restart');
  }

  const ticket = await issueDirectTicket(client, {
    deviceId,
    action: 'restart',
    secretRefs: [],
    ttlSeconds: 60,
  });
  return directServiceAction(ticket.directUrl, ticket.ticket, serviceName, action);
}

async function serviceLogs(args: Args, client: TarmacClient): Promise<unknown> {
  const deviceId = await resolveDeviceId(client, requireString(args, 'deviceId'));
  const serviceName = requireString(args, 'serviceName');
  const tail = optionalInteger(args, 'tail', 200) ?? 200;
  const maxBytes = optionalInteger(args, 'maxBytes', DEFAULT_MAX_OUTPUT_BYTES) ?? DEFAULT_MAX_OUTPUT_BYTES;

  const ticket = await issueDirectTicket(client, {
    deviceId,
    action: 'read',
    secretRefs: [],
    ttlSeconds: 60,
  });
  const result = await directServiceLogs(ticket.directUrl, ticket.ticket, serviceName, tail);
  const bounded = truncateTextOutput(result.text, maxBytes, 'tail');
  return {
    name: result.name,
    lines: bounded.truncated ? bounded.text.split(/\r?\n/) : result.lines,
    text: bounded.text,
    truncated: bounded.truncated,
    totalBytes: bounded.totalBytes,
  };
}

async function execCommand(args: Args, client: TarmacClient): Promise<unknown> {
  const deviceId = await resolveDeviceId(client, requireString(args, 'deviceId'));
  const command = requireString(args, 'command');
  const cwd = optionalString(args, 'cwd');
  const timeoutSeconds = Math.max(
    1,
    Math.min(600, optionalInteger(args, 'timeoutSeconds', 60) ?? 60),
  );
  const maxBytes = optionalInteger(args, 'maxBytes', DEFAULT_MAX_OUTPUT_BYTES) ?? DEFAULT_MAX_OUTPUT_BYTES;
  const secretRefs = optionalStringArray(args, 'secretRefs') ?? [];

  const ticket = await issueDirectTicket(client, {
    deviceId,
    action: 'exec',
    secretRefs,
    ttlSeconds: Math.min(300, Math.max(10, timeoutSeconds + 15)),
  });
  const result = await directExec(ticket.directUrl, ticket.ticket, {
    command,
    ...(cwd ? { cwd } : {}),
    timeoutSeconds,
    env: ticket.injectedEnv,
  });
  const outBounded = truncateTextOutput(result.stdout ?? '', maxBytes, 'head-tail');
  const errBounded = truncateTextOutput(result.stderr ?? '', maxBytes, 'head-tail');
  return {
    exitCode: result.exitCode,
    durationMs: result.durationMs,
    stdout: outBounded.text,
    stderr: errBounded.text,
    truncated: outBounded.truncated || errBounded.truncated,
    stdoutTotalBytes: outBounded.totalBytes,
    stderrTotalBytes: errBounded.totalBytes,
  };
}

async function callTool(name: string, args: Args, client: TarmacClient): Promise<unknown> {
  switch (name) {
    case 'overview':
      return client.overview();
    case 'devices_list': {
      const full = optionalBoolean(args, 'full') ?? false;
      const rows = unwrapArray(await client.listDevices(), 'devices');
      if (full) return { devices: rows };
      return {
        devices: rows.map(summarizeDevice),
        disclosure: 'Summary view returned. Call devices_inspect(deviceId) or pass full=true for complete ports and telemetry.',
      };
    }
    case 'devices_inspect': {
      const full = optionalBoolean(args, 'full') ?? false;
      const include = optionalStringArray(args, 'include');
      const device = await resolveDeviceRecord(client, requireString(args, 'deviceId'));
      return { device: formatDeviceInspect(device, { full, include }) };
    }
    case 'devices_register': {
      const body = RegisterDeviceRequestSchema.parse({
        name: requireString(args, 'name'),
        os: optionalString(args, 'os') ?? 'linux',
        profile: optionalString(args, 'profile') ?? 'standard',
        sleepPolicy: optionalString(args, 'sleepPolicy') ?? 'always_on',
        ...(optionalString(args, 'directUrl') ? { directUrl: optionalString(args, 'directUrl') } : {}),
      });
      return client.registerDevice(body);
    }
    case 'devices_update': {
      const deviceId = await resolveDeviceId(client, requireString(args, 'deviceId'));
      const patch = UpdateDeviceRequestSchema.parse({
        ...(optionalString(args, 'profile') ? { profile: optionalString(args, 'profile') } : {}),
        ...(optionalBoolean(args, 'offlineAlert') !== undefined ? { offlineAlert: optionalBoolean(args, 'offlineAlert') } : {}),
        ...(optionalString(args, 'sleepPolicy') ? { sleepPolicy: optionalString(args, 'sleepPolicy') } : {}),
        ...(optionalString(args, 'directUrl') ? { directUrl: optionalString(args, 'directUrl') } : {}),
      });
      return client.updateDevice(deviceId, patch);
    }
    case 'devices_delete': {
      const deviceId = await resolveDeviceId(client, requireString(args, 'deviceId'));
      return client.deleteDevice(deviceId);
    }
    case 'devices_upgrade': {
      return upgradeDeviceTarget(client, {
        target: requireString(args, 'deviceId'),
        version: optionalString(args, 'version'),
        downloadUrl: optionalString(args, 'downloadUrl'),
        binaryPath: optionalString(args, 'binaryPath'),
        queue: optionalBoolean(args, 'queue') ?? false,
      });
    }
    case 'ports_list': {
      const deviceId = await resolveDeviceId(client, requireString(args, 'deviceId'));
      return client.listPorts(deviceId);
    }
    case 'services_list': {
      const rawDevice = optionalString(args, 'deviceId');
      const deviceId = rawDevice ? await resolveDeviceId(client, rawDevice) : undefined;
      return client.listServices(deviceId);
    }
    case 'services_deploy':
      return deployService(args, client);
    case 'services_delete':
      return client.deleteService(requireString(args, 'serviceId'));
    case 'services_action':
      return serviceAction(args, client);
    case 'services_logs':
      return serviceLogs(args, client);
    case 'secrets_list':
      return client.listSecrets(optionalString(args, 'scope'));
    case 'secrets_set': {
      const rawDevice = optionalString(args, 'deviceId');
      const deviceId = rawDevice ? await resolveDeviceId(client, rawDevice) : undefined;
      const body = UpsertSecretRequestSchema.parse({
        key: requireString(args, 'key'),
        value: requireString(args, 'value'),
        scope: optionalString(args, 'scope') ?? 'global',
        ...(deviceId ? { deviceId } : {}),
        ...(optionalString(args, 'description') ? { description: optionalString(args, 'description') } : {}),
      });
      return client.setSecret(body);
    }
    case 'secrets_get':
      return client.getSecret(requireString(args, 'key'));
    case 'tasks_list': {
      const rawDevice = optionalString(args, 'deviceId');
      const deviceId = rawDevice ? await resolveDeviceId(client, rawDevice) : undefined;
      return client.listTasks(deviceId);
    }
    case 'tasks_create': {
      const deviceId = await resolveDeviceId(client, requireString(args, 'deviceId'));
      const body = CreateTaskRequestSchema.parse({
        deviceId,
        name: requireString(args, 'name'),
        command: requireString(args, 'command'),
        ...(optionalString(args, 'cwd') ? { cwd: optionalString(args, 'cwd') } : {}),
        ...(optionalString(args, 'scheduleCron') ? { scheduleCron: optionalString(args, 'scheduleCron') } : {}),
        ...(optionalStringArray(args, 'secretRefs') ? { secretRefs: optionalStringArray(args, 'secretRefs') } : {}),
        ...(optionalInteger(args, 'timeoutSeconds') !== undefined ? { timeoutSeconds: optionalInteger(args, 'timeoutSeconds') } : {}),
        ...(optionalBoolean(args, 'enabled') !== undefined ? { enabled: optionalBoolean(args, 'enabled') } : {}),
        ...(optionalBoolean(args, 'alertOnFailure') !== undefined ? { alertOnFailure: optionalBoolean(args, 'alertOnFailure') } : {}),
      });
      return client.createTask(body);
    }
    case 'tasks_runs':
      return client.listTaskRuns(requireString(args, 'taskId'), optionalInteger(args, 'limit', 20) ?? 20);
    case 'tasks_run': {
      const outcome = await runTaskNow(client, requireString(args, 'taskId'));
      return { taskId: outcome.taskId, result: outcome.result, run: outcome.run };
    }
    case 'fs_push': {
      const deviceId = await resolveDeviceId(client, requireString(args, 'deviceId'));
      const localPath = requireString(args, 'localPath');
      const remotePath = requireString(args, 'remotePath');
      const content = await readFile(localPath);
      const ticket = await issueDirectTicket(client, {
        deviceId,
        action: 'fs',
        secretRefs: [],
        ttlSeconds: 120,
      });
      return directFsPush(ticket.directUrl, ticket.ticket, {
        remotePath,
        contentBase64: content.toString('base64'),
      });
    }
    case 'exec_command':
      return execCommand(args, client);
    case 'alerts_list':
      return client.listAlerts(optionalInteger(args, 'limit', 30) ?? 30);
    case 'alerts_test':
      return client.testAlert();
    case 'alerts_settings_get':
      return client.getAlertSettings();
    case 'alerts_settings_set': {
      const payload: { emailTo?: string | null; webhookUrl?: string | null } = {};
      if ('emailTo' in args) {
        const val = typeof args.emailTo === 'string' ? args.emailTo.trim() : '';
        payload.emailTo = val || null;
      }
      if ('webhookUrl' in args) {
        const val = typeof args.webhookUrl === 'string' ? args.webhookUrl.trim() : '';
        payload.webhookUrl = val || null;
      }
      return client.updateAlertSettings(payload);
    }
    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}

function rpcError(
  id: string | number | null,
  code: number,
  message: string,
): Record<string, unknown> {
  return { jsonrpc: '2.0', id, error: { code, message } };
}

/**
 * Pure JSON-RPC 2.0 frame handler for the thin MCP server. Returns the response
 * envelope, or `null` for notifications. All errors are surfaced as JSON-RPC
 * errors (or structured MCP tool errors for `tools/call`).
 */
export async function handleMcpMessage(
  message: unknown,
  client: TarmacClient,
): Promise<Record<string, unknown> | null> {
  if (!message || typeof message !== 'object' || Array.isArray(message)) {
    return rpcError(null, -32600, 'Invalid Request');
  }

  const request = message as {
    id?: unknown;
    method?: unknown;
    params?: unknown;
  };
  const id =
    typeof request.id === 'string' || typeof request.id === 'number'
      ? request.id
      : null;
  const isNotification = request.id === undefined || request.id === null;
  const method = typeof request.method === 'string' ? request.method : '';

  if (method === 'notifications/initialized' || method.startsWith('notifications/')) {
    return null;
  }
  if (!method) {
    return isNotification ? null : rpcError(id, -32600, 'Invalid Request');
  }

  try {
    let result: unknown;
    switch (method) {
      case 'initialize':
        result = {
          protocolVersion: PROTOCOL_VERSION,
          capabilities: { tools: {} },
          serverInfo: SERVER_INFO,
        };
        break;
      case 'ping':
        result = {};
        break;
      case 'tools/list':
        result = { tools: TOOLS };
        break;
      case 'tools/call': {
        const params = asArgs(request.params);
        const toolName = requireString(params, 'name');
        const toolArgs = asArgs(params.arguments);
        try {
          const toolResult = await callTool(toolName, toolArgs, client);
          result = {
            content: [
              {
                type: 'text',
                text: JSON.stringify(toolResult ?? null, null, 2),
              },
            ],
          };
        } catch (error) {
          const classified = classifyError(error);
          result = {
            isError: true,
            content: [
              {
                type: 'text',
                text: JSON.stringify(
                  {
                    ok: false,
                    code: classified.code,
                    ...(classified.status !== undefined ? { status: classified.status } : {}),
                    error: classified.error,
                    ...(classified.hint ? { hint: classified.hint } : {}),
                  },
                  null,
                  2,
                ),
              },
            ],
          };
        }
        break;
      }
      default:
        return isNotification ? null : rpcError(id, -32601, `Method not found: ${method}`);
    }

    if (isNotification) return null;
    return { jsonrpc: '2.0', id, result };
  } catch (error) {
    if (isNotification) return null;
    return rpcError(id, -32603, error instanceof Error ? error.message : String(error));
  }
}

/** Read newline-delimited JSON-RPC from stdin and write responses to stdout. */
export async function serveMcp(client?: TarmacClient): Promise<void> {
  let active = client;
  if (!active) {
    const config = await resolveConfig();
    active = new TarmacClient(config);
  }
  const resolved = active;

  const lines = createInterface({ input: process.stdin });
  for await (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    let message: unknown;
    try {
      message = JSON.parse(trimmed);
    } catch (error) {
      process.stderr.write(
        `[tarmac-mcp] invalid JSON: ${error instanceof Error ? error.message : String(error)}\n`,
      );
      continue;
    }

    try {
      const response = await handleMcpMessage(message, resolved);
      if (response) {
        process.stdout.write(`${JSON.stringify(response)}\n`);
      }
    } catch (error) {
      process.stderr.write(
        `[tarmac-mcp] ${error instanceof Error ? error.message : String(error)}\n`,
      );
    }
  }
}
