import { createInterface } from 'node:readline';
import {
  AgentDeployServiceRequestSchema,
  type ServiceRunner,
} from '@tarmac/shared';
import {
  TarmacClient,
  directDeployService,
  directExec,
  directServiceAction,
  directServiceLogs,
  runTaskNow,
} from './client.ts';
import { resolveConfig } from './config.ts';

const PROTOCOL_VERSION = '2024-11-05';
const SERVER_INFO = { name: 'tarmac-mcp', version: '0.1.0' };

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
    description: 'List all devices registered with Tarmac.',
    inputSchema: objectSchema({}),
  },
  {
    name: 'devices_inspect',
    description: 'Inspect a device: metrics, runtime capabilities, ports and access endpoints.',
    inputSchema: objectSchema({ deviceId: { type: 'string', description: 'Device id' } }, ['deviceId']),
  },
  {
    name: 'ports_list',
    description: 'List listening ports reported by a device.',
    inputSchema: objectSchema({ deviceId: { type: 'string', description: 'Device id' } }, ['deviceId']),
  },
  {
    name: 'services_list',
    description: 'List managed services, optionally filtered by device.',
    inputSchema: objectSchema({ deviceId: { type: 'string', description: 'Optional device id' } }),
  },
  {
    name: 'services_deploy',
    description:
      'Deploy or update a service on a device. Secret refs are injected into the process environment.',
    inputSchema: objectSchema(
      {
        deviceId: { type: 'string', description: 'Target device id' },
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
    name: 'services_action',
    description: 'Start, stop or restart a managed service.',
    inputSchema: objectSchema(
      {
        deviceId: { type: 'string', description: 'Device id' },
        serviceName: { type: 'string', description: 'Service name' },
        action: { type: 'string', enum: ['start', 'stop', 'restart'], description: 'Action' },
      },
      ['deviceId', 'serviceName', 'action'],
    ),
  },
  {
    name: 'services_logs',
    description: 'Fetch the most recent log lines for a managed service.',
    inputSchema: objectSchema(
      {
        deviceId: { type: 'string', description: 'Device id' },
        serviceName: { type: 'string', description: 'Service name' },
        tail: { type: 'number', description: 'Number of lines (default 200)' },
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
    name: 'secrets_get',
    description: 'Read a decrypted secret value (requires a token with read access).',
    inputSchema: objectSchema({ key: { type: 'string', description: 'Secret key' } }, ['key']),
  },
  {
    name: 'tasks_list',
    description: 'List automation tasks, optionally filtered by device.',
    inputSchema: objectSchema({ deviceId: { type: 'string', description: 'Optional device id' } }),
  },
  {
    name: 'tasks_run',
    description: 'Run a task immediately on its device and record the manual run.',
    inputSchema: objectSchema({ taskId: { type: 'string', description: 'Task id' } }, ['taskId']),
  },
  {
    name: 'exec_command',
    description: 'Execute a shell command on a device with optional secret injection.',
    inputSchema: objectSchema(
      {
        deviceId: { type: 'string', description: 'Target device id' },
        command: { type: 'string', description: 'Command to run' },
        cwd: { type: 'string', description: 'Working directory' },
        timeoutSeconds: { type: 'number', description: 'Timeout in seconds (default 60)' },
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
  return value
    .map((entry) => {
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

async function issueDirectTicket(
  client: TarmacClient,
  body: { deviceId: string; action: 'read' | 'deploy' | 'exec' | 'restart' | 'task'; secretRefs: string[]; ttlSeconds: number },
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
  const deviceId = requireString(args, 'deviceId');
  const name = requireString(args, 'name');
  const runner = parseRunner(optionalString(args, 'runner'));
  const command = optionalString(args, 'command');
  const cwd = optionalString(args, 'cwd');
  const unitName = optionalString(args, 'unitName');
  const composeFile = optionalString(args, 'composeFile');
  const ports = optionalNumberArray(args, 'ports') ?? [];
  const secretRefs = optionalStringArray(args, 'secretRefs') ?? [];
  const env = optionalStringRecord(args, 'env') ?? {};
  const autoRecover = optionalBoolean(args, 'autoRecover') ?? true;
  const maxRestarts = optionalInteger(args, 'maxRestarts', 5) ?? 5;
  const alertOnDown = optionalBoolean(args, 'alertOnDown') ?? true;

  const ticket = await issueDirectTicket(client, {
    deviceId,
    action: 'deploy',
    secretRefs,
    ttlSeconds: 120,
  });

  const request = AgentDeployServiceRequestSchema.parse({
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
  const deviceId = requireString(args, 'deviceId');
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
  const deviceId = requireString(args, 'deviceId');
  const serviceName = requireString(args, 'serviceName');
  const tail = optionalInteger(args, 'tail', 200) ?? 200;

  const ticket = await issueDirectTicket(client, {
    deviceId,
    action: 'read',
    secretRefs: [],
    ttlSeconds: 60,
  });
  return directServiceLogs(ticket.directUrl, ticket.ticket, serviceName, tail);
}

async function execCommand(args: Args, client: TarmacClient): Promise<unknown> {
  const deviceId = requireString(args, 'deviceId');
  const command = requireString(args, 'command');
  const cwd = optionalString(args, 'cwd');
  const timeoutSeconds = Math.max(
    1,
    Math.min(600, optionalInteger(args, 'timeoutSeconds', 60) ?? 60),
  );
  const secretRefs = optionalStringArray(args, 'secretRefs') ?? [];

  const ticket = await issueDirectTicket(client, {
    deviceId,
    action: 'exec',
    secretRefs,
    ttlSeconds: Math.min(300, Math.max(10, timeoutSeconds + 15)),
  });
  return directExec(ticket.directUrl, ticket.ticket, {
    command,
    ...(cwd ? { cwd } : {}),
    timeoutSeconds,
    env: ticket.injectedEnv,
  });
}

async function callTool(name: string, args: Args, client: TarmacClient): Promise<unknown> {
  switch (name) {
    case 'overview':
      return client.overview();
    case 'devices_list':
      return client.listDevices();
    case 'devices_inspect':
      return client.inspectDevice(requireString(args, 'deviceId'));
    case 'ports_list':
      return client.listPorts(requireString(args, 'deviceId'));
    case 'services_list':
      return client.listServices(optionalString(args, 'deviceId'));
    case 'services_deploy':
      return deployService(args, client);
    case 'services_action':
      return serviceAction(args, client);
    case 'services_logs':
      return serviceLogs(args, client);
    case 'secrets_list':
      return client.listSecrets(optionalString(args, 'scope'));
    case 'secrets_get':
      return client.getSecret(requireString(args, 'key'));
    case 'tasks_list':
      return client.listTasks(optionalString(args, 'deviceId'));
    case 'tasks_run': {
      const outcome = await runTaskNow(client, requireString(args, 'taskId'));
      return { taskId: outcome.taskId, result: outcome.result, run: outcome.run };
    }
    case 'exec_command':
      return execCommand(args, client);
    case 'alerts_list':
      return client.listAlerts(optionalInteger(args, 'limit', 30) ?? 30);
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
 * errors (or MCP tool errors for `tools/call`).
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
          result = {
            isError: true,
            content: [
              {
                type: 'text',
                text: error instanceof Error ? error.message : String(error),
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
