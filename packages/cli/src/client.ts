import type {
  AgentDeployServiceRequest,
  AgentExecRequest,
  AgentFsPushRequest,
  CreateServiceRequest,
  CreateTaskRequest,
  CreateTokenRequest,
  IssueTicketRequest,
  RegisterDeviceRequest,
  ReportTaskRunRequest,
  UpdateDeviceRequest,
  UpdateServiceRequest,
  UpdateTaskRequest,
  UpsertSecretRequest,
} from '@tarmac/shared';

export interface CliClientConfig {
  url: string;
  token: string;
}

export class TarmacApiError extends Error {
  readonly status: number;
  readonly payload: unknown;

  constructor(status: number, message: string, payload?: unknown) {
    super(message);
    this.name = 'TarmacApiError';
    this.status = status;
    this.payload = payload;
  }
}

export interface DirectExecResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  durationMs: number;
}

export interface TicketResponse {
  ticket: string;
  directUrl: string;
  injectedEnv?: Record<string, string>;
}

export interface ServiceDeployResult {
  ok?: boolean;
  service?: unknown;
  [key: string]: unknown;
}

export interface ServiceLogsResult {
  name: string;
  lines: string[];
  text: string;
}

export interface FsPushResult {
  ok: boolean;
  remotePath: string;
  bytesWritten: number;
}

export interface AlertTestResult {
  ok: boolean;
  notified: boolean;
  channels: string[];
  [key: string]: unknown;
}

export interface TaskExecutionResult {
  taskId: string;
  task: Record<string, unknown>;
  result: DirectExecResult;
  run: unknown;
}

function parseSuggestedPort(payload: unknown): number {
  if (typeof payload === 'number' && Number.isInteger(payload) && payload > 0) {
    return payload;
  }
  if (payload && typeof payload === 'object') {
    const record = payload as Record<string, unknown>;
    for (const key of ['port', 'suggestedPort', 'freePort']) {
      const value = record[key];
      if (typeof value === 'number' && Number.isInteger(value) && value > 0) {
        return value;
      }
    }
  }
  throw new TarmacApiError(500, 'Core did not return a suggested port');
}

function errorMessage(payload: unknown, fallback: string): string {
  if (typeof payload === 'string' && payload.trim().length > 0) return payload;
  if (payload && typeof payload === 'object') {
    const record = payload as Record<string, unknown>;
    for (const key of ['error', 'message', 'detail']) {
      if (typeof record[key] === 'string' && (record[key] as string).length > 0) {
        return record[key] as string;
      }
    }
  }
  return fallback;
}

export class TarmacClient {
  private readonly baseUrl: string;
  private readonly token: string;

  constructor(config: CliClientConfig) {
    this.baseUrl = config.url.replace(/\/+$/, '');
    this.token = config.token;
  }

  private async request<T = unknown>(
    method: string,
    path: string,
    body?: unknown,
  ): Promise<T> {
    const headers: Record<string, string> = {
      accept: 'application/json',
    };
    if (this.token.trim().length > 0) {
      headers.Authorization = `Bearer ${this.token}`;
    }
    if (body !== undefined) headers['content-type'] = 'application/json';

    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}${path}`, {
        method,
        headers,
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
    } catch (error) {
      throw new TarmacApiError(
        0,
        `Unable to reach Tarmac Core at ${this.baseUrl}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }

    const text = await response.text();
    let payload: unknown;
    if (text.length > 0) {
      try {
        payload = JSON.parse(text);
      } catch {
        payload = text;
      }
    }

    if (!response.ok) {
      throw new TarmacApiError(
        response.status,
        errorMessage(payload, `${response.status} ${response.statusText}`),
        payload,
      );
    }

    return payload as T;
  }

  whoami(): Promise<unknown> {
    return this.request('GET', '/api/v1/auth/whoami');
  }

  overview(): Promise<unknown> {
    return this.request('GET', '/api/v1/overview');
  }

  listDevices(): Promise<unknown> {
    return this.request('GET', '/api/v1/devices');
  }

  inspectDevice(id: string): Promise<unknown> {
    return this.request('GET', `/api/v1/devices/${encodeURIComponent(id)}`);
  }

  registerDevice(body: RegisterDeviceRequest): Promise<unknown> {
    return this.request('POST', '/api/v1/devices', body);
  }

  updateDevice(id: string, body: UpdateDeviceRequest): Promise<unknown> {
    return this.request('PATCH', `/api/v1/devices/${encodeURIComponent(id)}`, body);
  }

  deleteDevice(id: string): Promise<unknown> {
    return this.request('DELETE', `/api/v1/devices/${encodeURIComponent(id)}`);
  }

  listPorts(deviceId: string): Promise<unknown> {
    return this.request(
      'GET',
      `/api/v1/devices/${encodeURIComponent(deviceId)}/ports`,
    );
  }

  listServices(deviceId?: string): Promise<unknown> {
    const query = deviceId ? `?deviceId=${encodeURIComponent(deviceId)}` : '';
    return this.request('GET', `/api/v1/services${query}`);
  }

  createService(body: CreateServiceRequest): Promise<unknown> {
    return this.request('POST', '/api/v1/services', body);
  }

  updateService(id: string, body: UpdateServiceRequest): Promise<unknown> {
    return this.request(
      'PATCH',
      `/api/v1/services/${encodeURIComponent(id)}`,
      body,
    );
  }

  deleteService(id: string): Promise<unknown> {
    return this.request('DELETE', `/api/v1/services/${encodeURIComponent(id)}`);
  }

  suggestPort(deviceId: string): Promise<number> {
    return this.request<unknown>(
      'GET',
      `/api/v1/devices/${encodeURIComponent(deviceId)}/ports/suggest`,
    ).then(parseSuggestedPort);
  }

  listAlerts(limit = 30): Promise<unknown> {
    return this.request('GET', `/api/v1/alerts?limit=${encodeURIComponent(String(limit))}`);
  }

  testAlert(): Promise<unknown> {
    return this.request('POST', '/api/v1/alerts/test');
  }

  getAlertSettings(): Promise<unknown> {
    return this.request('GET', '/api/v1/alerts/settings');
  }

  updateAlertSettings(body: { emailTo?: string | null; webhookUrl?: string | null }): Promise<unknown> {
    return this.request('PUT', '/api/v1/alerts/settings', body);
  }

  listSecrets(scope?: string): Promise<unknown> {
    const query = scope ? `?scope=${encodeURIComponent(scope)}` : '';
    return this.request('GET', `/api/v1/secrets${query}`);
  }

  setSecret(body: UpsertSecretRequest): Promise<unknown> {
    return this.request('PUT', '/api/v1/secrets', body);
  }

  getSecret(key: string): Promise<unknown> {
    return this.request('GET', `/api/v1/secrets/${encodeURIComponent(key)}`);
  }

  deleteSecret(key: string): Promise<unknown> {
    return this.request('DELETE', `/api/v1/secrets/${encodeURIComponent(key)}`);
  }

  listTokens(): Promise<unknown> {
    return this.request('GET', '/api/v1/tokens');
  }

  createToken(body: CreateTokenRequest): Promise<unknown> {
    return this.request('POST', '/api/v1/tokens', body);
  }

  revokeToken(id: string): Promise<unknown> {
    return this.request(
      'POST',
      `/api/v1/tokens/${encodeURIComponent(id)}/revoke`,
    );
  }

  listAudit(limit?: number): Promise<unknown> {
    const query = limit ? `?limit=${encodeURIComponent(String(limit))}` : '';
    return this.request('GET', `/api/v1/audit${query}`);
  }

  issueTicket(body: IssueTicketRequest): Promise<TicketResponse> {
    return this.request<TicketResponse>('POST', '/api/v1/tickets', body);
  }

  listTasks(deviceId?: string): Promise<unknown> {
    const query = deviceId ? `?deviceId=${encodeURIComponent(deviceId)}` : '';
    return this.request('GET', `/api/v1/tasks${query}`);
  }

  getTask(id: string): Promise<unknown> {
    return this.request('GET', `/api/v1/tasks/${encodeURIComponent(id)}`);
  }

  createTask(body: CreateTaskRequest): Promise<unknown> {
    return this.request('POST', '/api/v1/tasks', body);
  }

  updateTask(id: string, body: UpdateTaskRequest): Promise<unknown> {
    return this.request('PATCH', `/api/v1/tasks/${encodeURIComponent(id)}`, body);
  }

  deleteTask(id: string): Promise<unknown> {
    return this.request('DELETE', `/api/v1/tasks/${encodeURIComponent(id)}`);
  }

  listTaskRuns(id: string, limit = 20): Promise<unknown> {
    return this.request(
      'GET',
      `/api/v1/tasks/${encodeURIComponent(id)}/runs?limit=${encodeURIComponent(String(limit))}`,
    );
  }

  runTask(id: string, body: ReportTaskRunRequest): Promise<unknown> {
    return this.request(
      'POST',
      `/api/v1/tasks/${encodeURIComponent(id)}/runs`,
      body,
    );
  }
}

export async function directExec(
  directUrl: string,
  ticket: string,
  request: AgentExecRequest,
): Promise<DirectExecResult> {
  const base = directUrl.replace(/\/+$/, '');
  let response: Response;
  try {
    response = await fetch(`${base}/exec`, {
      method: 'POST',
      headers: {
        'X-Tarmac-Ticket': ticket,
        'content-type': 'application/json',
      },
      body: JSON.stringify(request),
    });
  } catch (error) {
    throw new TarmacApiError(
      0,
      `Unable to reach Tarmac Agent at ${base}: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }

  const text = await response.text();
  let payload: unknown;
  if (text.length > 0) {
    try {
      payload = JSON.parse(text);
    } catch {
      payload = text;
    }
  }

  if (!response.ok) {
    throw new TarmacApiError(
      response.status,
      errorMessage(payload, `Agent returned ${response.status} ${response.statusText}`),
      payload,
    );
  }

  return payload as DirectExecResult;
}

async function directRequest<T>(
  directUrl: string,
  method: string,
  path: string,
  ticket: string,
  body?: unknown,
): Promise<T> {
  const base = directUrl.replace(/\/+$/, '');
  const headers: Record<string, string> = { 'X-Tarmac-Ticket': ticket };
  if (body !== undefined) headers['content-type'] = 'application/json';

  let response: Response;
  try {
    response = await fetch(`${base}${path}`, {
      method,
      headers,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
  } catch (error) {
    throw new TarmacApiError(
      0,
      `Unable to reach Tarmac Agent at ${base}: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }

  const text = await response.text();
  let payload: unknown;
  if (text.length > 0) {
    try {
      payload = JSON.parse(text);
    } catch {
      payload = text;
    }
  }

  if (!response.ok) {
    throw new TarmacApiError(
      response.status,
      errorMessage(payload, `Agent returned ${response.status} ${response.statusText}`),
      payload,
    );
  }

  return payload as T;
}

export function directDeployService(
  directUrl: string,
  ticket: string,
  request: AgentDeployServiceRequest,
): Promise<ServiceDeployResult> {
  return directRequest<ServiceDeployResult>(
    directUrl,
    'POST',
    '/services/deploy',
    ticket,
    request,
  );
}

export function directServiceAction(
  directUrl: string,
  ticket: string,
  name: string,
  action: 'start' | 'stop' | 'restart',
): Promise<ServiceDeployResult> {
  return directRequest<ServiceDeployResult>(
    directUrl,
    'POST',
    `/services/${encodeURIComponent(name)}/action`,
    ticket,
    { action },
  );
}

export function directServiceLogs(
  directUrl: string,
  ticket: string,
  name: string,
  tail: number,
): Promise<ServiceLogsResult> {
  return directRequest<ServiceLogsResult>(
    directUrl,
    'GET',
    `/services/${encodeURIComponent(name)}/logs?tail=${encodeURIComponent(String(tail))}`,
    ticket,
  );
}

export function directFsPush(
  directUrl: string,
  ticket: string,
  request: AgentFsPushRequest,
): Promise<FsPushResult> {
  return directRequest<FsPushResult>(directUrl, 'POST', '/fs/push', ticket, request);
}

function pickTaskRecord(value: unknown): Record<string, unknown> {
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    if (record.task && typeof record.task === 'object') {
      return record.task as Record<string, unknown>;
    }
    return record;
  }
  throw new TarmacApiError(500, 'Core did not return a task');
}

function stringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((entry): entry is string => typeof entry === 'string');
}

/**
 * Fetch a task definition, obtain a short-lived `task` ticket with secret
 * injection, execute it directly on the agent, then persist the run record.
 */
export async function runTaskNow(
  client: TarmacClient,
  taskId: string,
): Promise<TaskExecutionResult> {
  const task = pickTaskRecord(await client.getTask(taskId));

  const deviceId = typeof task.deviceId === 'string' ? task.deviceId : undefined;
  const command = typeof task.command === 'string' ? task.command : undefined;
  if (!deviceId || !command) {
    throw new TarmacApiError(500, 'Task is missing deviceId or command');
  }

  const secretRefs = stringArray(task.secretRefs);
  const timeoutSeconds =
    typeof task.timeoutSeconds === 'number' && Number.isFinite(task.timeoutSeconds)
      ? Math.max(1, Math.min(600, Math.trunc(task.timeoutSeconds)))
      : 120;
  const cwd =
    typeof task.cwd === 'string' && task.cwd.length > 0 ? task.cwd : undefined;

  const ticket = await client.issueTicket({
    deviceId,
    action: 'task',
    secretRefs,
    ttlSeconds: Math.min(300, Math.max(10, timeoutSeconds + 15)),
  });
  if (
    !ticket ||
    typeof ticket.ticket !== 'string' ||
    typeof ticket.directUrl !== 'string'
  ) {
    throw new TarmacApiError(500, 'Core returned an invalid ticket response');
  }

  const result = await directExec(ticket.directUrl, ticket.ticket, {
    command,
    ...(cwd ? { cwd } : {}),
    timeoutSeconds,
    env: ticket.injectedEnv ?? {},
  });

  const report: ReportTaskRunRequest = {
    taskId,
    trigger: 'manual',
    status: result.exitCode === 0 ? 'success' : 'failed',
    exitCode: result.exitCode,
    stdout: result.stdout,
    stderr: result.stderr,
    durationMs: result.durationMs,
  };
  const run = await client.runTask(taskId, report);

  return { taskId, task, result, run };
}

function unwrapDeviceRecord(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const record = value as Record<string, unknown>;
  if (record.device && typeof record.device === 'object') {
    return record.device as Record<string, unknown>;
  }
  if (typeof record.id === 'string') return record;
  return undefined;
}

function unwrapDevicesList(value: unknown): Array<Record<string, unknown>> {
  if (Array.isArray(value)) {
    return value.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object');
  }
  if (value && typeof value === 'object') {
    const devices = (value as Record<string, unknown>).devices;
    if (Array.isArray(devices)) {
      return devices.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object');
    }
  }
  return [];
}

/** Resolve a device record by exact ID or device name (case-sensitive then case-insensitive). */
export async function resolveDeviceRecord(
  client: TarmacClient,
  idOrName: string,
): Promise<Record<string, unknown>> {
  const target = idOrName.trim();
  if (!target) {
    throw new Error('Device ID or name must not be empty');
  }

  if (target.startsWith('dev_') && typeof client.inspectDevice === 'function') {
    try {
      const inspected = unwrapDeviceRecord(await client.inspectDevice(target));
      if (inspected) return inspected;
    } catch (error) {
      if (!(error instanceof TarmacApiError) || error.status !== 404) {
        throw error;
      }
    }
  }

  const rows = unwrapDevicesList(await client.listDevices());
  const exact = rows.find((row) => row.id === target || row.name === target);
  if (exact) return exact;

  const lower = target.toLowerCase();
  const ci = rows.find(
    (row) => typeof row.name === 'string' && row.name.toLowerCase() === lower,
  );
  if (ci) return ci;

  const knownNames = rows
    .slice(0, 10)
    .map((row) => (typeof row.name === 'string' ? row.name : String(row.id ?? '')))
    .filter(Boolean);
  const suffix = knownNames.length > 0 ? `. Known devices: ${knownNames.join(', ')}` : '';
  throw new Error(`Device not found: "${target}"${suffix}`);
}

/** Resolve a device ID or name down to its canonical `dev_...` ID. */
export async function resolveDeviceId(client: TarmacClient, idOrName: string): Promise<string> {
  const device = await resolveDeviceRecord(client, idOrName);
  if (typeof device.id !== 'string' || device.id.length === 0) {
    throw new Error(`Resolved device is missing an id for "${idOrName}"`);
  }
  return device.id;
}
