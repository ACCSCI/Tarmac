import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { mkdir, appendFile, readFile, writeFile } from 'node:fs/promises';
import type { Readable } from 'node:stream';
import type {
  AgentDeployServiceRequest,
  DeviceEventType,
  HealthCheckConfig,
  ServiceHealthStatus,
  ServiceRunner,
} from '@tarmac/shared';

const RING_BUFFER_SIZE = 1000;
const DEFAULT_BASE_BACKOFF_MS = 1000;
const DEFAULT_MAX_BACKOFF_MS = 30_000;
const DEFAULT_HEALTHY_RESET_MS = 5 * 60 * 1000;
const DEFAULT_RECOVERY_STABILITY_MS = 1500;

export type ServiceEventType = Extract<
  DeviceEventType,
  'service.down' | 'service.recovered' | 'service.recover_exhausted'
>;

export interface ServiceSupervisorEvent {
  type: ServiceEventType;
  serviceId?: string;
  serviceName: string;
  runner: ServiceRunner;
  message: string;
}

export interface ServiceSnapshot {
  id?: string;
  name: string;
  runner: ServiceRunner;
  healthStatus: ServiceHealthStatus;
  pid?: number;
  ports: number[];
  restartCount: number;
  lastError?: string | null;
}

export interface ServiceSupervisorOptions {
  stateDir?: string;
  onEvent?: (event: ServiceSupervisorEvent) => void;
  baseBackoffMs?: number;
  maxBackoffMs?: number;
  healthyResetMs?: number;
  recoveryStabilityMs?: number;
}

export interface ServiceLogs {
  name: string;
  lines: string[];
  text: string;
}

export type ServiceAction = 'start' | 'stop' | 'restart';

interface ManagedChild {
  pid: number;
  readonly exitCode: number | null;
  exited: Promise<number>;
  kill(signal?: NodeJS.Signals): void;
}

interface ManagedService {
  spec: AgentDeployServiceRequest;
  healthStatus: ServiceHealthStatus;
  pid?: number;
  restartCount: number;
  lastError: string | null;
  logs: string[];
  child?: ManagedChild;
  healthTimer?: ReturnType<typeof setInterval>;
  recoverTimer?: ReturnType<typeof setTimeout>;
  recoveryConfirmTimer?: ReturnType<typeof setTimeout>;
  healthyResetTimer?: ReturnType<typeof setTimeout>;
  startedAt?: number;
  healthySince?: number;
  consecutiveFailures: number;
  stopping: boolean;
  recovering: boolean;
  downNotified: boolean;
  exhaustedNotified: boolean;
  logWrite: Promise<void>;
}

interface CommandResult {
  code: number;
  stdout: string;
  stderr: string;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function sanitizeFileName(name: string): string {
  const cleaned = name.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 100);
  return cleaned.length > 0 ? cleaned : 'service';
}

function buildShellCommand(command: string): string[] {
  if (process.platform === 'win32') {
    return ['powershell', '-NoProfile', '-NonInteractive', '-Command', command];
  }
  return ['sh', '-c', command];
}

function escapePowerShellSingleQuote(value: string): string {
  return value.replace(/'/g, "''");
}

async function streamToText(stream: ReadableStream<Uint8Array>): Promise<string> {
  return new Response(stream).text();
}

function isProcessGroupAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(-pid, 0);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code;
    return code === 'EPERM';
  }
}

function signalProcessGroup(child: ManagedChild, signal: NodeJS.Signals): void {
  if (child.pid > 0) {
    try {
      process.kill(-child.pid, signal);
      return;
    } catch {
      // Fall back to direct child signal if the group is unavailable
    }
  }
  try {
    child.kill(signal);
  } catch {
    // ignore
  }
}

async function waitForProcessGroupExit(
  childExited: () => boolean,
  pid: number,
  timeoutMs: number,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (childExited() && !isProcessGroupAlive(pid)) return true;
    if (Date.now() >= deadline) return false;
    await delay(50);
  }
}

async function terminateChild(child: ManagedChild): Promise<void> {
  if (process.platform === 'win32') {
    // Killing only the shell PID on Windows can leave descendant processes
    // alive (or signal the shared console group), so kill the tree by PID.
    await runCapture(['taskkill', '/PID', String(child.pid), '/T', '/F'], 10_000);
    await Promise.race([child.exited.catch(() => 0), delay(3000)]);
    return;
  }
  let exited = child.exitCode !== null;
  void child.exited.then(
    () => {
      exited = true;
    },
    () => {
      exited = true;
    },
  );
  signalProcessGroup(child, 'SIGTERM');
  const stoppedGracefully = await waitForProcessGroupExit(() => exited, child.pid, 3000);
  if (!stoppedGracefully) {
    signalProcessGroup(child, 'SIGKILL');
    await waitForProcessGroupExit(() => exited, child.pid, 1000);
  }
}

async function runCapture(cmd: string[], timeoutMs = 15_000): Promise<CommandResult> {
  try {
    const proc = Bun.spawn({
      cmd,
      stdout: 'pipe',
      stderr: 'pipe',
      env: { ...process.env },
    });
    const timer = setTimeout(() => {
      try {
        proc.kill();
      } catch {
        // ignore
      }
    }, timeoutMs);
    try {
      const [stdout, stderr, code] = await Promise.all([
        streamToText(proc.stdout),
        streamToText(proc.stderr),
        proc.exited,
      ]);
      return { code, stdout, stderr };
    } finally {
      clearTimeout(timer);
    }
  } catch (error) {
    return { code: -1, stdout: '', stderr: errorText(error) };
  }
}

function splitHostPort(target: string): { hostname: string; port: number } | undefined {
  const trimmed = target.trim();
  const lastColon = trimmed.lastIndexOf(':');
  if (lastColon <= 0) return undefined;
  const port = Number(trimmed.slice(lastColon + 1));
  if (!Number.isInteger(port) || port <= 0 || port > 65535) return undefined;
  let hostname = trimmed.slice(0, lastColon);
  if (hostname.startsWith('[') && hostname.endsWith(']')) {
    hostname = hostname.slice(1, -1);
  }
  if (hostname.length === 0) hostname = '127.0.0.1';
  return { hostname, port };
}

async function probeTcp(target: string, timeoutMs: number): Promise<boolean> {
  const parsed = splitHostPort(target);
  if (!parsed) return false;
  return new Promise<boolean>((resolve) => {
    let settled = false;
    const timer = setTimeout(() => finish(false), timeoutMs);
    function finish(ok: boolean): void {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(ok);
    }
    try {
      void Bun.connect({
        hostname: parsed!.hostname,
        port: parsed!.port,
        socket: {
          open(socket) {
            try {
              socket.end();
            } catch {
              // ignore
            }
            finish(true);
          },
          error() {
            finish(false);
          },
          connectError() {
            finish(false);
          },
        },
      }).catch(() => finish(false));
    } catch {
      finish(false);
    }
  });
}

async function probeHttp(target: string, timeoutMs: number): Promise<boolean> {
  try {
    const response = await fetch(target, {
      method: 'GET',
      signal: AbortSignal.timeout(timeoutMs),
    });
    return response.status >= 200 && response.status < 400;
  } catch {
    return false;
  }
}

async function probeCommand(target: string, timeoutMs: number): Promise<boolean> {
  const result = await runCapture(buildShellCommand(target), timeoutMs);
  return result.code === 0;
}

export class ServiceSupervisor {
  private readonly stateDir: string;
  private readonly logsDir: string;
  private readonly servicesFile: string;
  private readonly onEvent?: (event: ServiceSupervisorEvent) => void;
  private readonly baseBackoffMs: number;
  private readonly maxBackoffMs: number;
  private readonly healthyResetMs: number;
  private readonly recoveryStabilityMs: number;
  private readonly services = new Map<string, ManagedService>();
  private dirsReady?: Promise<void>;
  private shuttingDown = false;

  constructor(options: ServiceSupervisorOptions = {}) {
    this.stateDir =
      options.stateDir ??
      process.env.TARMAC_AGENT_STATE_DIR ??
      join(homedir(), '.tarmac-agent');
    this.logsDir = join(this.stateDir, 'logs');
    this.servicesFile = join(this.stateDir, 'services.json');
    this.onEvent = options.onEvent;
    this.baseBackoffMs = options.baseBackoffMs ?? DEFAULT_BASE_BACKOFF_MS;
    this.maxBackoffMs = options.maxBackoffMs ?? DEFAULT_MAX_BACKOFF_MS;
    const envResetSec = Number(process.env.TARMAC_HEALTHY_RESET_SECONDS ?? '');
    const defaultResetMs =
      Number.isFinite(envResetSec) && envResetSec > 0
        ? Math.round(envResetSec * 1000)
        : DEFAULT_HEALTHY_RESET_MS;
    this.healthyResetMs =
      options.healthyResetMs !== undefined
        ? Math.max(100, options.healthyResetMs)
        : defaultResetMs;
    const envStabilityMs = Number(process.env.TARMAC_RECOVERY_STABILITY_MS ?? '');
    const defaultStabilityMs =
      Number.isFinite(envStabilityMs) && envStabilityMs > 0
        ? Math.round(envStabilityMs)
        : DEFAULT_RECOVERY_STABILITY_MS;
    this.recoveryStabilityMs =
      options.recoveryStabilityMs !== undefined
        ? Math.max(50, options.recoveryStabilityMs)
        : defaultStabilityMs;
  }

  private ensureDirs(): Promise<void> {
    if (!this.dirsReady) {
      this.dirsReady = (async () => {
        await mkdir(this.stateDir, { recursive: true });
        await mkdir(this.logsDir, { recursive: true });
      })();
    }
    return this.dirsReady;
  }

  private logFile(record: ManagedService): string {
    return join(this.logsDir, `${sanitizeFileName(record.spec.name)}.log`);
  }

  private emit(type: ServiceEventType, record: ManagedService, message: string): void {
    if (!this.onEvent) return;
    try {
      this.onEvent({
        type,
        ...(record.spec.id ? { serviceId: record.spec.id } : {}),
        serviceName: record.spec.name,
        runner: record.spec.runner,
        message,
      });
    } catch {
      // never let a listener break supervision
    }
  }

  private snapshot(record: ManagedService): ServiceSnapshot {
    return {
      ...(record.spec.id ? { id: record.spec.id } : {}),
      name: record.spec.name,
      runner: record.spec.runner,
      healthStatus: record.healthStatus,
      ...(record.pid !== undefined ? { pid: record.pid } : {}),
      ports: record.spec.ports ?? [],
      restartCount: record.restartCount,
      lastError: record.lastError,
    };
  }

  listSnapshots(): ServiceSnapshot[] {
    return [...this.services.values()].map((record) => this.snapshot(record));
  }

  private pushLog(record: ManagedService, chunk: string): void {
    for (const line of chunk.split(/\r?\n/)) {
      record.logs.push(line);
      if (record.logs.length > RING_BUFFER_SIZE) {
        record.logs.splice(0, record.logs.length - RING_BUFFER_SIZE);
      }
      const payload = `${line}\n`;
      const file = this.logFile(record);
      record.logWrite = record.logWrite
        .then(() => appendFile(file, payload, 'utf8'))
        .catch(() => undefined);
    }
  }

  private consumeNodeStream(record: ManagedService, stream: Readable | null): void {
    if (!stream) return;
    const decoder = new TextDecoder();
    let buffer = '';
    const flushLines = (chunk: string): void => {
      buffer += chunk;
      let index = buffer.indexOf('\n');
      while (index >= 0) {
        const line = buffer.slice(0, index).replace(/\r$/, '');
        buffer = buffer.slice(index + 1);
        this.pushLog(record, line);
        index = buffer.indexOf('\n');
      }
    };
    stream.on('data', (chunk: Buffer | string) => {
      const text =
        typeof chunk === 'string'
          ? chunk
          : decoder.decode(chunk, { stream: true });
      flushLines(text);
    });
    stream.on('end', () => {
      flushLines(decoder.decode());
      if (buffer.length > 0) {
        this.pushLog(record, buffer.replace(/\r$/, ''));
        buffer = '';
      }
    });
    stream.on('error', () => {
      // stream closed or process gone
    });
  }

  private async startProcess(record: ManagedService): Promise<void> {
    const spec = record.spec;
    if (!spec.command || spec.command.trim().length === 0) {
      throw new Error(`Service "${spec.name}" requires a command for the process runner`);
    }
    const [bin, ...args] = buildShellCommand(spec.command);
    const child = spawn(bin!, args, {
      ...(spec.cwd ? { cwd: spec.cwd } : {}),
      env: { ...process.env, ...(spec.env ?? {}) },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      // Give POSIX services their own process group so stop/restart kills the
      // shell wrapper and every descendant process cleanly.
      detached: process.platform !== 'win32',
    });

    let exitCodeValue: number | null = null;
    let settled = false;
    let resolveExited!: (code: number) => void;
    const exited = new Promise<number>((resolve) => {
      resolveExited = resolve;
    });
    const finish = (code: number): void => {
      if (settled) return;
      settled = true;
      exitCodeValue = code;
      resolveExited(code);
    };

    child.once('exit', (code, signal) => {
      finish(typeof code === 'number' ? code : signal ? 1 : 0);
    });
    child.once('error', (err) => {
      this.pushLog(record, errorText(err));
      finish(-1);
    });

    const managed: ManagedChild = {
      pid: child.pid ?? 0,
      get exitCode() {
        return exitCodeValue;
      },
      exited,
      kill(signal) {
        try {
          child.kill(signal);
        } catch {
          // ignore
        }
      },
    };

    record.child = managed;
    record.pid = managed.pid > 0 ? managed.pid : undefined;
    this.consumeNodeStream(record, child.stdout);
    this.consumeNodeStream(record, child.stderr);
    void managed.exited
      .then((code) => this.handleProcessExit(record, managed, code))
      .catch(() => undefined);
  }

  private handleProcessExit(
    record: ManagedService,
    child: ManagedChild,
    code: number,
  ): void {
    if (record.child !== child) return;
    record.child = undefined;
    record.pid = undefined;
    this.clearRecoveryConfirm(record);
    if (record.stopping || this.shuttingDown) {
      record.healthStatus = 'stopped';
      return;
    }
    this.handleFailure(record, `Process exited with code ${code}`);
  }

  private serviceUnit(record: ManagedService): string {
    return record.spec.unitName ?? record.spec.name;
  }

  private async startExternal(record: ManagedService): Promise<void> {
    const unit = this.serviceUnit(record);
    const runner = record.spec.runner;
    let result: CommandResult;
    switch (runner) {
      case 'docker':
        result = await runCapture(['docker', 'start', unit]);
        break;
      case 'compose': {
        const file = record.spec.composeFile;
        if (!file) throw new Error(`Service "${record.spec.name}" requires composeFile`);
        result = await runCapture(['docker', 'compose', '-f', file, 'up', '-d']);
        break;
      }
      case 'systemd':
        result = await runCapture(['systemctl', 'start', unit]);
        break;
      case 'winservice':
        result = await runCapture([
          'powershell',
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          `Start-Service -Name '${escapePowerShellSingleQuote(unit)}'`,
        ]);
        break;
      default:
        throw new Error(`Unsupported runner: ${String(runner)}`);
    }
    if (result.code !== 0) {
      throw new Error(result.stderr.trim() || `Failed to start ${runner} service ${unit}`);
    }
  }

  private async stopExternal(record: ManagedService): Promise<void> {
    const unit = this.serviceUnit(record);
    switch (record.spec.runner) {
      case 'docker':
        await runCapture(['docker', 'stop', unit]);
        break;
      case 'compose': {
        const file = record.spec.composeFile;
        if (file) await runCapture(['docker', 'compose', '-f', file, 'down']);
        break;
      }
      case 'systemd':
        await runCapture(['systemctl', 'stop', unit]);
        break;
      case 'winservice':
        await runCapture([
          'powershell',
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          `Stop-Service -Name '${escapePowerShellSingleQuote(unit)}' -Force`,
        ]);
        break;
      default:
        break;
    }
  }

  private async restartExternal(record: ManagedService): Promise<void> {
    const unit = this.serviceUnit(record);
    switch (record.spec.runner) {
      case 'docker':
        await runCapture(['docker', 'restart', unit]);
        break;
      case 'compose': {
        const file = record.spec.composeFile;
        if (!file) throw new Error(`Service "${record.spec.name}" requires composeFile`);
        await runCapture(['docker', 'compose', '-f', file, 'restart']);
        break;
      }
      case 'systemd':
        await runCapture(['systemctl', 'restart', unit]);
        break;
      case 'winservice':
        await runCapture([
          'powershell',
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          `Restart-Service -Name '${escapePowerShellSingleQuote(unit)}' -Force`,
        ]);
        break;
      default:
        break;
    }
  }

  private async checkExternalStatus(record: ManagedService): Promise<boolean> {
    const unit = this.serviceUnit(record);
    switch (record.spec.runner) {
      case 'docker': {
        const result = await runCapture(['docker', 'inspect', '-f', '{{.State.Running}}', unit]);
        return result.code === 0 && result.stdout.trim() === 'true';
      }
      case 'compose': {
        const file = record.spec.composeFile;
        if (!file) return false;
        const result = await runCapture(['docker', 'compose', '-f', file, 'ps', '-q']);
        return result.code === 0 && result.stdout.trim().length > 0;
      }
      case 'systemd': {
        const result = await runCapture(['systemctl', 'is-active', unit]);
        return result.code === 0 && result.stdout.trim() === 'active';
      }
      case 'winservice': {
        const result = await runCapture([
          'powershell',
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          `(Get-Service -Name '${escapePowerShellSingleQuote(unit)}').Status`,
        ]);
        return result.code === 0 && result.stdout.trim().toLowerCase() === 'running';
      }
      default:
        return false;
    }
  }

  private async startRunner(record: ManagedService): Promise<void> {
    record.stopping = false;
    record.consecutiveFailures = 0;
    record.healthStatus = 'starting';
    record.startedAt = Date.now();
    try {
      if (record.spec.runner === 'process') {
        await this.startProcess(record);
      } else {
        await this.startExternal(record);
        record.pid = undefined;
      }
      record.lastError = null;
    } catch (error) {
      record.lastError = errorText(error);
      record.healthStatus = 'unhealthy';
      throw error;
    }
  }

  private healthCheck(record: ManagedService): HealthCheckConfig {
    return (
      record.spec.healthCheck ?? {
        type: 'process',
        intervalSeconds: 30,
        timeoutSeconds: 5,
        failureThreshold: 3,
      }
    );
  }

  private async checkOnce(record: ManagedService): Promise<boolean> {
    const hc = this.healthCheck(record);
    const timeoutMs = Math.max(1, hc.timeoutSeconds) * 1000;
    switch (hc.type) {
      case 'none':
        return true;
      case 'process':
        if (record.spec.runner === 'process') {
          return record.child !== undefined && record.child.exitCode === null;
        }
        return this.checkExternalStatus(record);
      case 'tcp':
        return hc.target ? probeTcp(hc.target, timeoutMs) : false;
      case 'http':
        return hc.target ? probeHttp(hc.target, timeoutMs) : false;
      case 'command':
        return hc.target ? probeCommand(hc.target, timeoutMs) : false;
      default:
        return true;
    }
  }

  private startHealthMonitor(record: ManagedService): void {
    this.stopHealthMonitor(record);
    const hc = this.healthCheck(record);
    if (hc.type === 'none') return;
    const intervalMs = Math.max(1, hc.intervalSeconds) * 1000;
    record.healthTimer = setInterval(() => {
      void this.runHealthCheck(record);
    }, intervalMs);
  }

  private stopHealthMonitor(record: ManagedService): void {
    if (record.healthTimer !== undefined) {
      clearInterval(record.healthTimer);
      record.healthTimer = undefined;
    }
  }

  private needsRecoveryStabilityWait(record: ManagedService): boolean {
    if (record.spec.runner !== 'process') return false;
    const hc = this.healthCheck(record);
    return hc.type === 'process' || hc.type === 'none';
  }

  private async runHealthCheck(record: ManagedService): Promise<void> {
    if (record.stopping || this.shuttingDown) return;
    if (record.recoverTimer !== undefined) return;
    const healthy = await this.checkOnce(record);
    if (healthy) {
      if (
        record.recovering &&
        this.needsRecoveryStabilityWait(record) &&
        Date.now() - (record.startedAt ?? 0) < this.recoveryStabilityMs
      ) {
        record.consecutiveFailures = 0;
        return;
      }
      record.consecutiveFailures = 0;
      if (record.healthStatus !== 'healthy') {
        record.healthStatus = 'healthy';
        record.lastError = null;
        if (record.recovering) this.markRecovered(record);
      }
      this.markHealthy(record);
      return;
    }
    this.clearHealthy(record);
    record.consecutiveFailures += 1;
    const threshold = Math.max(1, this.healthCheck(record).failureThreshold);
    if (record.consecutiveFailures < threshold) return;
    record.consecutiveFailures = 0;
    this.handleFailure(record, 'Health check failed');
  }

  private handleFailure(record: ManagedService, reason: string): void {
    if (record.stopping || this.shuttingDown) return;
    this.clearHealthy(record);
    this.clearRecoveryConfirm(record);
    record.lastError = reason;
    if (record.recoverTimer !== undefined) return;

    if (record.healthStatus !== 'unhealthy') record.healthStatus = 'unhealthy';

    if (!record.spec.autoRecover) {
      if (!record.downNotified) {
        record.downNotified = true;
        this.emit('service.down', record, `Service ${record.spec.name} is down: ${reason}`);
      }
      return;
    }

    if (record.restartCount >= record.spec.maxRestarts) {
      this.emitExhausted(record);
      return;
    }

    this.scheduleRecovery(record);
  }

  private scheduleRecovery(record: ManagedService): void {
    if (record.recoverTimer !== undefined) return;
    record.healthStatus = 'starting';
    const backoff = Math.min(
      this.maxBackoffMs,
      this.baseBackoffMs * Math.pow(2, record.restartCount),
    );
    record.recoverTimer = setTimeout(() => {
      record.recoverTimer = undefined;
      void this.performRecovery(record);
    }, backoff);
  }

  private async performRecovery(record: ManagedService): Promise<void> {
    if (record.stopping || this.shuttingDown) return;
    record.restartCount += 1;
    record.recovering = true;
    record.consecutiveFailures = 0;
    try {
      await this.startRunner(record);
      if (this.needsRecoveryStabilityWait(record)) {
        record.healthStatus = 'starting';
        this.clearRecoveryConfirm(record);
        record.recoveryConfirmTimer = setTimeout(() => {
          record.recoveryConfirmTimer = undefined;
          void this.confirmRecovery(record);
        }, this.recoveryStabilityMs);
      } else {
        const healthy = await this.checkOnce(record);
        if (healthy) {
          record.healthStatus = 'healthy';
          record.lastError = null;
          this.markRecovered(record);
          this.markHealthy(record);
        } else {
          record.healthStatus = 'starting';
        }
      }
      void this.persist().catch(() => undefined);
    } catch (error) {
      record.lastError = errorText(error);
      if (record.restartCount >= record.spec.maxRestarts) {
        record.healthStatus = 'unhealthy';
        this.emitExhausted(record);
      } else {
        this.scheduleRecovery(record);
      }
    }
  }

  private async confirmRecovery(record: ManagedService): Promise<void> {
    if (record.stopping || this.shuttingDown) return;
    if (record.child === undefined || record.child.exitCode !== null) return;
    const healthy = await this.checkOnce(record);
    if (!healthy || record.stopping || this.shuttingDown) return;
    if (record.child === undefined || record.child.exitCode !== null) return;
    record.healthStatus = 'healthy';
    record.lastError = null;
    this.markRecovered(record);
    this.markHealthy(record);
    void this.persist().catch(() => undefined);
  }

  private clearRecoveryConfirm(record: ManagedService): void {
    if (record.recoveryConfirmTimer !== undefined) {
      clearTimeout(record.recoveryConfirmTimer);
      record.recoveryConfirmTimer = undefined;
    }
  }

  private markHealthy(record: ManagedService): void {
    if (record.stopping || this.shuttingDown) return;
    if (record.healthySince === undefined) {
      record.healthySince = Date.now();
    }
    if (record.restartCount > 0 && record.healthyResetTimer === undefined) {
      const elapsed = Date.now() - record.healthySince;
      const waitMs = Math.max(100, this.healthyResetMs - elapsed);
      record.healthyResetTimer = setTimeout(() => {
        record.healthyResetTimer = undefined;
        if (record.stopping || this.shuttingDown || record.healthStatus !== 'healthy') {
          return;
        }
        record.restartCount = 0;
        record.downNotified = false;
        record.exhaustedNotified = false;
        void this.persist().catch(() => undefined);
      }, waitMs);
    }
  }

  private clearHealthy(record: ManagedService): void {
    record.healthySince = undefined;
    this.clearRecoveryConfirm(record);
    if (record.healthyResetTimer !== undefined) {
      clearTimeout(record.healthyResetTimer);
      record.healthyResetTimer = undefined;
    }
  }

  private markRecovered(record: ManagedService): void {
    if (!record.recovering) return;
    record.recovering = false;
    record.downNotified = false;
    record.exhaustedNotified = false;
    this.emit(
      'service.recovered',
      record,
      `Service ${record.spec.name} recovered after ${record.restartCount} restart(s)`,
    );
  }

  private emitExhausted(record: ManagedService): void {
    if (record.exhaustedNotified) return;
    record.exhaustedNotified = true;
    this.emit(
      'service.recover_exhausted',
      record,
      `Service ${record.spec.name} exhausted ${record.spec.maxRestarts} restart attempt(s)`,
    );
  }

  async deploy(spec: AgentDeployServiceRequest): Promise<ServiceSnapshot> {
    await this.ensureDirs();
    const existing = this.services.get(spec.name);
    if (existing) {
      await this.stopManaged(existing);
    }

    const record: ManagedService = {
      spec,
      healthStatus: 'starting',
      restartCount: 0,
      lastError: null,
      logs: existing?.logs ?? [],
      consecutiveFailures: 0,
      stopping: false,
      recovering: false,
      downNotified: false,
      exhaustedNotified: false,
      logWrite: Promise.resolve(),
    };
    this.services.set(spec.name, record);
    this.shuttingDown = false;

    await this.startRunner(record);
    const healthy = await this.checkOnce(record);
    if (healthy) {
      record.healthStatus = 'healthy';
      this.markHealthy(record);
    } else {
      record.healthStatus = 'starting';
    }
    this.startHealthMonitor(record);
    await this.persist();
    return this.snapshot(record);
  }

  async reconcileDesiredServices(specs: AgentDeployServiceRequest[]): Promise<{
    deployed: string[];
    skipped: string[];
    failed: Array<{ name: string; error: string }>;
  }> {
    const deployed: string[] = [];
    const skipped: string[] = [];
    const failed: Array<{ name: string; error: string }> = [];
    for (const spec of specs) {
      if (this.services.has(spec.name)) {
        skipped.push(spec.name);
        continue;
      }
      try {
        await this.deploy(spec);
        deployed.push(spec.name);
      } catch (error) {
        failed.push({ name: spec.name, error: errorText(error) });
      }
    }
    return { deployed, skipped, failed };
  }

  async action(name: string, action: ServiceAction): Promise<ServiceSnapshot> {
    const record = this.services.get(name);
    if (!record) throw new Error(`Service not found: ${name}`);

    if (action === 'stop') {
      await this.stopManaged(record);
      await this.persist();
      return this.snapshot(record);
    }

    if (action === 'restart') {
      await this.stopManaged(record);
      record.recovering = false;
    } else {
      if (record.child !== undefined) {
        await this.stopManaged(record);
      }
      record.recovering = false;
    }

    record.stopping = false;
    await this.startRunner(record);
    const healthy = await this.checkOnce(record);
    record.healthStatus = healthy ? 'healthy' : 'starting';
    this.startHealthMonitor(record);
    await this.persist();
    return this.snapshot(record);
  }

  private async stopManaged(record: ManagedService): Promise<void> {
    record.stopping = true;
    this.clearHealthy(record);
    this.clearRecoveryConfirm(record);
    this.stopHealthMonitor(record);
    if (record.recoverTimer !== undefined) {
      clearTimeout(record.recoverTimer);
      record.recoverTimer = undefined;
    }

    const child = record.child;
    if (child) {
      record.child = undefined;
      await terminateChild(child);
    }

    if (record.spec.runner !== 'process') {
      await this.stopExternal(record);
    }

    record.pid = undefined;
    record.healthStatus = 'stopped';
    record.consecutiveFailures = 0;
  }

  async remove(name: string): Promise<boolean> {
    const record = this.services.get(name);
    if (!record) return false;
    await this.stopManaged(record);
    this.services.delete(name);
    await this.persist();
    return true;
  }

  private async captureExternalLogs(record: ManagedService, tail: number): Promise<void> {
    const unit = this.serviceUnit(record);
    let cmd: string[] | undefined;
    switch (record.spec.runner) {
      case 'docker':
        cmd = ['docker', 'logs', '--tail', String(tail), unit];
        break;
      case 'compose': {
        const file = record.spec.composeFile;
        if (file) {
          cmd = ['docker', 'compose', '-f', file, 'logs', '--tail', String(tail)];
        }
        break;
      }
      case 'systemd':
        cmd = ['journalctl', '-u', unit, '-n', String(tail), '--no-pager'];
        break;
      default:
        cmd = undefined;
    }
    if (!cmd) return;
    const result = await runCapture(cmd, 15_000);
    const text = result.stdout.length > 0 ? result.stdout : result.stderr;
    if (!text) return;
    for (const line of text.split(/\r?\n/)) {
      if (line.length > 0) this.pushLog(record, line);
    }
  }

  async getLogs(name: string, tail = 200): Promise<ServiceLogs> {
    const count = Number.isFinite(tail)
      ? Math.max(1, Math.min(RING_BUFFER_SIZE, Math.trunc(tail)))
      : 200;
    const record = this.services.get(name);
    if (!record) {
      const diskPath = join(this.logsDir, `${sanitizeFileName(name)}.log`);
      try {
        const content = await readFile(diskPath, 'utf8');
        const allLines = content.split(/\r?\n/);
        if (allLines.length > 0 && allLines[allLines.length - 1] === '') {
          allLines.pop();
        }
        const lines = allLines.slice(-count);
        return { name, lines, text: lines.join('\n') };
      } catch {
        throw new Error(`Service not found: ${name}`);
      }
    }
    if (record.spec.runner !== 'process') {
      await this.captureExternalLogs(record, count);
    }
    await record.logWrite.catch(() => undefined);
    const lines = record.logs.slice(-count);
    return { name, lines, text: lines.join('\n') };
  }

  private async persist(): Promise<void> {
    await this.ensureDirs();
    const data = [...this.services.values()].map((record) => ({
      name: record.spec.name,
      runner: record.spec.runner,
      healthStatus: record.healthStatus,
      pid: record.pid ?? null,
      restartCount: record.restartCount,
      lastError: record.lastError,
      // Never write decrypted Vault secrets to disk.
      spec: { ...record.spec, env: {} },
    }));
    await writeFile(this.servicesFile, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  }

  async shutdown(): Promise<void> {
    this.shuttingDown = true;
    const records = [...this.services.values()];
    await Promise.all(
      records.map((record) => this.stopManaged(record).catch(() => undefined)),
    );
    for (const record of records) {
      if (record.recoverTimer !== undefined) {
        clearTimeout(record.recoverTimer);
        record.recoverTimer = undefined;
      }
    }
    this.services.clear();
    await this.persist().catch(() => undefined);
  }
}
