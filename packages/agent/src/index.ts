import os from 'node:os';
import {
  DesiredServicesResponseSchema,
  TARMAC_VERSION,
  type AgentDeployServiceRequest,
  type DeviceHeartbeatRequest,
  type PendingUpgrade,
  type PerformanceProfile,
  type ReportDeviceEventRequest,
  type ReportTaskRunRequest,
} from '@tarmac/shared';
import {
  collectMetrics,
  detectAccessEndpoints,
  getCapabilities,
  listListeningPorts,
} from './collector.ts';
import { TaskScheduler, type ScheduledTaskSpec } from './scheduler.ts';
import { startAgentServer } from './server.ts';
import { ServiceSupervisor, type ServiceSupervisorEvent } from './supervisor.ts';
import { scheduleAgentSelfUpdate } from './updater.ts';

const AGENT_VERSION = TARMAC_VERSION;
const AGENT_BOOT_ID = crypto.randomUUID();

const PROFILE_INTERVALS: Record<PerformanceProfile, number> = {
  eco: 60,
  standard: 30,
  full: 10,
};

export interface AgentOptions {
  coreUrl: string;
  deviceId: string;
  agentToken: string;
  signingSecret: string;
  profile: PerformanceProfile;
  directUrl?: string;
  port: number;
  bind: string;
}

function parseFlags(argv: string[]): Record<string, string | boolean> {
  const flags: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg || !arg.startsWith('--')) continue;
    const key = arg.slice(2);
    if (!key) continue;
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith('--')) {
      flags[key] = next;
      i += 1;
    } else {
      flags[key] = true;
    }
  }
  return flags;
}

function flagString(
  flags: Record<string, string | boolean>,
  key: string,
): string | undefined {
  const value = flags[key];
  return typeof value === 'string' ? value : undefined;
}

function parseProfile(value: string | undefined): PerformanceProfile {
  if (value === 'eco' || value === 'standard' || value === 'full') return value;
  return 'standard';
}

export function resolveAgentOptions(
  argv: string[] = process.argv.slice(2),
  env: NodeJS.ProcessEnv = process.env,
): AgentOptions {
  const flags = parseFlags(argv);

  const coreUrl = flagString(flags, 'core-url') ?? env.TARMAC_CORE_URL;
  const deviceId = flagString(flags, 'device-id') ?? env.TARMAC_DEVICE_ID;
  const agentToken =
    flagString(flags, 'token') ??
    flagString(flags, 'agent-token') ??
    env.TARMAC_AGENT_TOKEN;
  const signingSecret =
    flagString(flags, 'signing-secret') ?? env.TARMAC_SIGNING_SECRET;
  const directUrl = flagString(flags, 'direct-url') ?? env.TARMAC_DIRECT_URL;
  const profile = parseProfile(flagString(flags, 'profile') ?? env.TARMAC_PROFILE);

  const portRaw =
    flagString(flags, 'port') ??
    env.TARMAC_AGENT_PORT ??
    env.AGENT_PORT ??
    '8788';
  const parsedPort = Number(portRaw);
  const port = Number.isInteger(parsedPort) && parsedPort > 0 ? parsedPort : 8788;
  const bind = flagString(flags, 'bind') ?? env.AGENT_BIND ?? '0.0.0.0';

  const missing: string[] = [];
  if (!coreUrl) missing.push('TARMAC_CORE_URL/--core-url');
  if (!deviceId) missing.push('TARMAC_DEVICE_ID/--device-id');
  if (!agentToken) missing.push('TARMAC_AGENT_TOKEN/--token');
  if (!signingSecret) missing.push('TARMAC_SIGNING_SECRET/--signing-secret');
  if (missing.length > 0) {
    throw new Error(`Missing required agent configuration: ${missing.join(', ')}`);
  }

  return {
    coreUrl: coreUrl!,
    deviceId: deviceId!,
    agentToken: agentToken!,
    signingSecret: signingSecret!,
    profile,
    directUrl,
    port,
    bind,
  };
}

async function buildHeartbeat(
  options: AgentOptions,
  profile: PerformanceProfile,
  supervisor?: ServiceSupervisor,
): Promise<DeviceHeartbeatRequest> {
  const metrics = await collectMetrics();
  const ports = profile === 'eco' ? undefined : listListeningPorts();
  const accessEndpoints = detectAccessEndpoints({
    port: options.port,
    directUrl: options.directUrl,
  });

  return {
    os: process.platform,
    arch: process.arch,
    hostname: os.hostname(),
    agentVersion: AGENT_VERSION,
    bootId: AGENT_BOOT_ID,
    ...(options.directUrl ? { directUrl: options.directUrl } : {}),
    metrics,
    capabilities: getCapabilities(),
    ...(ports ? { ports } : {}),
    accessEndpoints,
    services: supervisor ? supervisor.listSnapshots() : [],
  };
}

interface HeartbeatResponse {
  profile?: unknown;
  heartbeatIntervalSeconds?: unknown;
  scheduledTasks?: unknown;
  pendingUpgrade?: unknown;
  rehydrateServices?: unknown;
}

function parsePendingUpgrade(value: unknown): PendingUpgrade | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const rec = value as Record<string, unknown>;
  if (typeof rec.targetVersion !== 'string' || !rec.targetVersion.trim()) return undefined;
  return {
    targetVersion: rec.targetVersion.trim(),
    ...(typeof rec.downloadUrl === 'string' && rec.downloadUrl.trim()
      ? { downloadUrl: rec.downloadUrl.trim() }
      : {}),
    requestedAt: typeof rec.requestedAt === 'string' ? rec.requestedAt : new Date().toISOString(),
    ...(typeof rec.requestedBy === 'string' ? { requestedBy: rec.requestedBy } : {}),
    status:
      rec.status === 'queued' || rec.status === 'in_progress' || rec.status === 'failed'
        ? rec.status
        : 'queued',
    error: typeof rec.error === 'string' ? rec.error : null,
  };
}

function parseHeartbeatResponse(value: unknown): HeartbeatResponse {
  if (value && typeof value === 'object') return value as HeartbeatResponse;
  return {};
}

function normalizeProfile(value: unknown): PerformanceProfile | undefined {
  return value === 'eco' || value === 'standard' || value === 'full' ? value : undefined;
}

function parseScheduledTasks(value: unknown): ScheduledTaskSpec[] {
  if (!Array.isArray(value)) return [];
  const tasks: ScheduledTaskSpec[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== 'object') continue;
    const record = entry as Record<string, unknown>;
    if (
      typeof record.id !== 'string' ||
      typeof record.command !== 'string' ||
      typeof record.scheduleCron !== 'string'
    ) {
      continue;
    }
    const secretRefs = Array.isArray(record.secretRefs)
      ? record.secretRefs.filter((ref): ref is string => typeof ref === 'string')
      : undefined;
    const env =
      record.env && typeof record.env === 'object' && !Array.isArray(record.env)
        ? (record.env as Record<string, string>)
        : undefined;
    tasks.push({
      id: record.id,
      ...(typeof record.name === 'string' ? { name: record.name } : {}),
      command: record.command,
      ...(typeof record.cwd === 'string' ? { cwd: record.cwd } : {}),
      scheduleCron: record.scheduleCron,
      ...(typeof record.timeoutSeconds === 'number'
        ? { timeoutSeconds: record.timeoutSeconds }
        : {}),
      ...(typeof record.enabled === 'boolean' ? { enabled: record.enabled } : {}),
      ...(secretRefs ? { secretRefs } : {}),
      ...(env ? { env } : {}),
    });
  }
  return tasks;
}

async function sendHeartbeat(
  options: AgentOptions,
  supervisor?: ServiceSupervisor,
  upgradeResult?: DeviceHeartbeatRequest['upgradeResult'],
): Promise<{
  profile: PerformanceProfile;
  intervalSeconds: number;
  scheduledTasks: ScheduledTaskSpec[];
  pendingUpgrade?: PendingUpgrade;
  rehydrateServices: boolean;
}> {
  const payload = await buildHeartbeat(options, currentProfile, supervisor);
  const body: DeviceHeartbeatRequest = upgradeResult
    ? { ...payload, upgradeResult }
    : payload;
  const url = `${options.coreUrl.replace(/\/+$/, '')}/api/v1/devices/${encodeURIComponent(
    options.deviceId,
  )}/heartbeat`;

  const response = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${options.agentToken}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    const text = await response.text().catch(() => '');
    throw new Error(
      `Heartbeat failed with status ${response.status}${text ? `: ${text.slice(0, 300)}` : ''}`,
    );
  }

  const data = parseHeartbeatResponse(await response.json().catch(() => ({})));
  const nextProfile = normalizeProfile(data.profile) ?? currentProfile;
  const intervalFromServer =
    typeof data.heartbeatIntervalSeconds === 'number' &&
    Number.isFinite(data.heartbeatIntervalSeconds)
      ? Math.min(3600, Math.max(5, Math.round(data.heartbeatIntervalSeconds)))
      : PROFILE_INTERVALS[nextProfile];

  return {
    profile: nextProfile,
    intervalSeconds: intervalFromServer,
    scheduledTasks: parseScheduledTasks(data.scheduledTasks),
    pendingUpgrade: parsePendingUpgrade(data.pendingUpgrade),
    rehydrateServices: data.rehydrateServices === true,
  };
}

async function fetchDesiredServices(options: AgentOptions): Promise<AgentDeployServiceRequest[]> {
  const url = `${options.coreUrl.replace(/\/+$/, '')}/api/v1/devices/${encodeURIComponent(
    options.deviceId,
  )}/desired-services`;
  const response = await fetch(url, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${options.agentToken}`,
      accept: 'application/json',
    },
  });
  if (!response.ok) {
    const text = await response.text().catch(() => '');
    throw new Error(
      `desired-services failed with status ${response.status}${text ? `: ${text.slice(0, 200)}` : ''}`,
    );
  }
  const parsed = DesiredServicesResponseSchema.safeParse(await response.json());
  if (!parsed.success) {
    throw new Error('Invalid desired-services response payload');
  }
  return parsed.data.services;
}

let currentProfile: PerformanceProfile = 'standard';
let intervalSeconds = PROFILE_INTERVALS.standard;
let upgradeInFlight = false;
let pendingUpgradeFailure: DeviceHeartbeatRequest['upgradeResult'] | undefined;

async function reportServiceEvent(
  options: AgentOptions,
  event: ServiceSupervisorEvent,
): Promise<void> {
  const body: ReportDeviceEventRequest = {
    type: event.type,
    serviceId: event.serviceId ?? null,
    serviceName: event.serviceName,
    message: event.message,
  };
  const url = `${options.coreUrl.replace(/\/+$/, '')}/api/v1/devices/${encodeURIComponent(
    options.deviceId,
  )}/events`;
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${options.agentToken}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify(body),
    });
    if (!response.ok) {
      const text = await response.text().catch(() => '');
      throw new Error(
        `status ${response.status}${text ? `: ${text.slice(0, 200)}` : ''}`,
      );
    }
  } catch (error) {
    console.error(
      `[tarmac-agent] failed to report ${event.type}: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
}

async function reportTaskRun(
  options: AgentOptions,
  report: ReportTaskRunRequest,
): Promise<void> {
  const url = `${options.coreUrl.replace(/\/+$/, '')}/api/v1/devices/${encodeURIComponent(
    options.deviceId,
  )}/task-runs`;
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${options.agentToken}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify(report),
  });
  if (!response.ok) {
    const text = await response.text().catch(() => '');
    throw new Error(
      `task-run report failed with status ${response.status}${text ? `: ${text.slice(0, 200)}` : ''}`,
    );
  }
}

export async function runAgent(options: AgentOptions): Promise<void> {
  currentProfile = options.profile;
  intervalSeconds = PROFILE_INTERVALS[options.profile];

  const supervisor = new ServiceSupervisor({
    onEvent: (event) => {
      void reportServiceEvent(options, event);
    },
  });

  const scheduler = new TaskScheduler({
    onRunComplete: (report) => reportTaskRun(options, report),
  });

  const server = startAgentServer({
    deviceId: options.deviceId,
    signingSecret: options.signingSecret,
    profile: options.profile,
    directUrl: options.directUrl,
    port: options.port,
    bind: options.bind,
    supervisor,
  });

  console.log(
    `[tarmac-agent] listening on http://${options.bind}:${options.port} (device ${options.deviceId}, profile ${options.profile})`,
  );
  console.log(`[tarmac-agent] control plane ${options.coreUrl}`);

  scheduler.start();

  let stopped = false;
  let initialRehydrated = false;

  const loop = async (): Promise<void> => {
    if (stopped) return;
    const startedAt = Date.now();
    try {
      const reportFailure = pendingUpgradeFailure;
      const result = await sendHeartbeat(options, supervisor, reportFailure);
      if (reportFailure) {
        pendingUpgradeFailure = undefined;
      }
      currentProfile = result.profile;
      intervalSeconds = result.intervalSeconds;
      scheduler.syncTasks(result.scheduledTasks);
      console.log(
        `[tarmac-agent] heartbeat ok (profile ${currentProfile}, next in ${intervalSeconds}s, ${result.scheduledTasks.length} scheduled task(s))`,
      );

      if (!initialRehydrated || result.rehydrateServices) {
        try {
          const desired = await fetchDesiredServices(options);
          initialRehydrated = true;
          if (desired.length > 0) {
            const summary = await supervisor.reconcileDesiredServices(desired);
            console.log(
              `[tarmac-agent] reconciled desired services (deployed=${summary.deployed.length}, skipped=${summary.skipped.length}, failed=${summary.failed.length})`,
            );
            for (const f of summary.failed) {
              console.error(`[tarmac-agent] failed to rehydrate ${f.name}: ${f.error}`);
            }
            if (summary.deployed.length > 0 && !stopped) {
              await sendHeartbeat(options, supervisor).catch(() => undefined);
            }
          }
        } catch (err) {
          console.error(
            `[tarmac-agent] desired-services sync error: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }

      if (result.pendingUpgrade && !upgradeInFlight) {
        const upgradeReq = result.pendingUpgrade;
        upgradeInFlight = true;
        console.log(
          `[tarmac-agent] starting scheduled upgrade to ${upgradeReq.targetVersion}`,
        );
        void scheduleAgentSelfUpdate({
          targetVersion: upgradeReq.targetVersion,
          ...(upgradeReq.downloadUrl ? { downloadUrl: upgradeReq.downloadUrl } : {}),
        }).catch((err: unknown) => {
          upgradeInFlight = false;
          const msg = err instanceof Error ? err.message : String(err);
          console.error(`[tarmac-agent] upgrade error: ${msg}`);
          pendingUpgradeFailure = {
            status: 'failed',
            error: msg.slice(0, 1000),
            targetVersion: upgradeReq.targetVersion,
          };
        });
      }
    } catch (error) {
      console.error(
        `[tarmac-agent] heartbeat error: ${error instanceof Error ? error.message : String(error)}`,
      );
    }

    if (stopped) return;
    const elapsed = Date.now() - startedAt;
    const waitMs = Math.max(1000, intervalSeconds * 1000 - elapsed);
    setTimeout(() => {
      void loop();
    }, waitMs);
  };

  const shutdown = (signal: string) => {
    if (stopped) return;
    stopped = true;
    console.log(`[tarmac-agent] received ${signal}, shutting down`);
    scheduler.stop();
    try {
      server.stop();
    } catch {
      // ignore
    }
    void supervisor
      .shutdown()
      .catch(() => undefined)
      .finally(() => process.exit(0));
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));

  void loop();
}

if (import.meta.main) {
  if (process.argv.includes('--version') || process.argv.includes('-v')) {
    console.log(`tarmac-agent ${AGENT_VERSION}`);
    process.exit(0);
  }
  try {
    const options = resolveAgentOptions();
    void runAgent(options);
  } catch (error) {
    console.error(
      `[tarmac-agent] ${error instanceof Error ? error.message : String(error)}`,
    );
    process.exit(1);
  }
}
