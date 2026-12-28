import { spawn } from 'node:child_process';
import { mkdir, writeFile, chmod } from 'node:fs/promises';
import { dirname } from 'node:path';
import { Buffer } from 'node:buffer';
import { Hono } from 'hono';
import type { Context } from 'hono';
import {
  AgentDeployServiceRequestSchema,
  AgentExecRequestSchema,
  AgentFsPushRequestSchema,
  AgentSelfUpdateRequestSchema,
  AgentServiceActionRequestSchema,
  TARMAC_VERSION,
  verifyTicket,
  type AgentExecRequest,
  type AgentSelfUpdateRequest,
  type PerformanceProfile,
  type TokenAction,
} from '@tarmac/shared';
import {
  collectMetrics,
  detectAccessEndpoints,
  getCapabilities,
  listListeningPorts,
} from './collector.ts';
import type { ServiceSupervisor } from './supervisor.ts';
import { scheduleAgentSelfUpdate } from './updater.ts';

export interface AgentServerConfig {
  deviceId: string;
  signingSecret: string;
  profile: PerformanceProfile;
  bind?: string;
  port?: number;
  directUrl?: string;
  supervisor?: ServiceSupervisor;
  onSelfUpdate?: (req: AgentSelfUpdateRequest) => Promise<unknown>;
}

export interface ExecResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  durationMs: number;
}

const seenTickets = new Map<string, number>();

function pruneSeenTickets(nowEpochSeconds: number): void {
  for (const [jti, exp] of seenTickets) {
    if (exp < nowEpochSeconds) seenTickets.delete(jti);
  }
}

function resolveBind(config: AgentServerConfig): string {
  return config.bind ?? process.env.AGENT_BIND ?? '0.0.0.0';
}

function resolvePort(config: AgentServerConfig): number {
  if (config.port !== undefined) return config.port;
  const fromEnv = Number(process.env.AGENT_PORT ?? process.env.TARMAC_AGENT_PORT ?? '');
  return Number.isInteger(fromEnv) && fromEnv > 0 ? fromEnv : 8788;
}

export function executeCommand(request: AgentExecRequest): Promise<ExecResult> {
  return new Promise((resolve) => {
    const startedAt = Date.now();
    const isWindows = process.platform === 'win32';
    const shell = isWindows ? 'powershell' : 'sh';
    const args = isWindows
      ? ['-NoProfile', '-NonInteractive', '-Command', request.command]
      : ['-c', request.command];

    let stdout = '';
    let stderr = '';
    let timedOut = false;

    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(shell, args, {
        cwd: request.cwd && request.cwd.length > 0 ? request.cwd : undefined,
        env: { ...process.env, ...request.env },
        windowsHide: true,
      });
    } catch (error) {
      resolve({
        exitCode: -1,
        stdout,
        stderr: error instanceof Error ? error.message : String(error),
        durationMs: Date.now() - startedAt,
      });
      return;
    }

    const timer = setTimeout(
      () => {
        timedOut = true;
        try {
          child.kill(isWindows ? undefined : 'SIGKILL');
        } catch {
          // ignore
        }
      },
      Math.max(1, request.timeoutSeconds) * 1000,
    );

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
        const message = `Command timed out after ${request.timeoutSeconds}s`;
        finalStderr = finalStderr ? `${finalStderr}\n${message}` : message;
      }
      const exitCode = timedOut ? (code ?? 124) : (code ?? (signal ? 1 : 0));
      resolve({
        exitCode,
        stdout,
        stderr: finalStderr,
        durationMs: Date.now() - startedAt,
      });
    });
  });
}

export function createAgentApp(config: AgentServerConfig): Hono {
  const app = new Hono();

  async function authenticate(c: Context, allowed: TokenAction[]): Promise<Response | null> {
    const ticket = c.req.header('X-Tarmac-Ticket');
    if (!ticket) {
      return c.json({ error: 'Missing X-Tarmac-Ticket header' }, 401);
    }

    let payload;
    try {
      payload = await verifyTicket(ticket, config.signingSecret);
    } catch (error) {
      return c.json(
        { error: error instanceof Error ? error.message : 'Invalid ticket' },
        401,
      );
    }

    if (payload.deviceId !== config.deviceId) {
      return c.json({ error: 'Ticket device mismatch' }, 403);
    }

    if (!allowed.includes(payload.action)) {
      return c.json(
        { error: `Ticket action "${payload.action}" is not permitted for this endpoint` },
        403,
      );
    }

    const now = Math.floor(Date.now() / 1000);
    pruneSeenTickets(now);
    if (seenTickets.has(payload.jti)) {
      return c.json({ error: 'Ticket already used (replay detected)' }, 409);
    }
    seenTickets.set(payload.jti, payload.exp);

    return null;
  }

  app.get('/health', (c) =>
    c.json({
      ok: true,
      deviceId: config.deviceId,
      profile: config.profile,
      version: TARMAC_VERSION,
      supportsSelfUpdate: true,
    }),
  );

  app.get('/info', async (c) => {
    const denied = await authenticate(c, ['read', 'admin']);
    if (denied) return denied;

    const metrics = await collectMetrics();
    return c.json({
      deviceId: config.deviceId,
      agentVersion: TARMAC_VERSION,
      profile: config.profile,
      metrics,
      capabilities: getCapabilities(),
      ports: listListeningPorts(),
      accessEndpoints: detectAccessEndpoints({
        port: resolvePort(config),
        directUrl: config.directUrl,
      }),
    });
  });

  app.get('/ports', async (c) => {
    const denied = await authenticate(c, ['read', 'admin']);
    if (denied) return denied;

    return c.json({ deviceId: config.deviceId, ports: listListeningPorts() });
  });

  app.post('/exec', async (c) => {
    const denied = await authenticate(c, ['exec', 'task', 'admin']);
    if (denied) return denied;

    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch {
      return c.json({ error: 'Invalid JSON body' }, 400);
    }

    const parsed = AgentExecRequestSchema.safeParse(raw);
    if (!parsed.success) {
      return c.json(
        { error: 'Invalid exec request', details: parsed.error.flatten() },
        400,
      );
    }

    const result = await executeCommand(parsed.data);
    return c.json(result);
  });

  const supervisor = config.supervisor;

  const supervisorUnavailable = (c: Context) =>
    c.json({ error: 'Service supervisor is not available' }, 503);

  async function readJsonBody(c: Context): Promise<{ ok: true; value: unknown } | { ok: false }> {
    try {
      return { ok: true, value: await c.req.json() };
    } catch {
      return { ok: false };
    }
  }

  app.post('/services/deploy', async (c) => {
    const denied = await authenticate(c, ['deploy', 'admin']);
    if (denied) return denied;
    if (!supervisor) return supervisorUnavailable(c);

    const body = await readJsonBody(c);
    if (!body.ok) return c.json({ error: 'Invalid JSON body' }, 400);

    const parsed = AgentDeployServiceRequestSchema.safeParse(body.value);
    if (!parsed.success) {
      return c.json(
        { error: 'Invalid deploy request', details: parsed.error.flatten() },
        400,
      );
    }

    try {
      const service = await supervisor.deploy(parsed.data);
      return c.json({ ok: true, service });
    } catch (error) {
      return c.json(
        { error: error instanceof Error ? error.message : String(error) },
        500,
      );
    }
  });

  app.post('/services/:name/action', async (c) => {
    const denied = await authenticate(c, ['restart', 'deploy', 'admin']);
    if (denied) return denied;
    if (!supervisor) return supervisorUnavailable(c);

    const body = await readJsonBody(c);
    if (!body.ok) return c.json({ error: 'Invalid JSON body' }, 400);

    const parsed = AgentServiceActionRequestSchema.safeParse(body.value);
    if (!parsed.success) {
      return c.json(
        { error: 'Invalid action request', details: parsed.error.flatten() },
        400,
      );
    }

    try {
      const service = await supervisor.action(c.req.param('name'), parsed.data.action);
      return c.json({ ok: true, service });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const status = message.startsWith('Service not found') ? 404 : 500;
      return c.json({ error: message }, status);
    }
  });

  app.delete('/services/:name', async (c) => {
    const denied = await authenticate(c, ['deploy', 'admin']);
    if (denied) return denied;
    if (!supervisor) return supervisorUnavailable(c);

    try {
      const removed = await supervisor.remove(c.req.param('name'));
      if (!removed) return c.json({ error: 'Service not found' }, 404);
      return c.json({ ok: true });
    } catch (error) {
      return c.json(
        { error: error instanceof Error ? error.message : String(error) },
        500,
      );
    }
  });

  app.get('/services/:name/logs', async (c) => {
    const denied = await authenticate(c, ['read', 'deploy', 'admin']);
    if (denied) return denied;
    if (!supervisor) return supervisorUnavailable(c);

    const tailRaw = Number(c.req.query('tail') ?? '200');
    const tail = Number.isFinite(tailRaw)
      ? Math.max(1, Math.min(1000, Math.trunc(tailRaw)))
      : 200;
    try {
      const result = await supervisor.getLogs(c.req.param('name'), tail);
      return c.json(result);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const status = message.startsWith('Service not found') ? 404 : 500;
      return c.json({ error: message }, status);
    }
  });

  app.post('/fs/push', async (c) => {
    const denied = await authenticate(c, ['fs', 'admin']);
    if (denied) return denied;

    const body = await readJsonBody(c);
    if (!body.ok) return c.json({ error: 'Invalid JSON body' }, 400);

    const parsed = AgentFsPushRequestSchema.safeParse(body.value);
    if (!parsed.success) {
      return c.json(
        { error: 'Invalid fs push request', details: parsed.error.flatten() },
        400,
      );
    }

    try {
      const data = Buffer.from(parsed.data.contentBase64, 'base64');
      const target = parsed.data.remotePath;
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, data);
      if (parsed.data.mode !== undefined) {
        await chmod(target, parsed.data.mode);
      }
      return c.json({ ok: true, remotePath: target, bytesWritten: data.byteLength });
    } catch (error) {
      return c.json(
        { error: error instanceof Error ? error.message : String(error) },
        500,
      );
    }
  });

  app.post('/self-update', async (c) => {
    const denied = await authenticate(c, ['admin']);
    if (denied) return denied;

    const raw = await c.req.text();
    let parsedBody: unknown = {};
    if (raw.trim().length > 0) {
      try {
        parsedBody = JSON.parse(raw);
      } catch {
        return c.json({ error: 'Invalid JSON body' }, 400);
      }
    }

    const parsed = AgentSelfUpdateRequestSchema.safeParse(parsedBody);
    if (!parsed.success) {
      return c.json(
        { error: 'Invalid self-update request', details: parsed.error.flatten() },
        400,
      );
    }

    try {
      const handler = config.onSelfUpdate ?? ((req) => scheduleAgentSelfUpdate(req));
      const result = await handler(parsed.data);
      return c.json(result);
    } catch (error) {
      return c.json(
        { error: error instanceof Error ? error.message : String(error) },
        500,
      );
    }
  });

  return app;
}

export function startAgentServer(config: AgentServerConfig) {
  const app = createAgentApp(config);
  const port = resolvePort(config);
  const hostname = resolveBind(config);
  return Bun.serve({
    port,
    hostname,
    fetch: app.fetch,
    idleTimeout: 255,
    maxRequestBodySize: 256 * 1024 * 1024,
  });
}
