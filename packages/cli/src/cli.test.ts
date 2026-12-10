import { describe, expect, test } from 'bun:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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
import type { TarmacClient } from './client.ts';
import { handleMcpMessage } from './mcp.ts';
import { getPromptCatalog, getPromptTopic, renderGuide } from './prompts.ts';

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
    expect(result.serverInfo).toEqual({ name: 'tarmac-mcp', version: '0.2.1' });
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
    expect(result.content[0]?.text).toBe('boom');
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
