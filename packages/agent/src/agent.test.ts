import { describe, expect, test } from 'bun:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  TARMAC_VERSION,
  signTicket,
  type ReportTaskRunRequest,
  type TokenAction,
} from '@tarmac/shared';
import {
  collectHardwareInfo,
  collectMetrics,
  detectAccessEndpoints,
  getCapabilities,
  listListeningPorts,
  parseLinuxCpuInfo,
  parseNvidiaSmiOutput,
  parseSsOutput,
  parseUnixDiskOutput,
  parseWindowsHardwareOutput,
  parseWindowsNetstatOutput,
} from './collector.ts';
import { TaskScheduler, type ScheduledTaskSpec } from './scheduler.ts';
import { createAgentApp } from './server.ts';
import { ServiceSupervisor, type ServiceSupervisorEvent } from './supervisor.ts';
import {
  WINDOWS_UPGRADE_TASK_NAME,
  buildWindowsDetachedLauncherCommand,
  buildWindowsSwapScript,
  resolveExtraCleanupDir,
} from './updater.ts';

async function waitFor(
  predicate: () => boolean | Promise<boolean>,
  timeoutMs = 10_000,
  intervalMs = 50,
): Promise<boolean> {
  const startedAt = Date.now();
  for (;;) {
    if (await predicate()) return true;
    if (Date.now() - startedAt > timeoutMs) return false;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}

async function killProcessTree(pid: number): Promise<void> {
  if (process.platform === 'win32') {
    await new Promise<void>((resolve) => {
      const proc = Bun.spawn({
        cmd: ['taskkill', '/PID', String(pid), '/T', '/F'],
        stdout: 'ignore',
        stderr: 'ignore',
      });
      void proc.exited.then(() => resolve());
    });
    return;
  }
  try {
    process.kill(pid, 'SIGKILL');
  } catch {
    // already gone
  }
}

function liveServiceCommand(): string {
  return `bun -e "console.log('hello-svc'); setInterval(() => {}, 1000)"`;
}

const SIGNING_SECRET = 'agent-test-secret';
const DEVICE_ID = 'dev_test';

let jtiCounter = 0;

async function makeTicket(
  action: TokenAction,
  overrides: { deviceId?: string; secret?: string; exp?: number } = {},
): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  jtiCounter += 1;
  return signTicket(
    {
      jti: `jti_${Date.now()}_${jtiCounter}`,
      deviceId: overrides.deviceId ?? DEVICE_ID,
      tokenId: 'tok_test',
      action,
      iat: now - 5,
      exp: overrides.exp ?? now + 60,
    },
    overrides.secret ?? SIGNING_SECRET,
  );
}

function createTestApp() {
  return createAgentApp({
    deviceId: DEVICE_ID,
    signingSecret: SIGNING_SECRET,
    profile: 'standard',
    port: 8788,
  });
}

describe('collector', () => {
  test('collects metrics without throwing', async () => {
    const metrics = await collectMetrics(0);
    expect(metrics.cpuPercent).toBeGreaterThanOrEqual(0);
    expect(metrics.cpuPercent).toBeLessThanOrEqual(100);
    expect(metrics.memoryTotalBytes).toBeGreaterThan(0);
    expect(metrics.memoryUsedBytes).toBeGreaterThanOrEqual(0);
    expect(metrics.memoryPercent).toBeGreaterThanOrEqual(0);
    expect(metrics.memoryPercent).toBeLessThanOrEqual(100);
    expect(Array.isArray(metrics.disks)).toBe(true);
    expect(typeof metrics.collectedAt).toBe('string');
  }, 15_000);

  test('detects runtime capabilities', () => {
    const capabilities = getCapabilities();
    expect(Array.isArray(capabilities)).toBe(true);
    expect(capabilities.length).toBeGreaterThan(0);
    for (const capability of capabilities) {
      expect(typeof capability.name).toBe('string');
      expect(typeof capability.available).toBe('boolean');
    }
  });

  test('lists ports and access endpoints without throwing', () => {
    const ports = listListeningPorts();
    expect(Array.isArray(ports)).toBe(true);
    for (const port of ports) {
      expect(port.port).toBeGreaterThan(0);
      expect(port.port).toBeLessThanOrEqual(65535);
    }
    const endpoints = detectAccessEndpoints({ port: 8788 });
    expect(Array.isArray(endpoints)).toBe(true);
    expect(endpoints.some((endpoint) => endpoint.label === 'local')).toBe(true);
  });

  test('parses windows netstat output', () => {
    const output = [
      '  Proto  Local Address          Foreign Address        State           PID',
      '  TCP    0.0.0.0:135            0.0.0.0:0              LISTENING       1234',
      '  TCP    127.0.0.1:3000         0.0.0.0:0              LISTENING       5678',
      '  TCP    10.0.0.5:5000          10.0.0.9:443           ESTABLISHED     9999',
    ].join('\r\n');
    const ports = parseWindowsNetstatOutput(output);
    expect(ports.map((entry) => entry.port)).toEqual([135, 3000]);
    expect(ports[1]?.pid).toBe(5678);
  });

  test('parses ss output', () => {
    const output = [
      'Netid State  Recv-Q Send-Q Local Address:Port Peer Address:Port Process',
      'tcp   LISTEN 0      128    0.0.0.0:22         0.0.0.0:*     users:(("sshd",pid=123,fd=3))',
      'udp   UNCONN 0      0      0.0.0.0:68         0.0.0.0:*     users:(("dhclient",pid=456,fd=6))',
    ].join('\n');
    const ports = parseSsOutput(output);
    expect(ports.map((entry) => entry.port)).toEqual([22, 68]);
    const tcp = ports.find((entry) => entry.port === 22);
    expect(tcp?.processName).toBe('sshd');
    expect(tcp?.pid).toBe(123);
  });

  test('parses nvidia-smi output for multiple GPUs', () => {
    const output = [
      '0, NVIDIA GeForce RTX 3090, 24576, 1024, 23552, 15, 48',
      '1, NVIDIA A100-SXM4-40GB, 40960, 20000, 20960, 87, 62',
    ].join('\n');
    const gpus = parseNvidiaSmiOutput(output);
    expect(gpus).toHaveLength(2);
    expect(gpus[0]).toEqual({
      index: 0,
      name: 'NVIDIA GeForce RTX 3090',
      memoryTotalMb: 24576,
      memoryUsedMb: 1024,
      memoryFreeMb: 23552,
      utilizationPercent: 15,
      temperatureC: 48,
    });
    expect(gpus[1]?.index).toBe(1);
    expect(gpus[1]?.name).toBe('NVIDIA A100-SXM4-40GB');
    expect(gpus[1]?.utilizationPercent).toBe(87);
    expect(gpus[1]?.temperatureC).toBe(62);
  });

  test('parses empty nvidia-smi output', () => {
    expect(parseNvidiaSmiOutput('')).toEqual([]);
    expect(parseNvidiaSmiOutput('  \n \r\n')).toEqual([]);
  });

  test('parses UTF-8 Windows hardware info without mojibake', () => {
    const parsed = parseWindowsHardwareOutput(
      '\uFEFFMicrosoft Windows 11 专业版|ASUS To be filled by O.E.M.|Maxsun MS-Terminator B760M D4|12th Gen Intel(R) Core(TM) i5-12600KF',
    );
    expect(parsed.osPretty).toBe('Microsoft Windows 11 专业版');
    expect(parsed.machineModel).toBe('Maxsun MS-Terminator B760M D4');
    expect(parsed.cpuModel).toBe('12th Gen Intel(R) Core(TM) i5-12600KF');

    const parsedModel = parseWindowsHardwareOutput('Microsoft Windows 11 专业版|LENOVO 21CBCTO1WW||');
    expect(parsedModel.osPretty).toBe('Microsoft Windows 11 专业版');
    expect(parsedModel.machineModel).toBe('LENOVO 21CBCTO1WW');
    expect(parsedModel.cpuModel).toBeUndefined();

    const parsedNoBoard = parseWindowsHardwareOutput('Microsoft Windows 11 专业版|To be filled by O.E.M.|Default string|');
    expect(parsedNoBoard.machineModel).toBeUndefined();
  });

  test('filters virtual and docker overlayfs mounts from df -kPT output', () => {
    const output = [
      'Filesystem     Type     1024-blocks     Used Available Capacity Mounted on',
      'tmpfs          tmpfs        1561660     3752   1557908       1% /run',
      '/dev/nvme0n1p2 ext4       490048472 95849392 369232476      21% /',
      '/dev/nvme0n1p1 vfat         1098632     6288   1092344       1% /boot/efi',
      'overlay        overlay    490048472 95849392 369232476      21% /var/lib/docker/rootfs/overlayfs/fb149232b9cb1a4aff',
      '/dev/sda1      ext4      1000000000 100000000 900000000    10% /data',
    ].join('\n');
    const disks = parseUnixDiskOutput(output);
    expect(disks.map((d) => d.mount)).toEqual(['/', '/boot/efi', '/data']);
    expect(disks[0]?.fsType).toBe('ext4');
    expect(disks[1]?.fsType).toBe('vfat');
  });

  test('parses Linux /proc/cpuinfo fallback model', () => {
    const cpuinfo = [
      'processor\t: 0',
      'vendor_id\t: GenuineIntel',
      'model name\t: Intel(R) N100',
    ].join('\n');
    expect(parseLinuxCpuInfo(cpuinfo)).toBe('Intel(R) N100');
  });

  test('collects hardware OS caption without replacement characters', () => {
    const hw = collectHardwareInfo();
    if (hw.osPretty) {
      expect(hw.osPretty).not.toContain('\uFFFD');
    }
  });

  test('tolerates N/A fields in nvidia-smi output', () => {
    const output = [
      '0, NVIDIA GeForce GTX 1050, 4096, [N/A], [N/A], [N/A], [N/A]',
      '1, NVIDIA T4, [N/A], 0, [N/A], 0, 30',
    ].join('\n');
    const gpus = parseNvidiaSmiOutput(output);
    expect(gpus).toHaveLength(1);
    expect(gpus[0]).toEqual({
      index: 0,
      name: 'NVIDIA GeForce GTX 1050',
      memoryTotalMb: 4096,
      memoryUsedMb: 0,
      memoryFreeMb: 0,
    });
    expect(gpus[0]?.utilizationPercent).toBeUndefined();
    expect(gpus[0]?.temperatureC).toBeUndefined();
  });
});

describe('agent direct API', () => {
  test('health endpoint is unauthenticated', async () => {
    const app = createTestApp();
    const response = await app.request('/health');
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      ok: boolean;
      deviceId: string;
      profile: string;
    };
    expect(body.ok).toBe(true);
    expect(body.deviceId).toBe(DEVICE_ID);
    expect(body.profile).toBe('standard');
  });

  test('accepts a valid read ticket for /info', async () => {
    const app = createTestApp();
    const ticket = await makeTicket('read');
    const response = await app.request('/info', {
      headers: { 'X-Tarmac-Ticket': ticket },
    });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { deviceId: string };
    expect(body.deviceId).toBe(DEVICE_ID);
  });

  test('accepts a valid read ticket for /ports', async () => {
    const app = createTestApp();
    const ticket = await makeTicket('read');
    const response = await app.request('/ports', {
      headers: { 'X-Tarmac-Ticket': ticket },
    });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { ports: unknown[] };
    expect(Array.isArray(body.ports)).toBe(true);
  });

  test('rejects requests without a ticket', async () => {
    const app = createTestApp();
    const response = await app.request('/info');
    expect(response.status).toBe(401);
  });

  test('rejects an expired ticket', async () => {
    const app = createTestApp();
    const now = Math.floor(Date.now() / 1000);
    const ticket = await makeTicket('read', { exp: now - 30 });
    const response = await app.request('/info', {
      headers: { 'X-Tarmac-Ticket': ticket },
    });
    expect(response.status).toBe(401);
    const body = (await response.json()) as { error: string };
    expect(body.error.toLowerCase()).toContain('expired');
  });

  test('rejects a ticket with a wrong signature', async () => {
    const app = createTestApp();
    const ticket = await makeTicket('read', { secret: 'wrong-secret' });
    const response = await app.request('/info', {
      headers: { 'X-Tarmac-Ticket': ticket },
    });
    expect(response.status).toBe(401);
    const body = (await response.json()) as { error: string };
    expect(body.error.toLowerCase()).toContain('signature');
  });

  test('rejects a ticket for another device', async () => {
    const app = createTestApp();
    const ticket = await makeTicket('read', { deviceId: 'dev_other' });
    const response = await app.request('/info', {
      headers: { 'X-Tarmac-Ticket': ticket },
    });
    expect(response.status).toBe(403);
    const body = (await response.json()) as { error: string };
    expect(body.error.toLowerCase()).toContain('device');
  });

  test('rejects a ticket with insufficient action', async () => {
    const app = createTestApp();
    const ticket = await makeTicket('deploy');
    const response = await app.request('/info', {
      headers: { 'X-Tarmac-Ticket': ticket },
    });
    expect(response.status).toBe(403);
  });

  test('detects ticket replay', async () => {
    const app = createTestApp();
    const ticket = await makeTicket('read');
    const first = await app.request('/info', {
      headers: { 'X-Tarmac-Ticket': ticket },
    });
    expect(first.status).toBe(200);
    const second = await app.request('/info', {
      headers: { 'X-Tarmac-Ticket': ticket },
    });
    expect(second.status).toBe(409);
  });

  test('exec injects environment variables', async () => {
    const app = createTestApp();
    const ticket = await makeTicket('exec');
    const command =
      process.platform === 'win32'
        ? 'Write-Output $env:TARMAC_TEST_SECRET'
        : 'printf "%s" "$TARMAC_TEST_SECRET"';
    const response = await app.request('/exec', {
      method: 'POST',
      headers: {
        'X-Tarmac-Ticket': ticket,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        command,
        timeoutSeconds: 30,
        env: { TARMAC_TEST_SECRET: 'injected-secret-value' },
      }),
    });
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      exitCode: number;
      stdout: string;
      stderr: string;
      durationMs: number;
    };
    expect(body.exitCode).toBe(0);
    expect(body.stdout).toContain('injected-secret-value');
    expect(typeof body.durationMs).toBe('number');
  });

  test('exec rejects a read-only ticket', async () => {
    const app = createTestApp();
    const ticket = await makeTicket('read');
    const response = await app.request('/exec', {
      method: 'POST',
      headers: {
        'X-Tarmac-Ticket': ticket,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ command: 'echo hi' }),
    });
    expect(response.status).toBe(403);
  });

  test('fs/push writes a decoded file through a valid ticket', async () => {
    const app = createTestApp();
    const ticket = await makeTicket('fs');
    const directory = await mkdtemp(join(tmpdir(), 'tarmac-fs-push-'));
    const remotePath = join(directory, 'nested', 'payload.txt');
    try {
      const content = 'hello-tarmac-fs-push';
      const response = await app.request('/fs/push', {
        method: 'POST',
        headers: {
          'X-Tarmac-Ticket': ticket,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          remotePath,
          contentBase64: Buffer.from(content, 'utf8').toString('base64'),
        }),
      });
      expect(response.status).toBe(200);
      const body = (await response.json()) as {
        ok: boolean;
        remotePath: string;
        bytesWritten: number;
      };
      expect(body.ok).toBe(true);
      expect(body.remotePath).toBe(remotePath);
      expect(body.bytesWritten).toBe(Buffer.byteLength(content));
      expect(await readFile(remotePath, 'utf8')).toBe(content);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  test('fs/push rejects a read-only ticket', async () => {
    const app = createTestApp();
    const ticket = await makeTicket('read');
    const response = await app.request('/fs/push', {
      method: 'POST',
      headers: {
        'X-Tarmac-Ticket': ticket,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ remotePath: 'x', contentBase64: '' }),
    });
    expect(response.status).toBe(403);
  });
});

describe('ServiceSupervisor', () => {
  test('deploys a live process and captures stdout logs', async () => {
    const stateDir = await mkdtemp(join(tmpdir(), 'tarmac-supervisor-'));
    const supervisor = new ServiceSupervisor({ stateDir, baseBackoffMs: 100 });
    try {
      const snapshot = await supervisor.deploy({
        name: 'svc-hello',
        runner: 'process',
        command: liveServiceCommand(),
        ports: [],
        env: {},
        autoRecover: false,
        maxRestarts: 0,
        alertOnDown: false,
        healthCheck: {
          type: 'process',
          intervalSeconds: 5,
          timeoutSeconds: 5,
          failureThreshold: 3,
        },
      });
      expect(snapshot.name).toBe('svc-hello');
      expect(typeof snapshot.pid).toBe('number');
      expect(snapshot.pid).toBeGreaterThan(0);

      const captured = await waitFor(async () => {
        const logs = await supervisor.getLogs('svc-hello', 50);
        return logs.text.includes('hello-svc');
      });
      expect(captured).toBe(true);
    } finally {
      await supervisor.shutdown();
      await rm(stateDir, { recursive: true, force: true });
    }
  });

  test('auto-recovers a crashed process with short backoff', async () => {
    const stateDir = await mkdtemp(join(tmpdir(), 'tarmac-supervisor-'));
    const events: ServiceSupervisorEvent[] = [];
    const supervisor = new ServiceSupervisor({
      stateDir,
      baseBackoffMs: 100,
      onEvent: (event) => {
        events.push(event);
      },
    });
    try {
      await supervisor.deploy({
        name: 'svc-recover',
        runner: 'process',
        command: liveServiceCommand(),
        ports: [],
        env: {},
        autoRecover: true,
        maxRestarts: 5,
        alertOnDown: true,
        healthCheck: {
          type: 'process',
          intervalSeconds: 5,
          timeoutSeconds: 5,
          failureThreshold: 3,
        },
      });

      await waitFor(async () => {
        const logs = await supervisor.getLogs('svc-recover', 50);
        return logs.text.includes('hello-svc');
      });

      const first = supervisor.listSnapshots().find((entry) => entry.name === 'svc-recover');
      expect(first?.pid).toBeDefined();
      await killProcessTree(first!.pid!);

      const restarted = await waitFor(() => {
        const current = supervisor
          .listSnapshots()
          .find((entry) => entry.name === 'svc-recover');
        return (
          current !== undefined &&
          current.restartCount >= 1 &&
          current.pid !== undefined &&
          current.pid !== first!.pid
        );
      }, 15_000);
      expect(restarted).toBe(true);

      const recovered = await waitFor(
        () => events.some((event) => event.type === 'service.recovered'),
        10_000,
      );
      expect(recovered).toBe(true);
    } finally {
      await supervisor.shutdown();
      await rm(stateDir, { recursive: true, force: true });
    }
  });

  test('reconciles desired process services, strips env on disk, falls back to disk logs, and resets restartCount after healthy uptime', async () => {
    const stateDir = await mkdtemp(join(tmpdir(), 'tarmac-rehydrate-'));
    const supervisor = new ServiceSupervisor({
      stateDir,
      baseBackoffMs: 100,
      healthyResetMs: 250,
    });
    try {
      const summary1 = await supervisor.reconcileDesiredServices([
        {
          name: 'svc-rehydrate',
          runner: 'process',
          command: `bun -e "console.log('secret=' + (process.env.TOP_SECRET || '')); setInterval(() => {}, 1000)"`,
          ports: [],
          env: { TOP_SECRET: 'never-write-to-disk' },
          autoRecover: true,
          maxRestarts: 5,
          alertOnDown: true,
          healthCheck: {
            type: 'process',
            intervalSeconds: 1,
            timeoutSeconds: 2,
            failureThreshold: 1,
          },
        },
      ]);
      expect(summary1.deployed).toEqual(['svc-rehydrate']);
      expect(summary1.failed).toEqual([]);

      await waitFor(async () => {
        const logs = await supervisor.getLogs('svc-rehydrate', 20);
        return logs.text.includes('secret=never-write-to-disk');
      });

      // Verify decrypted env is NEVER persisted to services.json
      const persisted = await readFile(join(stateDir, 'services.json'), 'utf8');
      expect(persisted).not.toContain('never-write-to-disk');

      // Second reconcile skips already-running service
      const summary2 = await supervisor.reconcileDesiredServices([
        {
          name: 'svc-rehydrate',
          runner: 'process',
          command: liveServiceCommand(),
          ports: [],
          env: {},
          autoRecover: true,
          maxRestarts: 5,
          alertOnDown: true,
          healthCheck: {
            type: 'process',
            intervalSeconds: 1,
            timeoutSeconds: 2,
            failureThreshold: 1,
          },
        },
      ]);
      expect(summary2.skipped).toEqual(['svc-rehydrate']);
      expect(summary2.deployed).toEqual([]);

      // Trigger one crash/recovery and confirm restartCount resets after healthyResetMs
      const before = supervisor.listSnapshots().find((s) => s.name === 'svc-rehydrate');
      await killProcessTree(before!.pid!);
      const restarted = await waitFor(() => {
        const curr = supervisor.listSnapshots().find((s) => s.name === 'svc-rehydrate');
        return curr !== undefined && curr.restartCount >= 1 && curr.healthStatus === 'healthy';
      }, 15_000);
      expect(restarted).toBe(true);

      const resetDone = await waitFor(() => {
        const curr = supervisor.listSnapshots().find((s) => s.name === 'svc-rehydrate');
        return curr !== undefined && curr.restartCount === 0 && curr.healthStatus === 'healthy';
      }, 5_000);
      expect(resetDone).toBe(true);
    } finally {
      await supervisor.shutdown();
    }

    // Fresh supervisor instance after restart can still read persisted disk logs
    const freshSupervisor = new ServiceSupervisor({ stateDir });
    const diskLogs = await freshSupervisor.getLogs('svc-rehydrate', 20);
    expect(diskLogs.text).toContain('secret=never-write-to-disk');
    await rm(stateDir, { recursive: true, force: true });
  }, 20_000);

  test('emits service.down without restarting when autoRecover is false', async () => {
    const stateDir = await mkdtemp(join(tmpdir(), 'tarmac-supervisor-'));
    const events: ServiceSupervisorEvent[] = [];
    const supervisor = new ServiceSupervisor({
      stateDir,
      baseBackoffMs: 100,
      onEvent: (event) => {
        events.push(event);
      },
    });
    try {
      await supervisor.deploy({
        name: 'svc-crash',
        runner: 'process',
        command: `bun -e "console.log('bye-svc')"`,
        ports: [],
        env: {},
        autoRecover: false,
        maxRestarts: 0,
        alertOnDown: true,
        healthCheck: {
          type: 'process',
          intervalSeconds: 5,
          timeoutSeconds: 5,
          failureThreshold: 3,
        },
      });

      const gotDown = await waitFor(
        () => events.some((event) => event.type === 'service.down'),
        15_000,
      );
      expect(gotDown).toBe(true);
      expect(events.some((event) => event.type === 'service.recovered')).toBe(false);

      const snapshot = supervisor.listSnapshots().find((entry) => entry.name === 'svc-crash');
      expect(snapshot?.restartCount).toBe(0);
      expect(await supervisor.action('svc-crash', 'stop')).toBeDefined();
    } finally {
      await supervisor.shutdown();
      await rm(stateDir, { recursive: true, force: true });
    }
  });

  test('does not emit service.recovered when process crashes immediately on retry', async () => {
    const stateDir = await mkdtemp(join(tmpdir(), 'tarmac-supervisor-'));
    const events: ServiceSupervisorEvent[] = [];
    const supervisor = new ServiceSupervisor({
      stateDir,
      baseBackoffMs: 50,
      recoveryStabilityMs: 1200,
      onEvent: (event) => {
        events.push(event);
      },
    });
    try {
      await supervisor.deploy({
        name: 'svc-flap',
        runner: 'process',
        command: `bun -e "process.exit(1)"`,
        ports: [],
        env: {},
        autoRecover: true,
        maxRestarts: 3,
        alertOnDown: true,
        healthCheck: {
          type: 'process',
          intervalSeconds: 1,
          timeoutSeconds: 2,
          failureThreshold: 1,
        },
      });

      const exhausted = await waitFor(
        () => events.some((event) => event.type === 'service.recover_exhausted'),
        15_000,
      );
      expect(exhausted).toBe(true);
      expect(events.filter((event) => event.type === 'service.recover_exhausted')).toHaveLength(1);
      expect(events.filter((event) => event.type === 'service.recovered')).toHaveLength(0);
    } finally {
      await supervisor.shutdown();
      await rm(stateDir, { recursive: true, force: true });
    }
  });

  test('cleanly releases listening port across restart and stop', async () => {
    const probe = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response('x') });
    const port = probe.port;
    probe.stop(true);
    if (!port) throw new Error('Failed to allocate ephemeral port');

    const stateDir = await mkdtemp(join(tmpdir(), 'tarmac-supervisor-'));
    const supervisor = new ServiceSupervisor({
      stateDir,
      baseBackoffMs: 100,
    });
    const url = `http://127.0.0.1:${port}/`;
    const command = `bun -e "Bun.serve({ hostname: '127.0.0.1', port: ${port}, fetch: () => new Response('ok:' + process.pid) }); console.log('listening')"`;
    try {
      await supervisor.deploy({
        name: 'svc-port',
        runner: 'process',
        command,
        ports: [port],
        env: {},
        autoRecover: true,
        maxRestarts: 3,
        alertOnDown: true,
        healthCheck: {
          type: 'process',
          intervalSeconds: 5,
          timeoutSeconds: 5,
          failureThreshold: 3,
        },
      });

      let bodyA = '';
      const upA = await waitFor(async () => {
        try {
          const res = await fetch(url);
          if (!res.ok) return false;
          bodyA = await res.text();
          return bodyA.startsWith('ok:');
        } catch {
          return false;
        }
      }, 10_000);
      expect(upA).toBe(true);

      await supervisor.action('svc-port', 'restart');

      let bodyB = '';
      const upB = await waitFor(async () => {
        try {
          const res = await fetch(url);
          if (!res.ok) return false;
          bodyB = await res.text();
          return bodyB.startsWith('ok:');
        } catch {
          return false;
        }
      }, 10_000);
      expect(upB).toBe(true);
      expect(bodyB).not.toBe(bodyA);
      const logs = await supervisor.getLogs('svc-port', 50);
      expect(logs.text).not.toContain('EADDRINUSE');

      await supervisor.action('svc-port', 'stop');
      const down = await waitFor(async () => {
        try {
          await fetch(url);
          return false;
        } catch {
          return true;
        }
      }, 5_000);
      expect(down).toBe(true);
    } finally {
      await supervisor.shutdown();
      await rm(stateDir, { recursive: true, force: true });
    }
  }, 20_000);
});

describe('TaskScheduler', () => {
  function cronCommand(): string {
    return process.platform === 'win32' ? "Write-Output 'cron-ok'" : "printf 'cron-ok'";
  }

  test('runs a matching cron task and reports completion once per minute', async () => {
    const reports: ReportTaskRunRequest[] = [];
    const scheduler = new TaskScheduler({
      onRunComplete: async (report) => {
        reports.push(report);
      },
    });

    const task: ScheduledTaskSpec = {
      id: 'tsk_cron',
      name: 'cron-test',
      command: cronCommand(),
      scheduleCron: '30 12 * * *',
      timeoutSeconds: 30,
      enabled: true,
    };
    scheduler.syncTasks([task]);

    const when = new Date(2024, 0, 1, 12, 30, 0);
    try {
      await scheduler.tick(when);
      expect(reports.length).toBe(1);
      const report = reports[0]!;
      expect(report.taskId).toBe('tsk_cron');
      expect(report.trigger).toBe('cron');
      expect(report.status).toBe('success');
      expect(report.exitCode).toBe(0);
      expect(report.stdout).toContain('cron-ok');
      expect(report.durationMs).toBeGreaterThanOrEqual(0);

      await scheduler.tick(when);
      expect(reports.length).toBe(1);
    } finally {
      scheduler.stop();
    }
  });

  test('skips tasks that do not match the current minute', async () => {
    const reports: ReportTaskRunRequest[] = [];
    const scheduler = new TaskScheduler({
      onRunComplete: async (report) => {
        reports.push(report);
      },
    });
    scheduler.syncTasks([
      {
        id: 'tsk_off',
        command: cronCommand(),
        scheduleCron: '30 12 * * *',
        timeoutSeconds: 30,
        enabled: true,
      },
    ]);

    try {
      await scheduler.tick(new Date(2024, 0, 1, 12, 31, 0));
      expect(reports.length).toBe(0);
    } finally {
      scheduler.stop();
    }
  });
});

describe('agent self-update HTTP endpoint', () => {
  test('exposes version on /health and restricts /self-update to admin ticket', async () => {
    const calls: Array<{ targetVersion: string; downloadUrl?: string }> = [];
    const customApp = createAgentApp({
      deviceId: DEVICE_ID,
      signingSecret: SIGNING_SECRET,
      profile: 'standard',
      port: 8788,
      onSelfUpdate: async (req) => {
        calls.push(req);
        return {
          ok: true,
          scheduled: true,
          targetPath: '/opt/tarmac-agent/tarmac-agent',
          targetVersion: req.targetVersion,
        };
      },
    });

    const health = await customApp.request('http://localhost/health');
    expect(health.status).toBe(200);
    expect(await health.json()).toMatchObject({
      ok: true,
      version: TARMAC_VERSION,
      supportsSelfUpdate: true,
    });

    const readTicket = await makeTicket('read');
    const denied = await customApp.request('http://localhost/self-update', {
      method: 'POST',
      headers: {
        'X-Tarmac-Ticket': readTicket,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ targetVersion: '0.2.2' }),
    });
    expect(denied.status).toBe(403);

    const adminTicket = await makeTicket('admin');
    const okRes = await customApp.request('http://localhost/self-update', {
      method: 'POST',
      headers: {
        'X-Tarmac-Ticket': adminTicket,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ targetVersion: '0.2.3' }),
    });
    expect(okRes.status).toBe(200);
    expect(calls).toEqual([{ targetVersion: '0.2.3' }]);
  });

  test('builds isolated Windows swap script with path normalization, logging, wait, and cleanup', () => {
    const script = buildWindowsSwapScript(
      'C:/Users/Public/tarmac-upgrade-123/tarmac-agent.exe',
      'C:\\Program Files\\Tarmac Agent\\tarmac-agent.exe',
      4242,
      'C:/Temp/tarmac-agent-upgrade-abc',
      'C:/Users/Public/tarmac-upgrade-123',
    );
    expect(script).toContain("$Staged = 'C:\\Users\\Public\\tarmac-upgrade-123\\tarmac-agent.exe'");
    expect(script).toContain("$Target = 'C:\\Program Files\\Tarmac Agent\\tarmac-agent.exe'");
    expect(script).toContain("$StageRoot = 'C:\\Temp\\tarmac-agent-upgrade-abc'");
    expect(script).toContain("$ExtraCleanupDir = 'C:\\Users\\Public\\tarmac-upgrade-123'");
    expect(script).toContain(`$UpgradeTaskName = '${WINDOWS_UPGRADE_TASK_NAME}'`);
    expect(script).toContain('upgrade.log');
    expect(script).toContain("Stop-ScheduledTask -TaskName 'TarmacAgent'");
    expect(script).toContain("$CurrentTask.State -ne 'Running'");
    expect(script).toContain("Start-ScheduledTask -TaskName 'TarmacAgent'");
    expect(script).toContain('Unregister-ScheduledTask -TaskName $UpgradeTaskName');
    expect(script).toContain('Remove-Item -LiteralPath $ExtraCleanupDir');

    expect(
      resolveExtraCleanupDir(
        'C:/Users/Public/tarmac-upgrade-123/tarmac-agent.exe',
        'C:\\Temp\\tarmac-agent-upgrade-abc',
      ),
    ).toBe('C:/Users/Public/tarmac-upgrade-123');
    expect(
      resolveExtraCleanupDir(
        'C:\\Temp\\tarmac-agent-upgrade-abc\\extracted\\tarmac-agent.exe',
        'C:\\Temp\\tarmac-agent-upgrade-abc',
      ),
    ).toBeUndefined();
  });

  test('builds Windows one-shot task launcher handling SYSTEM, S4U/Highest, fallback, and quoting', () => {
    const cmd = buildWindowsDetachedLauncherCommand("C:/Users/O'Brien/Temp/swap agent.ps1");
    expect(cmd).toContain(`$TaskName = '${WINDOWS_UPGRADE_TASK_NAME}'`);
    expect(cmd).toContain("$ScriptPath = 'C:\\Users\\O''Brien\\Temp\\swap agent.ps1'");
    expect(cmd).toContain('NT AUTHORITY\\SYSTEM');
    expect(cmd).toContain('-LogonType ServiceAccount -RunLevel Highest');
    expect(cmd).toContain('-LogonType S4U -RunLevel Highest');
    expect(cmd).toContain(
      'Register-ScheduledTask -TaskName $TaskName -Action $Action -Settings $Settings -Force',
    );
    expect(cmd).toContain('Start-ScheduledTask -TaskName $TaskName');
  });
});
