import { Hono } from 'hono';
import type { Context } from 'hono';
import { cors } from 'hono/cors';
import { HTTPException } from 'hono/http-exception';
import { ZodError } from 'zod';
import {
  CreateServiceRequestSchema,
  CreateTaskRequestSchema,
  CreateTokenRequestSchema,
  DeviceHeartbeatRequestSchema,
  IssueTicketRequestSchema,
  RegisterDeviceRequestSchema,
  ReportDeviceEventRequestSchema,
  ReportTaskRunRequestSchema,
  RequestDeviceUpgradeSchema,
  TARMAC_VERSION,
  TokenScopeSchema,
  UpdateDeviceRequestSchema,
  UpdateServiceRequestSchema,
  UpdateTaskRequestSchema,
  UpsertSecretRequestSchema,
  canAccessDevice,
  canAccessSecret,
  canPerformAction,
  compareSemver,
  decryptSecret,
  encryptSecret,
  generateId,
  generateRandomToken,
  hashToken,
  isAgentOutdated,
  signTicket,
  supportsSelfUpdate,
} from '@tarmac/shared';
import type {
  AccessEndpoint,
  MetricsSnapshot,
  PendingUpgrade,
  PortEntry,
  ReportTaskRunRequest,
  RuntimeCapability,
  ServiceHealthStatus,
  ServiceRunner,
  TokenAction,
  TokenScope,
} from '@tarmac/shared';
import type { SqlDriver } from './db/driver.ts';
import {
  parseEmailRecipients,
  type NotificationMessage,
  type NotificationSeverity,
  type Notifier,
} from './notifier.ts';
import { createBetterAuth, type TarmacBetterAuth } from './auth.ts';

export type Runtime = 'bun' | 'cloudflare';

export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
}

export type UserRole = 'super_admin' | 'admin' | 'viewer';

export interface CreateAppOptions {
  db: SqlDriver;
  masterKey: string;
  runtime: Runtime;
  sendEmail?: (msg: EmailMessage) => Promise<void>;
  alertEmailTo?: string;
  alertWebhookUrl?: string;
  notifier?: Notifier;
  betterAuth?: TarmacBetterAuth;
  authBaseUrl?: string;
  allowedEmails?: string[];
  requireSetup?: boolean;
  localMode?: boolean;
  onOtpGenerated?: (info: { email: string; otp: string; type: string }) => Promise<void> | void;
}

interface AuthContext {
  tokenId: string;
  tokenName: string;
  role: UserRole;
  scope: TokenScope;
}

interface TarmacUserRow {
  email: string;
  role: string;
  enabled: number;
  invited_by: string | null;
  created_at: string;
  updated_at: string;
}

interface DeviceAuthRow {
  device_code: string;
  user_code: string;
  client_name: string;
  status: string;
  approved_by: string | null;
  issued_token_enc: string | null;
  expires_at: string;
  created_at: string;
}

interface AppEnv {
  Variables: {
    auth: AuthContext;
  };
}

interface DeviceRow {
  id: string;
  name: string;
  hostname: string | null;
  os: string | null;
  arch: string | null;
  profile: string;
  sleep_policy: string;
  offline_alert: number;
  offline_grace_seconds: number;
  disk_alert_percent: number;
  direct_url: string | null;
  agent_token_hash: string | null;
  signing_secret_enc: string | null;
  tags_json: string;
  access_endpoints_json: string;
  capabilities_json: string;
  metrics_json: string | null;
  ports_json: string;
  agent_version: string | null;
  pending_upgrade_json: string | null;
  notes: string | null;
  last_seen_at: string | null;
  created_at: string;
  updated_at: string;
}

interface ServiceRow {
  id: string;
  device_id: string;
  name: string;
  runner: string;
  command: string | null;
  cwd: string | null;
  unit_name: string | null;
  compose_file: string | null;
  ports_json: string;
  ingress_url: string | null;
  secret_refs_json: string;
  env_json: string;
  auto_recover: number;
  max_restarts: number;
  alert_on_down: number;
  health_check_json: string;
  health_status: string;
  pid: number | null;
  restart_count: number;
  last_error: string | null;
  notes: string | null;
  created_at: string;
  updated_at: string;
}

interface TaskRow {
  id: string;
  device_id: string;
  name: string;
  command: string;
  cwd: string | null;
  schedule_cron: string | null;
  secret_refs_json: string;
  timeout_seconds: number;
  enabled: number;
  alert_on_failure: number;
  notes: string | null;
  last_run_at: string | null;
  last_status: string | null;
  created_at: string;
  updated_at: string;
}

interface TaskRunRow {
  id: string;
  task_id: string;
  device_id: string;
  trigger: string;
  status: string;
  exit_code: number | null;
  stdout: string;
  stderr: string;
  duration_ms: number;
  created_at: string;
}

interface SecretRow {
  id: string;
  key: string;
  scope: string;
  device_id: string | null;
  ciphertext: string;
  description: string | null;
  created_at: string;
  updated_at: string;
}

interface TokenRow {
  id: string;
  name: string;
  token_hash: string;
  scope_json: string;
  expires_at: string | null;
  revoked_at: string | null;
  last_used_at: string | null;
  created_at: string;
}

interface AuditRow {
  id: string;
  token_id: string | null;
  token_name: string | null;
  action: string;
  resource_type: string;
  resource_id: string | null;
  device_id: string | null;
  status: string;
  detail_json: string | null;
  created_at: string;
}

interface AlertEventRow {
  id: string;
  device_id: string | null;
  service_id: string | null;
  type: string;
  message: string | null;
  notified: number;
  created_at: string;
}

interface AuditInput {
  tokenId?: string | null;
  tokenName?: string | null;
  action: string;
  resourceType: string;
  resourceId?: string | null;
  deviceId?: string | null;
  status: 'success' | 'denied' | 'error';
  detail?: unknown;
}

const HEARTBEAT_INTERVALS: Record<string, number> = {
  eco: 60,
  standard: 30,
  full: 10,
};

function nowIso(): string {
  return new Date().toISOString();
}

function parseJson<T>(value: string | null | undefined, fallback: T): T {
  if (!value) return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

function parseScope(value: string): TokenScope {
  const parsed = TokenScopeSchema.safeParse(parseJson<unknown>(value, {}));
  if (!parsed.success) {
    return {
      isFullAdmin: false,
      devices: [],
      actions: [],
      secretMode: 'none',
      secretScopes: [],
    };
  }
  return parsed.data;
}

export function computeDeviceStatus(
  device: Pick<DeviceRow, 'last_seen_at' | 'sleep_policy' | 'offline_grace_seconds'>,
  nowMs = Date.now(),
): 'online' | 'sleeping' | 'offline' {
  if (!device.last_seen_at) return 'offline';
  const lastMs = Date.parse(device.last_seen_at);
  if (!Number.isFinite(lastMs)) return 'offline';
  const graceMs = Math.max(0, device.offline_grace_seconds) * 1000;
  if (nowMs - lastMs <= graceMs) return 'online';
  return device.sleep_policy === 'allow_sleep' ? 'sleeping' : 'offline';
}

function formatDowntime(ms: number): string {
  const sec = Math.max(0, Math.floor(ms / 1000));
  if (sec < 60) return `${sec}s`;
  const mins = Math.floor(sec / 60);
  if (mins < 60) return `${mins}m`;
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  if (hours < 24) return remMins > 0 ? `${hours}h ${remMins}m` : `${hours}h`;
  const days = Math.floor(hours / 24);
  const remHours = hours % 24;
  return remHours > 0 ? `${days}d ${remHours}h` : `${days}d`;
}

function mapDevice(row: DeviceRow, nowMs = Date.now()) {
  return {
    id: row.id,
    name: row.name,
    hostname: row.hostname,
    os: row.os,
    arch: row.arch,
    profile: row.profile,
    sleepPolicy: row.sleep_policy,
    offlineAlert: row.offline_alert === 1,
    offlineGraceSeconds: row.offline_grace_seconds,
    diskAlertPercent: row.disk_alert_percent,
    directUrl: row.direct_url,
    tags: parseJson<string[]>(row.tags_json, []),
    accessEndpoints: parseJson<AccessEndpoint[]>(row.access_endpoints_json, []),
    capabilities: parseJson<RuntimeCapability[]>(row.capabilities_json, []),
    metrics: parseJson<MetricsSnapshot | null>(row.metrics_json, null),
    ports: parseJson<PortEntry[]>(row.ports_json, []),
    agentVersion: row.agent_version,
    coreVersion: TARMAC_VERSION,
    updateAvailable: isAgentOutdated(row.agent_version, TARMAC_VERSION),
    supportsSelfUpdate: supportsSelfUpdate(row.agent_version),
    pendingUpgrade: parseJson<PendingUpgrade | null>(row.pending_upgrade_json, null),
    notes: row.notes,
    lastSeenAt: row.last_seen_at,
    status: computeDeviceStatus(row, nowMs),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapService(row: ServiceRow) {
  return {
    id: row.id,
    deviceId: row.device_id,
    name: row.name,
    runner: row.runner as ServiceRunner,
    command: row.command,
    cwd: row.cwd,
    unitName: row.unit_name,
    composeFile: row.compose_file,
    ports: parseJson<number[]>(row.ports_json, []),
    ingressUrl: row.ingress_url,
    secretRefs: parseJson<string[]>(row.secret_refs_json, []),
    env: parseJson<Record<string, string>>(row.env_json, {}),
    autoRecover: row.auto_recover === 1,
    maxRestarts: row.max_restarts,
    alertOnDown: row.alert_on_down === 1,
    healthCheck: parseJson<Record<string, unknown>>(row.health_check_json, {}),
    healthStatus: row.health_status as ServiceHealthStatus,
    pid: row.pid,
    restartCount: row.restart_count,
    lastError: row.last_error,
    notes: row.notes,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapTask(row: TaskRow) {
  return {
    id: row.id,
    deviceId: row.device_id,
    name: row.name,
    command: row.command,
    cwd: row.cwd,
    scheduleCron: row.schedule_cron,
    secretRefs: parseJson<string[]>(row.secret_refs_json, []),
    timeoutSeconds: row.timeout_seconds,
    enabled: row.enabled === 1,
    alertOnFailure: row.alert_on_failure === 1,
    notes: row.notes,
    lastRunAt: row.last_run_at,
    lastStatus: row.last_status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapTaskRun(row: TaskRunRow) {
  return {
    id: row.id,
    taskId: row.task_id,
    deviceId: row.device_id,
    trigger: row.trigger,
    status: row.status,
    exitCode: row.exit_code,
    stdout: row.stdout,
    stderr: row.stderr,
    durationMs: row.duration_ms,
    createdAt: row.created_at,
  };
}

function mapSecret(row: SecretRow) {
  return {
    id: row.id,
    key: row.key,
    scope: row.scope,
    deviceId: row.device_id,
    description: row.description,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapToken(row: TokenRow) {
  return {
    id: row.id,
    name: row.name,
    scope: parseScope(row.scope_json),
    expiresAt: row.expires_at,
    revokedAt: row.revoked_at,
    lastUsedAt: row.last_used_at,
    createdAt: row.created_at,
  };
}

function mapAudit(row: AuditRow) {
  return {
    id: row.id,
    tokenId: row.token_id,
    tokenName: row.token_name,
    action: row.action,
    resourceType: row.resource_type,
    resourceId: row.resource_id,
    deviceId: row.device_id,
    status: row.status,
    detail: parseJson<unknown>(row.detail_json, null),
    createdAt: row.created_at,
  };
}

function mapAlert(row: AlertEventRow) {
  return {
    id: row.id,
    deviceId: row.device_id,
    serviceId: row.service_id,
    type: row.type,
    message: row.message,
    notified: row.notified === 1,
    createdAt: row.created_at,
  };
}

function readBearer(c: Context<AppEnv>): string | null {
  const header = c.req.header('authorization');
  if (header) {
    const match = /^Bearer\s+(.+)$/i.exec(header.trim());
    if (match?.[1]) return match[1].trim();
  }
  const alt = c.req.header('x-tarmac-token');
  return alt ? alt.trim() : null;
}

async function readJson(c: Context<AppEnv>): Promise<unknown> {
  try {
    return await c.req.json();
  } catch {
    throw new HTTPException(400, { message: 'Invalid JSON body' });
  }
}

async function readJsonOptional(c: Context<AppEnv>): Promise<unknown> {
  const raw = await c.req.text();
  if (!raw.trim()) return {};
  try {
    return JSON.parse(raw);
  } catch {
    throw new HTTPException(400, { message: 'Invalid JSON body' });
  }
}

function parseInput<T>(schema: { parse(value: unknown): T }, input: unknown): T {
  try {
    return schema.parse(input);
  } catch (err) {
    if (err instanceof ZodError) {
      const message = err.issues
        .map((issue) => `${issue.path.join('.') || 'body'}: ${issue.message}`)
        .join('; ');
      throw new HTTPException(400, { message });
    }
    throw err;
  }
}

async function writeAudit(db: SqlDriver, input: AuditInput): Promise<void> {
  await db.run(
    `INSERT INTO audit_logs
      (id, token_id, token_name, action, resource_type, resource_id, device_id, status, detail_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      generateId('aud'),
      input.tokenId ?? null,
      input.tokenName ?? null,
      input.action,
      input.resourceType,
      input.resourceId ?? null,
      input.deviceId ?? null,
      input.status,
      input.detail === undefined ? null : JSON.stringify(input.detail),
      nowIso(),
    ],
  );
}

export interface AlertSettingsState {
  emailTo: string;
  webhookUrl: string;
  overrideEmailTo: string | null;
  overrideWebhookUrl: string | null;
  envEmailTo: string | null;
  envWebhookUrl: string | null;
  emailSenderConfigured: boolean;
  channels: string[];
  updatedAt: string | null;
}

const ALERT_SETTINGS_KEY = 'alert_settings';
const SIMPLE_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

interface StoredAlertSettingsPayload {
  emailTo?: string | null;
  webhookUrl?: string | null;
}

async function loadAlertSettings(
  db: SqlDriver,
  opts: {
    envEmailTo?: string;
    envWebhookUrl?: string;
    emailSenderConfigured: boolean;
    baseChannels: string[];
  },
): Promise<AlertSettingsState> {
  const envEmail = parseEmailRecipients(opts.envEmailTo).join(', ') || null;
  const envWebhook = opts.envWebhookUrl?.trim() || null;

  let overrideEmailTo: string | null = null;
  let overrideWebhookUrl: string | null = null;
  let updatedAt: string | null = null;

  try {
    const row = await db.queryOne<{ value: string; updated_at: string }>(
      'SELECT value, updated_at FROM app_settings WHERE key = ?',
      [ALERT_SETTINGS_KEY],
    );
    if (row?.value) {
      const parsed = JSON.parse(row.value) as StoredAlertSettingsPayload;
      if (parsed.emailTo) {
        overrideEmailTo = parseEmailRecipients(parsed.emailTo).join(', ') || null;
      }
      if (parsed.webhookUrl) {
        overrideWebhookUrl = parsed.webhookUrl.trim() || null;
      }
      updatedAt = row.updated_at;
    }
  } catch {
    // Missing table or malformed row falls back cleanly to env configuration.
  }

  const emailTo = overrideEmailTo ?? envEmail ?? '';
  const webhookUrl = overrideWebhookUrl ?? envWebhook ?? '';
  const channels = new Set(opts.baseChannels);
  if (webhookUrl) channels.add('webhook');

  return {
    emailTo,
    webhookUrl,
    overrideEmailTo,
    overrideWebhookUrl,
    envEmailTo: envEmail,
    envWebhookUrl: envWebhook,
    emailSenderConfigured: opts.emailSenderConfigured,
    channels: [...channels],
    updatedAt,
  };
}

export function createApp(options: CreateAppOptions): Hono<AppEnv> {
  const { db, masterKey, runtime, sendEmail, alertEmailTo, alertWebhookUrl, notifier } = options;
  const localMode = options.localMode === true;
  const requireSetup = localMode ? false : (options.requireSetup ?? true);
  const app = new Hono<AppEnv>();

  const getUserCount = async (): Promise<number> => {
    const row = await db.queryOne<{ total: number }>('SELECT COUNT(*) AS total FROM tarmac_users');
    return Number(row?.total ?? 0);
  };

  const roleToScope = (role: UserRole): TokenScope => {
    if (role === 'viewer') {
      return {
        isFullAdmin: false,
        devices: ['*'],
        actions: ['read'],
        secretMode: 'none',
        secretScopes: [],
      };
    }
    return {
      isFullAdmin: true,
      devices: ['*'],
      actions: ['admin'],
      secretMode: 'write',
      secretScopes: ['*'],
    };
  };

  const mapUser = (row: TarmacUserRow) => ({
    email: row.email,
    role: (row.role === 'super_admin' || row.role === 'viewer' ? row.role : 'admin') as UserRole,
    enabled: row.enabled === 1,
    invitedBy: row.invited_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });

  let betterAuthInstance: TarmacBetterAuth | null = options.betterAuth ?? null;
  let betterAuthInitialized = Boolean(options.betterAuth);

  /** Lazily initialize Better Auth so heartbeats and token API calls do not pay Worker CPU cost. */
  const getBetterAuth = (): TarmacBetterAuth | null => {
    if (betterAuthInitialized) return betterAuthInstance;
    betterAuthInitialized = true;
    try {
      betterAuthInstance = createBetterAuth({
        db,
        secret: masterKey,
        baseURL: options.authBaseUrl,
        allowedEmails: options.allowedEmails,
        notifier,
        onOtpGenerated: options.onOtpGenerated,
      });
    } catch {
      betterAuthInstance = null;
    }
    return betterAuthInstance;
  };

  const getAlertSettingsState = () =>
    loadAlertSettings(db, {
      envEmailTo: alertEmailTo,
      envWebhookUrl: alertWebhookUrl,
      emailSenderConfigured: Boolean(sendEmail) || Boolean(notifier?.channels.some((ch) => ch !== 'webhook')),
      baseChannels: notifier ? notifier.channels : sendEmail ? ['email'] : [],
    });

  const notify = async (
    msg: NotificationMessage,
  ): Promise<{ notified: boolean; channels: string[] }> => {
    const isOtp = msg.metadata?.type === 'auth.otp';
    let resolvedTo = msg.to;
    let resolvedWebhook = msg.webhookUrl;
    if (!isOtp && (resolvedTo === undefined || resolvedWebhook === undefined)) {
      const stored = await getAlertSettingsState();
      if (resolvedTo === undefined && stored.emailTo) {
        resolvedTo = stored.emailTo;
      }
      if (resolvedWebhook === undefined && stored.webhookUrl) {
        resolvedWebhook = stored.webhookUrl;
      }
    }

    if (notifier) {
      return notifier.send({ ...msg, to: resolvedTo, webhookUrl: resolvedWebhook });
    }
    if (sendEmail && resolvedTo) {
      const targetStr = Array.isArray(resolvedTo) ? resolvedTo.join(', ') : resolvedTo;
      try {
        await sendEmail({ to: targetStr, subject: msg.subject, text: msg.text });
        return { notified: true, channels: ['email'] };
      } catch {
        return { notified: false, channels: [] };
      }
    }
    return { notified: false, channels: [] };
  };

  const recordTaskRun = async (
    task: TaskRow,
    device: DeviceRow,
    input: ReportTaskRunRequest,
  ): Promise<{ run: ReturnType<typeof mapTaskRun>; notified: boolean }> => {
    const timestamp = nowIso();
    const runId = generateId('run');
    await db.run(
      `INSERT INTO task_runs
        (id, task_id, device_id, trigger, status, exit_code, stdout, stderr, duration_ms, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        runId,
        task.id,
        device.id,
        input.trigger,
        input.status,
        input.exitCode ?? null,
        input.stdout,
        input.stderr,
        input.durationMs,
        timestamp,
      ],
    );

    await db.run(
      'UPDATE tasks SET last_run_at = ?, last_status = ?, updated_at = ? WHERE id = ?',
      [timestamp, input.status, timestamp, task.id],
    );

    let notified = false;
    if (input.status === 'failed' && task.alert_on_failure === 1) {
      const exitSuffix =
        input.exitCode === null || input.exitCode === undefined ? '' : ` (exit ${input.exitCode})`;
      const stderrSuffix = input.stderr.trim() ? `\n${input.stderr.trim()}` : '';
      const message = `Task ${task.name} failed on device ${device.name}${exitSuffix}.${stderrSuffix}`;
      const result = await notify({
        subject: `[Tarmac] Task ${task.name} failed on ${device.name}`,
        text: message,
        severity: 'critical',
        metadata: {
          deviceId: device.id,
          taskId: task.id,
          taskName: task.name,
          type: 'task.failed',
        },
      });
      notified = result.notified;
      await db.run(
        `INSERT INTO alert_events
          (id, device_id, service_id, type, message, notified, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [generateId('alr'), device.id, null, 'task.failed', message, notified ? 1 : 0, timestamp],
      );
    }

    const run = await db.queryOne<TaskRunRow>('SELECT * FROM task_runs WHERE id = ?', [runId]);
    return { run: mapTaskRun(run!), notified };
  };

  app.use(
    '*',
    cors({
      origin: (origin) => origin || '*',
      credentials: true,
      allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
      allowHeaders: ['Content-Type', 'Authorization', 'X-Tarmac-Token'],
      maxAge: 86400,
    }),
  );

  const allowedSet = new Set(
    (options.allowedEmails ?? []).map((e) => e.trim().toLowerCase()).filter(Boolean),
  );
  app.on(['GET', 'POST'], '/api/auth/*', async (c) => {
    const ba = getBetterAuth();
    if (!ba) {
      return c.json({ error: 'Authentication is not configured' }, 503);
    }

    const isSendOtp = c.req.method === 'POST' && c.req.path.endsWith('/send-verification-otp');
    const isSignInOtp = c.req.method === 'POST' && c.req.path.endsWith('/sign-in/email-otp');
    let requestEmail = '';

    if (isSendOtp || isSignInOtp) {
      const cloned = c.req.raw.clone();
      const body = (await cloned.json().catch(() => ({}))) as { email?: string };
      requestEmail = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
      if (!requestEmail) {
        return c.json({ error: 'Email is required' }, 400);
      }

      const userCount = await getUserCount();
      if (userCount === 0) {
        // First-time setup: allow initial super admin (still respect explicit env allowlist if set)
        if (allowedSet.size > 0 && !allowedSet.has(requestEmail)) {
          return c.json({ error: 'This email address is not allowed to initialize Tarmac' }, 403);
        }
      } else {
        // System already initialized: only invited & enabled users may sign in
        const existingUser = await db.queryOne<TarmacUserRow>(
          'SELECT * FROM tarmac_users WHERE email = ?',
          [requestEmail],
        );
        if (!existingUser) {
          return c.json({ error: 'Account not found. Ask a super admin to add your email.' }, 403);
        }
        if (existingUser.enabled !== 1) {
          return c.json({ error: 'This account has been disabled.' }, 403);
        }
      }
    }

    const res = await ba.handler(c.req.raw);

    // Promote first verified email to super_admin automatically
    if (isSignInOtp && res.ok && requestEmail) {
      const userCount = await getUserCount();
      if (userCount === 0) {
        const ts = nowIso();
        await db.run(
          `INSERT OR IGNORE INTO tarmac_users (email, role, enabled, invited_by, created_at, updated_at)
           VALUES (?, 'super_admin', 1, NULL, ?, ?)`,
          [requestEmail, ts, ts],
        );
        await writeAudit(db, {
          tokenId: `setup_${requestEmail}`,
          tokenName: requestEmail,
          action: 'setup.complete',
          resourceType: 'user',
          resourceId: requestEmail,
          status: 'success',
          detail: { role: 'super_admin' },
        });
      }
    }

    return res;
  });

  const isPublicPath = (path: string): boolean =>
    path === '/api/v1/health' ||
    path === '/api/v1/setup/status' ||
    path === '/api/v1/auth/device/start' ||
    path === '/api/v1/auth/device/poll' ||
    /^\/api\/v1\/devices\/[^/]+\/heartbeat$/.test(path) ||
    /^\/api\/v1\/devices\/[^/]+\/events$/.test(path) ||
    /^\/api\/v1\/devices\/[^/]+\/task-runs$/.test(path);

  app.use('/api/v1/*', async (c, next) => {
    if (c.req.path === '/api/v1/health' || c.req.path === '/api/v1/setup/status') {
      await next();
      return;
    }

    if (requireSetup) {
      const userCount = await getUserCount();
      if (userCount === 0) {
        return c.json(
          {
            error: 'Initial setup required: verify the first super admin email before continuing.',
            code: 'SETUP_REQUIRED',
          },
          503,
        );
      }
    }

    if (isPublicPath(c.req.path)) {
      await next();
      return;
    }
    const token = readBearer(c);
    if (token) {
      const tokenHash = await hashToken(token);
      const row = await db.queryOne<TokenRow>('SELECT * FROM tokens WHERE token_hash = ?', [
        tokenHash,
      ]);
      if (!row) {
        throw new HTTPException(401, { message: 'Invalid token' });
      }
      if (row.revoked_at) {
        throw new HTTPException(401, { message: 'Token revoked' });
      }
      if (row.expires_at && Date.parse(row.expires_at) <= Date.now()) {
        throw new HTTPException(401, { message: 'Token expired' });
      }
      await db.run('UPDATE tokens SET last_used_at = ? WHERE id = ?', [nowIso(), row.id]);
      const parsedScope = parseScope(row.scope_json);
      c.set('auth', {
        tokenId: row.id,
        tokenName: row.name,
        role: parsedScope.isFullAdmin ? 'super_admin' : 'viewer',
        scope: parsedScope,
      });
      await next();
      return;
    }

    const ba = !localMode && c.req.header('cookie') ? getBetterAuth() : null;
    if (ba) {
      const session = await ba.api.getSession({
        headers: c.req.raw.headers,
      });
      if (session?.user) {
        const email = session.user.email.trim().toLowerCase();
        const userRow = await db.queryOne<TarmacUserRow>(
          'SELECT * FROM tarmac_users WHERE email = ?',
          [email],
        );
        if (!userRow || userRow.enabled !== 1) {
          throw new HTTPException(403, { message: 'User account is not active' });
        }
        const role = (
          userRow.role === 'super_admin' || userRow.role === 'viewer' ? userRow.role : 'admin'
        ) as UserRole;
        c.set('auth', {
          tokenId: `user_${session.user.id}`,
          tokenName: email,
          role,
          scope: roleToScope(role),
        });
        await next();
        return;
      }
    }

    if (localMode) {
      c.set('auth', {
        tokenId: 'local_desktop',
        tokenName: 'local-desktop',
        role: 'super_admin',
        scope: roleToScope('super_admin'),
      });
      await next();
      return;
    }

    throw new HTTPException(401, { message: 'Authentication required' });
  });

  const auth = (c: Context<AppEnv>): AuthContext => c.get('auth');

  const ensureAction = (c: Context<AppEnv>, action: TokenAction): AuthContext => {
    const ctx = auth(c);
    if (!canPerformAction(ctx.scope, action)) {
      throw new HTTPException(403, { message: `Token lacks action: ${action}` });
    }
    return ctx;
  };

  const ensureAdmin = (c: Context<AppEnv>): AuthContext => ensureAction(c, 'admin');

  const ensureSuperAdmin = (c: Context<AppEnv>): AuthContext => {
    const ctx = auth(c);
    if (ctx.role !== 'super_admin') {
      throw new HTTPException(403, { message: 'Super admin role required' });
    }
    return ctx;
  };

  const ensureDeviceAccess = (c: Context<AppEnv>, device: DeviceRow): AuthContext => {
    const ctx = auth(c);
    const tags = parseJson<string[]>(device.tags_json, []);
    if (!canAccessDevice(ctx.scope, device.id, tags)) {
      throw new HTTPException(403, { message: 'Token cannot access this device' });
    }
    return ctx;
  };

  const getDeviceOr404 = async (id: string): Promise<DeviceRow> => {
    const device = await db.queryOne<DeviceRow>('SELECT * FROM devices WHERE id = ?', [id]);
    if (!device) throw new HTTPException(404, { message: 'Device not found' });
    return device;
  };

  const getTaskOr404 = async (id: string): Promise<TaskRow> => {
    const task = await db.queryOne<TaskRow>('SELECT * FROM tasks WHERE id = ?', [id]);
    if (!task) throw new HTTPException(404, { message: 'Task not found' });
    return task;
  };

  const requireAgentToken = async (c: Context<AppEnv>, device: DeviceRow): Promise<void> => {
    const token = readBearer(c);
    if (!token) {
      throw new HTTPException(401, { message: 'Missing agent token' });
    }
    if (!device.agent_token_hash) {
      throw new HTTPException(401, { message: 'Device has no agent token' });
    }
    const providedHash = await hashToken(token);
    if (providedHash !== device.agent_token_hash) {
      throw new HTTPException(401, { message: 'Invalid agent token' });
    }
  };

  app.onError((err, c) => {
    if (err instanceof HTTPException) {
      return err.getResponse();
    }
    console.error('[tarmac:core]', err);
    return c.json(
      { error: 'internal_error', message: err instanceof Error ? err.message : String(err) },
      500,
    );
  });

  // ---- System ----

  app.get('/api/v1/health', (c) =>
    c.json({ ok: true, runtime, version: TARMAC_VERSION, now: nowIso() }),
  );

  app.get('/api/v1/setup/status', async (c) => {
    const userCount = await getUserCount();
    return c.json({
      initialized: localMode || !requireSetup || userCount > 0,
      requireSetup,
      localMode,
      userCount,
    });
  });

  app.get('/api/v1/auth/whoami', (c) => {
    const ctx = auth(c);
    return c.json({
      tokenId: ctx.tokenId,
      name: ctx.tokenName,
      tokenName: ctx.tokenName,
      role: ctx.role,
      isFullAdmin: ctx.scope.isFullAdmin,
      scope: ctx.scope,
    });
  });

  // ---- CLI Browser Device Authorization Flow (like `cf auth login` / `gh auth login`) ----

  const generateUserCode = (): string => {
    const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    const bytes = new Uint8Array(8);
    crypto.getRandomValues(bytes);
    const chars = Array.from(bytes, (b) => alphabet[b % alphabet.length]!);
    return `${chars.slice(0, 4).join('')}-${chars.slice(4, 8).join('')}`;
  };

  app.post('/api/v1/auth/device/start', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { name?: unknown };
    const clientName =
      typeof body.name === 'string' && body.name.trim()
        ? body.name.trim().slice(0, 64)
        : 'tarmac-cli';
    const deviceCode = generateRandomToken('dvc');
    const userCode = generateUserCode();
    const ts = nowIso();
    const expiresIn = 600;
    const expiresAt = new Date(Date.now() + expiresIn * 1000).toISOString();

    await db.run(
      `INSERT INTO device_auth_requests
        (device_code, user_code, client_name, status, approved_by, issued_token_enc, expires_at, created_at)
        VALUES (?, ?, ?, 'pending', NULL, NULL, ?, ?)`,
      [deviceCode, userCode, clientName, expiresAt, ts],
    );

    const origin = options.authBaseUrl ?? new URL(c.req.url).origin;
    const verificationUrl = `${origin.replace(/\/+$/, '')}/authorize?code=${encodeURIComponent(userCode)}`;

    return c.json(
      {
        deviceCode,
        userCode,
        verificationUrl,
        expiresIn,
        interval: 2,
      },
      201,
    );
  });

  app.post('/api/v1/auth/device/poll', async (c) => {
    const body = (await readJson(c)) as { deviceCode?: unknown };
    const deviceCode = typeof body.deviceCode === 'string' ? body.deviceCode.trim() : '';
    if (!deviceCode) {
      throw new HTTPException(400, { message: 'deviceCode is required' });
    }
    const row = await db.queryOne<DeviceAuthRow>(
      'SELECT * FROM device_auth_requests WHERE device_code = ?',
      [deviceCode],
    );
    if (!row) {
      throw new HTTPException(404, { message: 'Authorization request not found' });
    }
    if (Date.parse(row.expires_at) <= Date.now()) {
      await db.run(
        "UPDATE device_auth_requests SET status = 'expired', issued_token_enc = NULL WHERE device_code = ?",
        [deviceCode],
      );
      return c.json({ status: 'expired' });
    }
    if (row.status === 'pending') {
      return c.json({ status: 'pending' });
    }
    if (row.status === 'denied') {
      return c.json({ status: 'denied' });
    }
    if (row.status === 'approved' && row.issued_token_enc) {
      const plainToken = await decryptSecret(row.issued_token_enc, masterKey);
      // One-time retrieval: immediately mark consumed and wipe ciphertext
      await db.run(
        "UPDATE device_auth_requests SET status = 'consumed', issued_token_enc = NULL WHERE device_code = ?",
        [deviceCode],
      );
      return c.json({
        status: 'approved',
        token: plainToken,
        name: row.client_name,
        approvedBy: row.approved_by,
      });
    }
    return c.json({ status: 'expired' });
  });

  app.get('/api/v1/auth/device/info', async (c) => {
    ensureAdmin(c);
    const code = (c.req.query('code') ?? '').trim().toUpperCase();
    if (!code) {
      throw new HTTPException(400, { message: 'code query parameter is required' });
    }
    const row = await db.queryOne<DeviceAuthRow>(
      'SELECT * FROM device_auth_requests WHERE user_code = ?',
      [code],
    );
    if (!row) {
      throw new HTTPException(404, { message: 'Authorization code not found' });
    }
    const expired = Date.parse(row.expires_at) <= Date.now();
    return c.json({
      userCode: row.user_code,
      clientName: row.client_name,
      status: expired && row.status === 'pending' ? 'expired' : row.status,
      expiresAt: row.expires_at,
      createdAt: row.created_at,
    });
  });

  app.post('/api/v1/auth/device/approve', async (c) => {
    const ctx = ensureAdmin(c);
    const body = (await readJson(c)) as {
      userCode?: unknown;
      decision?: unknown;
      scope?: unknown;
      expiresInDays?: unknown;
    };
    const userCode = typeof body.userCode === 'string' ? body.userCode.trim().toUpperCase() : '';
    const decision = body.decision === 'deny' ? 'deny' : 'approve';
    if (!userCode) {
      throw new HTTPException(400, { message: 'userCode is required' });
    }
    const row = await db.queryOne<DeviceAuthRow>(
      'SELECT * FROM device_auth_requests WHERE user_code = ?',
      [userCode],
    );
    if (!row) {
      throw new HTTPException(404, { message: 'Authorization code not found' });
    }
    if (Date.parse(row.expires_at) <= Date.now()) {
      throw new HTTPException(410, { message: 'Authorization code expired' });
    }
    if (row.status !== 'pending') {
      throw new HTTPException(409, { message: `Authorization code already ${row.status}` });
    }

    if (decision === 'deny') {
      await db.run(
        "UPDATE device_auth_requests SET status = 'denied', approved_by = ? WHERE device_code = ?",
        [ctx.tokenName, row.device_code],
      );
      await writeAudit(db, {
        tokenId: ctx.tokenId,
        tokenName: ctx.tokenName,
        action: 'auth.device_deny',
        resourceType: 'token',
        resourceId: row.user_code,
        status: 'success',
      });
      return c.json({ ok: true, status: 'denied' });
    }

    const scope: TokenScope = body.scope
      ? parseInput(TokenScopeSchema, body.scope)
      : {
          isFullAdmin: true,
          devices: ['*'],
          actions: ['admin'],
          secretMode: 'write',
          secretScopes: ['*'],
        };

    const plainToken = generateRandomToken('tmc');
    const tokenHash = await hashToken(plainToken);
    const tokenId = generateId('tok');
    const ts = nowIso();
    const expiresInDays =
      typeof body.expiresInDays === 'number' && body.expiresInDays > 0 ? body.expiresInDays : 90;
    const tokenExpiresAt = new Date(Date.now() + expiresInDays * 86_400_000).toISOString();

    await db.run(
      `INSERT INTO tokens
        (id, name, token_hash, scope_json, expires_at, revoked_at, last_used_at, created_at)
        VALUES (?, ?, ?, ?, ?, NULL, NULL, ?)`,
      [tokenId, row.client_name, tokenHash, JSON.stringify(scope), tokenExpiresAt, ts],
    );

    const encToken = await encryptSecret(plainToken, masterKey);
    await db.run(
      `UPDATE device_auth_requests
        SET status = 'approved', approved_by = ?, issued_token_enc = ?
        WHERE device_code = ?`,
      [ctx.tokenName, encToken, row.device_code],
    );

    await writeAudit(db, {
      tokenId: ctx.tokenId,
      tokenName: ctx.tokenName,
      action: 'auth.device_approve',
      resourceType: 'token',
      resourceId: tokenId,
      status: 'success',
      detail: { clientName: row.client_name, userCode: row.user_code, scope },
    });

    return c.json({ ok: true, status: 'approved', tokenId });
  });

  // ---- Users (Super Admin management) ----

  app.get('/api/v1/users', async (c) => {
    auth(c);
    const rows = await db.query<TarmacUserRow>(
      'SELECT * FROM tarmac_users ORDER BY created_at ASC',
    );
    return c.json({ users: rows.map(mapUser) });
  });

  app.post('/api/v1/users', async (c) => {
    const ctx = ensureSuperAdmin(c);
    const body = (await readJson(c)) as { email?: unknown; role?: unknown };
    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    if (!email || !email.includes('@')) {
      throw new HTTPException(400, { message: 'Valid email is required' });
    }
    const role: UserRole =
      body.role === 'super_admin' || body.role === 'viewer' ? body.role : 'admin';

    const existing = await db.queryOne<TarmacUserRow>(
      'SELECT * FROM tarmac_users WHERE email = ?',
      [email],
    );
    if (existing) {
      throw new HTTPException(409, { message: 'User already exists' });
    }

    const ts = nowIso();
    await db.run(
      `INSERT INTO tarmac_users (email, role, enabled, invited_by, created_at, updated_at)
       VALUES (?, ?, 1, ?, ?, ?)`,
      [email, role, ctx.tokenName, ts, ts],
    );
    const created = await db.queryOne<TarmacUserRow>(
      'SELECT * FROM tarmac_users WHERE email = ?',
      [email],
    );
    await writeAudit(db, {
      tokenId: ctx.tokenId,
      tokenName: ctx.tokenName,
      action: 'user.create',
      resourceType: 'user',
      resourceId: email,
      status: 'success',
      detail: { role },
    });
    return c.json({ user: mapUser(created!) }, 201);
  });

  app.patch('/api/v1/users/:email', async (c) => {
    const ctx = ensureSuperAdmin(c);
    const email = decodeURIComponent(c.req.param('email')).trim().toLowerCase();
    const existing = await db.queryOne<TarmacUserRow>(
      'SELECT * FROM tarmac_users WHERE email = ?',
      [email],
    );
    if (!existing) {
      throw new HTTPException(404, { message: 'User not found' });
    }

    const body = (await readJson(c)) as { role?: unknown; enabled?: unknown };
    const nextRole: UserRole =
      body.role === 'super_admin' || body.role === 'admin' || body.role === 'viewer'
        ? body.role
        : (existing.role as UserRole);
    const nextEnabled = typeof body.enabled === 'boolean' ? (body.enabled ? 1 : 0) : existing.enabled;

    // Protect the last active super_admin from downgrade or disable
    if (existing.role === 'super_admin' && (nextRole !== 'super_admin' || nextEnabled !== 1)) {
      const superCount = await db.queryOne<{ total: number }>(
        "SELECT COUNT(*) AS total FROM tarmac_users WHERE role = 'super_admin' AND enabled = 1",
      );
      if (Number(superCount?.total ?? 0) <= 1) {
        throw new HTTPException(400, { message: 'Cannot downgrade or disable the last active super admin' });
      }
    }

    const ts = nowIso();
    await db.run(
      'UPDATE tarmac_users SET role = ?, enabled = ?, updated_at = ? WHERE email = ?',
      [nextRole, nextEnabled, ts, email],
    );
    const updated = await db.queryOne<TarmacUserRow>(
      'SELECT * FROM tarmac_users WHERE email = ?',
      [email],
    );
    await writeAudit(db, {
      tokenId: ctx.tokenId,
      tokenName: ctx.tokenName,
      action: 'user.update',
      resourceType: 'user',
      resourceId: email,
      status: 'success',
      detail: { role: nextRole, enabled: nextEnabled === 1 },
    });
    return c.json({ user: mapUser(updated!) });
  });

  app.delete('/api/v1/users/:email', async (c) => {
    const ctx = ensureSuperAdmin(c);
    const email = decodeURIComponent(c.req.param('email')).trim().toLowerCase();
    if (email === ctx.tokenName.toLowerCase()) {
      throw new HTTPException(400, { message: 'Cannot delete your own account' });
    }
    const existing = await db.queryOne<TarmacUserRow>(
      'SELECT * FROM tarmac_users WHERE email = ?',
      [email],
    );
    if (!existing) {
      throw new HTTPException(404, { message: 'User not found' });
    }
    if (existing.role === 'super_admin') {
      const superCount = await db.queryOne<{ total: number }>(
        "SELECT COUNT(*) AS total FROM tarmac_users WHERE role = 'super_admin' AND enabled = 1",
      );
      if (Number(superCount?.total ?? 0) <= 1) {
        throw new HTTPException(400, { message: 'Cannot delete the last super admin' });
      }
    }
    await db.run('DELETE FROM tarmac_users WHERE email = ?', [email]);
    await writeAudit(db, {
      tokenId: ctx.tokenId,
      tokenName: ctx.tokenName,
      action: 'user.delete',
      resourceType: 'user',
      resourceId: email,
      status: 'success',
    });
    return c.json({ ok: true });
  });

  app.get('/api/v1/overview', async (c) => {
    const devices = await db.query<DeviceRow>('SELECT * FROM devices');
    let devicesOnline = 0;
    let devicesSleeping = 0;
    let devicesOffline = 0;
    let outdatedDevices = 0;
    const nowMs = Date.now();
    for (const device of devices) {
      const status = computeDeviceStatus(device, nowMs);
      if (status === 'online') devicesOnline += 1;
      else if (status === 'sleeping') devicesSleeping += 1;
      else devicesOffline += 1;
      if (isAgentOutdated(device.agent_version, TARMAC_VERSION)) {
        outdatedDevices += 1;
      }
    }

    const serviceCounts = await db.queryOne<{
      total: number;
      healthy: number;
      unhealthy: number;
    }>(
      `SELECT
        COUNT(*) AS total,
        COALESCE(SUM(CASE WHEN health_status = 'healthy' THEN 1 ELSE 0 END), 0) AS healthy,
        COALESCE(SUM(CASE WHEN health_status IN ('unhealthy', 'stopped') THEN 1 ELSE 0 END), 0) AS unhealthy
      FROM services`,
    );

    const secretCount = await db.queryOne<{ total: number }>(
      'SELECT COUNT(*) AS total FROM secrets',
    );

    const tokenCount = await db.queryOne<{ total: number }>(
      `SELECT COUNT(*) AS total FROM tokens
        WHERE revoked_at IS NULL
          AND (expires_at IS NULL OR expires_at > ?)`,
      [nowIso()],
    );

    const recentAudit = await db.query<AuditRow>(
      'SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT 20',
    );

    return c.json({
      coreVersion: TARMAC_VERSION,
      counts: {
        devicesTotal: devices.length,
        devicesOnline,
        devicesSleeping,
        devicesOffline,
        outdatedDevices,
        servicesTotal: Number(serviceCounts?.total ?? 0),
        servicesHealthy: Number(serviceCounts?.healthy ?? 0),
        servicesUnhealthy: Number(serviceCounts?.unhealthy ?? 0),
        secretsTotal: Number(secretCount?.total ?? 0),
        tokensActive: Number(tokenCount?.total ?? 0),
      },
      recentAudit: recentAudit.map(mapAudit),
    });
  });

  // ---- Devices ----

  app.get('/api/v1/devices', async (c) => {
    const ctx = auth(c);
    const rows = await db.query<DeviceRow>('SELECT * FROM devices ORDER BY created_at ASC');
    const nowMs = Date.now();
    const visible = rows.filter((row) =>
      canAccessDevice(ctx.scope, row.id, parseJson<string[]>(row.tags_json, [])),
    );
    return c.json({ devices: visible.map((row) => mapDevice(row, nowMs)) });
  });

  app.post('/api/v1/devices', async (c) => {
    const ctx = ensureAdmin(c);
    const input = parseInput(RegisterDeviceRequestSchema, await readJson(c));

    const existing = await db.queryOne<{ id: string }>('SELECT id FROM devices WHERE name = ?', [
      input.name,
    ]);
    if (existing) {
      throw new HTTPException(409, { message: 'Device name already exists' });
    }

    const id = generateId('dev');
    const agentToken = generateRandomToken('agt');
    const agentTokenHash = await hashToken(agentToken);
    const signingSecret = generateRandomToken('sig');
    const signingSecretEnc = await encryptSecret(signingSecret, masterKey);
    const timestamp = nowIso();
    const offlineAlert = input.offlineAlert ?? true;

    await db.run(
      `INSERT INTO devices
        (id, name, hostname, os, arch, profile, sleep_policy, offline_alert,
         offline_grace_seconds, disk_alert_percent, direct_url, agent_token_hash,
         signing_secret_enc, tags_json, access_endpoints_json, capabilities_json,
         metrics_json, ports_json, notes, last_seen_at, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        input.name,
        input.hostname ?? null,
        input.os,
        input.arch,
        input.profile,
        input.sleepPolicy,
        offlineAlert ? 1 : 0,
        input.offlineGraceSeconds,
        input.diskAlertPercent,
        input.directUrl ?? null,
        agentTokenHash,
        signingSecretEnc,
        JSON.stringify(input.tags),
        JSON.stringify(input.accessEndpoints),
        '[]',
        null,
        '[]',
        input.notes ?? null,
        null,
        timestamp,
        timestamp,
      ],
    );

    const device = await getDeviceOr404(id);
    await writeAudit(db, {
      tokenId: ctx.tokenId,
      tokenName: ctx.tokenName,
      action: 'device.create',
      resourceType: 'device',
      resourceId: id,
      deviceId: id,
      status: 'success',
    });

    return c.json({ device: mapDevice(device), agentToken, signingSecret }, 201);
  });

  app.get('/api/v1/devices/:id', async (c) => {
    const device = await getDeviceOr404(c.req.param('id'));
    ensureDeviceAccess(c, device);
    return c.json({ device: mapDevice(device) });
  });

  app.patch('/api/v1/devices/:id', async (c) => {
    const ctx = ensureAdmin(c);
    const device = await getDeviceOr404(c.req.param('id'));
    const input = parseInput(UpdateDeviceRequestSchema, await readJson(c));

    if (input.name && input.name !== device.name) {
      const clash = await db.queryOne<{ id: string }>(
        'SELECT id FROM devices WHERE name = ? AND id <> ?',
        [input.name, device.id],
      );
      if (clash) {
        throw new HTTPException(409, { message: 'Device name already exists' });
      }
    }

    const columnMap: Record<string, string> = {
      name: 'name',
      hostname: 'hostname',
      os: 'os',
      arch: 'arch',
      profile: 'profile',
      sleepPolicy: 'sleep_policy',
      offlineAlert: 'offline_alert',
      offlineGraceSeconds: 'offline_grace_seconds',
      diskAlertPercent: 'disk_alert_percent',
      directUrl: 'direct_url',
      tags: 'tags_json',
      accessEndpoints: 'access_endpoints_json',
      notes: 'notes',
    };

    const sets: string[] = [];
    const values: Array<string | number | null> = [];
    for (const [key, column] of Object.entries(columnMap)) {
      if (!(key in input)) continue;
      const raw = (input as Record<string, unknown>)[key];
      if (raw === undefined) continue;
      let value: string | number | null;
      if (key === 'tags' || key === 'accessEndpoints') {
        value = JSON.stringify(raw);
      } else if (key === 'offlineAlert') {
        value = raw ? 1 : 0;
      } else if (typeof raw === 'string' || typeof raw === 'number') {
        value = raw;
      } else if (raw === null) {
        value = null;
      } else {
        continue;
      }
      sets.push(`${column} = ?`);
      values.push(value);
    }

    sets.push('updated_at = ?');
    values.push(nowIso());
    values.push(device.id);

    await db.run(`UPDATE devices SET ${sets.join(', ')} WHERE id = ?`, values);
    const updated = await getDeviceOr404(device.id);
    await writeAudit(db, {
      tokenId: ctx.tokenId,
      tokenName: ctx.tokenName,
      action: 'device.update',
      resourceType: 'device',
      resourceId: device.id,
      deviceId: device.id,
      status: 'success',
    });
    return c.json({ device: mapDevice(updated) });
  });

  app.delete('/api/v1/devices/:id', async (c) => {
    const ctx = ensureAdmin(c);
    const device = await getDeviceOr404(c.req.param('id'));
    await db.run('DELETE FROM devices WHERE id = ?', [device.id]);
    await db.run('DELETE FROM services WHERE device_id = ?', [device.id]);
    await writeAudit(db, {
      tokenId: ctx.tokenId,
      tokenName: ctx.tokenName,
      action: 'device.delete',
      resourceType: 'device',
      resourceId: device.id,
      deviceId: device.id,
      status: 'success',
    });
    return c.json({ ok: true });
  });

  app.post('/api/v1/devices/:id/upgrade', async (c) => {
    const ctx = ensureAdmin(c);
    const device = await getDeviceOr404(c.req.param('id'));
    ensureDeviceAccess(c, device);
    const input = parseInput(RequestDeviceUpgradeSchema, await readJsonOptional(c));
    const targetVersion = input.targetVersion?.trim() || TARMAC_VERSION;
    if (input.downloadUrl) {
      let parsedUrl: URL;
      try {
        parsedUrl = new URL(input.downloadUrl);
      } catch {
        throw new HTTPException(400, { message: 'Invalid downloadUrl' });
      }
      if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
        throw new HTTPException(400, { message: 'downloadUrl must use http or https protocol' });
      }
    }

    const pendingUpgrade: PendingUpgrade = {
      targetVersion,
      ...(input.downloadUrl ? { downloadUrl: input.downloadUrl } : {}),
      requestedAt: nowIso(),
      requestedBy: ctx.tokenName,
      status: 'queued',
      error: null,
    };
    const ts = nowIso();
    await db.run('UPDATE devices SET pending_upgrade_json = ?, updated_at = ? WHERE id = ?', [
      JSON.stringify(pendingUpgrade),
      ts,
      device.id,
    ]);
    await writeAudit(db, {
      tokenId: ctx.tokenId,
      tokenName: ctx.tokenName,
      action: 'device.upgrade',
      resourceType: 'device',
      resourceId: device.id,
      deviceId: device.id,
      status: 'success',
      detail: {
        currentVersion: device.agent_version,
        targetVersion,
        supportsSelfUpdate: supportsSelfUpdate(device.agent_version),
      },
    });
    const canSelfUpdate = supportsSelfUpdate(device.agent_version);
    return c.json({
      ok: true,
      deviceId: device.id,
      currentVersion: device.agent_version,
      targetVersion,
      supportsSelfUpdate: canSelfUpdate,
      mode: canSelfUpdate ? 'heartbeat_queued' : 'cli_required',
      pendingUpgrade,
    });
  });

  app.delete('/api/v1/devices/:id/upgrade', async (c) => {
    const ctx = ensureAdmin(c);
    const device = await getDeviceOr404(c.req.param('id'));
    ensureDeviceAccess(c, device);
    const ts = nowIso();
    await db.run('UPDATE devices SET pending_upgrade_json = NULL, updated_at = ? WHERE id = ?', [
      ts,
      device.id,
    ]);
    await writeAudit(db, {
      tokenId: ctx.tokenId,
      tokenName: ctx.tokenName,
      action: 'device.upgrade_cancel',
      resourceType: 'device',
      resourceId: device.id,
      deviceId: device.id,
      status: 'success',
    });
    return c.json({ ok: true, deviceId: device.id });
  });

  app.get('/api/v1/devices/:id/ports', async (c) => {
    const device = await getDeviceOr404(c.req.param('id'));
    ensureDeviceAccess(c, device);
    return c.json({
      deviceId: device.id,
      ports: parseJson<PortEntry[]>(device.ports_json, []),
    });
  });

  app.get('/api/v1/devices/:id/ports/suggest', async (c) => {
    const device = await getDeviceOr404(c.req.param('id'));
    ensureDeviceAccess(c, device);

    const startRaw = Number(c.req.query('start') ?? '8000');
    let start = Number.isFinite(startRaw) ? Math.trunc(startRaw) : 8000;
    if (start < 1) start = 1;
    if (start > 65535) {
      throw new HTTPException(400, { message: 'start must be between 1 and 65535' });
    }

    const occupied = new Set<number>();
    for (const entry of parseJson<PortEntry[]>(device.ports_json, [])) {
      occupied.add(entry.port);
    }
    const deviceServices = await db.query<ServiceRow>(
      'SELECT * FROM services WHERE device_id = ?',
      [device.id],
    );
    for (const service of deviceServices) {
      for (const port of parseJson<number[]>(service.ports_json, [])) {
        occupied.add(port);
      }
    }

    let port = start;
    while (port <= 65535 && occupied.has(port)) {
      port += 1;
    }
    if (port > 65535) {
      throw new HTTPException(409, { message: 'No available port' });
    }

    return c.json({ deviceId: device.id, port });
  });

  // ---- Agent heartbeat (device agent token auth) ----

  app.post('/api/v1/devices/:id/heartbeat', async (c) => {
    const device = await getDeviceOr404(c.req.param('id'));
    const token = readBearer(c);
    if (!token) {
      throw new HTTPException(401, { message: 'Missing agent token' });
    }
    if (!device.agent_token_hash) {
      throw new HTTPException(401, { message: 'Device has no agent token' });
    }
    const providedHash = await hashToken(token);
    if (providedHash !== device.agent_token_hash) {
      throw new HTTPException(401, { message: 'Invalid agent token' });
    }

    const input = parseInput(DeviceHeartbeatRequestSchema, await readJson(c));
    const nowMs = Date.now();
    const previousStatus = computeDeviceStatus(device, nowMs);
    const timestamp = new Date(nowMs).toISOString();
    const sets: string[] = ['last_seen_at = ?', 'updated_at = ?'];
    const values: Array<string | number | null> = [timestamp, timestamp];

    if (input.os !== undefined) {
      sets.push('os = ?');
      values.push(input.os);
    }
    if (input.arch !== undefined) {
      sets.push('arch = ?');
      values.push(input.arch);
    }
    if (input.hostname !== undefined) {
      sets.push('hostname = ?');
      values.push(input.hostname);
    }
    if (input.directUrl !== undefined) {
      sets.push('direct_url = ?');
      values.push(input.directUrl);
    }
    if (input.metrics !== undefined) {
      sets.push('metrics_json = ?');
      values.push(JSON.stringify(input.metrics));
    }
    if (input.capabilities !== undefined) {
      sets.push('capabilities_json = ?');
      values.push(JSON.stringify(input.capabilities));
    }
    if (input.ports !== undefined) {
      sets.push('ports_json = ?');
      values.push(JSON.stringify(input.ports));
    }
    if (input.accessEndpoints !== undefined) {
      sets.push('access_endpoints_json = ?');
      values.push(JSON.stringify(input.accessEndpoints));
    }
    if (input.agentVersion !== undefined) {
      sets.push('agent_version = ?');
      values.push(input.agentVersion);
    }

    const effectiveVersion = input.agentVersion ?? device.agent_version;
    const currentPending = parseJson<PendingUpgrade | null>(device.pending_upgrade_json, null);
    let dispatchedUpgrade: PendingUpgrade | null = null;
    if (currentPending) {
      const targetReached =
        effectiveVersion && effectiveVersion.trim().length > 0
          ? currentPending.targetVersion.toLowerCase() !== 'latest'
            ? compareSemver(effectiveVersion, currentPending.targetVersion) >= 0
            : currentPending.status === 'in_progress' &&
              !isAgentOutdated(effectiveVersion, TARMAC_VERSION)
          : false;

      if (input.upgradeResult?.status === 'failed') {
        const failedPending: PendingUpgrade = {
          ...currentPending,
          status: 'failed',
          error: input.upgradeResult.error ?? 'Agent self-update failed',
        };
        sets.push('pending_upgrade_json = ?');
        values.push(JSON.stringify(failedPending));
      } else if (targetReached) {
        sets.push('pending_upgrade_json = ?');
        values.push(null);
      } else if (
        currentPending.status === 'in_progress' &&
        nowMs - Date.parse(currentPending.requestedAt) > 10 * 60 * 1000
      ) {
        const timedOut: PendingUpgrade = {
          ...currentPending,
          status: 'failed',
          error: 'Upgrade timed out waiting for upgraded agent heartbeat',
        };
        sets.push('pending_upgrade_json = ?');
        values.push(JSON.stringify(timedOut));
      } else if (currentPending.status === 'queued' && supportsSelfUpdate(effectiveVersion)) {
        dispatchedUpgrade = currentPending;
        const inProgress: PendingUpgrade = {
          ...currentPending,
          status: 'in_progress',
          error: null,
        };
        sets.push('pending_upgrade_json = ?');
        values.push(JSON.stringify(inProgress));
      }
    }

    values.push(device.id);
    await db.run(`UPDATE devices SET ${sets.join(', ')} WHERE id = ?`, values);

    // Zero extra queries on normal online heartbeats; only check recovery if previously non-online with alerts enabled.
    if (device.offline_alert === 1 && previousStatus !== 'online') {
      try {
        const lastStatusAlert = await db.queryOne<{ type: string; created_at: string }>(
          `SELECT type, created_at FROM alert_events
            WHERE device_id = ? AND type IN ('device_offline', 'device_recovered')
            ORDER BY created_at DESC, rowid DESC LIMIT 1`,
          [device.id],
        );
        if (lastStatusAlert?.type === 'device_offline') {
          const prevSeenMs = Date.parse(device.last_seen_at ?? device.created_at);
          const downtimeSuffix = Number.isFinite(prevSeenMs)
            ? ` (was ${previousStatus} for ${formatDowntime(nowMs - prevSeenMs)})`
            : '';
          const recoveryMessage = `Device ${device.name} (${device.id}) is back online${downtimeSuffix}.`;
          const notifyRes = await notify({
            subject: `[Tarmac] Device ${device.name} is back online`,
            text: recoveryMessage,
            severity: 'info',
            metadata: {
              deviceId: device.id,
              type: 'device_recovered',
              previousStatus,
            },
          });
          await db.run(
            `INSERT INTO alert_events
              (id, device_id, service_id, type, message, notified, created_at)
              VALUES (?, ?, ?, ?, ?, ?, ?)`,
            [
              generateId('alr'),
              device.id,
              null,
              'device_recovered',
              recoveryMessage,
              notifyRes.notified ? 1 : 0,
              timestamp,
            ],
          );
        }
      } catch {
        // Notification failures must never break heartbeat ingestion.
      }
    }

    if (input.services) {
      for (const reported of input.services) {
        const existing = reported.id
          ? await db.queryOne<ServiceRow>(
              'SELECT * FROM services WHERE id = ? AND device_id = ?',
              [reported.id, device.id],
            )
          : await db.queryOne<ServiceRow>(
              'SELECT * FROM services WHERE device_id = ? AND name = ?',
              [device.id, reported.name],
            );

        if (existing) {
          await db.run(
            `UPDATE services
              SET health_status = ?, pid = ?, restart_count = ?, last_error = ?,
                  ports_json = ?, updated_at = ?
              WHERE id = ?`,
            [
              reported.healthStatus,
              reported.pid ?? null,
              reported.restartCount,
              reported.lastError ?? null,
              JSON.stringify(reported.ports),
              timestamp,
              existing.id,
            ],
          );
        } else {
          const serviceId = reported.id ?? generateId('svc');
          await db.run(
            `INSERT INTO services
              (id, device_id, name, runner, ports_json, health_status, pid,
               restart_count, last_error, created_at, updated_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              serviceId,
              device.id,
              reported.name,
              reported.runner,
              JSON.stringify(reported.ports),
              reported.healthStatus,
              reported.pid ?? null,
              reported.restartCount,
              reported.lastError ?? null,
              timestamp,
              timestamp,
            ],
          );
        }
      }
    }

    const scheduledTasks = await db.query<TaskRow>(
      `SELECT * FROM tasks
        WHERE device_id = ?
          AND enabled = 1
          AND schedule_cron IS NOT NULL
          AND schedule_cron <> ''
        ORDER BY name ASC`,
      [device.id],
    );

    const profile = device.profile;
    return c.json({
      ok: true,
      profile,
      heartbeatIntervalSeconds: HEARTBEAT_INTERVALS[profile] ?? 30,
      pendingCommands: [],
      pendingUpgrade: dispatchedUpgrade,
      scheduledTasks: scheduledTasks.map((task) => ({
        id: task.id,
        name: task.name,
        command: task.command,
        cwd: task.cwd,
        scheduleCron: task.schedule_cron,
        timeoutSeconds: task.timeout_seconds,
      })),
    });
  });

  // ---- Device reported events (device agent token auth) ----

  app.post('/api/v1/devices/:id/events', async (c) => {
    const device = await getDeviceOr404(c.req.param('id'));
    const token = readBearer(c);
    if (!token) {
      throw new HTTPException(401, { message: 'Missing agent token' });
    }
    if (!device.agent_token_hash) {
      throw new HTTPException(401, { message: 'Device has no agent token' });
    }
    const providedHash = await hashToken(token);
    if (providedHash !== device.agent_token_hash) {
      throw new HTTPException(401, { message: 'Invalid agent token' });
    }

    const input = parseInput(ReportDeviceEventRequestSchema, await readJson(c));
    const requestedServiceId = input.serviceId ?? null;
    const requestedServiceName = input.serviceName ?? null;

    const findService = async (): Promise<ServiceRow | null> => {
      if (requestedServiceId) {
        return db.queryOne<ServiceRow>(
          'SELECT * FROM services WHERE id = ? AND device_id = ?',
          [requestedServiceId, device.id],
        );
      }
      if (requestedServiceName) {
        return db.queryOne<ServiceRow>(
          'SELECT * FROM services WHERE device_id = ? AND name = ?',
          [device.id, requestedServiceName],
        );
      }
      return null;
    };

    let service: ServiceRow | null = null;
    let resolvedServiceId = requestedServiceId;
    let shouldNotify = false;
    let severity: NotificationSeverity = 'info';

    switch (input.type) {
      case 'service.down':
      case 'service.recover_exhausted': {
        service = await findService();
        if (service) {
          resolvedServiceId = service.id;
          shouldNotify = service.alert_on_down === 1;
          await db.run('UPDATE services SET health_status = ?, updated_at = ? WHERE id = ?', [
            'unhealthy',
            nowIso(),
            service.id,
          ]);
        } else {
          shouldNotify = true;
        }
        severity = 'critical';
        break;
      }
      case 'service.recovered': {
        service = await findService();
        if (service) {
          resolvedServiceId = service.id;
          await db.run('UPDATE services SET health_status = ?, updated_at = ? WHERE id = ?', [
            'healthy',
            nowIso(),
            service.id,
          ]);
        }
        shouldNotify = false;
        severity = 'info';
        break;
      }
      case 'disk.high': {
        shouldNotify = device.offline_alert === 1;
        severity = 'warning';
        break;
      }
      case 'device.offline': {
        shouldNotify = device.offline_alert === 1;
        severity = 'critical';
        break;
      }
      case 'alert.test': {
        shouldNotify = true;
        severity = 'info';
        break;
      }
    }

    let notified = false;
    if (shouldNotify) {
      const result = await notify({
        subject: `[Tarmac] ${input.type} on ${device.name}`,
        text: input.message,
        severity,
        metadata: {
          deviceId: device.id,
          serviceId: resolvedServiceId,
          serviceName: requestedServiceName,
          type: input.type,
        },
      });
      notified = result.notified;
    }

    const eventId = generateId('alr');
    await db.run(
      `INSERT INTO alert_events
        (id, device_id, service_id, type, message, notified, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [
        eventId,
        device.id,
        resolvedServiceId,
        input.type,
        input.message,
        notified ? 1 : 0,
        nowIso(),
      ],
    );

    return c.json({ ok: true, notified, eventId });
  });

  // ---- Device reported task runs (device agent token auth) ----

  app.post('/api/v1/devices/:id/task-runs', async (c) => {
    const device = await getDeviceOr404(c.req.param('id'));
    await requireAgentToken(c, device);
    const input = parseInput(ReportTaskRunRequestSchema, await readJson(c));

    const task = await db.queryOne<TaskRow>(
      'SELECT * FROM tasks WHERE id = ? AND device_id = ?',
      [input.taskId, device.id],
    );
    if (!task) throw new HTTPException(404, { message: 'Task not found' });

    const result = await recordTaskRun(task, device, input);
    return c.json({ run: result.run, notified: result.notified }, 201);
  });

  // ---- Services ----

  app.get('/api/v1/services', async (c) => {
    const ctx = auth(c);
    const deviceId = c.req.query('deviceId');
    let rows: ServiceRow[];
    if (deviceId) {
      const device = await getDeviceOr404(deviceId);
      ensureDeviceAccess(c, device);
      rows = await db.query<ServiceRow>(
        'SELECT * FROM services WHERE device_id = ? ORDER BY created_at ASC',
        [deviceId],
      );
    } else {
      rows = await db.query<ServiceRow>('SELECT * FROM services ORDER BY created_at ASC');
      const deviceRows = await db.query<DeviceRow>('SELECT * FROM devices');
      const accessMap = new Map<string, boolean>();
      for (const device of deviceRows) {
        accessMap.set(
          device.id,
          canAccessDevice(ctx.scope, device.id, parseJson<string[]>(device.tags_json, [])),
        );
      }
      rows = rows.filter((row) => accessMap.get(row.device_id) === true);
    }
    return c.json({ services: rows.map(mapService) });
  });

  app.post('/api/v1/services', async (c) => {
    const ctx = ensureAction(c, 'deploy');
    const input = parseInput(CreateServiceRequestSchema, await readJson(c));
    const device = await getDeviceOr404(input.deviceId);
    ensureDeviceAccess(c, device);

    const id = generateId('svc');
    const timestamp = nowIso();
    await db.run(
      `INSERT INTO services
        (id, device_id, name, runner, command, cwd, unit_name, compose_file,
         ports_json, ingress_url, secret_refs_json, env_json, auto_recover,
         max_restarts, alert_on_down, health_check_json, health_status, pid,
         restart_count, last_error, notes, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        device.id,
        input.name,
        input.runner,
        input.command ?? null,
        input.cwd ?? null,
        input.unitName ?? null,
        input.composeFile ?? null,
        JSON.stringify(input.ports),
        input.ingressUrl ?? null,
        JSON.stringify(input.secretRefs),
        JSON.stringify(input.env),
        input.autoRecover ? 1 : 0,
        input.maxRestarts,
        input.alertOnDown ? 1 : 0,
        JSON.stringify(input.healthCheck),
        'unknown',
        null,
        0,
        null,
        input.notes ?? null,
        timestamp,
        timestamp,
      ],
    );

    const service = await db.queryOne<ServiceRow>('SELECT * FROM services WHERE id = ?', [id]);
    await writeAudit(db, {
      tokenId: ctx.tokenId,
      tokenName: ctx.tokenName,
      action: 'service.create',
      resourceType: 'service',
      resourceId: id,
      deviceId: device.id,
      status: 'success',
    });
    return c.json({ service: mapService(service!) }, 201);
  });

  app.patch('/api/v1/services/:id', async (c) => {
    const ctx = ensureAction(c, 'deploy');
    const service = await db.queryOne<ServiceRow>('SELECT * FROM services WHERE id = ?', [
      c.req.param('id'),
    ]);
    if (!service) throw new HTTPException(404, { message: 'Service not found' });
    const device = await getDeviceOr404(service.device_id);
    ensureDeviceAccess(c, device);

    const input = parseInput(UpdateServiceRequestSchema, await readJson(c));
    const columnMap: Record<string, string> = {
      name: 'name',
      runner: 'runner',
      command: 'command',
      cwd: 'cwd',
      unitName: 'unit_name',
      composeFile: 'compose_file',
      ports: 'ports_json',
      ingressUrl: 'ingress_url',
      secretRefs: 'secret_refs_json',
      env: 'env_json',
      autoRecover: 'auto_recover',
      maxRestarts: 'max_restarts',
      alertOnDown: 'alert_on_down',
      healthCheck: 'health_check_json',
      notes: 'notes',
    };

    const sets: string[] = [];
    const values: Array<string | number | null> = [];
    for (const [key, column] of Object.entries(columnMap)) {
      if (!(key in input)) continue;
      const raw = (input as Record<string, unknown>)[key];
      if (raw === undefined) continue;
      let value: string | number | null;
      if (key === 'ports' || key === 'secretRefs' || key === 'env' || key === 'healthCheck') {
        value = JSON.stringify(raw);
      } else if (key === 'autoRecover' || key === 'alertOnDown') {
        value = raw ? 1 : 0;
      } else if (typeof raw === 'string' || typeof raw === 'number') {
        value = raw;
      } else if (raw === null) {
        value = null;
      } else {
        continue;
      }
      sets.push(`${column} = ?`);
      values.push(value);
    }

    sets.push('updated_at = ?');
    values.push(nowIso());
    values.push(service.id);
    await db.run(`UPDATE services SET ${sets.join(', ')} WHERE id = ?`, values);

    const updated = await db.queryOne<ServiceRow>('SELECT * FROM services WHERE id = ?', [
      service.id,
    ]);
    await writeAudit(db, {
      tokenId: ctx.tokenId,
      tokenName: ctx.tokenName,
      action: 'service.update',
      resourceType: 'service',
      resourceId: service.id,
      deviceId: service.device_id,
      status: 'success',
    });
    return c.json({ service: mapService(updated!) });
  });

  app.delete('/api/v1/services/:id', async (c) => {
    const ctx = ensureAction(c, 'deploy');
    const service = await db.queryOne<ServiceRow>('SELECT * FROM services WHERE id = ?', [
      c.req.param('id'),
    ]);
    if (!service) throw new HTTPException(404, { message: 'Service not found' });
    const device = await getDeviceOr404(service.device_id);
    ensureDeviceAccess(c, device);
    await db.run('DELETE FROM services WHERE id = ?', [service.id]);
    await writeAudit(db, {
      tokenId: ctx.tokenId,
      tokenName: ctx.tokenName,
      action: 'service.delete',
      resourceType: 'service',
      resourceId: service.id,
      deviceId: service.device_id,
      status: 'success',
    });
    return c.json({ ok: true });
  });

  app.post('/api/v1/devices/:id/upgrade', async (c) => {
    const ctx = ensureAdmin(c);
    const device = await getDeviceOr404(c.req.param('id'));
    ensureDeviceAccess(c, device);
    const input = parseInput(RequestDeviceUpgradeSchema, await readJsonOptional(c));
    const targetVersion = input.targetVersion?.trim() || TARMAC_VERSION;
    if (input.downloadUrl) {
      let parsedUrl: URL;
      try {
        parsedUrl = new URL(input.downloadUrl);
      } catch {
        throw new HTTPException(400, { message: 'Invalid downloadUrl' });
      }
      if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
        throw new HTTPException(400, { message: 'downloadUrl must use http or https protocol' });
      }
    }

    const pendingUpgrade: PendingUpgrade = {
      targetVersion,
      ...(input.downloadUrl ? { downloadUrl: input.downloadUrl } : {}),
      requestedAt: nowIso(),
      requestedBy: ctx.tokenName,
      status: 'queued',
      error: null,
    };
    const ts = nowIso();
    await db.run('UPDATE devices SET pending_upgrade_json = ?, updated_at = ? WHERE id = ?', [
      JSON.stringify(pendingUpgrade),
      ts,
      device.id,
    ]);
    await writeAudit(db, {
      tokenId: ctx.tokenId,
      tokenName: ctx.tokenName,
      action: 'device.upgrade',
      resourceType: 'device',
      resourceId: device.id,
      deviceId: device.id,
      status: 'success',
      detail: {
        currentVersion: device.agent_version,
        targetVersion,
        supportsSelfUpdate: supportsSelfUpdate(device.agent_version),
      },
    });
    const canSelfUpdate = supportsSelfUpdate(device.agent_version);
    return c.json({
      ok: true,
      deviceId: device.id,
      currentVersion: device.agent_version,
      targetVersion,
      supportsSelfUpdate: canSelfUpdate,
      mode: canSelfUpdate ? 'heartbeat_queued' : 'cli_required',
      pendingUpgrade,
    });
  });

  app.delete('/api/v1/devices/:id/upgrade', async (c) => {
    const ctx = ensureAdmin(c);
    const device = await getDeviceOr404(c.req.param('id'));
    ensureDeviceAccess(c, device);
    const ts = nowIso();
    await db.run('UPDATE devices SET pending_upgrade_json = NULL, updated_at = ? WHERE id = ?', [
      ts,
      device.id,
    ]);
    await writeAudit(db, {
      tokenId: ctx.tokenId,
      tokenName: ctx.tokenName,
      action: 'device.upgrade_cancel',
      resourceType: 'device',
      resourceId: device.id,
      deviceId: device.id,
      status: 'success',
    });
    return c.json({ ok: true, deviceId: device.id });
  });

  // ---- Tasks ----

  app.get('/api/v1/tasks', async (c) => {
    const ctx = auth(c);
    const deviceId = c.req.query('deviceId');
    let rows: TaskRow[];
    if (deviceId) {
      const device = await getDeviceOr404(deviceId);
      ensureDeviceAccess(c, device);
      rows = await db.query<TaskRow>(
        'SELECT * FROM tasks WHERE device_id = ? ORDER BY created_at ASC',
        [deviceId],
      );
    } else {
      rows = await db.query<TaskRow>('SELECT * FROM tasks ORDER BY created_at ASC');
      const deviceRows = await db.query<DeviceRow>('SELECT * FROM devices');
      const accessMap = new Map<string, boolean>();
      for (const device of deviceRows) {
        accessMap.set(
          device.id,
          canAccessDevice(ctx.scope, device.id, parseJson<string[]>(device.tags_json, [])),
        );
      }
      rows = rows.filter((row) => accessMap.get(row.device_id) === true);
    }
    return c.json({ tasks: rows.map(mapTask) });
  });

  app.get('/api/v1/tasks/:id', async (c) => {
    const task = await getTaskOr404(c.req.param('id'));
    const device = await getDeviceOr404(task.device_id);
    ensureDeviceAccess(c, device);
    return c.json({ task: mapTask(task) });
  });

  app.post('/api/v1/tasks', async (c) => {
    const ctx = ensureAction(c, 'task');
    const input = parseInput(CreateTaskRequestSchema, await readJson(c));
    const device = await getDeviceOr404(input.deviceId);
    ensureDeviceAccess(c, device);

    const clash = await db.queryOne<{ id: string }>(
      'SELECT id FROM tasks WHERE device_id = ? AND name = ?',
      [device.id, input.name],
    );
    if (clash) {
      throw new HTTPException(409, { message: 'Task name already exists for this device' });
    }

    const id = generateId('tsk');
    const timestamp = nowIso();
    await db.run(
      `INSERT INTO tasks
        (id, device_id, name, command, cwd, schedule_cron, secret_refs_json,
         timeout_seconds, enabled, alert_on_failure, notes, last_run_at, last_status,
         created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        device.id,
        input.name,
        input.command,
        input.cwd ?? null,
        input.scheduleCron ?? null,
        JSON.stringify(input.secretRefs),
        input.timeoutSeconds,
        input.enabled ? 1 : 0,
        input.alertOnFailure ? 1 : 0,
        input.notes ?? null,
        null,
        null,
        timestamp,
        timestamp,
      ],
    );

    const task = await getTaskOr404(id);
    await writeAudit(db, {
      tokenId: ctx.tokenId,
      tokenName: ctx.tokenName,
      action: 'task.create',
      resourceType: 'task',
      resourceId: id,
      deviceId: device.id,
      status: 'success',
    });
    return c.json({ task: mapTask(task) }, 201);
  });

  app.patch('/api/v1/tasks/:id', async (c) => {
    const ctx = ensureAction(c, 'task');
    const task = await getTaskOr404(c.req.param('id'));
    const device = await getDeviceOr404(task.device_id);
    ensureDeviceAccess(c, device);

    const input = parseInput(UpdateTaskRequestSchema, await readJson(c));

    if (input.name && input.name !== task.name) {
      const clash = await db.queryOne<{ id: string }>(
        'SELECT id FROM tasks WHERE device_id = ? AND name = ? AND id <> ?',
        [task.device_id, input.name, task.id],
      );
      if (clash) {
        throw new HTTPException(409, { message: 'Task name already exists for this device' });
      }
    }

    const columnMap: Record<string, string> = {
      name: 'name',
      command: 'command',
      cwd: 'cwd',
      scheduleCron: 'schedule_cron',
      secretRefs: 'secret_refs_json',
      timeoutSeconds: 'timeout_seconds',
      enabled: 'enabled',
      alertOnFailure: 'alert_on_failure',
      notes: 'notes',
    };

    const sets: string[] = [];
    const values: Array<string | number | null> = [];
    for (const [key, column] of Object.entries(columnMap)) {
      if (!(key in input)) continue;
      const raw = (input as Record<string, unknown>)[key];
      if (raw === undefined) continue;
      let value: string | number | null;
      if (key === 'secretRefs') {
        value = JSON.stringify(raw);
      } else if (key === 'enabled' || key === 'alertOnFailure') {
        value = raw ? 1 : 0;
      } else if (typeof raw === 'string' || typeof raw === 'number') {
        value = raw;
      } else if (raw === null) {
        value = null;
      } else {
        continue;
      }
      sets.push(`${column} = ?`);
      values.push(value);
    }

    sets.push('updated_at = ?');
    values.push(nowIso());
    values.push(task.id);
    await db.run(`UPDATE tasks SET ${sets.join(', ')} WHERE id = ?`, values);

    const updated = await getTaskOr404(task.id);
    await writeAudit(db, {
      tokenId: ctx.tokenId,
      tokenName: ctx.tokenName,
      action: 'task.update',
      resourceType: 'task',
      resourceId: task.id,
      deviceId: task.device_id,
      status: 'success',
    });
    return c.json({ task: mapTask(updated) });
  });

  app.delete('/api/v1/tasks/:id', async (c) => {
    const ctx = ensureAction(c, 'task');
    const task = await getTaskOr404(c.req.param('id'));
    const device = await getDeviceOr404(task.device_id);
    ensureDeviceAccess(c, device);

    await db.run('DELETE FROM task_runs WHERE task_id = ?', [task.id]);
    await db.run('DELETE FROM tasks WHERE id = ?', [task.id]);
    await writeAudit(db, {
      tokenId: ctx.tokenId,
      tokenName: ctx.tokenName,
      action: 'task.delete',
      resourceType: 'task',
      resourceId: task.id,
      deviceId: task.device_id,
      status: 'success',
    });
    return c.json({ ok: true });
  });

  app.post('/api/v1/devices/:id/upgrade', async (c) => {
    const ctx = ensureAdmin(c);
    const device = await getDeviceOr404(c.req.param('id'));
    ensureDeviceAccess(c, device);
    const input = parseInput(RequestDeviceUpgradeSchema, await readJsonOptional(c));
    const targetVersion = input.targetVersion?.trim() || TARMAC_VERSION;
    if (input.downloadUrl) {
      let parsedUrl: URL;
      try {
        parsedUrl = new URL(input.downloadUrl);
      } catch {
        throw new HTTPException(400, { message: 'Invalid downloadUrl' });
      }
      if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
        throw new HTTPException(400, { message: 'downloadUrl must use http or https protocol' });
      }
    }

    const pendingUpgrade: PendingUpgrade = {
      targetVersion,
      ...(input.downloadUrl ? { downloadUrl: input.downloadUrl } : {}),
      requestedAt: nowIso(),
      requestedBy: ctx.tokenName,
      status: 'queued',
      error: null,
    };
    const ts = nowIso();
    await db.run('UPDATE devices SET pending_upgrade_json = ?, updated_at = ? WHERE id = ?', [
      JSON.stringify(pendingUpgrade),
      ts,
      device.id,
    ]);
    await writeAudit(db, {
      tokenId: ctx.tokenId,
      tokenName: ctx.tokenName,
      action: 'device.upgrade',
      resourceType: 'device',
      resourceId: device.id,
      deviceId: device.id,
      status: 'success',
      detail: {
        currentVersion: device.agent_version,
        targetVersion,
        supportsSelfUpdate: supportsSelfUpdate(device.agent_version),
      },
    });
    const canSelfUpdate = supportsSelfUpdate(device.agent_version);
    return c.json({
      ok: true,
      deviceId: device.id,
      currentVersion: device.agent_version,
      targetVersion,
      supportsSelfUpdate: canSelfUpdate,
      mode: canSelfUpdate ? 'heartbeat_queued' : 'cli_required',
      pendingUpgrade,
    });
  });

  app.delete('/api/v1/devices/:id/upgrade', async (c) => {
    const ctx = ensureAdmin(c);
    const device = await getDeviceOr404(c.req.param('id'));
    ensureDeviceAccess(c, device);
    const ts = nowIso();
    await db.run('UPDATE devices SET pending_upgrade_json = NULL, updated_at = ? WHERE id = ?', [
      ts,
      device.id,
    ]);
    await writeAudit(db, {
      tokenId: ctx.tokenId,
      tokenName: ctx.tokenName,
      action: 'device.upgrade_cancel',
      resourceType: 'device',
      resourceId: device.id,
      deviceId: device.id,
      status: 'success',
    });
    return c.json({ ok: true, deviceId: device.id });
  });

  app.get('/api/v1/tasks/:id/runs', async (c) => {
    const task = await getTaskOr404(c.req.param('id'));
    const device = await getDeviceOr404(task.device_id);
    ensureDeviceAccess(c, device);

    const limitRaw = Number(c.req.query('limit') ?? '20');
    const limit = Number.isFinite(limitRaw) ? Math.min(Math.max(Math.trunc(limitRaw), 1), 100) : 20;
    const rows = await db.query<TaskRunRow>(
      'SELECT * FROM task_runs WHERE task_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?',
      [task.id, limit],
    );
    return c.json({ runs: rows.map(mapTaskRun) });
  });

  app.post('/api/v1/tasks/:id/runs', async (c) => {
    const ctx = ensureAction(c, 'task');
    const task = await getTaskOr404(c.req.param('id'));
    const device = await getDeviceOr404(task.device_id);
    ensureDeviceAccess(c, device);

    const input = parseInput(ReportTaskRunRequestSchema, await readJson(c));
    const result = await recordTaskRun(task, device, input);
    await writeAudit(db, {
      tokenId: ctx.tokenId,
      tokenName: ctx.tokenName,
      action: 'task.run',
      resourceType: 'task',
      resourceId: task.id,
      deviceId: task.device_id,
      status: 'success',
      detail: { trigger: input.trigger, status: input.status },
    });
    return c.json({ run: result.run, notified: result.notified }, 201);
  });

  // ---- Secrets ----

  app.get('/api/v1/secrets', async (c) => {
    const ctx = auth(c);
    const scopeFilter = c.req.query('scope');
    const deviceFilter = c.req.query('deviceId');

    const clauses: string[] = [];
    const values: string[] = [];
    if (scopeFilter) {
      clauses.push('scope = ?');
      values.push(scopeFilter);
    }
    if (deviceFilter) {
      clauses.push('device_id = ?');
      values.push(deviceFilter);
    }
    const where = clauses.length > 0 ? ` WHERE ${clauses.join(' AND ')}` : '';
    const rows = await db.query<SecretRow>(`SELECT * FROM secrets${where} ORDER BY key ASC`, values);

    const visible = rows.filter((row) => {
      if (!canAccessSecret(ctx.scope, row.scope, 'inject_only')) return false;
      if (row.device_id && !canAccessDevice(ctx.scope, row.device_id)) return false;
      return true;
    });
    return c.json({ secrets: visible.map(mapSecret) });
  });

  app.put('/api/v1/secrets', async (c) => {
    const ctx = auth(c);
    const input = parseInput(UpsertSecretRequestSchema, await readJson(c));

    if (!canAccessSecret(ctx.scope, input.scope, 'write')) {
      throw new HTTPException(403, { message: 'Token cannot write this secret scope' });
    }
    if (input.deviceId && !canAccessDevice(ctx.scope, input.deviceId)) {
      throw new HTTPException(403, { message: 'Token cannot access this device' });
    }

    const ciphertext = await encryptSecret(input.value, masterKey);
    const existing = await db.queryOne<SecretRow>('SELECT * FROM secrets WHERE key = ?', [
      input.key,
    ]);
    const timestamp = nowIso();
    if (existing) {
      await db.run(
        `UPDATE secrets
          SET scope = ?, device_id = ?, ciphertext = ?, description = ?, updated_at = ?
          WHERE id = ?`,
        [
          input.scope,
          input.deviceId ?? null,
          ciphertext,
          input.description ?? null,
          timestamp,
          existing.id,
        ],
      );
    } else {
      await db.run(
        `INSERT INTO secrets
          (id, key, scope, device_id, ciphertext, description, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          generateId('sec'),
          input.key,
          input.scope,
          input.deviceId ?? null,
          ciphertext,
          input.description ?? null,
          timestamp,
          timestamp,
        ],
      );
    }

    const row = await db.queryOne<SecretRow>('SELECT * FROM secrets WHERE key = ?', [input.key]);
    await writeAudit(db, {
      tokenId: ctx.tokenId,
      tokenName: ctx.tokenName,
      action: 'secret.write',
      resourceType: 'secret',
      resourceId: input.key,
      deviceId: input.deviceId ?? null,
      status: 'success',
    });
    return c.json({ secret: mapSecret(row!) }, existing ? 200 : 201);
  });

  app.get('/api/v1/secrets/:key', async (c) => {
    const ctx = auth(c);
    const key = c.req.param('key');
    const row = await db.queryOne<SecretRow>('SELECT * FROM secrets WHERE key = ?', [key]);
    if (!row) throw new HTTPException(404, { message: 'Secret not found' });

    if (!canAccessSecret(ctx.scope, row.scope, 'read')) {
      await writeAudit(db, {
        tokenId: ctx.tokenId,
        tokenName: ctx.tokenName,
        action: 'secret.read',
        resourceType: 'secret',
        resourceId: row.key,
        deviceId: row.device_id,
        status: 'denied',
      });
      throw new HTTPException(403, { message: 'Token cannot read this secret scope' });
    }
    if (row.device_id && !canAccessDevice(ctx.scope, row.device_id)) {
      await writeAudit(db, {
        tokenId: ctx.tokenId,
        tokenName: ctx.tokenName,
        action: 'secret.read',
        resourceType: 'secret',
        resourceId: row.key,
        deviceId: row.device_id,
        status: 'denied',
      });
      throw new HTTPException(403, { message: 'Token cannot access this device' });
    }

    const value = await decryptSecret(row.ciphertext, masterKey);
    await writeAudit(db, {
      tokenId: ctx.tokenId,
      tokenName: ctx.tokenName,
      action: 'secret.read',
      resourceType: 'secret',
      resourceId: row.key,
      deviceId: row.device_id,
      status: 'success',
    });
    return c.json({
      key: row.key,
      value,
      scope: row.scope,
      deviceId: row.device_id,
      description: row.description,
    });
  });

  app.delete('/api/v1/secrets/:key', async (c) => {
    const ctx = auth(c);
    const key = c.req.param('key');
    const row = await db.queryOne<SecretRow>('SELECT * FROM secrets WHERE key = ?', [key]);
    if (!row) throw new HTTPException(404, { message: 'Secret not found' });
    if (!canAccessSecret(ctx.scope, row.scope, 'write')) {
      throw new HTTPException(403, { message: 'Token cannot delete this secret scope' });
    }
    await db.run('DELETE FROM secrets WHERE key = ?', [key]);
    await writeAudit(db, {
      tokenId: ctx.tokenId,
      tokenName: ctx.tokenName,
      action: 'secret.delete',
      resourceType: 'secret',
      resourceId: key,
      deviceId: row.device_id,
      status: 'success',
    });
    return c.json({ ok: true });
  });

  app.post('/api/v1/devices/:id/upgrade', async (c) => {
    const ctx = ensureAdmin(c);
    const device = await getDeviceOr404(c.req.param('id'));
    ensureDeviceAccess(c, device);
    const input = parseInput(RequestDeviceUpgradeSchema, await readJsonOptional(c));
    const targetVersion = input.targetVersion?.trim() || TARMAC_VERSION;
    if (input.downloadUrl) {
      let parsedUrl: URL;
      try {
        parsedUrl = new URL(input.downloadUrl);
      } catch {
        throw new HTTPException(400, { message: 'Invalid downloadUrl' });
      }
      if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
        throw new HTTPException(400, { message: 'downloadUrl must use http or https protocol' });
      }
    }

    const pendingUpgrade: PendingUpgrade = {
      targetVersion,
      ...(input.downloadUrl ? { downloadUrl: input.downloadUrl } : {}),
      requestedAt: nowIso(),
      requestedBy: ctx.tokenName,
      status: 'queued',
      error: null,
    };
    const ts = nowIso();
    await db.run('UPDATE devices SET pending_upgrade_json = ?, updated_at = ? WHERE id = ?', [
      JSON.stringify(pendingUpgrade),
      ts,
      device.id,
    ]);
    await writeAudit(db, {
      tokenId: ctx.tokenId,
      tokenName: ctx.tokenName,
      action: 'device.upgrade',
      resourceType: 'device',
      resourceId: device.id,
      deviceId: device.id,
      status: 'success',
      detail: {
        currentVersion: device.agent_version,
        targetVersion,
        supportsSelfUpdate: supportsSelfUpdate(device.agent_version),
      },
    });
    const canSelfUpdate = supportsSelfUpdate(device.agent_version);
    return c.json({
      ok: true,
      deviceId: device.id,
      currentVersion: device.agent_version,
      targetVersion,
      supportsSelfUpdate: canSelfUpdate,
      mode: canSelfUpdate ? 'heartbeat_queued' : 'cli_required',
      pendingUpgrade,
    });
  });

  app.delete('/api/v1/devices/:id/upgrade', async (c) => {
    const ctx = ensureAdmin(c);
    const device = await getDeviceOr404(c.req.param('id'));
    ensureDeviceAccess(c, device);
    const ts = nowIso();
    await db.run('UPDATE devices SET pending_upgrade_json = NULL, updated_at = ? WHERE id = ?', [
      ts,
      device.id,
    ]);
    await writeAudit(db, {
      tokenId: ctx.tokenId,
      tokenName: ctx.tokenName,
      action: 'device.upgrade_cancel',
      resourceType: 'device',
      resourceId: device.id,
      deviceId: device.id,
      status: 'success',
    });
    return c.json({ ok: true, deviceId: device.id });
  });

  // ---- Tokens ----

  app.get('/api/v1/tokens', async (c) => {
    ensureAdmin(c);
    const rows = await db.query<TokenRow>('SELECT * FROM tokens ORDER BY created_at DESC');
    return c.json({ tokens: rows.map(mapToken) });
  });

  app.post('/api/v1/tokens', async (c) => {
    const ctx = ensureAdmin(c);
    const input = parseInput(CreateTokenRequestSchema, await readJson(c));
    const plainToken = generateRandomToken('tmc');
    const tokenHash = await hashToken(plainToken);
    const id = generateId('tok');
    const timestamp = nowIso();
    const expiresAt =
      typeof input.expiresInDays === 'number'
        ? new Date(Date.now() + input.expiresInDays * 86_400_000).toISOString()
        : null;

    await db.run(
      `INSERT INTO tokens
        (id, name, token_hash, scope_json, expires_at, revoked_at, last_used_at, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [id, input.name, tokenHash, JSON.stringify(input.scope), expiresAt, null, null, timestamp],
    );

    const row = await db.queryOne<TokenRow>('SELECT * FROM tokens WHERE id = ?', [id]);
    await writeAudit(db, {
      tokenId: ctx.tokenId,
      tokenName: ctx.tokenName,
      action: 'token.create',
      resourceType: 'token',
      resourceId: id,
      status: 'success',
      detail: { name: input.name, scope: input.scope },
    });
    return c.json({ token: mapToken(row!), plainToken }, 201);
  });

  app.delete('/api/v1/tokens/:id', async (c) => {
    const ctx = ensureAdmin(c);
    const row = await db.queryOne<TokenRow>('SELECT * FROM tokens WHERE id = ?', [
      c.req.param('id'),
    ]);
    if (!row) throw new HTTPException(404, { message: 'Token not found' });
    const revokedAt = row.revoked_at ?? nowIso();
    await db.run('UPDATE tokens SET revoked_at = ? WHERE id = ?', [revokedAt, row.id]);
    const updated = await db.queryOne<TokenRow>('SELECT * FROM tokens WHERE id = ?', [row.id]);
    await writeAudit(db, {
      tokenId: ctx.tokenId,
      tokenName: ctx.tokenName,
      action: 'token.revoke',
      resourceType: 'token',
      resourceId: row.id,
      status: 'success',
    });
    return c.json({ ok: true, token: mapToken(updated!) });
  });

  // ---- Direct tickets ----

  app.post('/api/v1/tickets', async (c) => {
    const ctx = auth(c);
    const input = parseInput(IssueTicketRequestSchema, await readJson(c));

    if (!canPerformAction(ctx.scope, input.action)) {
      throw new HTTPException(403, { message: `Token lacks action: ${input.action}` });
    }
    const device = await getDeviceOr404(input.deviceId);
    ensureDeviceAccess(c, device);

    if (!device.signing_secret_enc) {
      throw new HTTPException(500, { message: 'Device has no signing secret' });
    }
    const signingSecret = await decryptSecret(device.signing_secret_enc, masterKey);

    const issuedAt = Math.floor(Date.now() / 1000);
    const payload = {
      jti: generateId('tkt'),
      deviceId: device.id,
      tokenId: ctx.tokenId,
      action: input.action,
      iat: issuedAt,
      exp: issuedAt + input.ttlSeconds,
    };
    const ticket = await signTicket(payload, signingSecret);

    const injectedEnv: Record<string, string> = {};
    const injectedKeys: string[] = [];
    if (input.secretRefs.length > 0) {
      for (const ref of input.secretRefs) {
        const rows = await db.query<SecretRow>(
          'SELECT * FROM secrets WHERE key = ? OR scope = ? ORDER BY key ASC',
          [ref, ref],
        );
        for (const row of rows) {
          if (row.device_id && row.device_id !== device.id) continue;
          if (!canAccessSecret(ctx.scope, row.scope, 'inject_only')) continue;
          if (row.key in injectedEnv) continue;
          injectedEnv[row.key] = await decryptSecret(row.ciphertext, masterKey);
          injectedKeys.push(row.key);
        }
      }
    }

    await writeAudit(db, {
      tokenId: ctx.tokenId,
      tokenName: ctx.tokenName,
      action: 'ticket.issue',
      resourceType: 'device',
      resourceId: device.id,
      deviceId: device.id,
      status: 'success',
      detail: { action: input.action, secretRefs: input.secretRefs, injectedKeys },
    });

    return c.json({
      ticket,
      deviceId: device.id,
      directUrl: device.direct_url,
      expiresAt: payload.exp,
      payload,
      injectedEnv,
    });
  });

  // ---- Audit ----

  app.get('/api/v1/audit', async (c) => {
    ensureAdmin(c);
    const limitRaw = Number(c.req.query('limit') ?? '50');
    const limit = Number.isFinite(limitRaw) ? Math.min(Math.max(Math.trunc(limitRaw), 1), 500) : 50;
    const deviceId = c.req.query('deviceId');

    const rows = deviceId
      ? await db.query<AuditRow>(
          'SELECT * FROM audit_logs WHERE device_id = ? ORDER BY created_at DESC LIMIT ?',
          [deviceId, limit],
        )
      : await db.query<AuditRow>('SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT ?', [
          limit,
        ]);
    return c.json({ logs: rows.map(mapAudit) });
  });

  // ---- Alerts ----

  app.get('/api/v1/alerts', async (c) => {
    auth(c);
    const limitRaw = Number(c.req.query('limit') ?? '50');
    const limit = Number.isFinite(limitRaw) ? Math.min(Math.max(Math.trunc(limitRaw), 1), 500) : 50;
    const deviceId = c.req.query('deviceId');

    const rows = deviceId
      ? await db.query<AlertEventRow>(
          'SELECT * FROM alert_events WHERE device_id = ? ORDER BY created_at DESC LIMIT ?',
          [deviceId, limit],
        )
      : await db.query<AlertEventRow>(
          'SELECT * FROM alert_events ORDER BY created_at DESC LIMIT ?',
          [limit],
        );
    return c.json({ alerts: rows.map(mapAlert) });
  });

  app.get('/api/v1/alerts/settings', async (c) => {
    const settings = await getAlertSettingsState();
    return c.json(settings);
  });

  app.put('/api/v1/alerts/settings', async (c) => {
    const ctx = ensureAdmin(c);
    const raw = (await c.req.json().catch(() => null)) as StoredAlertSettingsPayload | null;
    if (!raw || typeof raw !== 'object') {
      return c.json({ error: 'Invalid JSON body' }, 400);
    }

    const current = await getAlertSettingsState();
    let nextEmailTo = current.overrideEmailTo;
    let nextWebhookUrl = current.overrideWebhookUrl;

    if ('emailTo' in raw) {
      const trimmed = typeof raw.emailTo === 'string' ? raw.emailTo.trim() : '';
      if (!trimmed) {
        nextEmailTo = null;
      } else {
        const list = parseEmailRecipients(trimmed);
        if (list.length === 0 || list.some((email) => !SIMPLE_EMAIL_RE.test(email))) {
          return c.json({ error: 'Invalid email address in emailTo (use comma-separated valid emails)' }, 400);
        }
        nextEmailTo = list.join(', ');
      }
    }

    if ('webhookUrl' in raw) {
      const trimmed = typeof raw.webhookUrl === 'string' ? raw.webhookUrl.trim() : '';
      if (!trimmed) {
        nextWebhookUrl = null;
      } else {
        let parsedUrl: URL;
        try {
          parsedUrl = new URL(trimmed);
        } catch {
          return c.json({ error: 'Invalid webhookUrl (must be a valid http:// or https:// URL)' }, 400);
        }
        if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
          return c.json({ error: 'webhookUrl must use http:// or https://' }, 400);
        }
        nextWebhookUrl = parsedUrl.toString();
      }
    }

    const ts = nowIso();
    await db.run(
      `INSERT INTO app_settings (key, value, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      [
        ALERT_SETTINGS_KEY,
        JSON.stringify({ emailTo: nextEmailTo, webhookUrl: nextWebhookUrl }),
        ts,
      ],
    );

    await writeAudit(db, {
      tokenId: ctx.tokenId,
      tokenName: ctx.tokenName,
      action: 'alerts.settings.update',
      resourceType: 'alert',
      resourceId: ALERT_SETTINGS_KEY,
      status: 'success',
      detail: { emailConfigured: Boolean(nextEmailTo), webhookConfigured: Boolean(nextWebhookUrl) },
    });

    const updated = await getAlertSettingsState();
    return c.json(updated);
  });

  app.post('/api/v1/alerts/test', async (c) => {
    const ctx = ensureAdmin(c);
    const message = 'This is a test alert sent from the Tarmac control plane.';
    const result = await notify({
      subject: '[Tarmac] Test alert',
      text: message,
      severity: 'info',
      metadata: { source: 'alerts.test' },
    });

    const eventId = generateId('alr');
    await db.run(
      `INSERT INTO alert_events
        (id, device_id, service_id, type, message, notified, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [eventId, null, null, 'alert.test', message, result.notified ? 1 : 0, nowIso()],
    );
    await writeAudit(db, {
      tokenId: ctx.tokenId,
      tokenName: ctx.tokenName,
      action: 'alert.test',
      resourceType: 'alert',
      resourceId: eventId,
      status: 'success',
      detail: { notified: result.notified, channels: result.channels },
    });

    return c.json({ ok: true, notified: result.notified, channels: result.channels });
  });

  return app;
}

export interface CheckOfflineAlertsOptions {
  db: SqlDriver;
  sendEmail?: (msg: EmailMessage) => Promise<void>;
  alertEmailTo?: string;
  alertWebhookUrl?: string;
  notifier?: Notifier;
  now?: number;
}

export interface CheckOfflineAlertsResult {
  checked: number;
  alerted: number;
}

export async function checkOfflineAlerts(
  options: CheckOfflineAlertsOptions,
): Promise<CheckOfflineAlertsResult> {
  const { db, sendEmail, alertEmailTo, alertWebhookUrl, notifier } = options;
  const nowMs = options.now ?? Date.now();
  const alertSettings = await loadAlertSettings(db, {
    envEmailTo: alertEmailTo,
    envWebhookUrl: alertWebhookUrl,
    emailSenderConfigured: Boolean(sendEmail) || Boolean(notifier?.channels.some((ch) => ch !== 'webhook')),
    baseChannels: notifier ? notifier.channels : sendEmail ? ['email'] : [],
  });
  const devices = await db.query<DeviceRow>('SELECT * FROM devices WHERE offline_alert = 1');
  let checked = 0;
  let alerted = 0;

  for (const device of devices) {
    checked += 1;
    const status = computeDeviceStatus(device, nowMs);
    if (status === 'online') continue;

    const reference = device.last_seen_at ?? device.created_at;
    const referenceMs = Date.parse(reference);
    if (!Number.isFinite(referenceMs)) continue;
    const graceMs = Math.max(0, device.offline_grace_seconds) * 1000;
    if (nowMs - referenceMs <= graceMs) continue;

    const lastAlert = await db.queryOne<AlertEventRow>(
      `SELECT * FROM alert_events
        WHERE device_id = ? AND type = 'device_offline'
        ORDER BY created_at DESC LIMIT 1`,
      [device.id],
    );
    if (lastAlert) {
      const lastAlertMs = Date.parse(lastAlert.created_at);
      if (Number.isFinite(lastAlertMs) && lastAlertMs >= referenceMs) continue;
    }

    const message = `Device ${device.name} (${device.id}) has been ${status} since ${reference}.`;
    let notified = 0;
    try {
      if (notifier) {
        const result = await notifier.send({
          to: alertSettings.emailTo || undefined,
          webhookUrl: alertSettings.webhookUrl || undefined,
          subject: `[Tarmac] Device ${device.name} is ${status}`,
          text: message,
          severity: 'critical',
          metadata: { deviceId: device.id, type: 'device_offline' },
        });
        notified = result.notified ? 1 : 0;
      } else if (sendEmail && alertSettings.emailTo) {
        await sendEmail({
          to: alertSettings.emailTo,
          subject: `[Tarmac] Device ${device.name} is ${status}`,
          text: message,
        });
        notified = 1;
      }
    } catch {
      notified = 0;
    }

    await db.run(
      `INSERT INTO alert_events
        (id, device_id, service_id, type, message, notified, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [
        generateId('alr'),
        device.id,
        null,
        'device_offline',
        message,
        notified,
        new Date(nowMs).toISOString(),
      ],
    );
    alerted += 1;
  }

  return { checked, alerted };
}
