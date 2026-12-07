import { spawn } from 'node:child_process';
import { Buffer } from 'node:buffer';
import { matchesCron, type ReportTaskRunRequest } from '@tarmac/shared';

/**
 * Local cron task definition delivered by the control plane heartbeat.
 *
 * Mirrors the fields the core sends in `scheduledTasks`:
 * `id`, `name`, `command`, `cwd`, `scheduleCron`, `timeoutSeconds`.
 * `enabled`, `secretRefs` and `env` are accepted too so the scheduler can be
 * driven from richer sources in the future.
 */
export interface ScheduledTaskSpec {
  id: string;
  name?: string;
  command: string;
  cwd?: string;
  scheduleCron: string;
  timeoutSeconds?: number;
  enabled?: boolean;
  secretRefs?: string[];
  env?: Record<string, string>;
}

export interface TaskSchedulerOptions {
  onRunComplete: (report: ReportTaskRunRequest) => Promise<void>;
  intervalMs?: number;
}

interface RunOutcome {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  durationMs: number;
}

const DEFAULT_INTERVAL_MS = 30_000;
const DEFAULT_TIMEOUT_SECONDS = 120;
const MAX_TIMEOUT_SECONDS = 3600;

function clampTimeout(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return DEFAULT_TIMEOUT_SECONDS;
  return Math.min(MAX_TIMEOUT_SECONDS, Math.max(1, Math.trunc(value)));
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Local `YYYY-MM-DD HH:MM` key used to dedupe a task within a single minute. */
function minuteKey(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  const hours = String(date.getHours()).padStart(2, '0');
  const minutes = String(date.getMinutes()).padStart(2, '0');
  return `${year}-${month}-${day} ${hours}:${minutes}`;
}

function runCommand(task: ScheduledTaskSpec): Promise<RunOutcome> {
  return new Promise((resolve) => {
    const startedAt = Date.now();
    const isWindows = process.platform === 'win32';
    const shell = isWindows ? 'powershell' : 'sh';
    const args = isWindows
      ? ['-NoProfile', '-NonInteractive', '-Command', task.command]
      : ['-c', task.command];

    let stdout = '';
    let stderr = '';
    let timedOut = false;

    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(shell, args, {
        ...(task.cwd && task.cwd.length > 0 ? { cwd: task.cwd } : {}),
        env: { ...process.env, ...(task.env ?? {}) },
        windowsHide: true,
      });
    } catch (error) {
      resolve({
        exitCode: -1,
        stdout,
        stderr: errorText(error),
        durationMs: Date.now() - startedAt,
      });
      return;
    }

    const timeoutSeconds = clampTimeout(task.timeoutSeconds);
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill(isWindows ? undefined : 'SIGKILL');
      } catch {
        // ignore
      }
    }, timeoutSeconds * 1000);

    child.stdout?.on('data', (chunk: Buffer | string) => {
      stdout += chunk.toString();
    });
    child.stderr?.on('data', (chunk: Buffer | string) => {
      stderr += chunk.toString();
    });

    child.on('error', (error) => {
      clearTimeout(timer);
      resolve({
        exitCode: -1,
        stdout,
        stderr: stderr ? `${stderr}\n${error.message}` : error.message,
        durationMs: Date.now() - startedAt,
      });
    });

    child.on('close', (code, signal) => {
      clearTimeout(timer);
      let finalStderr = stderr;
      if (timedOut) {
        const message = `Command timed out after ${timeoutSeconds}s`;
        finalStderr = finalStderr ? `${finalStderr}\n${message}` : message;
      }
      const exitCode = timedOut
        ? (code ?? 124)
        : (code ?? (signal ? 1 : 0));
      resolve({
        exitCode,
        stdout,
        stderr: finalStderr,
        durationMs: Date.now() - startedAt,
      });
    });
  });
}

/**
 * Lightweight in-process cron scheduler. It does not persist state: the
 * control plane is the source of truth and re-syncs tasks on every heartbeat.
 */
export class TaskScheduler {
  private readonly onRunComplete: (report: ReportTaskRunRequest) => Promise<void>;
  private readonly intervalMs: number;
  private readonly tasks = new Map<string, ScheduledTaskSpec>();
  private readonly lastRunMinute = new Map<string, string>();
  private readonly running = new Set<string>();
  private timer?: ReturnType<typeof setInterval>;
  private ticking = false;

  constructor(options: TaskSchedulerOptions) {
    this.onRunComplete = options.onRunComplete;
    this.intervalMs = options.intervalMs ?? DEFAULT_INTERVAL_MS;
  }

  /** Replace the in-memory schedule with the latest heartbeat payload. */
  syncTasks(tasks: ScheduledTaskSpec[]): void {
    this.tasks.clear();
    for (const task of tasks) {
      if (
        !task ||
        typeof task.id !== 'string' ||
        typeof task.command !== 'string' ||
        typeof task.scheduleCron !== 'string' ||
        task.scheduleCron.trim().length === 0
      ) {
        continue;
      }
      this.tasks.set(task.id, task);
    }
  }

  /** Number of tasks currently loaded (useful for logging and tests). */
  get size(): number {
    return this.tasks.size;
  }

  /**
   * Match every synced task against the supplied minute and run the ones that
   * are due. Safe to call repeatedly: a task runs at most once per minute and
   * never re-enters while an earlier invocation is still running.
   */
  async tick(now: Date = new Date()): Promise<void> {
    if (this.ticking) return;
    this.ticking = true;
    try {
      const key = minuteKey(now);
      const jobs: Array<Promise<void>> = [];

      for (const task of this.tasks.values()) {
        if (task.enabled === false) continue;
        if (!matchesCron(task.scheduleCron, now)) continue;
        if (this.running.has(task.id)) continue;
        if (this.lastRunMinute.get(task.id) === key) continue;

        this.lastRunMinute.set(task.id, key);
        this.running.add(task.id);
        jobs.push(this.execute(task));
      }

      if (jobs.length > 0) {
        await Promise.all(jobs);
      }
    } finally {
      this.ticking = false;
    }
  }

  private async execute(task: ScheduledTaskSpec): Promise<void> {
    let outcome: RunOutcome;
    try {
      outcome = await runCommand(task);
    } catch (error) {
      outcome = {
        exitCode: -1,
        stdout: '',
        stderr: errorText(error),
        durationMs: 0,
      };
    } finally {
      this.running.delete(task.id);
    }

    const report: ReportTaskRunRequest = {
      taskId: task.id,
      trigger: 'cron',
      status: outcome.exitCode === 0 ? 'success' : 'failed',
      exitCode: outcome.exitCode,
      stdout: outcome.stdout,
      stderr: outcome.stderr,
      durationMs: outcome.durationMs,
    };

    try {
      await this.onRunComplete(report);
    } catch (error) {
      console.error(
        `[tarmac-agent] failed to report task ${task.id}: ${errorText(error)}`,
      );
    }
  }

  start(): void {
    if (this.timer !== undefined) return;
    this.timer = setInterval(() => {
      void this.tick();
    }, this.intervalMs);
    if (typeof this.timer.unref === 'function') this.timer.unref();
  }

  stop(): void {
    if (this.timer === undefined) return;
    clearInterval(this.timer);
    this.timer = undefined;
  }
}
