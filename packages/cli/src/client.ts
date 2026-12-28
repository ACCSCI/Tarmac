import { readFile } from 'node:fs/promises';
import {
  AgentDeployServiceRequestSchema,
  TARMAC_VERSION,
  buildReleaseArchiveUrl,
  type AgentDeployServiceRequest,
  type AgentExecRequest,
  type AgentFsPushRequest,
  type AgentSelfUpdateRequest,
  type CreateServiceRequest,
  type CreateTaskRequest,
  type CreateTokenRequest,
  type IssueTicketRequest,
  type RegisterDeviceRequest,
  type ReportTaskRunRequest,
  type UpdateDeviceRequest,
  type UpdateServiceRequest,
  type UpdateTaskRequest,
  type UpsertSecretRequest,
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

export interface DirectSelfUpdateResult {
  ok: boolean;
  scheduled?: boolean;
  targetPath?: string;
  targetVersion?: string;
  downloadUrl?: string;
  detectedVersion?: string;
  [key: string]: unknown;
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

  requestDeviceUpgrade(
    id: string,
    body?: { targetVersion?: string; downloadUrl?: string },
  ): Promise<unknown> {
    return this.request(
      'POST',
      `/api/v1/devices/${encodeURIComponent(id)}/upgrade`,
      body ?? {},
    );
  }

  cancelDeviceUpgrade(id: string): Promise<unknown> {
    return this.request('DELETE', `/api/v1/devices/${encodeURIComponent(id)}/upgrade`);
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

/** Return true for Tailscale (100.64.0.0/10), RFC1918, loopback, link-local, .local, or .ts.net hosts. */
export function isPrivateOrTailscaleHost(rawHostname: string): boolean {
  const host = rawHostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return false;
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.ts.net') ||
    host === '::1'
  ) {
    return true;
  }
  if (/^f[cd][0-9a-f]{0,2}:/i.test(host) || /^fe[89ab][0-9a-f]:/i.test(host)) {
    return true;
  }
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!m) return false;
  const [a, b, c, d] = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])];
  if (a > 255 || b > 255 || c > 255 || d > 255) return false;
  if (a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  return false;
}

/** Return true when a direct Agent URL should bypass HTTP_PROXY/HTTPS_PROXY by default. */
export function shouldBypassProxyForUrl(rawUrl: string): boolean {
  if (process.env.TARMAC_DIRECT_USE_PROXY === '1') return false;
  try {
    return isPrivateOrTailscaleHost(new URL(rawUrl).hostname);
  } catch {
    return false;
  }
}

function appendNoProxyHost(current: string | undefined, host: string): string {
  const entries = (current ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
  if (!entries.some((entry) => entry.toLowerCase() === host.toLowerCase())) {
    entries.push(host);
  }
  return entries.join(',');
}

/** Add private/Tailscale directUrl hostname to NO_PROXY/no_proxy before Bun fetch. */
export function ensureNoProxyForDirectUrl(rawUrl: string): boolean {
  if (!shouldBypassProxyForUrl(rawUrl)) return false;
  const host = new URL(rawUrl).hostname.replace(/^\[|\]$/g, '');
  if (!host) return false;
  process.env.NO_PROXY = appendNoProxyHost(process.env.NO_PROXY, host);
  process.env.no_proxy = appendNoProxyHost(process.env.no_proxy, host);
  return true;
}

export async function directExec(
  directUrl: string,
  ticket: string,
  request: AgentExecRequest,
): Promise<DirectExecResult> {
  const base = directUrl.replace(/\/+$/, '');
  ensureNoProxyForDirectUrl(base);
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
  ensureNoProxyForDirectUrl(base);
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

/** Run start/stop/restart on Agent; on 404 for start/restart, auto-redeploy stored spec + Vault secrets from Core. */
export async function serviceActionWithFallback(
  client: TarmacClient,
  options: { deviceId: string; serviceName: string; action: 'start' | 'stop' | 'restart' },
): Promise<ServiceDeployResult & { redeployedFromCore?: boolean }> {
  const { deviceId, serviceName, action } = options;
  const ticket = await client.issueTicket({
    deviceId,
    action: 'restart',
    secretRefs: [],
    ttlSeconds: 60,
  });
  if (!ticket || typeof ticket.ticket !== 'string' || typeof ticket.directUrl !== 'string') {
    throw new TarmacApiError(500, 'Core returned an invalid ticket response');
  }

  try {
    return await directServiceAction(ticket.directUrl, ticket.ticket, serviceName, action);
  } catch (err) {
    if (action === 'stop' || !(err instanceof TarmacApiError) || err.status !== 404) {
      throw err;
    }
    const rawList = await client.listServices(deviceId);
    const list = Array.isArray(rawList)
      ? rawList
      : rawList && typeof rawList === 'object' && Array.isArray((rawList as Record<string, unknown>).services)
        ? ((rawList as Record<string, unknown>).services as unknown[])
        : [];
    const match = list.find((entry) => {
      if (!entry || typeof entry !== 'object') return false;
      const rec = entry as Record<string, unknown>;
      return rec.name === serviceName || rec.id === serviceName;
    }) as Record<string, unknown> | undefined;
    if (!match) throw err;

    const runner = typeof match.runner === 'string' ? match.runner : 'process';
    const command = typeof match.command === 'string' && match.command.trim() ? match.command : undefined;
    const unitName = typeof match.unitName === 'string' && match.unitName.trim() ? match.unitName : undefined;
    const composeFile =
      typeof match.composeFile === 'string' && match.composeFile.trim() ? match.composeFile : undefined;
    if (runner === 'process' && !command) throw err;

    const secretRefs = Array.isArray(match.secretRefs)
      ? match.secretRefs.filter((ref): ref is string => typeof ref === 'string')
      : [];
    const storedEnv =
      match.env && typeof match.env === 'object' && !Array.isArray(match.env)
        ? (match.env as Record<string, string>)
        : {};
    const deployTicket = await client.issueTicket({
      deviceId,
      action: 'deploy',
      secretRefs,
      ttlSeconds: 120,
    });
    if (
      !deployTicket ||
      typeof deployTicket.ticket !== 'string' ||
      typeof deployTicket.directUrl !== 'string'
    ) {
      throw new TarmacApiError(500, 'Core returned an invalid deploy ticket response');
    }
    const deployReq = AgentDeployServiceRequestSchema.parse({
      ...(typeof match.id === 'string' ? { id: match.id } : {}),
      name: typeof match.name === 'string' ? match.name : serviceName,
      runner,
      ...(command ? { command } : {}),
      ...(typeof match.cwd === 'string' && match.cwd ? { cwd: match.cwd } : {}),
      ...(unitName ? { unitName } : {}),
      ...(composeFile ? { composeFile } : {}),
      ports: Array.isArray(match.ports)
        ? match.ports.filter((p): p is number => typeof p === 'number' && Number.isInteger(p))
        : [],
      env: { ...storedEnv, ...(deployTicket.injectedEnv ?? {}) },
      autoRecover: typeof match.autoRecover === 'boolean' ? match.autoRecover : true,
      maxRestarts: typeof match.maxRestarts === 'number' ? match.maxRestarts : 5,
      alertOnDown: typeof match.alertOnDown === 'boolean' ? match.alertOnDown : true,
      ...(match.healthCheck && typeof match.healthCheck === 'object'
        ? { healthCheck: match.healthCheck }
        : {}),
    });
    const deployed = await directDeployService(
      deployTicket.directUrl,
      deployTicket.ticket,
      deployReq,
    );
    return { ...deployed, redeployedFromCore: true };
  }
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

export function directSelfUpdate(
  directUrl: string,
  ticket: string,
  request: AgentSelfUpdateRequest,
): Promise<DirectSelfUpdateResult> {
  return directRequest<DirectSelfUpdateResult>(
    directUrl,
    'POST',
    '/self-update',
    ticket,
    request,
  );
}

export interface UpgradeDeviceOptions {
  target: string;
  version?: string;
  downloadUrl?: string;
  binaryPath?: string;
  queue?: boolean;
  dryRun?: boolean;
}

function psQuoteCli(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

function shQuoteCli(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

function buildWindowsLegacyUpgradeExec(opts: {
  downloadUrl?: string;
  stagedPath?: string;
}): string {
  const stageVar = opts.stagedPath ? psQuoteCli(opts.stagedPath) : "''";
  const urlVar = opts.downloadUrl ? psQuoteCli(opts.downloadUrl) : "''";
  const inner = `$ErrorActionPreference = 'Stop'
$Staged = ${stageVar}
$Url = ${urlVar}
$Proc = Get-Process -Name 'tarmac-agent' -ErrorAction SilentlyContinue | Select-Object -First 1
$Target = if ($Proc -and $Proc.Path) { $Proc.Path } else { Join-Path $env:LOCALAPPDATA 'TarmacAgent\\tarmac-agent.exe' }
$Tmp = Join-Path $env:TEMP ('tarmac-upg-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Force -Path $Tmp | Out-Null
try {
  if (-not $Staged) {
    $Zip = Join-Path $Tmp 'agent.zip'
    $Ext = Join-Path $Tmp 'ext'
    Invoke-WebRequest -Uri $Url -OutFile $Zip -UseBasicParsing
    Expand-Archive -LiteralPath $Zip -DestinationPath $Ext -Force
    $Found = Get-ChildItem -Path $Ext -Recurse -Filter 'tarmac-agent.exe' | Select-Object -First 1
    if (-not $Found) { throw 'tarmac-agent.exe not found in archive' }
    $Staged = $Found.FullName
  }
  Start-Sleep -Seconds 2
  Stop-ScheduledTask -TaskName 'TarmacAgent' -ErrorAction SilentlyContinue
  Get-Process -Name 'tarmac-agent' -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
  New-Item -ItemType Directory -Force -Path (Split-Path -Parent $Target) | Out-Null
  $Copied = $false
  for ($i = 0; $i -lt 15; $i++) {
    try { Copy-Item -LiteralPath $Staged -Destination $Target -Force; $Copied = $true; break } catch { Start-Sleep -Seconds 1 }
  }
  if (-not $Copied) { throw 'Failed to replace tarmac-agent.exe' }
  if (Get-ScheduledTask -TaskName 'TarmacAgent' -ErrorAction SilentlyContinue) {
    for ($w = 0; $w -lt 10; $w++) {
      $ct = Get-ScheduledTask -TaskName 'TarmacAgent' -ErrorAction SilentlyContinue
      if (-not $ct -or $ct.State -ne 'Running') { break }
      Start-Sleep -Milliseconds 500
    }
    Start-ScheduledTask -TaskName 'TarmacAgent'
  } elseif (Test-Path (Join-Path (Split-Path -Parent $Target) 'start-agent.ps1')) {
    $StartPs = Join-Path (Split-Path -Parent $Target) 'start-agent.ps1'
    Start-Process -FilePath 'powershell.exe' -ArgumentList @('-NoProfile','-WindowStyle','Hidden','-ExecutionPolicy','Bypass','-File',$StartPs) -WindowStyle Hidden
  } else {
    Start-Process -FilePath $Target -WindowStyle Hidden
  }
} finally {
  Remove-Item -LiteralPath $Tmp -Recurse -Force -ErrorAction SilentlyContinue
  Unregister-ScheduledTask -TaskName 'TarmacAgentUpgrade' -Confirm:$false -ErrorAction SilentlyContinue
}`;
  const b64 = Buffer.from(inner, 'utf8').toString('base64');
  return `$u = Join-Path $env:TEMP ('tarmac-upd-' + [guid]::NewGuid().ToString('N') + '.ps1'); [IO.File]::WriteAllText($u, [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${b64}'))); $arg = '-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "' + $u + '"'; $launched = $false; try { $act = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument $arg; $set = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Minutes 5); $id = [Security.Principal.WindowsIdentity]::GetCurrent(); $isAdmin = ([Security.Principal.WindowsPrincipal]$id).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator); $reg = $false; if ($id.IsSystem) { try { $p = New-ScheduledTaskPrincipal -UserId 'NT AUTHORITY\\SYSTEM' -LogonType ServiceAccount -RunLevel Highest; Register-ScheduledTask -TaskName 'TarmacAgentUpgrade' -Action $act -Principal $p -Settings $set -Force | Out-Null; $reg = $true } catch {} } elseif ($isAdmin) { try { $p = New-ScheduledTaskPrincipal -UserId $id.Name -LogonType S4U -RunLevel Highest; Register-ScheduledTask -TaskName 'TarmacAgentUpgrade' -Action $act -Principal $p -Settings $set -Force | Out-Null; $reg = $true } catch {} }; if (-not $reg) { Register-ScheduledTask -TaskName 'TarmacAgentUpgrade' -Action $act -Settings $set -Force | Out-Null }; Start-ScheduledTask -TaskName 'TarmacAgentUpgrade'; $launched = $true } catch {}; if (-not $launched) { try { $r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = ('powershell.exe ' + $arg) }; if ($r -and $r.ReturnValue -eq 0) { $launched = $true } } catch {} }; if (-not $launched) { Start-Process -FilePath 'powershell.exe' -ArgumentList @('-NoProfile','-WindowStyle','Hidden','-ExecutionPolicy','Bypass','-File',$u) -WindowStyle Hidden }; Write-Output 'scheduled'`;
}

function buildUnixLegacyUpgradeExec(opts: {
  os: 'linux' | 'darwin';
  downloadUrl?: string;
  stagedPath?: string;
}): string {
  const stageVar = opts.stagedPath ? shQuoteCli(opts.stagedPath) : "''";
  const urlVar = opts.downloadUrl ? shQuoteCli(opts.downloadUrl) : "''";
  const restartBlock =
    opts.os === 'darwin'
      ? `UID_NUM="$(id -u)"
PLIST="$HOME/Library/LaunchAgents/com.tarmac.agent.plist"
launchctl kickstart -k "gui/\${UID_NUM}/com.tarmac.agent" >/dev/null 2>&1 || {
  launchctl bootout "gui/\${UID_NUM}" "$PLIST" >/dev/null 2>&1 || true
  launchctl bootstrap "gui/\${UID_NUM}" "$PLIST" >/dev/null 2>&1 || true
}`
      : `if command -v systemctl >/dev/null 2>&1 && { $SUDO systemctl is-enabled tarmac-agent >/dev/null 2>&1 || [ -f /etc/systemd/system/tarmac-agent.service ]; }; then
  $SUDO systemctl restart tarmac-agent
elif command -v systemctl >/dev/null 2>&1 && { systemctl --user is-enabled tarmac-agent >/dev/null 2>&1 || [ -f "$HOME/.config/systemd/user/tarmac-agent.service" ]; }; then
  systemctl --user restart tarmac-agent
fi`;

  const targetDetect =
    opts.os === 'darwin'
      ? `TARGET="$HOME/.tarmac-agent/tarmac-agent"`
      : `if [ -f /etc/systemd/system/tarmac-agent.service ]; then
  TARGET="/opt/tarmac-agent/tarmac-agent"
elif [ -x "$HOME/.local/share/tarmac-agent/tarmac-agent" ]; then
  TARGET="$HOME/.local/share/tarmac-agent/tarmac-agent"
else
  TARGET="$(command -v tarmac-agent 2>/dev/null || echo /opt/tarmac-agent/tarmac-agent)"
fi`;

  const inner = `#!/usr/bin/env bash
set -euo pipefail
STAGED=${stageVar}
URL=${urlVar}
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
sleep 1
if [ -z "$STAGED" ]; then
  curl -fsSL "$URL" -o "$TMP/agent.tar.gz"
  tar -xzf "$TMP/agent.tar.gz" -C "$TMP"
  STAGED="$(find "$TMP" -type f -name 'tarmac-agent' | head -n 1)"
  [ -n "$STAGED" ]
fi
${targetDetect}
TARGET_DIR="$(dirname "$TARGET")"
SUDO=""
if [ ! -w "$TARGET_DIR" ] && command -v sudo >/dev/null 2>&1; then
  SUDO="sudo -n"
fi
$SUDO cp "$STAGED" "\${TARGET}.new"
$SUDO chmod 755 "\${TARGET}.new"
$SUDO mv -f "\${TARGET}.new" "$TARGET"
${restartBlock}
`;
  const b64 = Buffer.from(inner, 'utf8').toString('base64');
  return `U="/tmp/tarmac-upd-$$.sh"; printf '%s' '${b64}' | base64 -d > "$U"; chmod 700 "$U"; nohup bash "$U" >/dev/null 2>&1 </dev/null & echo scheduled`;
}

/** Upgrade a managed device agent via heartbeat queue, direct /self-update, binary push, or legacy /exec fallback. */
export async function upgradeDeviceTarget(
  client: TarmacClient,
  options: UpgradeDeviceOptions,
): Promise<Record<string, unknown>> {
  const device = await resolveDeviceRecord(client, options.target);
  const deviceId = typeof device.id === 'string' ? device.id : '';
  if (!deviceId) {
    throw new Error(`Resolved device is missing id for "${options.target}"`);
  }
  const deviceName = typeof device.name === 'string' ? device.name : deviceId;
  const fromVersion = typeof device.agentVersion === 'string' ? device.agentVersion : null;
  const deviceOs = typeof device.os === 'string' ? device.os : 'linux';
  const deviceArch = typeof device.arch === 'string' ? device.arch : 'x64';
  const targetVersion = options.version?.trim() || TARMAC_VERSION;
  const downloadUrl = options.downloadUrl?.trim();

  if (downloadUrl) {
    let parsed: URL;
    try {
      parsed = new URL(downloadUrl);
    } catch {
      throw new Error(`Invalid --url value: ${downloadUrl}`);
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error('--url must use http or https protocol');
    }
  }

  if (options.dryRun) {
    return {
      dryRun: true,
      action: 'devices.upgrade',
      payload: {
        deviceId,
        deviceName,
        fromVersion,
        targetVersion,
        mode: options.queue
          ? 'heartbeat_queue'
          : options.binaryPath
            ? 'binary_push'
            : 'direct_or_exec',
        ...(downloadUrl ? { downloadUrl } : {}),
        ...(options.binaryPath ? { binaryPath: options.binaryPath } : {}),
      },
    };
  }

  if (options.queue) {
    const queued = await client.requestDeviceUpgrade(deviceId, {
      targetVersion,
      ...(downloadUrl ? { downloadUrl } : {}),
    });
    return {
      ok: true,
      deviceId,
      deviceName,
      fromVersion,
      targetVersion,
      method: 'heartbeat_queue',
      ...(queued && typeof queued === 'object' ? (queued as Record<string, unknown>) : {}),
    };
  }

  const isWin = deviceOs.toLowerCase().startsWith('win');
  const issueFreshAdminTicket = async () => {
    const issued = await client.issueTicket({
      deviceId,
      action: 'admin',
      secretRefs: [],
      ttlSeconds: 180,
    });
    if (!issued || typeof issued.ticket !== 'string' || typeof issued.directUrl !== 'string') {
      throw new TarmacApiError(500, 'Core returned an invalid ticket response');
    }
    return issued;
  };

  if (options.binaryPath) {
    const buf = await readFile(options.binaryPath);
    if (buf.byteLength === 0) {
      throw new Error(`Local binary file is empty: ${options.binaryPath}`);
    }
    const remoteStagePath = isWin
      ? `C:/Users/Public/tarmac-upgrade-${Date.now()}/tarmac-agent.exe`
      : `/tmp/tarmac-upgrade-${Date.now()}/tarmac-agent`;
    const pushTicket = await issueFreshAdminTicket();
    await directFsPush(pushTicket.directUrl, pushTicket.ticket, {
      remotePath: remoteStagePath,
      contentBase64: buf.toString('base64'),
      ...(isWin ? {} : { mode: 0o755 }),
    });

    try {
      const updateTicket = await issueFreshAdminTicket();
      const res = await directSelfUpdate(updateTicket.directUrl, updateTicket.ticket, {
        targetVersion,
        stagedBinaryPath: remoteStagePath,
      });
      return {
        ok: true,
        deviceId,
        deviceName,
        fromVersion,
        targetVersion,
        method: 'direct_binary_push',
        ...(res && typeof res === 'object' ? res : {}),
      };
    } catch (err) {
      if (!(err instanceof TarmacApiError) || err.status !== 404) {
        throw err;
      }
      const command = isWin
        ? buildWindowsLegacyUpgradeExec({ stagedPath: remoteStagePath })
        : buildUnixLegacyUpgradeExec({
            os: deviceOs === 'darwin' ? 'darwin' : 'linux',
            stagedPath: remoteStagePath,
          });
      const execTicket = await issueFreshAdminTicket();
      const execResult = await directExec(execTicket.directUrl, execTicket.ticket, {
        command,
        timeoutSeconds: 30,
        env: {},
      });
      return {
        ok: execResult.exitCode === 0,
        deviceId,
        deviceName,
        fromVersion,
        targetVersion,
        method: 'legacy_binary_push_fallback',
        scheduled: execResult.exitCode === 0,
        execResult,
      };
    }
  }

  try {
    const updateTicket = await issueFreshAdminTicket();
    const res = await directSelfUpdate(updateTicket.directUrl, updateTicket.ticket, {
      targetVersion,
      ...(downloadUrl ? { downloadUrl } : {}),
    });
    return {
      ok: true,
      deviceId,
      deviceName,
      fromVersion,
      targetVersion,
      method: 'direct_self_update',
      ...(res && typeof res === 'object' ? res : {}),
    };
  } catch (err) {
    if (!(err instanceof TarmacApiError) || err.status !== 404) {
      throw err;
    }
    const resolvedUrl =
      downloadUrl ?? buildReleaseArchiveUrl(deviceOs, deviceArch, targetVersion);
    if (!resolvedUrl) {
      throw new Error(`No prebuilt release archive mapping for ${deviceOs}/${deviceArch}`);
    }
    const command = isWin
      ? buildWindowsLegacyUpgradeExec({ downloadUrl: resolvedUrl })
      : buildUnixLegacyUpgradeExec({
          os: deviceOs === 'darwin' ? 'darwin' : 'linux',
          downloadUrl: resolvedUrl,
        });
    const execTicket = await issueFreshAdminTicket();
    const execResult = await directExec(execTicket.directUrl, execTicket.ticket, {
      command,
      timeoutSeconds: 60,
      env: {},
    });
    return {
      ok: execResult.exitCode === 0,
      deviceId,
      deviceName,
      fromVersion,
      targetVersion,
      method: 'legacy_exec_fallback',
      downloadUrl: resolvedUrl,
      scheduled: execResult.exitCode === 0,
      execResult,
    };
  }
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
