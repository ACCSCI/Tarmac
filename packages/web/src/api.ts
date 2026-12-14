import type {
  AccessEndpoint,
  CreateServiceRequest,
  CreateTokenRequest,
  DeviceStatus,
  HealthCheckConfig,
  MetricsSnapshot,
  PendingUpgrade,
  PerformanceProfile,
  PortEntry,
  RegisterDeviceRequest,
  RuntimeCapability,
  ServiceHealthStatus,
  ServiceRunner,
  SleepPolicy,
  TokenScope,
  UpdateDeviceRequest,
  UpdateServiceRequest,
  UpsertSecretRequest,
} from '@tarmac/shared';

export interface DeviceRecord {
  id: string;
  name: string;
  hostname: string | null;
  os: string;
  arch: string;
  profile: PerformanceProfile;
  sleepPolicy: SleepPolicy;
  offlineAlert: boolean;
  offlineGraceSeconds: number;
  diskAlertPercent: number;
  directUrl: string | null;
  tags: string[];
  accessEndpoints: AccessEndpoint[];
  capabilities: RuntimeCapability[];
  metrics: MetricsSnapshot | null;
  ports: PortEntry[];
  agentVersion?: string | null;
  coreVersion?: string;
  updateAvailable?: boolean;
  supportsSelfUpdate?: boolean;
  pendingUpgrade?: PendingUpgrade | null;
  notes: string | null;
  lastSeenAt: string | null;
  status: DeviceStatus;
  serviceCount?: number;
  createdAt: string;
  updatedAt: string;
}

export interface ServiceRecord {
  id: string;
  deviceId: string;
  name: string;
  runner: ServiceRunner;
  command: string | null;
  cwd: string | null;
  unitName: string | null;
  composeFile: string | null;
  ports: number[];
  ingressUrl: string | null;
  secretRefs: string[];
  env: Record<string, string>;
  autoRecover: boolean;
  maxRestarts: number;
  alertOnDown: boolean;
  healthCheck?: HealthCheckConfig;
  healthStatus: ServiceHealthStatus;
  pid: number | null;
  restartCount: number;
  lastError: string | null;
  notes: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface SecretMeta {
  id: string;
  key: string;
  scope: string;
  deviceId: string | null;
  description: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface TokenMeta {
  id: string;
  name: string;
  scope: TokenScope;
  expiresAt: string | null;
  revokedAt: string | null;
  lastUsedAt: string | null;
  createdAt: string;
}

export interface AuditLogRecord {
  id: string;
  tokenId: string | null;
  tokenName: string | null;
  action: string;
  resourceType: string;
  resourceId: string | null;
  deviceId: string | null;
  status: string;
  detail: Record<string, unknown> | null;
  createdAt: string;
}

export interface AlertEventRecord {
  id: string;
  deviceId: string | null;
  serviceId: string | null;
  type: string;
  message: string;
  notified: boolean;
  createdAt: string;
}

export interface AlertSettingsResponse {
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

export interface TaskRecord {
  id: string;
  deviceId: string;
  name: string;
  command: string;
  cwd: string | null;
  scheduleCron: string | null;
  secretRefs: string[];
  timeoutSeconds: number;
  enabled: boolean;
  alertOnFailure: boolean;
  notes: string | null;
  lastRunAt: string | null;
  lastStatus: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface OverviewResponse {
  coreVersion?: string;
  counts: {
    devicesTotal: number;
    devicesOnline: number;
    devicesSleeping: number;
    devicesOffline: number;
    outdatedDevices?: number;
    servicesTotal: number;
    servicesHealthy: number;
    servicesUnhealthy: number;
    secretsTotal: number;
    tokensActive: number;
  };
  recentAudit: AuditLogRecord[];
}

export type UserRole = 'super_admin' | 'admin' | 'viewer';

export interface UserAccountRecord {
  email: string;
  role: UserRole;
  enabled: boolean;
  invitedBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface SetupStatusResponse {
  initialized: boolean;
  requireSetup: boolean;
  userCount: number;
}

export interface WhoamiResponse {
  tokenId: string;
  name: string;
  role?: UserRole;
  scope: TokenScope;
  expiresAt: string | null;
}

const STORAGE_URL_KEY = 'tarmac_api_url';
const STORAGE_TOKEN_KEY = 'tarmac_api_token';

export function getStoredAuth() {
  return {
    baseUrl: localStorage.getItem(STORAGE_URL_KEY) || '',
    token: localStorage.getItem(STORAGE_TOKEN_KEY) || sessionStorage.getItem(STORAGE_TOKEN_KEY) || '',
  };
}

export function saveStoredAuth(baseUrl: string, token: string, remember = true) {
  localStorage.setItem(STORAGE_URL_KEY, baseUrl.replace(/\/+$/, ''));
  const cleanToken = token.trim();
  if (remember) {
    if (cleanToken) localStorage.setItem(STORAGE_TOKEN_KEY, cleanToken);
    else localStorage.removeItem(STORAGE_TOKEN_KEY);
    sessionStorage.removeItem(STORAGE_TOKEN_KEY);
  } else {
    if (cleanToken) sessionStorage.setItem(STORAGE_TOKEN_KEY, cleanToken);
    else sessionStorage.removeItem(STORAGE_TOKEN_KEY);
    localStorage.removeItem(STORAGE_TOKEN_KEY);
  }
}

export function clearStoredAuth() {
  localStorage.removeItem(STORAGE_TOKEN_KEY);
  sessionStorage.removeItem(STORAGE_TOKEN_KEY);
}

export class TarmacApi {
  constructor(
    private readonly baseUrl: string,
    private readonly token: string = '',
  ) {}

  private async req<T>(path: string, init?: RequestInit): Promise<T> {
    const url = `${this.baseUrl}${path}`;
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      ...((init?.headers as Record<string, string>) ?? {}),
    };
    if (this.token) {
      headers.Authorization = `Bearer ${this.token}`;
    }
    const res = await fetch(url, {
      ...init,
      credentials: 'include',
      headers,
    });
    const text = await res.text();
    let data: unknown = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = { error: text };
    }
    if (!res.ok) {
      const msg =
        typeof data === 'object' && data && 'error' in data
          ? String((data as { error: unknown }).error)
          : `HTTP ${res.status}`;
      throw new Error(msg);
    }
    return data as T;
  }

  health() {
    return this.req<{ ok: boolean; runtime: string; version: string; now: string }>('/api/v1/health');
  }

  setupStatus() {
    return this.req<SetupStatusResponse>('/api/v1/setup/status');
  }

  listUsers() {
    return this.req<{ users: UserAccountRecord[] }>('/api/v1/users');
  }

  createUser(body: { email: string; role: UserRole }) {
    return this.req<{ user: UserAccountRecord }>('/api/v1/users', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  updateUser(email: string, body: Partial<{ role: UserRole; enabled: boolean }>) {
    return this.req<{ user: UserAccountRecord }>(`/api/v1/users/${encodeURIComponent(email)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    });
  }

  deleteUser(email: string) {
    return this.req<{ ok: boolean }>(`/api/v1/users/${encodeURIComponent(email)}`, {
      method: 'DELETE',
    });
  }

  startDeviceAuth(name = 'Tarmac Desktop') {
    return this.req<{
      deviceCode: string;
      userCode: string;
      verificationUrl: string;
      expiresIn: number;
      interval: number;
    }>('/api/v1/auth/device/start', {
      method: 'POST',
      body: JSON.stringify({ name }),
    });
  }

  pollDeviceAuth(deviceCode: string) {
    return this.req<{
      status: 'pending' | 'approved' | 'denied' | 'expired' | 'consumed';
      token?: string;
    }>('/api/v1/auth/device/poll', {
      method: 'POST',
      body: JSON.stringify({ deviceCode }),
    });
  }

  getDeviceAuthInfo(code: string) {
    return this.req<{
      userCode: string;
      clientName: string;
      status: string;
      expiresAt: string;
      createdAt: string;
    }>(`/api/v1/auth/device/info?code=${encodeURIComponent(code)}`);
  }

  approveDeviceAuth(body: {
    userCode: string;
    decision: 'approve' | 'deny';
    scope?: TokenScope;
    expiresInDays?: number;
  }) {
    return this.req<{ ok: boolean; status: string; tokenId?: string }>(
      '/api/v1/auth/device/approve',
      { method: 'POST', body: JSON.stringify(body) },
    );
  }

  whoami() {
    return this.req<WhoamiResponse>('/api/v1/auth/whoami');
  }

  overview() {
    return this.req<OverviewResponse>('/api/v1/overview');
  }

  listDevices() {
    return this.req<{ devices: DeviceRecord[] }>('/api/v1/devices');
  }

  getDevice(id: string) {
    return this.req<{ device: DeviceRecord }>(`/api/v1/devices/${encodeURIComponent(id)}`);
  }

  registerDevice(body: RegisterDeviceRequest) {
    return this.req<{ device: DeviceRecord; agentToken: string; signingSecret: string }>(
      '/api/v1/devices',
      { method: 'POST', body: JSON.stringify(body) },
    );
  }

  updateDevice(id: string, body: UpdateDeviceRequest) {
    return this.req<{ device: DeviceRecord }>(`/api/v1/devices/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    });
  }

  deleteDevice(id: string) {
    return this.req<{ deleted: boolean }>(`/api/v1/devices/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  }

  upgradeDevice(id: string, body?: { targetVersion?: string; downloadUrl?: string }) {
    return this.req<{
      ok: boolean;
      deviceId: string;
      currentVersion: string | null;
      targetVersion: string;
      supportsSelfUpdate: boolean;
      mode: 'heartbeat_queued' | 'cli_required';
      pendingUpgrade: PendingUpgrade;
    }>(`/api/v1/devices/${encodeURIComponent(id)}/upgrade`, {
      method: 'POST',
      body: JSON.stringify(body ?? {}),
    });
  }

  cancelDeviceUpgrade(id: string) {
    return this.req<{ ok: boolean; deviceId: string }>(
      `/api/v1/devices/${encodeURIComponent(id)}/upgrade`,
      { method: 'DELETE' },
    );
  }

  listServices(deviceId?: string) {
    const q = deviceId ? `?deviceId=${encodeURIComponent(deviceId)}` : '';
    return this.req<{ services: ServiceRecord[] }>(`/api/v1/services${q}`);
  }

  createService(body: CreateServiceRequest) {
    return this.req<{ service: ServiceRecord }>('/api/v1/services', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  updateService(id: string, body: UpdateServiceRequest) {
    return this.req<{ service: ServiceRecord }>(`/api/v1/services/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    });
  }

  deleteService(id: string) {
    return this.req<{ deleted: boolean }>(`/api/v1/services/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  }

  listSecrets() {
    return this.req<{ secrets: SecretMeta[] }>('/api/v1/secrets');
  }

  upsertSecret(body: UpsertSecretRequest) {
    return this.req<{ secret: SecretMeta }>('/api/v1/secrets', {
      method: 'PUT',
      body: JSON.stringify(body),
    });
  }

  revealSecret(key: string) {
    return this.req<{ key: string; value: string; scope: string; deviceId: string | null; description: string | null }>(
      `/api/v1/secrets/${encodeURIComponent(key)}`,
    );
  }

  deleteSecret(key: string) {
    return this.req<{ deleted: boolean }>(`/api/v1/secrets/${encodeURIComponent(key)}`, {
      method: 'DELETE',
    });
  }

  listTokens() {
    return this.req<{ tokens: TokenMeta[] }>('/api/v1/tokens');
  }

  createToken(body: CreateTokenRequest) {
    return this.req<{ token: TokenMeta; plainToken: string }>('/api/v1/tokens', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  revokeToken(id: string) {
    return this.req<{ revoked: boolean }>(`/api/v1/tokens/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  }

  listAudit(limit = 60) {
    return this.req<{ logs: AuditLogRecord[] }>(`/api/v1/audit?limit=${limit}`);
  }

  listAlerts(limit = 50) {
    return this.req<{ alerts: AlertEventRecord[] }>(`/api/v1/alerts?limit=${limit}`);
  }

  sendTestAlert() {
    return this.req<{ ok: boolean; notified: boolean; channels: string[] }>('/api/v1/alerts/test', {
      method: 'POST',
    });
  }

  getAlertSettings() {
    return this.req<AlertSettingsResponse>('/api/v1/alerts/settings');
  }

  updateAlertSettings(body: { emailTo?: string | null; webhookUrl?: string | null }) {
    return this.req<AlertSettingsResponse>('/api/v1/alerts/settings', {
      method: 'PUT',
      body: JSON.stringify(body),
    });
  }

  listTasks(deviceId?: string) {
    const q = deviceId ? `?deviceId=${encodeURIComponent(deviceId)}` : '';
    return this.req<{ tasks: TaskRecord[] }>(`/api/v1/tasks${q}`);
  }

  createTask(body: {
    deviceId: string;
    name: string;
    command: string;
    scheduleCron?: string | null;
    enabled?: boolean;
    alertOnFailure?: boolean;
  }) {
    return this.req<{ task: TaskRecord }>('/api/v1/tasks', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  updateTask(id: string, body: Partial<{ enabled: boolean; alertOnFailure: boolean; scheduleCron: string | null }>) {
    return this.req<{ task: TaskRecord }>(`/api/v1/tasks/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    });
  }

  deleteTask(id: string) {
    return this.req<{ ok: boolean }>(`/api/v1/tasks/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  }
}

export function formatBytes(bytes?: number | null): string {
  if (bytes == null || !Number.isFinite(bytes)) return '—';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let v = bytes;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(v >= 100 ? 0 : 1)} ${units[i]}`;
}

export function formatRelativeTime(iso?: string | null): string {
  if (!iso) return 'Never';
  const diffSec = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
  if (diffSec < 10) return 'just now';
  if (diffSec < 60) return `${diffSec}s ago`;
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  return `${Math.floor(diffSec / 86400)}d ago`;
}
