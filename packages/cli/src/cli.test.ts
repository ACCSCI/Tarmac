import { describe, expect, test } from 'bun:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TARMAC_VERSION } from '@tarmac/shared';
import {
  parseArgs,
  parseDevicePathRef,
  parseDeviceServiceRef,
  parseSshAddress,
  resolveSshConnection,
  resolveWorkspaceProfileFlag,
} from './index.ts';
import {
  readConfig,
  resolveConfig,
  setDefaultProfile,
  upsertProfile,
  writeConfig,
} from './config.ts';
import {
  TarmacApiError,
  ensureNoProxyForDirectUrl,
  isPrivateOrTailscaleHost,
  resolveDeviceId,
  serviceActionWithFallback,
  shouldBypassProxyForUrl,
  upgradeDeviceTarget,
  type TarmacClient,
} from './client.ts';
import {
  classifyError,
  formatDeviceInspect,
  summarizeDevice,
  truncateTextOutput,
} from './disclosure.ts';
import { handleMcpMessage } from './mcp.ts';
import { getPromptCatalog, getPromptTopic, renderGuide } from './prompts.ts';
import { getSchema, renderCommandHelp, renderTopLevelHelp } from './schema.ts';

describe('parseArgs', () => {
  test('parses positionals, flags, and --json', () => {
    const parsed = parseArgs([
      'devices',
      'register',
      '--name',
      'web-01',
      '--os',
      'linux',
      '--profile',
      'full',
      '--json',
    ]);
    expect(parsed.positionals).toEqual(['devices', 'register']);
    expect(parsed.flags.name).toBe('web-01');
    expect(parsed.flags.os).toBe('linux');
    expect(parsed.flags.profile).toBe('full');
    expect(parsed.flags.json).toBe(true);
    expect(parsed.json).toBe(true);
    expect(parsed.command).toEqual([]);
  });

  test('captures the command after the -- separator', () => {
    const parsed = parseArgs([
      'exec',
      '--device',
      'dev_1',
      '--secret-ref',
      'app/a,app/b',
      '--timeout',
      '30',
      '--',
      'echo',
      'hello',
      'world',
    ]);
    expect(parsed.positionals).toEqual(['exec']);
    expect(parsed.flags.device).toBe('dev_1');
    expect(parsed.flags['secret-ref']).toBe('app/a,app/b');
    expect(parsed.flags.timeout).toBe('30');
    expect(parsed.command).toEqual(['echo', 'hello', 'world']);
    expect(parsed.json).toBe(false);
  });

  test('treats trailing bare flags as booleans', () => {
    const parsed = parseArgs(['tokens', 'create', '--admin', '--json']);
    expect(parsed.flags.admin).toBe(true);
    expect(parsed.flags.json).toBe(true);
  });

  test('keeps values that look like commands intact', () => {
    const parsed = parseArgs(['secrets', 'set', 'API_KEY', 'abc=123', '--scope', 'app/api']);
    expect(parsed.positionals).toEqual(['secrets', 'set', 'API_KEY', 'abc=123']);
    expect(parsed.flags.scope).toBe('app/api');
  });

  test('parses services deploy flags', () => {
    const parsed = parseArgs([
      'services',
      'deploy',
      '--device',
      'dev_1',
      '--name',
      'web-api',
      '--runner',
      'process',
      '--cmd',
      'node server.js',
      '--cwd',
      '/srv/app',
      '--port',
      'auto',
      '--secret-ref',
      'prod/db,prod/cache',
      '--health-http',
      'http://127.0.0.1:8080/healthz',
      '--auto-recover',
      'false',
      '--alert-on-down',
      'true',
      '--max-restarts',
      '7',
      '--json',
    ]);
    expect(parsed.positionals).toEqual(['services', 'deploy']);
    expect(parsed.flags.device).toBe('dev_1');
    expect(parsed.flags.name).toBe('web-api');
    expect(parsed.flags.runner).toBe('process');
    expect(parsed.flags.cmd).toBe('node server.js');
    expect(parsed.flags.cwd).toBe('/srv/app');
    expect(parsed.flags.port).toBe('auto');
    expect(parsed.flags['secret-ref']).toBe('prod/db,prod/cache');
    expect(parsed.flags['health-http']).toBe('http://127.0.0.1:8080/healthz');
    expect(parsed.flags['auto-recover']).toBe('false');
    expect(parsed.flags['alert-on-down']).toBe('true');
    expect(parsed.flags['max-restarts']).toBe('7');
    expect(parsed.json).toBe(true);
  });

  test('parses services action and log references', () => {
    const action = parseArgs(['services', 'restart', 'dev_42/web-api', '--json']);
    expect(action.positionals).toEqual(['services', 'restart', 'dev_42/web-api']);
    expect(action.json).toBe(true);

    const logs = parseArgs(['services', 'logs', 'dev_42/web-api', '--tail', '200']);
    expect(logs.positionals).toEqual(['services', 'logs', 'dev_42/web-api']);
    expect(logs.flags.tail).toBe('200');
  });

  test('parses ssh flags and remote command', () => {
    const parsed = parseArgs([
      'ssh',
      'web-01',
      '--user',
      'root',
      '--port',
      '2222',
      '--key-secret',
      'ssh/web-01/private_key',
      '--',
      'uname',
      '-a',
    ]);
    expect(parsed.positionals).toEqual(['ssh', 'web-01']);
    expect(parsed.flags.user).toBe('root');
    expect(parsed.flags.port).toBe('2222');
    expect(parsed.flags['key-secret']).toBe('ssh/web-01/private_key');
    expect(parsed.command).toEqual(['uname', '-a']);
    expect(parsed.json).toBe(false);
  });

  test('parses fs push and alerts commands', () => {
    const push = parseArgs(['fs', 'push', './dist/app.tar.gz', 'dev_9:/srv/app.tar.gz', '--json']);
    expect(push.positionals).toEqual(['fs', 'push', './dist/app.tar.gz', 'dev_9:/srv/app.tar.gz']);

    const alerts = parseArgs(['alerts', 'list', '--limit', '30', '--json']);
    expect(alerts.positionals).toEqual(['alerts', 'list']);
    expect(alerts.flags.limit).toBe('30');

    const test = parseArgs(['alerts', 'test']);
    expect(test.positionals).toEqual(['alerts', 'test']);
    expect(test.json).toBe(false);
  });
});

describe('reference parsing', () => {
  test('parses device/service references', () => {
    expect(parseDeviceServiceRef('dev_1/web-api')).toEqual({
      deviceId: 'dev_1',
      serviceName: 'web-api',
    });
  });

  test('rejects malformed service references', () => {
    expect(() => parseDeviceServiceRef('dev_1')).toThrow();
    expect(() => parseDeviceServiceRef('/web-api')).toThrow();
    expect(() => parseDeviceServiceRef('dev_1/')).toThrow();
  });

  test('parses device/path references including Windows paths', () => {
    expect(parseDevicePathRef('dev_1:/srv/app.tar.gz')).toEqual({
      deviceId: 'dev_1',
      remotePath: '/srv/app.tar.gz',
    });
    expect(parseDevicePathRef('dev_2:C:\\temp\\app.txt')).toEqual({
      deviceId: 'dev_2',
      remotePath: 'C:\\temp\\app.txt',
    });
  });

  test('rejects malformed path references', () => {
    expect(() => parseDevicePathRef('dev_1')).toThrow();
    expect(() => parseDevicePathRef(':foo')).toThrow();
    expect(() => parseDevicePathRef('dev_1:')).toThrow();
  });
});

describe('ssh endpoint resolution', () => {
  test('parses user, host, and port from an address', () => {
    expect(parseSshAddress('deploy@10.0.0.5')).toEqual({
      host: '10.0.0.5',
      user: 'deploy',
    });
    expect(parseSshAddress('deploy@10.0.0.5:2222')).toEqual({
      host: '10.0.0.5',
      user: 'deploy',
      port: 2222,
    });
    expect(parseSshAddress('[fd00::1]:22')).toEqual({ host: 'fd00::1', port: 22 });
    expect(parseSshAddress('   ')).toBeUndefined();
  });

  test('prefers an ssh endpoint with user@host and endpoint port', () => {
    const connection = resolveSshConnection({
      accessEndpoints: [
        { type: 'tailscale', address: '100.64.0.10' },
        { type: 'ssh', address: 'ops@10.0.0.5', port: 2222 },
      ],
      directUrl: 'http://192.168.1.20:8788',
    });
    expect(connection).toEqual({ host: '10.0.0.5', user: 'ops', port: 2222 });
  });

  test('applies --user and --port overrides', () => {
    const connection = resolveSshConnection(
      {
        accessEndpoints: [{ type: 'ssh', address: 'ops@10.0.0.5', port: 2222 }],
      },
      { user: 'admin', port: 22 },
    );
    expect(connection).toEqual({ host: '10.0.0.5', user: 'admin', port: 22 });
  });

  test('falls back to tailscale and then directUrl hostname', () => {
    const tailscale = resolveSshConnection({
      accessEndpoints: [{ type: 'tailscale', address: '100.64.0.10' }],
    });
    expect(tailscale).toEqual({ host: '100.64.0.10', port: 22 });

    const direct = resolveSshConnection({
      accessEndpoints: [],
      directUrl: 'http://192.168.1.20:8788',
    });
    expect(direct).toEqual({ host: '192.168.1.20', port: 22 });
  });
});

describe('config file', () => {
  test('writes and reads a config file roundtrip', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'tarmac-cli-'));
    const path = join(directory, 'config.json');
    try {
      await writeConfig({ url: 'http://localhost:8080', token: 'tmc_test_token_value' }, path);
      const config = await readConfig(path);
      expect(config).toEqual({ url: 'http://localhost:8080', token: 'tmc_test_token_value' });

      const raw = await readFile(path, 'utf8');
      expect(JSON.parse(raw)).toEqual({
        url: 'http://localhost:8080',
        token: 'tmc_test_token_value',
      });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  test('returns an empty config when the file is missing', async () => {
    const config = await readConfig(join(tmpdir(), `tarmac-missing-${Date.now()}.json`));
    expect(config).toEqual({});
  });

  test('normalizes malformed or unexpected config values', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'tarmac-cli-'));
    const path = join(directory, 'config.json');
    try {
      await writeConfig(
        { url: 'http://x', token: '', extra: 'ignored' } as never,
        path,
      );
      const config = await readConfig(path);
      expect(config).toEqual({ url: 'http://x' });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  test('supports multi-profile storage, switching, and zero-config local fallback', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'tarmac-cli-'));
    const path = join(directory, 'config.json');
    const prevUrl = process.env.TARMAC_URL;
    const prevToken = process.env.TARMAC_TOKEN;
    const prevProfile = process.env.TARMAC_PROFILE;
    const prevWorkspace = process.env.TARMAC_WORKSPACE;
    delete process.env.TARMAC_URL;
    delete process.env.TARMAC_TOKEN;
    delete process.env.TARMAC_PROFILE;
    delete process.env.TARMAC_WORKSPACE;

    try {
      // Unconfigured: auto-detects healthy local backend with empty token
      const zeroConfig = await resolveConfig({
        configPath: path,
        detectLocal: async () => 'http://127.0.0.1:19787',
      });
      expect(zeroConfig).toEqual({
        url: 'http://127.0.0.1:19787',
        token: '',
        profile: 'local',
      });

      // Save cloud profile and set as default
      await upsertProfile(
        'cloud',
        { url: 'https://ops.example.com/', token: 'tmc_cloud_123' },
        { setDefault: true, configPath: path },
      );

      const defaultCloud = await resolveConfig({
        configPath: path,
        detectLocal: async () => 'http://127.0.0.1:19787',
      });
      expect(defaultCloud).toEqual({
        url: 'https://ops.example.com',
        token: 'tmc_cloud_123',
        profile: 'cloud',
      });

      // Explicit local profile still resolves locally even when cloud is default
      const explicitLocal = await resolveConfig({
        profile: 'local',
        configPath: path,
        detectLocal: async () => 'http://127.0.0.1:19800',
      });
      expect(explicitLocal).toEqual({
        url: 'http://127.0.0.1:19800',
        token: '',
        profile: 'local',
      });

      // Switch default profile to local without losing saved cloud profile
      await setDefaultProfile('local', path);
      const afterSwitch = await resolveConfig({
        configPath: path,
        detectLocal: async () => 'http://127.0.0.1:19787',
      });
      expect(afterSwitch).toEqual({
        url: 'http://127.0.0.1:19787',
        token: '',
        profile: 'local',
      });

      const explicitCloud = await resolveConfig({
        profile: 'cloud',
        configPath: path,
        detectLocal: async () => undefined,
      });
      expect(explicitCloud).toEqual({
        url: 'https://ops.example.com',
        token: 'tmc_cloud_123',
        profile: 'cloud',
      });
    } finally {
      if (prevUrl !== undefined) process.env.TARMAC_URL = prevUrl;
      if (prevToken !== undefined) process.env.TARMAC_TOKEN = prevToken;
      if (prevProfile !== undefined) process.env.TARMAC_PROFILE = prevProfile;
      if (prevWorkspace !== undefined) process.env.TARMAC_WORKSPACE = prevWorkspace;
      await rm(directory, { recursive: true, force: true });
    }
  });

  test('does not confuse device --profile flag with workspace profile flag', () => {
    const devReg = parseArgs(['devices', 'register', '--name', 'box', '--profile', 'full']);
    expect(resolveWorkspaceProfileFlag(devReg)).toBeUndefined();

    const devUpd = parseArgs([
      'devices',
      'update',
      'dev_1',
      '--profile',
      'eco',
      '--workspace',
      'cloud',
    ]);
    expect(resolveWorkspaceProfileFlag(devUpd)).toBe('cloud');

    const svcList = parseArgs(['services', 'list', '--profile', 'local']);
    expect(resolveWorkspaceProfileFlag(svcList)).toBe('local');
  });
});

describe('tasks command parsing', () => {
  test('parses tasks create flags', () => {
    const parsed = parseArgs([
      'tasks',
      'create',
      '--device',
      'dev_1',
      '--name',
      'backup',
      '--cmd',
      'tar czf backup.tgz /srv',
      '--cwd',
      '/srv',
      '--cron',
      '0 3 * * *',
      '--secret-ref',
      'app/db,app/cache',
      '--timeout',
      '120',
      '--enabled',
      'true',
      '--alert-on-failure',
      'false',
      '--json',
    ]);
    expect(parsed.positionals).toEqual(['tasks', 'create']);
    expect(parsed.flags.device).toBe('dev_1');
    expect(parsed.flags.name).toBe('backup');
    expect(parsed.flags.cmd).toBe('tar czf backup.tgz /srv');
    expect(parsed.flags.cwd).toBe('/srv');
    expect(parsed.flags.cron).toBe('0 3 * * *');
    expect(parsed.flags['secret-ref']).toBe('app/db,app/cache');
    expect(parsed.flags.timeout).toBe('120');
    expect(parsed.flags.enabled).toBe('true');
    expect(parsed.flags['alert-on-failure']).toBe('false');
    expect(parsed.json).toBe(true);
  });

  test('parses tasks update, delete, runs and run commands', () => {
    const update = parseArgs([
      'tasks',
      'update',
      'tsk_1',
      '--enabled',
      'false',
      '--cron',
      '*/5 * * * *',
      '--alert-on-failure',
      'true',
      '--cmd',
      'echo hi',
    ]);
    expect(update.positionals).toEqual(['tasks', 'update', 'tsk_1']);
    expect(update.flags.enabled).toBe('false');
    expect(update.flags.cron).toBe('*/5 * * * *');
    expect(update.flags['alert-on-failure']).toBe('true');
    expect(update.flags.cmd).toBe('echo hi');

    const del = parseArgs(['tasks', 'delete', 'tsk_1', '--json']);
    expect(del.positionals).toEqual(['tasks', 'delete', 'tsk_1']);
    expect(del.json).toBe(true);

    const runs = parseArgs(['tasks', 'runs', 'tsk_1', '--limit', '20']);
    expect(runs.positionals).toEqual(['tasks', 'runs', 'tsk_1']);
    expect(runs.flags.limit).toBe('20');

    const run = parseArgs(['tasks', 'run', 'tsk_1', '--json']);
    expect(run.positionals).toEqual(['tasks', 'run', 'tsk_1']);
    expect(run.json).toBe(true);
  });
});

function makeMockClient(overrides: Partial<Record<string, unknown>> = {}): TarmacClient {
  const client = {
    overview: async () => ({ ok: true, counts: { devicesTotal: 1 } }),
    ...overrides,
  };
  return client as unknown as TarmacClient;
}

describe('MCP message handler', () => {
  test('answers initialize with protocol metadata', async () => {
    const response = await handleMcpMessage(
      { jsonrpc: '2.0', id: 1, method: 'initialize' },
      makeMockClient(),
    );
    expect(response?.jsonrpc).toBe('2.0');
    expect(response?.id).toBe(1);
    const result = response?.result as {
      protocolVersion: string;
      capabilities: { tools: unknown };
      serverInfo: { name: string; version: string };
    };
    expect(result.protocolVersion).toBe('2024-11-05');
    expect(result.capabilities.tools).toEqual({});
    expect(result.serverInfo).toEqual({ name: 'tarmac-mcp', version: TARMAC_VERSION });
  });

  test('returns no response for initialized notification', async () => {
    const response = await handleMcpMessage(
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      makeMockClient(),
    );
    expect(response).toBeNull();
  });

  test('lists the core operations as tools', async () => {
    const response = await handleMcpMessage(
      { jsonrpc: '2.0', id: 2, method: 'tools/list' },
      makeMockClient(),
    );
    const result = response?.result as {
      tools: Array<{ name: string; description: string; inputSchema: unknown }>;
    };
    const names = result.tools.map((tool) => tool.name);
    for (const expected of [
      'overview',
      'devices_list',
      'devices_inspect',
      'ports_list',
      'services_list',
      'services_deploy',
      'services_action',
      'services_logs',
      'secrets_list',
      'secrets_get',
      'tasks_list',
      'tasks_run',
      'exec_command',
      'alerts_list',
    ]) {
      expect(names).toContain(expected);
    }
    for (const tool of result.tools) {
      expect(tool.description.length).toBeGreaterThan(0);
      expect(tool.inputSchema).toBeDefined();
    }
  });

  test('routes tools/call to the client and returns text content', async () => {
    const response = await handleMcpMessage(
      {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'overview', arguments: {} },
      },
      makeMockClient(),
    );
    const result = response?.result as {
      isError?: boolean;
      content: Array<{ type: string; text: string }>;
    };
    expect(result.isError).toBeUndefined();
    expect(result.content[0]?.type).toBe('text');
    expect(result.content[0]?.text).toContain('devicesTotal');
  });

  test('returns an MCP tool error when the client throws', async () => {
    const client = makeMockClient({
      overview: async () => {
        throw new Error('boom');
      },
    });
    const response = await handleMcpMessage(
      {
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: { name: 'overview', arguments: {} },
      },
      client,
    );
    const result = response?.result as {
      isError?: boolean;
      content: Array<{ type: string; text: string }>;
    };
    expect(result.isError).toBe(true);
    const parsedErr = JSON.parse(result.content[0]!.text) as { ok: boolean; code: string; error: string };
    expect(parsedErr.ok).toBe(false);
    expect(parsedErr.code).toBe('ERROR');
    expect(parsedErr.error).toBe('boom');
  });
});

describe('AI-first CLI progressive disclosure & ergonomics', () => {
  test('parseArgs supports --flag=value, -h/--help, and TARMAC_OUTPUT=json', () => {
    const eqParsed = parseArgs([
      'services',
      'deploy',
      '--device=gpu-box',
      '--cmd=python main.py --port=8188',
      '--help',
    ]);
    expect(eqParsed.positionals).toEqual(['services', 'deploy']);
    expect(eqParsed.flags.device).toBe('gpu-box');
    expect(eqParsed.flags.cmd).toBe('python main.py --port=8188');
    expect(eqParsed.help).toBe(true);

    const shortHelp = parseArgs(['devices', '-h']);
    expect(shortHelp.help).toBe(true);

    const prev = process.env.TARMAC_OUTPUT;
    try {
      process.env.TARMAC_OUTPUT = 'json';
      expect(parseArgs(['devices', 'list']).json).toBe(true);
      expect(parseArgs(['devices', 'list', '--json', 'false']).json).toBe(false);
    } finally {
      if (prev === undefined) delete process.env.TARMAC_OUTPUT;
      else process.env.TARMAC_OUTPUT = prev;
    }
  });

  test('summarizeDevice and formatDeviceInspect enforce progressive disclosure', () => {
    const sample = {
      id: 'dev_gpu_01',
      name: 'gpu-box',
      hostname: 'gpu-box.local',
      status: 'online',
      os: 'win32',
      arch: 'x64',
      profile: 'full',
      directUrl: 'http://100.64.0.10:8788',
      capabilities: [{ name: 'nvidia-smi', version: '566', available: true }],
      metrics: {
        cpuPercent: 22,
        memoryPercent: 45,
        hardware: { cpuModel: 'i5-12600KF', osPretty: 'Windows 11' },
        disks: [{ mount: 'C:\\', usedPercent: 40, freeBytes: 300, totalBytes: 500 }],
        gpus: [{ index: 0, name: 'RTX 4060 Ti', memoryFreeMb: 12000, memoryTotalMb: 16384, utilizationPercent: 18 }],
      },
      ports: Array.from({ length: 30 }, (_, idx) => ({ port: 8000 + idx, protocol: 'tcp' })),
      serviceCount: 2,
      lastSeenAt: '2026-12-14T00:00:00Z',
    };

    const summary = summarizeDevice(sample);
    expect(summary.id).toBe('dev_gpu_01');
    expect(summary.portCount).toBe(30);
    expect(summary.ports).toBeUndefined();
    expect(summary.capabilities).toBeUndefined();

    const filtered = formatDeviceInspect(sample, { include: ['gpus', 'disks'] });
    expect(filtered.gpus).toHaveLength(1);
    expect(filtered.disks).toHaveLength(1);
    expect(filtered.ports).toBeUndefined();
    expect(filtered.capabilities).toBeUndefined();

    const defaultInspect = formatDeviceInspect(sample);
    expect((defaultInspect.ports as unknown[]).length).toBe(25);
    expect(defaultInspect.portsTotal).toBe(30);
    expect(defaultInspect.portsTruncated).toBe(true);
    expect(String(defaultInspect.portsHint)).toContain('tarmac ports list');

    const fullInspect = formatDeviceInspect(sample, { full: true });
    expect((fullInspect.ports as unknown[]).length).toBe(30);
    expect(fullInspect.portsTruncated).toBeUndefined();
  });

  test('truncateTextOutput bounds bytes cleanly in tail and head-tail modes', () => {
    const big = 'A'.repeat(200) + 'MIDDLE' + 'Z'.repeat(200);
    const tailRes = truncateTextOutput(big, 50, 'tail');
    expect(tailRes.truncated).toBe(true);
    expect(tailRes.text).toBe('Z'.repeat(50));

    const headTailRes = truncateTextOutput(big, 120, 'head-tail');
    expect(headTailRes.truncated).toBe(true);
    expect(headTailRes.text.startsWith('AAAA')).toBe(true);
    expect(headTailRes.text).toContain('[truncated ');
    expect(headTailRes.text.endsWith('ZZZZ')).toBe(true);
  });

  test('classifyError produces structured codes, exit codes, and actionable hints', () => {
    const authErr = classifyError(new TarmacApiError(401, 'Unauthorized'));
    expect(authErr.code).toBe('AUTH_REQUIRED');
    expect(authErr.exitCode).toBe(2);
    expect(authErr.hint).toContain('tarmac auth login');

    const notFound = classifyError(new TarmacApiError(404, 'Missing'));
    expect(notFound.code).toBe('NOT_FOUND');
    expect(notFound.exitCode).toBe(4);

    const unreachable = classifyError(new TarmacApiError(0, 'Connection refused'));
    expect(unreachable.code).toBe('UNREACHABLE');
    expect(unreachable.exitCode).toBe(5);
  });

  test('schema and help render compact progressive layers', () => {
    const topHelp = renderTopLevelHelp();
    expect(topHelp.split('\n').length).toBeLessThan(35);
    expect(topHelp).toContain('tarmac schema');

    const deployHelp = renderCommandHelp('services', 'deploy');
    expect(deployHelp).toContain('--port');
    expect(deployHelp).toContain('--dry-run');

    const indexSchema = getSchema() as { groups: Array<{ name: string }> };
    expect(indexSchema.groups.some((g) => g.name === 'alerts')).toBe(true);

    const subSchema = getSchema('services.deploy') as { subcommand: { name: string; flags: unknown[] } };
    expect(subSchema.subcommand.name).toBe('deploy');
    expect(subSchema.subcommand.flags.length).toBeGreaterThan(5);
  });

  test('resolveDeviceId accepts dev ID, exact name, and case-insensitive name', async () => {
    const client = makeMockClient({
      listDevices: async () => ({
        devices: [
          { id: 'dev_win_1', name: 'GPU-Box' },
          { id: 'dev_lin_2', name: 'homelab' },
        ],
      }),
    });

    expect(await resolveDeviceId(client, 'GPU-Box')).toBe('dev_win_1');
    expect(await resolveDeviceId(client, 'gpu-box')).toBe('dev_win_1');
    expect(await resolveDeviceId(client, 'dev_lin_2')).toBe('dev_lin_2');
    await expect(resolveDeviceId(client, 'missing-node')).rejects.toThrow('Known devices: GPU-Box, homelab');
  });

  test('expanded MCP tools support device name resolution, progressive disclosure, alert settings, and fs_push', async () => {
    const calls: string[] = [];
    const tmpDir = await mkdtemp(join(tmpdir(), 'tarmac-mcp-fs-'));
    const localFile = join(tmpDir, 'hello.txt');
    await writeFile(localFile, 'hello tarmac', 'utf8');

    const origFetch = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ ok: true, remotePath: '/tmp/hello.txt', bytesWritten: 12 }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })) as unknown as typeof fetch;

    try {
      const client = makeMockClient({
        listDevices: async () => ({
          devices: [
            {
              id: 'dev_1',
              name: 'gpu-box',
              status: 'online',
              os: 'linux',
              arch: 'x64',
              profile: 'standard',
              ports: [{ port: 80 }, { port: 443 }],
              metrics: { cpuPercent: 10, memoryPercent: 20, disks: [], gpus: [] },
            },
          ],
        }),
        getAlertSettings: async () => ({ emailTo: 'ops@example.com', webhookUrl: '' }),
        updateAlertSettings: async (body: unknown) => {
          calls.push(`alert:${JSON.stringify(body)}`);
          return { emailTo: 'new@example.com', webhookUrl: 'https://hooks.example.com/1' };
        },
        setSecret: async (body: unknown) => {
          calls.push(`secret:${JSON.stringify(body)}`);
          return { secret: { key: 'api/key', scope: 'global' } };
        },
        issueTicket: async (body: unknown) => {
          calls.push(`ticket:${JSON.stringify(body)}`);
          return { ticket: 'tkt_1', directUrl: 'http://127.0.0.1:8788' };
        },
      });

      const listRes = await handleMcpMessage(
        { jsonrpc: '2.0', id: 10, method: 'tools/call', params: { name: 'devices_list', arguments: {} } },
        client,
      );
      const listPayload = JSON.parse(
        ((listRes?.result as { content: Array<{ text: string }> }).content[0]!).text,
      ) as { devices: Array<Record<string, unknown>>; disclosure?: string };
      expect(listPayload.disclosure).toContain('Summary view');
      expect(listPayload.devices[0]?.portCount).toBe(2);
      expect(listPayload.devices[0]?.ports).toBeUndefined();

      const inspectRes = await handleMcpMessage(
        {
          jsonrpc: '2.0',
          id: 11,
          method: 'tools/call',
          params: { name: 'devices_inspect', arguments: { deviceId: 'gpu-box', include: ['ports'] } },
        },
        client,
      );
      const inspectPayload = JSON.parse(
        ((inspectRes?.result as { content: Array<{ text: string }> }).content[0]!).text,
      ) as { device: { id: string; ports: unknown[] } };
      expect(inspectPayload.device.id).toBe('dev_1');
      expect(inspectPayload.device.ports).toHaveLength(2);

      await handleMcpMessage(
        {
          jsonrpc: '2.0',
          id: 12,
          method: 'tools/call',
          params: {
            name: 'alerts_settings_set',
            arguments: { emailTo: 'new@example.com', webhookUrl: 'https://hooks.example.com/1' },
          },
        },
        client,
      );
      expect(calls.some((c) => c.startsWith('alert:'))).toBe(true);

      await handleMcpMessage(
        {
          jsonrpc: '2.0',
          id: 13,
          method: 'tools/call',
          params: { name: 'secrets_set', arguments: { key: 'api/key', value: 'v123', deviceId: 'gpu-box' } },
        },
        client,
      );
      expect(calls.some((c) => c.includes('"deviceId":"dev_1"'))).toBe(true);

      const pushRes = await handleMcpMessage(
        {
          jsonrpc: '2.0',
          id: 14,
          method: 'tools/call',
          params: { name: 'fs_push', arguments: { deviceId: 'gpu-box', localPath: localFile, remotePath: '/tmp/hello.txt' } },
        },
        client,
      );
      expect((pushRes?.result as { isError?: boolean }).isError).toBeUndefined();
    } finally {
      globalThis.fetch = origFetch;
      await rm(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('beginner guide and prompt catalog', () => {
  test('renders zh and en guide summaries', () => {
    expect(renderGuide('zh')).toContain('tarmac prompt gpu');
    expect(renderGuide('en')).toContain('tarmac prompt cf');
  });

  test('provides all expected scenario topics in both languages', () => {
    const zhIds = getPromptCatalog('zh').map((t) => t.id);
    const enIds = getPromptCatalog('en').map((t) => t.id);
    expect(zhIds).toEqual(['gpu', 'cf', 'vps', 'local', 'add-device', 'project']);
    expect(enIds).toEqual(zhIds);
    expect(getPromptTopic('gpu', 'zh')?.prompt).toContain('Tailscale');
    expect(getPromptTopic('cf', 'en')?.prompt).toContain('wrangler.local.jsonc');
    expect(getPromptTopic('nonexistent', 'zh')).toBeUndefined();
  });

  test('parses guide, prompt, and --version flags', () => {
    const parsed = parseArgs(['prompt', 'gpu', '--lang', 'en', '--json']);
    expect(parsed.positionals).toEqual(['prompt', 'gpu']);
    expect(parsed.flags.lang).toBe('en');
    expect(parsed.json).toBe(true);

    const ver = parseArgs(['--version', '--json']);
    expect(ver.flags.version).toBe(true);
    expect(ver.json).toBe(true);
  });
});

describe('agent versioning & devices upgrade', () => {
  test('summarizeDevice includes agentVersion, updateAvailable, coreVersion, and pendingUpgrade', () => {
    const outdated = summarizeDevice({
      id: 'dev_1',
      name: 'old-box',
      status: 'online',
      os: 'linux',
      arch: 'x64',
      profile: 'standard',
      agentVersion: '0.2.1',
      coreVersion: '0.2.2',
      updateAvailable: true,
    });
    expect(outdated.agentVersion).toBe('0.2.1');
    expect(outdated.updateAvailable).toBe(true);
    expect(outdated.coreVersion).toBe('0.2.2');

    const fresh = summarizeDevice({
      id: 'dev_2',
      name: 'new-box',
      status: 'online',
      os: 'linux',
      arch: 'x64',
      profile: 'standard',
      agentVersion: '0.2.2',
      coreVersion: '0.2.2',
      updateAvailable: false,
    });
    expect(fresh.agentVersion).toBe('0.2.2');
    expect(fresh.updateAvailable).toBe(false);
    expect(fresh.coreVersion).toBeUndefined();
  });

  test('supports --dry-run and --queue in upgradeDeviceTarget', async () => {
    let queuedPayload: unknown = null;
    const mockClient = makeMockClient({
      listDevices: async () => ({
        devices: [
          {
            id: 'dev_gpu',
            name: 'gpu-box',
            os: 'linux',
            arch: 'x64',
            agentVersion: '0.2.2',
          },
        ],
      }),
      requestDeviceUpgrade: async (_id: string, body: unknown) => {
        queuedPayload = body;
        return { mode: 'heartbeat_queued' };
      },
    });

    const dry = await upgradeDeviceTarget(mockClient, {
      target: 'gpu-box',
      dryRun: true,
      queue: true,
    });
    expect(dry.dryRun).toBe(true);
    expect(dry.payload).toMatchObject({
      deviceId: 'dev_gpu',
      deviceName: 'gpu-box',
      mode: 'heartbeat_queue',
    });

    const queued = await upgradeDeviceTarget(mockClient, {
      target: 'gpu-box',
      queue: true,
      version: '0.2.3',
    });
    expect(queued.method).toBe('heartbeat_queue');
    expect(queuedPayload).toEqual({ targetVersion: '0.2.3' });
  });

  test('falls back to legacy /exec upgrade when agent returns 404 on /self-update with fresh tickets', async () => {
    const originalFetch = globalThis.fetch;
    const calls: Array<{ url: string; ticket: string | null; body: unknown }> = [];
    let ticketCounter = 0;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const headers = new Headers(init?.headers);
      const parsedBody = init?.body ? JSON.parse(String(init.body)) : null;
      calls.push({ url, ticket: headers.get('X-Tarmac-Ticket'), body: parsedBody });
      if (url.endsWith('/self-update')) {
        return new Response('404 Not Found', { status: 404, statusText: 'Not Found' });
      }
      if (url.endsWith('/exec')) {
        return new Response(
          JSON.stringify({ exitCode: 0, stdout: 'scheduled\n', stderr: '', durationMs: 12 }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response('unexpected', { status: 500 });
    }) as typeof fetch;

    try {
      const mockClient = makeMockClient({
        listDevices: async () => ({
          devices: [
            {
              id: 'dev_win',
              name: 'win-gpu-box',
              os: 'win32',
              arch: 'x64',
              agentVersion: '0.2.1',
            },
          ],
        }),
        issueTicket: async () => {
          ticketCounter += 1;
          return {
            ticket: `tok_ticket_${ticketCounter}`,
            directUrl: 'http://127.0.0.1:8788',
            injectedEnv: {},
          };
        },
      });

      const res = await upgradeDeviceTarget(mockClient, {
        target: 'win-gpu-box',
        version: '0.2.2',
      });
      expect(res.ok).toBe(true);
      expect(res.method).toBe('legacy_exec_fallback');
      expect(res.downloadUrl).toBe(
        'https://github.com/ACCSCI/Tarmac/releases/download/v0.2.2/tarmac-windows-x64.zip',
      );
      expect(calls.length).toBe(2);
      expect(calls[0]!.url).toBe('http://127.0.0.1:8788/self-update');
      expect(calls[1]!.url).toBe('http://127.0.0.1:8788/exec');
      expect(calls[0]!.ticket).toBe('tok_ticket_1');
      expect(calls[1]!.ticket).toBe('tok_ticket_2');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test('issues distinct tickets for fs/push, /self-update, and /exec fallback in --binary mode', async () => {
    const originalFetch = globalThis.fetch;
    const tmpDir = await mkdtemp(join(tmpdir(), 'tarmac-cli-bin-'));
    const fakeBin = join(tmpDir, 'tarmac-agent');
    await writeFile(fakeBin, 'binary-payload', 'utf8');

    const calls: Array<{ url: string; ticket: string | null }> = [];
    let ticketCounter = 0;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const headers = new Headers(init?.headers);
      calls.push({ url, ticket: headers.get('X-Tarmac-Ticket') });
      if (url.endsWith('/fs/push')) {
        return new Response(
          JSON.stringify({ ok: true, remotePath: '/tmp/tarmac-agent', bytesWritten: 14 }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (url.endsWith('/self-update')) {
        return new Response('404 Not Found', { status: 404, statusText: 'Not Found' });
      }
      if (url.endsWith('/exec')) {
        return new Response(
          JSON.stringify({ exitCode: 0, stdout: 'scheduled\n', stderr: '', durationMs: 5 }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response('unexpected', { status: 500 });
    }) as typeof fetch;

    try {
      const mockClient = makeMockClient({
        listDevices: async () => ({
          devices: [
            {
              id: 'dev_lin',
              name: 'linux-box',
              os: 'linux',
              arch: 'x64',
              agentVersion: '0.2.1',
            },
          ],
        }),
        issueTicket: async () => {
          ticketCounter += 1;
          return {
            ticket: `bin_ticket_${ticketCounter}`,
            directUrl: 'http://127.0.0.1:8788',
            injectedEnv: {},
          };
        },
      });

      const res = await upgradeDeviceTarget(mockClient, {
        target: 'linux-box',
        binaryPath: fakeBin,
        version: '0.2.2',
      });
      expect(res.ok).toBe(true);
      expect(res.method).toBe('legacy_binary_push_fallback');
      expect(calls).toEqual([
        { url: 'http://127.0.0.1:8788/fs/push', ticket: 'bin_ticket_1' },
        { url: 'http://127.0.0.1:8788/self-update', ticket: 'bin_ticket_2' },
        { url: 'http://127.0.0.1:8788/exec', ticket: 'bin_ticket_3' },
      ]);
    } finally {
      globalThis.fetch = originalFetch;
      await rm(tmpDir, { recursive: true, force: true });
    }
  });

  test('bypasses proxy for private and Tailscale directUrl hosts only', () => {
    expect(isPrivateOrTailscaleHost('100.80.12.34')).toBe(true);
    expect(isPrivateOrTailscaleHost('100.64.0.1')).toBe(true);
    expect(isPrivateOrTailscaleHost('100.127.255.254')).toBe(true);
    expect(isPrivateOrTailscaleHost('192.168.1.10')).toBe(true);
    expect(isPrivateOrTailscaleHost('10.20.30.40')).toBe(true);
    expect(isPrivateOrTailscaleHost('172.16.5.4')).toBe(true);
    expect(isPrivateOrTailscaleHost('127.0.0.1')).toBe(true);
    expect(isPrivateOrTailscaleHost('gpu-box.tailnet.ts.net')).toBe(true);
    expect(isPrivateOrTailscaleHost('nas.local')).toBe(true);

    expect(isPrivateOrTailscaleHost('100.63.1.1')).toBe(false);
    expect(isPrivateOrTailscaleHost('100.128.1.1')).toBe(false);
    expect(isPrivateOrTailscaleHost('172.32.0.1')).toBe(false);
    expect(isPrivateOrTailscaleHost('203.0.113.10')).toBe(false);
    expect(isPrivateOrTailscaleHost('ops.example.com')).toBe(false);

    const prevNoProxy = process.env.NO_PROXY;
    const prevnoProxy = process.env.no_proxy;
    const prevOverride = process.env.TARMAC_DIRECT_USE_PROXY;
    try {
      delete process.env.NO_PROXY;
      delete process.env.no_proxy;
      delete process.env.TARMAC_DIRECT_USE_PROXY;
      expect(shouldBypassProxyForUrl('http://100.80.12.34:8788')).toBe(true);
      expect(shouldBypassProxyForUrl('https://ops.example.com')).toBe(false);
      expect(ensureNoProxyForDirectUrl('http://100.80.12.34:8788')).toBe(true);
      expect(ensureNoProxyForDirectUrl('http://100.80.12.34:8788')).toBe(true);
      expect(process.env['NO_PROXY'] as string | undefined).toBe('100.80.12.34');
      expect(process.env['no_proxy'] as string | undefined).toBe('100.80.12.34');

      process.env.TARMAC_DIRECT_USE_PROXY = '1';
      expect(shouldBypassProxyForUrl('http://100.80.12.34:8788')).toBe(false);
    } finally {
      if (prevNoProxy === undefined) delete process.env.NO_PROXY;
      else process.env.NO_PROXY = prevNoProxy;
      if (prevnoProxy === undefined) delete process.env.no_proxy;
      else process.env.no_proxy = prevnoProxy;
      if (prevOverride === undefined) delete process.env.TARMAC_DIRECT_USE_PROXY;
      else process.env.TARMAC_DIRECT_USE_PROXY = prevOverride;
    }
  });

  test('serviceActionWithFallback auto-redeploys stored spec with Vault secrets on 404', async () => {
    const originalFetch = globalThis.fetch;
    const calls: Array<{ url: string; body: unknown }> = [];
    let ticketIdx = 0;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const body = init?.body ? JSON.parse(String(init.body)) : null;
      calls.push({ url, body });
      if (url.endsWith('/services/api-svc/action')) {
        return new Response(JSON.stringify({ error: 'Service not found: api-svc' }), {
          status: 404,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url.endsWith('/services/deploy')) {
        return new Response(
          JSON.stringify({ ok: true, service: { name: 'api-svc', healthStatus: 'healthy', pid: 999 } }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response('unexpected', { status: 500 });
    }) as typeof fetch;

    try {
      const mockClient = makeMockClient({
        issueTicket: async (req: { action: string; secretRefs: string[] }) => {
          ticketIdx += 1;
          return {
            ticket: `tkt_${ticketIdx}`,
            directUrl: 'http://127.0.0.1:8788',
            injectedEnv: req.action === 'deploy' ? { DB_URL: 'postgres://vault' } : {},
          };
        },
        listServices: async () => ({
          services: [
            {
              id: 'svc_1',
              deviceId: 'dev_1',
              name: 'api-svc',
              runner: 'process',
              command: 'bun run api.ts',
              ports: [8080],
              secretRefs: ['prod/db'],
              env: { NODE_ENV: 'production' },
              autoRecover: true,
              maxRestarts: 5,
              alertOnDown: true,
            },
          ],
        }),
      });

      const res = await serviceActionWithFallback(mockClient, {
        deviceId: 'dev_1',
        serviceName: 'api-svc',
        action: 'restart',
      });
      expect(res.ok).toBe(true);
      expect(res.redeployedFromCore).toBe(true);
      expect(calls.length).toBe(2);
      expect(calls[1]!.url).toBe('http://127.0.0.1:8788/services/deploy');
      expect((calls[1]!.body as { env: Record<string, string> }).env).toEqual({
        NODE_ENV: 'production',
        DB_URL: 'postgres://vault',
      });
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
