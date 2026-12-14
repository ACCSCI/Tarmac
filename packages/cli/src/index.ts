import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  AgentDeployServiceRequestSchema,
  CreateServiceRequestSchema,
  CreateTaskRequestSchema,
  CreateTokenRequestSchema,
  RegisterDeviceRequestSchema,
  TARMAC_VERSION,
  TokenScopeSchema,
  UpdateDeviceRequestSchema,
  UpdateServiceRequestSchema,
  UpdateTaskRequestSchema,
  UpsertSecretRequestSchema,
  type HealthCheckConfig,
  type ServiceRunner,
  type UpdateServiceRequest,
} from '@tarmac/shared';
import {
  DEFAULT_LOCAL_URL,
  detectLocalBackendUrl,
  getConfigPath,
  isLoopbackUrl,
  readConfig,
  resolveConfig,
  setDefaultProfile,
  upsertProfile,
  type ResolvedCliConfig,
} from './config.ts';
import {
  TarmacApiError,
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
import {
  DEFAULT_MAX_OUTPUT_BYTES,
  classifyError,
  formatDeviceInspect,
  summarizeDevice,
  truncateTextOutput,
} from './disclosure.ts';
import { serveMcp } from './mcp.ts';
import { getPromptCatalog, getPromptTopic, normalizeLang, renderGuide } from './prompts.ts';
import { getSchema, renderCommandHelp, renderTopLevelHelp } from './schema.ts';

export const CLI_VERSION = TARMAC_VERSION;

export interface ParsedArgs {
  positionals: string[];
  flags: Record<string, string | boolean>;
  command: string[];
  json: boolean;
  help: boolean;
}

export function parseArgs(argv: string[]): ParsedArgs {
  const positionals: string[] = [];
  const flags: Record<string, string | boolean> = {};
  let command: string[] = [];

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === undefined) continue;
    if (arg === '--') {
      command = argv.slice(i + 1);
      break;
    }
    if (arg === '-h') {
      flags.help = true;
      continue;
    }
    if (arg.startsWith('--')) {
      const rawKey = arg.slice(2);
      if (!rawKey) continue;
      const eqIdx = rawKey.indexOf('=');
      if (eqIdx > 0) {
        const key = rawKey.slice(0, eqIdx);
        flags[key] = rawKey.slice(eqIdx + 1);
        continue;
      }
      const next = argv[i + 1];
      if (next !== undefined && next !== '--' && !next.startsWith('--') && next !== '-h') {
        flags[rawKey] = next;
        i += 1;
      } else {
        flags[rawKey] = true;
      }
      continue;
    }
    positionals.push(arg);
  }

  const envJson = process.env.TARMAC_OUTPUT?.trim().toLowerCase() === 'json';
  const explicitJsonFalse = flags.json === false || flags.json === 'false';
  const json = explicitJsonFalse ? false : flags.json === true || flags.json === 'true' || envJson;
  const help = flags.help === true || flags.help === 'true';

  return {
    positionals,
    flags,
    command,
    json,
    help,
  };
}

function stringFlag(
  flags: Record<string, string | boolean>,
  key: string,
): string | undefined {
  const value = flags[key];
  return typeof value === 'string' ? value : undefined;
}

function requireFlag(
  flags: Record<string, string | boolean>,
  key: string,
  label = `--${key}`,
): string {
  const value = stringFlag(flags, key);
  if (!value || value.length === 0) {
    throw new Error(`Missing required ${label}`);
  }
  return value;
}

function boolFlag(
  flags: Record<string, string | boolean>,
  key: string,
): boolean | undefined {
  const value = flags[key];
  if (value === undefined) return undefined;
  if (value === true) return true;
  if (value === false) return false;
  if (value === 'true' || value === '1') return true;
  if (value === 'false' || value === '0') return false;
  throw new Error(`Invalid boolean value for --${key}: ${value}`);
}

function intFlag(
  flags: Record<string, string | boolean>,
  key: string,
): number | undefined {
  const value = stringFlag(flags, key);
  if (value === undefined) return undefined;
  const parsed = Number(value);
  if (!Number.isInteger(parsed)) {
    throw new Error(`Invalid integer value for --${key}: ${value}`);
  }
  return parsed;
}

function csvFlag(
  flags: Record<string, string | boolean>,
  key: string,
): string[] | undefined {
  const value = stringFlag(flags, key);
  if (value === undefined) return undefined;
  return value
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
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
    throw new Error(
      `Invalid --runner "${value}". Expected one of: ${SERVICE_RUNNERS.join(', ')}`,
    );
  }
  return value as ServiceRunner;
}

export interface DeviceServiceRef {
  deviceId: string;
  serviceName: string;
}

export function parseDeviceServiceRef(value: string): DeviceServiceRef {
  const slash = value.indexOf('/');
  if (slash <= 0 || slash === value.length - 1) {
    throw new Error(
      `Invalid service reference "${value}". Expected <deviceId>/<serviceName>`,
    );
  }
  return {
    deviceId: value.slice(0, slash),
    serviceName: value.slice(slash + 1),
  };
}

export interface DevicePathRef {
  deviceId: string;
  remotePath: string;
}

export function parseDevicePathRef(value: string): DevicePathRef {
  const colon = value.indexOf(':');
  if (colon <= 0 || colon === value.length - 1) {
    throw new Error(
      `Invalid path reference "${value}". Expected <deviceId>:<remotePath>`,
    );
  }
  return {
    deviceId: value.slice(0, colon),
    remotePath: value.slice(colon + 1),
  };
}

export interface ParsedSshAddress {
  host: string;
  user?: string;
  port?: number;
}

export interface SshConnectionInfo {
  host: string;
  user?: string;
  port: number;
}

export function parseSshAddress(address: string): ParsedSshAddress | undefined {
  let value = address.trim();
  if (!value) return undefined;

  let user: string | undefined;
  const at = value.lastIndexOf('@');
  if (at >= 0) {
    user = value.slice(0, at).trim() || undefined;
    value = value.slice(at + 1);
  }

  let port: number | undefined;
  if (value.startsWith('[')) {
    const close = value.indexOf(']');
    if (close < 0) return undefined;
    const rest = value.slice(close + 1);
    if (rest.startsWith(':')) {
      const parsedPort = Number(rest.slice(1));
      if (Number.isInteger(parsedPort) && parsedPort > 0) port = parsedPort;
    }
    value = value.slice(1, close);
  } else {
    const firstColon = value.indexOf(':');
    const lastColon = value.lastIndexOf(':');
    if (firstColon >= 0 && firstColon === lastColon) {
      const parsedPort = Number(value.slice(lastColon + 1));
      if (Number.isInteger(parsedPort) && parsedPort > 0) {
        port = parsedPort;
        value = value.slice(0, lastColon);
      }
    }
  }

  const host = value.trim();
  if (!host) return undefined;
  return { host, ...(user ? { user } : {}), ...(port ? { port } : {}) };
}

function hostFromDirectUrl(directUrl: string): ParsedSshAddress | undefined {
  try {
    const url = new URL(directUrl);
    const host = url.hostname.replace(/^\[|\]$/g, '');
    if (!host) return undefined;
    const user = url.username ? decodeURIComponent(url.username) : undefined;
    return { host, ...(user ? { user } : {}) };
  } catch {
    return parseSshAddress(directUrl);
  }
}

export function resolveSshConnection(
  device: { accessEndpoints?: unknown; directUrl?: unknown },
  options: { user?: string; port?: number } = {},
): SshConnectionInfo {
  const endpoints = Array.isArray(device.accessEndpoints)
    ? device.accessEndpoints.filter(
        (entry): entry is Record<string, unknown> =>
          Boolean(entry) && typeof entry === 'object',
      )
    : [];

  const candidates = [
    endpoints.find((entry) => entry.type === 'ssh'),
    endpoints.find((entry) => entry.type === 'tailscale'),
  ].filter((entry): entry is Record<string, unknown> => entry !== undefined);

  let parsed: ParsedSshAddress | undefined;
  for (const endpoint of candidates) {
    if (typeof endpoint.address !== 'string') continue;
    parsed = parseSshAddress(endpoint.address);
    if (!parsed) continue;
    const endpointPort =
      typeof endpoint.port === 'number' && Number.isInteger(endpoint.port) && endpoint.port > 0
        ? endpoint.port
        : undefined;
    if (parsed.port === undefined && endpointPort !== undefined) {
      parsed.port = endpointPort;
    }
    break;
  }

  if (!parsed && typeof device.directUrl === 'string' && device.directUrl.length > 0) {
    parsed = hostFromDirectUrl(device.directUrl);
  }

  if (!parsed) {
    throw new Error('Unable to determine an SSH host for this device');
  }

  const user = options.user ?? parsed.user;
  const port = options.port ?? parsed.port ?? 22;
  return { host: parsed.host, ...(user ? { user } : {}), port };
}

function readMaxBytes(flags: Record<string, string | boolean>, json: boolean): number {
  if (boolFlag(flags, 'full') === true) return 0;
  const explicit = intFlag(flags, 'max-bytes');
  if (explicit !== undefined) {
    if (explicit < 128) throw new Error('--max-bytes must be >= 128 (or pass --full)');
    return explicit;
  }
  return json ? DEFAULT_MAX_OUTPUT_BYTES : 0;
}

function isDryRun(flags: Record<string, string | boolean>): boolean {
  return boolFlag(flags, 'dry-run') === true;
}

function emitDryRun(action: string, payload: unknown, json: boolean): void {
  emit({ ok: true, dryRun: true, action, payload }, json, `[dry-run] ${action}: ${JSON.stringify(payload)}`);
}

async function readStdinText(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
  }
  return Buffer.concat(chunks).toString('utf8').replace(/\r?\n$/, '');
}

function secretValue(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    if (typeof record.value === 'string') return record.value;
    if (typeof record.secret === 'string') return record.secret;
  }
  throw new TarmacApiError(500, 'Core returned an invalid secret response');
}

async function readSecretValue(client: TarmacClient, key: string): Promise<string> {
  return secretValue(await client.getSecret(key));
}

async function tryReadSecretValue(
  client: TarmacClient,
  key: string,
): Promise<string | undefined> {
  try {
    return await readSecretValue(client, key);
  } catch {
    return undefined;
  }
}

async function writeTempPrivateKey(privateKey: string): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'tarmac-ssh-'));
  const keyPath = join(directory, 'id_key');
  const contents = privateKey.endsWith('\n') ? privateKey : `${privateKey}\n`;
  await writeFile(keyPath, contents, { mode: 0o600 });
  await chmod(keyPath, 0o600);
  return keyPath;
}

function healthCheckFromFlags(
  flags: Record<string, string | boolean>,
): HealthCheckConfig {
  const intervalSeconds = intFlag(flags, 'health-interval') ?? 30;
  const timeoutSeconds = intFlag(flags, 'health-timeout') ?? 5;
  const failureThreshold = intFlag(flags, 'health-failures') ?? 3;
  const httpTarget = stringFlag(flags, 'health-http');
  const tcpTarget = stringFlag(flags, 'health-tcp');
  if (httpTarget) {
    return { type: 'http', target: httpTarget, intervalSeconds, timeoutSeconds, failureThreshold };
  }
  if (tcpTarget) {
    return { type: 'tcp', target: tcpTarget, intervalSeconds, timeoutSeconds, failureThreshold };
  }
  return { type: 'process', intervalSeconds, timeoutSeconds, failureThreshold };
}

function maskToken(token: string): string {
  if (token.length <= 8) return '***';
  return `${token.slice(0, 4)}...${token.slice(-4)}`;
}

function errorText(error: unknown): string {
  if (error instanceof TarmacApiError) return error.message;
  if (error && typeof error === 'object' && 'issues' in error) {
    const issues = (error as { issues?: unknown }).issues;
    if (issues) return `Validation failed: ${JSON.stringify(issues)}`;
  }
  return error instanceof Error ? error.message : String(error);
}

function cellText(value: unknown, maxLength = 80): string {
  let text: string;
  if (value === null || value === undefined) text = '';
  else if (typeof value === 'string') text = value;
  else if (typeof value === 'number' || typeof value === 'boolean') text = String(value);
  else {
    try {
      text = JSON.stringify(value);
    } catch {
      text = String(value);
    }
  }
  return text.length > maxLength ? `${text.slice(0, maxLength - 1)}…` : text;
}

function renderTable(rows: Array<Record<string, unknown>>): string {
  if (rows.length === 0) return '(no results)';
  const keys: string[] = [];
  for (const row of rows.slice(0, 100)) {
    for (const key of Object.keys(row)) {
      if (!keys.includes(key)) keys.push(key);
    }
  }
  if (keys.length === 0) return '(no results)';

  const widths = keys.map((key) => key.length);
  for (const row of rows) {
    keys.forEach((key, index) => {
      const length = cellText(row[key]).length;
      const current = widths[index] ?? 0;
      if (length > current) widths[index] = length;
    });
  }

  const header = keys.map((key, index) => key.padEnd(widths[index] ?? 0)).join('  ');
  const separator = widths.map((width) => '-'.repeat(width)).join('  ');
  const lines = rows.map((row) =>
    keys.map((key, index) => cellText(row[key]).padEnd(widths[index] ?? 0)).join('  '),
  );
  return [header, separator, ...lines].join('\n');
}

function renderValue(value: unknown): string {
  if (Array.isArray(value)) {
    if (value.every((entry) => entry && typeof entry === 'object' && !Array.isArray(entry))) {
      return renderTable(value as Array<Record<string, unknown>>);
    }
    if (value.length === 0) return '(no results)';
    return value.map((entry) => cellText(entry)).join('\n');
  }
  if (value && typeof value === 'object') {
    return Object.entries(value as Record<string, unknown>)
      .map(([key, entry]) => `${key}: ${cellText(entry)}`)
      .join('\n');
  }
  return cellText(value);
}

function emit(value: unknown, json: boolean, human?: string): void {
  if (json) {
    console.log(JSON.stringify(value, null, 2));
    return;
  }
  console.log(human ?? renderValue(value));
}

function extractServiceId(value: unknown): string | undefined {
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const service = record.service;
    if (service && typeof service === 'object') {
      const id = (service as Record<string, unknown>).id;
      if (typeof id === 'string') return id;
    }
    if (typeof record.id === 'string') return record.id;
  }
  return undefined;
}

function listOf(value: unknown, preferred?: string): Array<Record<string, unknown>> {
  let list: unknown[] | undefined;
  if (Array.isArray(value)) {
    list = value;
  } else if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    if (preferred && Array.isArray(record[preferred])) {
      list = record[preferred] as unknown[];
    } else {
      for (const entry of Object.values(record)) {
        if (Array.isArray(entry)) {
          list = entry;
          break;
        }
      }
    }
  }

  if (!list) return value === undefined || value === null ? [] : [value as Record<string, unknown>];
  return list.map((entry) =>
    entry && typeof entry === 'object' ? (entry as Record<string, unknown>) : { value: entry },
  );
}

export function resolveWorkspaceProfileFlag(parsed: ParsedArgs): string | undefined {
  const explicitWorkspace = stringFlag(parsed.flags, 'workspace');
  if (explicitWorkspace && explicitWorkspace.trim().length > 0) {
    return explicitWorkspace.trim();
  }
  const cmd = parsed.positionals[0];
  const sub = parsed.positionals[1];
  // `devices register/update --profile <eco|standard|full>` uses `--profile` for device profile.
  if (cmd === 'devices' && (sub === 'register' || sub === 'update')) {
    return undefined;
  }
  const explicitProfile = stringFlag(parsed.flags, 'profile');
  return explicitProfile && explicitProfile.trim().length > 0
    ? explicitProfile.trim()
    : undefined;
}

async function makeClientWithMeta(parsed: ParsedArgs): Promise<{
  client: TarmacClient;
  config: ResolvedCliConfig;
}> {
  const config = await resolveConfig({ profile: resolveWorkspaceProfileFlag(parsed) });
  return { client: new TarmacClient(config), config };
}

async function makeClient(parsed: ParsedArgs): Promise<TarmacClient> {
  const { client } = await makeClientWithMeta(parsed);
  return client;
}

function usage(): string {
  return renderTopLevelHelp();
}

async function dispatch(parsed: ParsedArgs): Promise<void> {
  const { positionals, flags, json, help } = parsed;
  const command = positionals[0];
  const sub = positionals[1];

  if (flags.version === true || command === 'version' || command === '-v') {
    emit({ name: 'tarmac', version: CLI_VERSION }, json, `tarmac ${CLI_VERSION}`);
    return;
  }

  if (help || !command) {
    if (!command || command === 'help') {
      if (json) {
        emit(getSchema(), true);
      } else {
        console.log(renderTopLevelHelp());
      }
      return;
    }
    const scoped = renderCommandHelp(command, sub);
    if (scoped) {
      if (json) {
        emit(getSchema(sub ? `${command}.${sub}` : command), true);
      } else {
        console.log(scoped);
      }
      return;
    }
    if (json) {
      emit(getSchema(), true);
    } else {
      console.log(renderTopLevelHelp());
    }
    return;
  }

  switch (command) {
    case 'schema': {
      const topic = positionals.slice(1).join('.').trim() || undefined;
      emit(getSchema(topic), true);
      return;
    }
    case 'auth': {
      if (sub === 'login') {
        const requestedProfile = resolveWorkspaceProfileFlag(parsed);
        let url = stringFlag(flags, 'url')?.replace(/\/+$/, '');
        if (!url) {
          if (requestedProfile === 'local') {
            url = (await detectLocalBackendUrl()) ?? DEFAULT_LOCAL_URL;
          } else {
            url = requireFlag(flags, 'url').replace(/\/+$/, '');
          }
        }
        const profileName = requestedProfile ?? (isLoopbackUrl(url) ? 'local' : 'cloud');
        const setDefault = flags['no-default'] !== true;
        const explicitToken = stringFlag(flags, 'token');
        if (explicitToken) {
          await upsertProfile(profileName, { url, token: explicitToken }, { setDefault });
          emit(
            {
              ok: true,
              profile: profileName,
              default: setDefault,
              url,
              token: maskToken(explicitToken),
              configPath: getConfigPath(),
            },
            json,
            `Logged in profile "${profileName}" -> ${url} (token ${maskToken(explicitToken)})`,
          );
          return;
        }

        if (isLoopbackUrl(url)) {
          try {
            const statusRes = await fetch(`${url}/api/v1/setup/status`, {
              signal: AbortSignal.timeout(1000),
            });
            if (statusRes.ok) {
              const statusJson = (await statusRes.json()) as { localMode?: boolean };
              if (statusJson.localMode) {
                await upsertProfile(profileName, { url }, { setDefault });
                emit(
                  {
                    ok: true,
                    profile: profileName,
                    default: setDefault,
                    url,
                    token: '(local zero-auth)',
                    configPath: getConfigPath(),
                  },
                  json,
                  `Connected local profile "${profileName}" -> ${url} (zero-auth)`,
                );
                return;
              }
            }
          } catch {
            // Fall through to device flow if not reachable or not localMode.
          }
        }

        // Browser Device Authorization Flow (like `cf auth login` / `gh auth login`)
        const clientName = stringFlag(flags, 'name') ?? 'tarmac-cli';
        const noOpen = flags['no-open'] === true;

        const startRes = await fetch(`${url}/api/v1/auth/device/start`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ name: clientName }),
        });
        if (!startRes.ok) {
          const text = await startRes.text();
          throw new Error(`Failed to start device authorization (HTTP ${startRes.status}): ${text}`);
        }
        const started = (await startRes.json()) as {
          deviceCode: string;
          userCode: string;
          verificationUrl: string;
          expiresIn: number;
          interval: number;
        };

        console.error('');
        console.error(`  Verification Code : ${started.userCode}`);
        console.error(`  Open in browser   : ${started.verificationUrl}`);
        console.error('  Waiting for approval in browser...');
        console.error('');

        if (!noOpen) {
          try {
            if (process.platform === 'win32') {
              Bun.spawn(['cmd', '/c', 'start', '', started.verificationUrl], {
                stdout: 'ignore',
                stderr: 'ignore',
              });
            } else if (process.platform === 'darwin') {
              Bun.spawn(['open', started.verificationUrl], { stdout: 'ignore', stderr: 'ignore' });
            } else {
              Bun.spawn(['xdg-open', started.verificationUrl], { stdout: 'ignore', stderr: 'ignore' });
            }
          } catch {
            // Ignore browser launch errors in headless environments
          }
        }

        const deadline = Date.now() + started.expiresIn * 1000;
        const intervalMs = Math.max(1500, (started.interval || 2) * 1000);
        while (Date.now() < deadline) {
          await Bun.sleep(intervalMs);
          const pollRes = await fetch(`${url}/api/v1/auth/device/poll`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ deviceCode: started.deviceCode }),
          });
          if (!pollRes.ok) continue;
          const polled = (await pollRes.json()) as {
            status: string;
            token?: string;
            approvedBy?: string;
          };
          if (polled.status === 'pending') continue;
          if (polled.status === 'denied') {
            throw new Error('Authorization request was denied in browser.');
          }
          if (polled.status === 'expired') {
            throw new Error('Authorization request expired. Please run `tarmac auth login` again.');
          }
          if (polled.status === 'approved' && polled.token) {
            await upsertProfile(profileName, { url, token: polled.token }, { setDefault });
            emit(
              {
                ok: true,
                profile: profileName,
                default: setDefault,
                url,
                token: maskToken(polled.token),
                approvedBy: polled.approvedBy ?? null,
                configPath: getConfigPath(),
              },
              json,
              `✓ Authorized profile "${profileName}" by ${polled.approvedBy ?? 'admin'}! Saved credentials to ${getConfigPath()}`,
            );
            return;
          }
        }
        throw new Error('Timed out waiting for browser authorization.');
      }
      if (sub === 'profiles' || sub === 'list') {
        const fileConfig = await readConfig();
        const detectedLocal = await detectLocalBackendUrl();
        const combined: Record<string, { url: string; token?: string }> = {
          ...(fileConfig.profiles ?? {}),
        };
        if (Object.keys(combined).length === 0 && fileConfig.url) {
          combined[isLoopbackUrl(fileConfig.url) ? 'local' : 'cloud'] = {
            url: fileConfig.url,
            ...(fileConfig.token ? { token: fileConfig.token } : {}),
          };
        }
        const activeName =
          fileConfig.defaultProfile ??
          (fileConfig.url
            ? isLoopbackUrl(fileConfig.url)
              ? 'local'
              : 'cloud'
            : detectedLocal
              ? 'local'
              : undefined);
        const rows = Object.entries(combined).map(([name, entry]) => ({
          profile: name,
          active: name === activeName,
          url: entry.url,
          auth: entry.token ? maskToken(entry.token) : '(zero-auth)',
          source: 'saved',
        }));
        if (!combined.local) {
          rows.unshift({
            profile: 'local',
            active: activeName === 'local',
            url: detectedLocal ?? DEFAULT_LOCAL_URL,
            auth: '(zero-auth)',
            source: detectedLocal ? 'auto-detected' : 'built-in',
          });
        }
        if (json) {
          emit(
            {
              defaultProfile: activeName ?? null,
              localReachable: Boolean(detectedLocal),
              localUrl: detectedLocal ?? null,
              configPath: getConfigPath(),
              profiles: rows,
            },
            true,
          );
        } else {
          emit(rows, false);
        }
        return;
      }
      if (sub === 'use') {
        const targetProfile = positionals[2];
        if (!targetProfile) {
          throw new Error('Usage: tarmac auth use <profile>');
        }
        const updated = await setDefaultProfile(targetProfile);
        emit(
          {
            ok: true,
            defaultProfile: updated.defaultProfile ?? targetProfile,
            url: updated.url ?? null,
            configPath: getConfigPath(),
          },
          json,
          `Default workspace profile set to "${updated.defaultProfile ?? targetProfile}"`,
        );
        return;
      }
      if (sub === 'whoami') {
        const { client, config } = await makeClientWithMeta(parsed);
        const result = await client.whoami();
        if (result && typeof result === 'object' && !Array.isArray(result)) {
          emit(
            {
              profile: config.profile ?? null,
              url: config.url,
              ...(result as Record<string, unknown>),
            },
            json,
          );
        } else {
          emit(result, json);
        }
        return;
      }
      throw new Error('Usage: tarmac auth <login|profiles|use|whoami>');
    }

    case 'overview': {
      const client = await makeClient(parsed);
      emit(await client.overview(), json);
      return;
    }

    case 'devices': {
      if (sub === 'list') {
        const full = boolFlag(flags, 'full') ?? false;
        const client = await makeClient(parsed);
        const rows = listOf(await client.listDevices(), 'devices');
        emit(full ? rows : rows.map(summarizeDevice), json);
        return;
      }
      if (sub === 'inspect') {
        const target = positionals[2];
        if (!target) throw new Error('Usage: tarmac devices inspect <idOrName>');
        const full = boolFlag(flags, 'full') ?? false;
        const include = csvFlag(flags, 'include');
        const client = await makeClient(parsed);
        const device = await resolveDeviceRecord(client, target);
        emit(formatDeviceInspect(device, { full, include }), json);
        return;
      }
      if (sub === 'register') {
        const body = RegisterDeviceRequestSchema.parse({
          name: requireFlag(flags, 'name'),
          os: stringFlag(flags, 'os') ?? 'linux',
          profile: stringFlag(flags, 'profile') ?? 'standard',
          sleepPolicy: stringFlag(flags, 'sleep-policy') ?? 'always_on',
          ...(stringFlag(flags, 'direct-url')
            ? { directUrl: stringFlag(flags, 'direct-url') }
            : {}),
        });
        if (isDryRun(flags)) {
          emitDryRun('devices.register', body, json);
          return;
        }
        const client = await makeClient(parsed);
        emit(await client.registerDevice(body), json);
        return;
      }
      if (sub === 'update') {
        const target = positionals[2];
        if (!target) throw new Error('Usage: tarmac devices update <idOrName> [options]');
        const patch: Record<string, unknown> = {};
        const offlineAlert = boolFlag(flags, 'offline-alert');
        if (offlineAlert !== undefined) patch.offlineAlert = offlineAlert;
        const profile = stringFlag(flags, 'profile');
        if (profile !== undefined) patch.profile = profile;
        const directUrl = stringFlag(flags, 'direct-url');
        if (directUrl !== undefined) patch.directUrl = directUrl;
        const body = UpdateDeviceRequestSchema.parse(patch);
        const client = await makeClient(parsed);
        const id = await resolveDeviceId(client, target);
        if (isDryRun(flags)) {
          emitDryRun('devices.update', { id, patch: body }, json);
          return;
        }
        emit(await client.updateDevice(id, body), json);
        return;
      }
      if (sub === 'upgrade') {
        const target = positionals[2];
        if (!target) {
          throw new Error(
            'Usage: tarmac devices upgrade <idOrName> [--version <ver>] [--url <url>] [--binary <path>] [--queue] [--dry-run]',
          );
        }
        const client = await makeClient(parsed);
        const result = await upgradeDeviceTarget(client, {
          target,
          version: stringFlag(flags, 'version'),
          downloadUrl: stringFlag(flags, 'url'),
          binaryPath: stringFlag(flags, 'binary'),
          queue: boolFlag(flags, 'queue') ?? false,
          dryRun: isDryRun(flags),
        });
        emit(
          result,
          json,
          result.dryRun
            ? `Dry run: ${JSON.stringify(result.payload)}`
            : `Upgrade triggered for ${String(result.deviceName ?? target)} (${String(result.method)}) -> v${String(result.targetVersion)}`,
        );
        return;
      }
      if (sub === 'delete') {
        const target = positionals[2];
        if (!target) throw new Error('Usage: tarmac devices delete <idOrName>');
        const client = await makeClient(parsed);
        const id = await resolveDeviceId(client, target);
        if (isDryRun(flags)) {
          emitDryRun('devices.delete', { id, target }, json);
          return;
        }
        const result = await client.deleteDevice(id);
        emit(result ?? { ok: true, id }, json, `Deleted device ${id}`);
        return;
      }
      throw new Error('Usage: tarmac devices <list|inspect|register|update|upgrade|delete>');
    }

    case 'ports': {
      if (sub === 'list') {
        const target = requireFlag(flags, 'device', '--device <idOrName>');
        const client = await makeClient(parsed);
        const deviceId = await resolveDeviceId(client, target);
        const rows = listOf(await client.listPorts(deviceId), 'ports');
        emit(rows, json);
        return;
      }
      throw new Error('Usage: tarmac ports list --device <idOrName>');
    }

    case 'services': {
      if (sub === 'list') {
        const target = stringFlag(flags, 'device');
        const client = await makeClient(parsed);
        const deviceId = target ? await resolveDeviceId(client, target) : undefined;
        const rows = listOf(await client.listServices(deviceId), 'services');
        emit(rows, json);
        return;
      }
      if (sub === 'create') {
        const rawDevice = requireFlag(flags, 'device', '--device <idOrName>');
        const client = await makeClient(parsed);
        const deviceId = await resolveDeviceId(client, rawDevice);
        const body = CreateServiceRequestSchema.parse({
          deviceId,
          name: requireFlag(flags, 'name'),
          runner: parseRunner(stringFlag(flags, 'runner')),
          ...(stringFlag(flags, 'cmd') ? { command: stringFlag(flags, 'cmd') } : {}),
          ...(stringFlag(flags, 'cwd') ? { cwd: stringFlag(flags, 'cwd') } : {}),
          ...(stringFlag(flags, 'unit-name')
            ? { unitName: stringFlag(flags, 'unit-name') }
            : {}),
          ...(stringFlag(flags, 'compose-file')
            ? { composeFile: stringFlag(flags, 'compose-file') }
            : {}),
          ...(stringFlag(flags, 'secret-ref')
            ? { secretRefs: csvFlag(flags, 'secret-ref') }
            : {}),
          ...(boolFlag(flags, 'auto-recover') !== undefined
            ? { autoRecover: boolFlag(flags, 'auto-recover') }
            : {}),
          ...(boolFlag(flags, 'alert-on-down') !== undefined
            ? { alertOnDown: boolFlag(flags, 'alert-on-down') }
            : {}),
          ...(intFlag(flags, 'max-restarts') !== undefined
            ? { maxRestarts: intFlag(flags, 'max-restarts') }
            : {}),
          healthCheck: healthCheckFromFlags(flags),
        });
        if (isDryRun(flags)) {
          emitDryRun('services.create', body, json);
          return;
        }
        emit(await client.createService(body), json);
        return;
      }
      if (sub === 'deploy') {
        const rawDevice = requireFlag(flags, 'device', '--device <idOrName>');
        const name = requireFlag(flags, 'name');
        const runner = parseRunner(stringFlag(flags, 'runner'));
        const command = stringFlag(flags, 'cmd');
        const cwd = stringFlag(flags, 'cwd');
        const unitName = stringFlag(flags, 'unit-name');
        const composeFile = stringFlag(flags, 'compose-file');
        const secretRefs = csvFlag(flags, 'secret-ref') ?? [];
        const autoRecover = boolFlag(flags, 'auto-recover') ?? true;
        const alertOnDown = boolFlag(flags, 'alert-on-down') ?? true;
        const maxRestarts = intFlag(flags, 'max-restarts') ?? 5;
        const healthCheck = healthCheckFromFlags(flags);

        const client = await makeClient(parsed);
        const deviceId = await resolveDeviceId(client, rawDevice);

        const portFlag = stringFlag(flags, 'port');
        let ports: number[] = [];
        if (portFlag === 'auto') {
          ports = isDryRun(flags) ? [0] : [await client.suggestPort(deviceId)];
        } else if (portFlag !== undefined) {
          const parsedPort = Number(portFlag);
          if (!Number.isInteger(parsedPort) || parsedPort < 1 || parsedPort > 65535) {
            throw new Error(`Invalid --port value: ${portFlag}`);
          }
          ports = [parsedPort];
        }

        const createBody = CreateServiceRequestSchema.parse({
          deviceId,
          name,
          runner,
          ...(command ? { command } : {}),
          ...(cwd ? { cwd } : {}),
          ...(unitName ? { unitName } : {}),
          ...(composeFile ? { composeFile } : {}),
          ports: portFlag === 'auto' && isDryRun(flags) ? [] : ports,
          secretRefs,
          autoRecover,
          maxRestarts,
          alertOnDown,
          healthCheck,
        });

        if (isDryRun(flags)) {
          emitDryRun(
            'services.deploy',
            { ...createBody, portAllocation: portFlag === 'auto' ? 'auto' : ports },
            json,
          );
          return;
        }

        const existingRows = listOf(await client.listServices(deviceId), 'services');
        const existing = existingRows.find((row) => row.name === name);
        const existingId = existing && typeof existing.id === 'string' ? existing.id : undefined;

        let registeredId = existingId;
        if (existingId) {
          const updateBody = { ...createBody } as Record<string, unknown>;
          delete updateBody.deviceId;
          const updated = await client.updateService(
            existingId,
            updateBody as UpdateServiceRequest,
          );
          registeredId = extractServiceId(updated) ?? existingId;
        } else {
          const created = await client.createService(createBody);
          registeredId = extractServiceId(created);
        }

        const ticket = await client.issueTicket({
          deviceId,
          action: 'deploy',
          secretRefs,
          ttlSeconds: 120,
        });

        if (!ticket || typeof ticket.ticket !== 'string' || typeof ticket.directUrl !== 'string') {
          throw new Error('Core returned an invalid ticket response');
        }

        const deployRequest = AgentDeployServiceRequestSchema.parse({
          ...(registeredId ? { id: registeredId } : {}),
          name,
          runner,
          ...(command ? { command } : {}),
          ...(cwd ? { cwd } : {}),
          ...(unitName ? { unitName } : {}),
          ...(composeFile ? { composeFile } : {}),
          ports,
          env: { ...(ticket.injectedEnv ?? {}) },
          autoRecover,
          maxRestarts,
          alertOnDown,
          healthCheck,
        });

        const result = await directDeployService(
          ticket.directUrl,
          ticket.ticket,
          deployRequest,
        );
        emit(
          result,
          json,
          `Deployed ${name} to ${deviceId} (runner ${runner}${
            ports.length > 0 ? `, port ${ports.join(',')}` : ''
          })`,
        );
        return;
      }
      if (sub === 'update') {
        const id = positionals[2];
        if (!id) throw new Error('Usage: tarmac services update <serviceId> [options]');
        const patch: Record<string, unknown> = {};
        if (stringFlag(flags, 'name')) patch.name = stringFlag(flags, 'name');
        if (stringFlag(flags, 'runner')) patch.runner = parseRunner(stringFlag(flags, 'runner'));
        if (stringFlag(flags, 'cmd') !== undefined) patch.command = stringFlag(flags, 'cmd');
        if (stringFlag(flags, 'cwd') !== undefined) patch.cwd = stringFlag(flags, 'cwd');
        if (stringFlag(flags, 'unit-name') !== undefined) patch.unitName = stringFlag(flags, 'unit-name');
        if (stringFlag(flags, 'compose-file') !== undefined) patch.composeFile = stringFlag(flags, 'compose-file');
        const portNum = intFlag(flags, 'port');
        if (portNum !== undefined) patch.ports = [portNum];
        const secretRefs = csvFlag(flags, 'secret-ref');
        if (secretRefs !== undefined) patch.secretRefs = secretRefs;
        const autoRecover = boolFlag(flags, 'auto-recover');
        if (autoRecover !== undefined) patch.autoRecover = autoRecover;
        const alertOnDown = boolFlag(flags, 'alert-on-down');
        if (alertOnDown !== undefined) patch.alertOnDown = alertOnDown;
        const maxRestarts = intFlag(flags, 'max-restarts');
        if (maxRestarts !== undefined) patch.maxRestarts = maxRestarts;
        const body = UpdateServiceRequestSchema.parse(patch);
        if (isDryRun(flags)) {
          emitDryRun('services.update', { id, patch: body }, json);
          return;
        }
        const client = await makeClient(parsed);
        emit(await client.updateService(id, body as UpdateServiceRequest), json);
        return;
      }
      if (sub === 'delete') {
        const id = positionals[2];
        if (!id) throw new Error('Usage: tarmac services delete <serviceId>');
        if (isDryRun(flags)) {
          emitDryRun('services.delete', { id }, json);
          return;
        }
        const client = await makeClient(parsed);
        const result = await client.deleteService(id);
        emit(result ?? { ok: true, id }, json, `Deleted service ${id}`);
        return;
      }
      if (sub === 'start' || sub === 'stop' || sub === 'restart') {
        const ref = parseDeviceServiceRef(positionals[2] ?? '');
        const client = await makeClient(parsed);
        const deviceId = await resolveDeviceId(client, ref.deviceId);
        const ticket = await client.issueTicket({
          deviceId,
          action: 'restart',
          secretRefs: [],
          ttlSeconds: 60,
        });
        if (!ticket || typeof ticket.ticket !== 'string' || typeof ticket.directUrl !== 'string') {
          throw new Error('Core returned an invalid ticket response');
        }
        const result = await directServiceAction(
          ticket.directUrl,
          ticket.ticket,
          ref.serviceName,
          sub,
        );
        emit(
          result,
          json,
          `${sub} requested for ${ref.serviceName} on ${deviceId}`,
        );
        return;
      }
      if (sub === 'logs') {
        const ref = parseDeviceServiceRef(positionals[2] ?? '');
        const tail = intFlag(flags, 'tail') ?? 200;
        const maxBytes = readMaxBytes(flags, json);
        const client = await makeClient(parsed);
        const deviceId = await resolveDeviceId(client, ref.deviceId);
        const ticket = await client.issueTicket({
          deviceId,
          action: 'read',
          secretRefs: [],
          ttlSeconds: 60,
        });
        if (!ticket || typeof ticket.ticket !== 'string' || typeof ticket.directUrl !== 'string') {
          throw new Error('Core returned an invalid ticket response');
        }
        const result = await directServiceLogs(
          ticket.directUrl,
          ticket.ticket,
          ref.serviceName,
          tail,
        );
        const bounded = truncateTextOutput(result.text, maxBytes, 'tail');
        if (json) {
          emit(
            {
              name: result.name,
              lines: bounded.truncated ? bounded.text.split(/\r?\n/) : result.lines,
              text: bounded.text,
              truncated: bounded.truncated,
              totalBytes: bounded.totalBytes,
            },
            true,
          );
        } else {
          console.log(bounded.text.length > 0 ? bounded.text : `(no logs for ${ref.serviceName})`);
        }
        return;
      }
      throw new Error(
        'Usage: tarmac services <list|create|deploy|update|delete|start|stop|restart|logs>',
      );
    }

    case 'secrets': {
      if (sub === 'list') {
        const client = await makeClient(parsed);
        const rows = listOf(await client.listSecrets(stringFlag(flags, 'scope')), 'secrets');
        emit(rows, json);
        return;
      }
      if (sub === 'set') {
        const key = positionals[2];
        if (!key) {
          throw new Error(
            'Usage: tarmac secrets set <key> [value] [--value-stdin | --from-env <ENV>] [--scope <scope>] [--device <idOrName>]',
          );
        }
        let value = positionals[3];
        const fromEnv = stringFlag(flags, 'from-env');
        const valueStdin = boolFlag(flags, 'value-stdin') === true;
        if (fromEnv) {
          const envVal = process.env[fromEnv];
          if (envVal === undefined) {
            throw new Error(`Environment variable "${fromEnv}" is not set`);
          }
          value = envVal;
        } else if (valueStdin) {
          value = await readStdinText();
        }
        if (value === undefined || value.length === 0) {
          throw new Error(
            'Missing secret value. Pass [value], --value-stdin, or --from-env <VAR>.',
          );
        }
        const client = await makeClient(parsed);
        const rawDevice = stringFlag(flags, 'device');
        const deviceId = rawDevice ? await resolveDeviceId(client, rawDevice) : undefined;
        const body = UpsertSecretRequestSchema.parse({
          key,
          value,
          scope: stringFlag(flags, 'scope') ?? 'global',
          ...(deviceId ? { deviceId } : {}),
          ...(stringFlag(flags, 'description') ? { description: stringFlag(flags, 'description') } : {}),
        });
        if (isDryRun(flags)) {
          emitDryRun(
            'secrets.set',
            { key: body.key, scope: body.scope, deviceId: body.deviceId ?? null, value: '***redacted***' },
            json,
          );
          return;
        }
        const result = await client.setSecret(body);
        emit(result ?? { ok: true, key, scope: body.scope }, json);
        return;
      }
      if (sub === 'get') {
        const key = positionals[2];
        if (!key) throw new Error('Usage: tarmac secrets get <key>');
        const client = await makeClient(parsed);
        emit(await client.getSecret(key), json);
        return;
      }
      if (sub === 'delete') {
        const key = positionals[2];
        if (!key) throw new Error('Usage: tarmac secrets delete <key>');
        if (isDryRun(flags)) {
          emitDryRun('secrets.delete', { key }, json);
          return;
        }
        const client = await makeClient(parsed);
        const result = await client.deleteSecret(key);
        emit(result ?? { ok: true, key }, json);
        return;
      }
      throw new Error('Usage: tarmac secrets <list|set|get|delete>');
    }

    case 'tokens': {
      if (sub === 'list') {
        const client = await makeClient(parsed);
        const rows = listOf(await client.listTokens(), 'tokens');
        emit(rows, json);
        return;
      }
      if (sub === 'create') {
        const expiresInDays = intFlag(flags, 'expires-in-days');
        const body = CreateTokenRequestSchema.parse({
          name: requireFlag(flags, 'name'),
          scope: TokenScopeSchema.parse({
            isFullAdmin: boolFlag(flags, 'admin') ?? false,
            devices: csvFlag(flags, 'devices') ?? ['*'],
            actions: csvFlag(flags, 'actions') ?? ['read'],
            secretMode: stringFlag(flags, 'secret-mode') ?? 'none',
            secretScopes: csvFlag(flags, 'secret-scopes') ?? [],
          }),
          ...(expiresInDays !== undefined ? { expiresInDays } : {}),
        });
        const client = await makeClient(parsed);
        emit(await client.createToken(body), json);
        return;
      }
      if (sub === 'revoke') {
        const id = positionals[2];
        if (!id) throw new Error('Usage: tarmac tokens revoke <id>');
        const client = await makeClient(parsed);
        const result = await client.revokeToken(id);
        emit(result ?? { ok: true, id }, json);
        return;
      }
      throw new Error('Usage: tarmac tokens <list|create|revoke>');
    }

    case 'audit': {
      if (sub === 'list') {
        const limit = intFlag(flags, 'limit') ?? 50;
        if (limit < 1 || limit > 1000) {
          throw new Error('--limit must be between 1 and 1000');
        }
        const client = await makeClient(parsed);
        const rows = listOf(await client.listAudit(limit));
        emit(rows, json);
        return;
      }
      throw new Error('Usage: tarmac audit list [--limit 50]');
    }

    case 'ssh': {
      const target = positionals[1];
      if (!target) {
        throw new Error(
          'Usage: tarmac ssh <deviceIdOrName> [--user <user>] [--port <port>] [--key-secret <secretKey>] [-- <command>]',
        );
      }

      const port = intFlag(flags, 'port');
      if (port !== undefined && (port < 1 || port > 65535)) {
        throw new Error('--port must be between 1 and 65535');
      }

      const client = await makeClient(parsed);
      const device = await resolveDeviceRecord(client, target);
      const connection = resolveSshConnection(device, {
        ...(stringFlag(flags, 'user') ? { user: stringFlag(flags, 'user') } : {}),
        ...(port !== undefined ? { port } : {}),
      });

      const keySecret = stringFlag(flags, 'key-secret');
      let privateKey: string | undefined;
      if (keySecret) {
        privateKey = await readSecretValue(client, keySecret);
      } else if (typeof device.name === 'string' && device.name.length > 0) {
        privateKey = await tryReadSecretValue(client, `ssh/${device.name}/private_key`);
      }

      const interactive = boolFlag(flags, 'interactive') === true;
      const nonInteractive = !interactive && (parsed.command.length > 0 || json || !process.stdin.isTTY);
      const maxBytes = readMaxBytes(flags, json);

      let tempKeyPath: string | undefined;
      try {
        const sshArgs: string[] = [];
        if (nonInteractive) {
          sshArgs.push(
            '-o',
            'BatchMode=yes',
            '-o',
            'ConnectTimeout=10',
            '-o',
            'StrictHostKeyChecking=accept-new',
          );
        }
        if (privateKey) {
          tempKeyPath = await writeTempPrivateKey(privateKey);
          sshArgs.push('-i', tempKeyPath);
        }
        if (connection.port !== 22) {
          sshArgs.push('-p', String(connection.port));
        }

        const destination = connection.user
          ? `${connection.user}@${connection.host}`
          : connection.host;

        if (json && parsed.command.length > 0) {
          const startedAt = Date.now();
          const proc = Bun.spawn(['ssh', ...sshArgs, destination, ...parsed.command], {
            stdin: 'ignore',
            stdout: 'pipe',
            stderr: 'pipe',
          });
          const [rawStdout, rawStderr, exitCode] = await Promise.all([
            new Response(proc.stdout).text(),
            new Response(proc.stderr).text(),
            proc.exited,
          ]);
          const outBounded = truncateTextOutput(rawStdout, maxBytes, 'head-tail');
          const errBounded = truncateTextOutput(rawStderr, maxBytes, 'head-tail');
          emit(
            {
              ok: exitCode === 0,
              host: connection.host,
              user: connection.user ?? null,
              port: connection.port,
              command: parsed.command.join(' '),
              exitCode,
              durationMs: Date.now() - startedAt,
              stdout: outBounded.text,
              stderr: errBounded.text,
              truncated: outBounded.truncated || errBounded.truncated,
              stdoutTotalBytes: outBounded.totalBytes,
              stderrTotalBytes: errBounded.totalBytes,
            },
            true,
          );
          if (exitCode !== 0) {
            process.exitCode = exitCode > 0 && exitCode < 256 ? exitCode : 1;
          }
          return;
        }

        const proc = Bun.spawn(['ssh', ...sshArgs, destination, ...parsed.command], {
          stdin: 'inherit',
          stdout: 'inherit',
          stderr: 'inherit',
        });
        const exitCode = await proc.exited;
        if (exitCode !== 0) {
          process.exitCode = exitCode > 0 && exitCode < 256 ? exitCode : 1;
        }
        return;
      } finally {
        if (tempKeyPath) {
          await rm(dirname(tempKeyPath), { recursive: true, force: true }).catch(() => {});
        }
      }
    }

    case 'exec': {
      const rawDevice = requireFlag(flags, 'device', '--device <idOrName>');
      const commandText = parsed.command.join(' ').trim();
      if (!commandText) {
        throw new Error(
          'Missing command. Usage: tarmac exec --device <idOrName> [options] -- <command>',
        );
      }
      const timeoutSeconds = intFlag(flags, 'timeout') ?? 60;
      if (timeoutSeconds < 1 || timeoutSeconds > 600) {
        throw new Error('--timeout must be between 1 and 600 seconds');
      }
      const secretRefs = csvFlag(flags, 'secret-ref') ?? [];
      const cwd = stringFlag(flags, 'cwd');
      const maxBytes = readMaxBytes(flags, json);

      const client = await makeClient(parsed);
      const deviceId = await resolveDeviceId(client, rawDevice);
      const ticket = await client.issueTicket({
        deviceId,
        action: 'exec',
        secretRefs,
        ttlSeconds: Math.min(300, Math.max(10, timeoutSeconds + 15)),
      });

      if (
        !ticket ||
        typeof ticket.ticket !== 'string' ||
        typeof ticket.directUrl !== 'string'
      ) {
        throw new Error('Core returned an invalid ticket response');
      }

      const result = await directExec(ticket.directUrl, ticket.ticket, {
        command: commandText,
        ...(cwd ? { cwd } : {}),
        timeoutSeconds,
        env: ticket.injectedEnv ?? {},
      });

      if (json) {
        const outBounded = truncateTextOutput(result.stdout ?? '', maxBytes, 'head-tail');
        const errBounded = truncateTextOutput(result.stderr ?? '', maxBytes, 'head-tail');
        console.log(
          JSON.stringify(
            {
              exitCode: result.exitCode,
              durationMs: result.durationMs,
              stdout: outBounded.text,
              stderr: errBounded.text,
              truncated: outBounded.truncated || errBounded.truncated,
              stdoutTotalBytes: outBounded.totalBytes,
              stderrTotalBytes: errBounded.totalBytes,
            },
            null,
            2,
          ),
        );
      } else {
        if (result.stdout) {
          process.stdout.write(result.stdout.endsWith('\n') ? result.stdout : `${result.stdout}\n`);
        }
        if (result.stderr) {
          process.stderr.write(result.stderr.endsWith('\n') ? result.stderr : `${result.stderr}\n`);
        }
        console.log(`exitCode=${result.exitCode} durationMs=${result.durationMs}`);
      }

      if (result.exitCode !== 0) {
        process.exitCode =
          result.exitCode > 0 && result.exitCode < 256 ? result.exitCode : 1;
      }
      return;
    }

    case 'fs': {
      if (sub === 'push') {
        const localPath = positionals[2];
        const remoteRef = positionals[3];
        if (!localPath || !remoteRef) {
          throw new Error('Usage: tarmac fs push <localPath> <deviceIdOrName>:<remotePath>');
        }
        const ref = parseDevicePathRef(remoteRef);
        const content = await readFile(localPath);
        const client = await makeClient(parsed);
        const deviceId = await resolveDeviceId(client, ref.deviceId);
        const ticket = await client.issueTicket({
          deviceId,
          action: 'fs',
          secretRefs: [],
          ttlSeconds: 120,
        });
        if (!ticket || typeof ticket.ticket !== 'string' || typeof ticket.directUrl !== 'string') {
          throw new Error('Core returned an invalid ticket response');
        }
        const result = await directFsPush(ticket.directUrl, ticket.ticket, {
          remotePath: ref.remotePath,
          contentBase64: content.toString('base64'),
        });
        emit(
          result,
          json,
          `Pushed ${localPath} -> ${deviceId}:${ref.remotePath} (${result.bytesWritten} bytes)`,
        );
        return;
      }
      throw new Error('Usage: tarmac fs push <localPath> <deviceIdOrName>:<remotePath>');
    }

    case 'tasks': {
      if (sub === 'list') {
        const rawDevice = stringFlag(flags, 'device');
        const client = await makeClient(parsed);
        const deviceId = rawDevice ? await resolveDeviceId(client, rawDevice) : undefined;
        const rows = listOf(await client.listTasks(deviceId), 'tasks');
        emit(rows, json);
        return;
      }
      if (sub === 'create') {
        const rawDevice = requireFlag(flags, 'device', '--device <idOrName>');
        const client = await makeClient(parsed);
        const deviceId = await resolveDeviceId(client, rawDevice);
        const cron = stringFlag(flags, 'cron');
        const secretRefs = csvFlag(flags, 'secret-ref');
        const timeoutSeconds = intFlag(flags, 'timeout');
        const enabled = boolFlag(flags, 'enabled');
        const alertOnFailure = boolFlag(flags, 'alert-on-failure');
        const body = CreateTaskRequestSchema.parse({
          deviceId,
          name: requireFlag(flags, 'name'),
          command: requireFlag(flags, 'cmd'),
          ...(stringFlag(flags, 'cwd') ? { cwd: stringFlag(flags, 'cwd') } : {}),
          ...(cron !== undefined ? { scheduleCron: cron } : {}),
          ...(secretRefs !== undefined ? { secretRefs } : {}),
          ...(timeoutSeconds !== undefined ? { timeoutSeconds } : {}),
          ...(enabled !== undefined ? { enabled } : {}),
          ...(alertOnFailure !== undefined ? { alertOnFailure } : {}),
        });
        if (isDryRun(flags)) {
          emitDryRun('tasks.create', body, json);
          return;
        }
        emit(await client.createTask(body), json);
        return;
      }
      if (sub === 'update') {
        const id = positionals[2];
        if (!id) throw new Error('Usage: tarmac tasks update <id> [options]');
        const patch: Record<string, unknown> = {};
        const enabled = boolFlag(flags, 'enabled');
        if (enabled !== undefined) patch.enabled = enabled;
        const alertOnFailure = boolFlag(flags, 'alert-on-failure');
        if (alertOnFailure !== undefined) patch.alertOnFailure = alertOnFailure;
        const cron = stringFlag(flags, 'cron');
        if (cron !== undefined) patch.scheduleCron = cron.length > 0 ? cron : null;
        const cmd = stringFlag(flags, 'cmd');
        if (cmd !== undefined) patch.command = cmd;
        const body = UpdateTaskRequestSchema.parse(patch);
        if (isDryRun(flags)) {
          emitDryRun('tasks.update', { id, patch: body }, json);
          return;
        }
        const client = await makeClient(parsed);
        emit(await client.updateTask(id, body), json);
        return;
      }
      if (sub === 'delete') {
        const id = positionals[2];
        if (!id) throw new Error('Usage: tarmac tasks delete <id>');
        if (isDryRun(flags)) {
          emitDryRun('tasks.delete', { id }, json);
          return;
        }
        const client = await makeClient(parsed);
        const result = await client.deleteTask(id);
        emit(result ?? { ok: true, id }, json, `Deleted task ${id}`);
        return;
      }
      if (sub === 'runs') {
        const id = positionals[2];
        if (!id) throw new Error('Usage: tarmac tasks runs <id> [--limit 20]');
        const limit = intFlag(flags, 'limit') ?? 20;
        if (limit < 1 || limit > 100) {
          throw new Error('--limit must be between 1 and 100');
        }
        const client = await makeClient(parsed);
        const rows = listOf(await client.listTaskRuns(id, limit), 'runs');
        emit(rows, json);
        return;
      }
      if (sub === 'run') {
        const id = positionals[2];
        if (!id) throw new Error('Usage: tarmac tasks run <id>');
        const client = await makeClient(parsed);
        const outcome = await runTaskNow(client, id);
        if (json) {
          console.log(JSON.stringify(outcome, null, 2));
        } else {
          const result = outcome.result;
          if (result.stdout) {
            process.stdout.write(
              result.stdout.endsWith('\n') ? result.stdout : `${result.stdout}\n`,
            );
          }
          if (result.stderr) {
            process.stderr.write(
              result.stderr.endsWith('\n') ? result.stderr : `${result.stderr}\n`,
            );
          }
          console.log(
            `task ${id} ${result.exitCode === 0 ? 'succeeded' : 'failed'} exitCode=${result.exitCode} durationMs=${result.durationMs}`,
          );
        }
        if (outcome.result.exitCode !== 0) {
          process.exitCode =
            outcome.result.exitCode > 0 && outcome.result.exitCode < 256
              ? outcome.result.exitCode
              : 1;
        }
        return;
      }
      throw new Error(
        'Usage: tarmac tasks <list|create|update|delete|runs|run>',
      );
    }

    case 'mcp': {
      if (sub === 'serve') {
        const client = await makeClient(parsed);
        await serveMcp(client);
        return;
      }
      throw new Error('Usage: tarmac mcp serve');
    }

    case 'alerts': {
      if (sub === 'list') {
        const limit = intFlag(flags, 'limit') ?? 30;
        if (limit < 1 || limit > 1000) {
          throw new Error('--limit must be between 1 and 1000');
        }
        const client = await makeClient(parsed);
        const rows = listOf(await client.listAlerts(limit), 'alerts');
        emit(rows, json);
        return;
      }
      if (sub === 'test') {
        const client = await makeClient(parsed);
        emit(await client.testAlert(), json);
        return;
      }
      if (sub === 'settings') {
        const action = positionals[2] ?? 'get';
        const hasMutations =
          stringFlag(flags, 'email') !== undefined ||
          stringFlag(flags, 'webhook') !== undefined ||
          boolFlag(flags, 'clear-email') === true ||
          boolFlag(flags, 'clear-webhook') === true;
        if (action === 'get' && !hasMutations) {
          const client = await makeClient(parsed);
          emit(await client.getAlertSettings(), json);
          return;
        }
        if (action === 'set' || hasMutations) {
          const payload: { emailTo?: string | null; webhookUrl?: string | null } = {};
          if (boolFlag(flags, 'clear-email') === true) payload.emailTo = null;
          else if (stringFlag(flags, 'email') !== undefined) {
            payload.emailTo = stringFlag(flags, 'email')!.trim() || null;
          }
          if (boolFlag(flags, 'clear-webhook') === true) payload.webhookUrl = null;
          else if (stringFlag(flags, 'webhook') !== undefined) {
            payload.webhookUrl = stringFlag(flags, 'webhook')!.trim() || null;
          }
          if (Object.keys(payload).length === 0) {
            throw new Error(
              'Pass --email <csv>, --webhook <url>, --clear-email, or --clear-webhook',
            );
          }
          if (isDryRun(flags)) {
            emitDryRun('alerts.settings.set', payload, json);
            return;
          }
          const client = await makeClient(parsed);
          emit(await client.updateAlertSettings(payload), json);
          return;
        }
        throw new Error(
          'Usage: tarmac alerts settings [get|set] [--email <csv> | --clear-email] [--webhook <url> | --clear-webhook]',
        );
      }
      throw new Error('Usage: tarmac alerts <list|test|settings>');
    }

    case 'guide': {
      const lang = normalizeLang(stringFlag(flags, 'lang'));
      if (json) {
        emit(
          {
            lang,
            guide: renderGuide(lang),
            topics: getPromptCatalog(lang).map((t) => ({
              id: t.id,
              title: t.title,
              summary: t.summary,
            })),
          },
          true,
        );
      } else {
        console.log(renderGuide(lang));
      }
      return;
    }

    case 'prompt': {
      const lang = normalizeLang(stringFlag(flags, 'lang'));
      const topicArg = sub;
      if (!topicArg || topicArg === 'list') {
        const list = getPromptCatalog(lang).map((t) => ({
          id: t.id,
          title: t.title,
          summary: t.summary,
        }));
        if (json) {
          emit({ lang, topics: list }, true);
        } else {
          emit(list, false);
          console.log('');
          console.log(
            lang === 'en'
              ? 'Run `tarmac prompt <id>` (e.g. `tarmac prompt gpu`) to print a copy-ready AI prompt.'
              : '执行 `tarmac prompt <id>`（例如 `tarmac prompt gpu`）即可打印可直接发给 AI 的完整提示词。',
          );
        }
        return;
      }
      const topic = getPromptTopic(topicArg, lang);
      if (!topic) {
        const valid = getPromptCatalog(lang)
          .map((t) => t.id)
          .join(', ');
        throw new Error(`Unknown prompt topic "${topicArg}". Available topics: ${valid}`);
      }
      if (json) {
        emit({ lang, ...topic }, true);
      } else {
        console.log(topic.prompt);
      }
      return;
    }

    default:
      console.log(usage());
      process.exitCode = command ? 1 : 0;
  }
}

export async function main(argv: string[] = process.argv.slice(2)): Promise<void> {
  const parsed = parseArgs(argv);
  try {
    await dispatch(parsed);
  } catch (error) {
    const classified = classifyError(error);
    if (parsed.json) {
      console.log(
        JSON.stringify(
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
      );
    } else {
      console.error(`Error [${classified.code}]: ${classified.error}`);
      if (classified.hint) {
        console.error(`Hint: ${classified.hint}`);
      }
    }
    process.exitCode = classified.exitCode;
  }
}

if (import.meta.main) {
  void main();
}
