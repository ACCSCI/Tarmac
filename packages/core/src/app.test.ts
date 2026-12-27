import { beforeAll, describe, expect, test } from 'bun:test';
import {
  TARMAC_VERSION,
  generateId,
  generateRandomToken,
  hashToken,
  verifyTicket,
} from '@tarmac/shared';
import type { TokenScope } from '@tarmac/shared';
import { createApp, checkOfflineAlerts } from './app.ts';
import { BunSqliteDriver } from './db/driver.ts';
import { createTables } from './db/schema.ts';
import type { NotificationMessage, Notifier } from './notifier.ts';

const MASTER_KEY = 'test-master-key';

const fullAdminScope: TokenScope = {
  isFullAdmin: true,
  devices: ['*'],
  actions: ['admin'],
  secretMode: 'write',
  secretScopes: ['*'],
};

let db: BunSqliteDriver;
let app: ReturnType<typeof createApp>;
let adminToken: string;
let notificationMessages: NotificationMessage[];

let deviceId: string;
let agentToken: string;
let signingSecret: string;
let registeredDevice: Record<string, unknown>;

let serviceId: string;
let scopedToken: string;
let taskId: string;

function headers(token: string): Record<string, string> {
  return {
    authorization: `Bearer ${token}`,
    'content-type': 'application/json',
  };
}

async function api(
  path: string,
  init: { method?: string; token?: string; body?: unknown } = {},
): Promise<Response> {
  const requestInit: RequestInit = { method: init.method ?? 'GET' };
  if (init.token) {
    requestInit.headers = headers(init.token);
  }
  if (init.body !== undefined) {
    requestInit.headers = {
      ...(requestInit.headers as Record<string, string> | undefined),
      'content-type': 'application/json',
    };
    requestInit.body = JSON.stringify(init.body);
  }
  return app.request(path, requestInit);
}

async function seedToken(name: string, scope: TokenScope): Promise<string> {
  const plain = generateRandomToken('tmc');
  const tokenHash = await hashToken(plain);
  const timestamp = new Date().toISOString();
  await db.run(
    `INSERT INTO tokens
      (id, name, token_hash, scope_json, expires_at, revoked_at, last_used_at, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [generateId('tok'), name, tokenHash, JSON.stringify(scope), null, null, null, timestamp],
  );
  return plain;
}

beforeAll(async () => {
  db = new BunSqliteDriver(':memory:');
  await createTables(db);
  notificationMessages = [];
  const notifier: Notifier = {
    channels: ['test'],
    async send(msg) {
      notificationMessages.push(msg);
      return { notified: true, channels: ['test'] };
    },
  };
  app = createApp({
    db,
    masterKey: MASTER_KEY,
    runtime: 'bun',
    notifier,
    alertEmailTo: 'default-ops@tarmac.test',
    requireSetup: false,
  });
  adminToken = await seedToken('admin', fullAdminScope);

  const res = await api('/api/v1/devices', {
    method: 'POST',
    token: adminToken,
    body: {
      name: 'edge-1',
      hostname: 'edge-1.local',
      os: 'linux',
      arch: 'x64',
      profile: 'standard',
      sleepPolicy: 'always_on',
      offlineAlert: true,
      offlineGraceSeconds: 180,
      tags: ['edge', 'prod'],
      notes: 'primary edge node',
    },
  });
  expect(res.status).toBe(201);
  const body = (await res.json()) as {
    device: { id: string };
    agentToken: string;
    signingSecret: string;
  };
  deviceId = body.device.id;
  agentToken = body.agentToken;
  signingSecret = body.signingSecret;
  registeredDevice = body as unknown as Record<string, unknown>;
});

describe('@tarmac/core control plane', () => {
  test('health endpoint is public', async () => {
    const res = await api('/api/v1/health');
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.ok).toBe(true);
    expect(body.runtime).toBe('bun');
    expect(body.version).toBe(TARMAC_VERSION);
    expect(typeof body.now).toBe('string');
  });

  test('protected endpoints reject missing or invalid tokens', async () => {
    expect((await api('/api/v1/overview')).status).toBe(401);
    expect((await api('/api/v1/overview', { token: 'bogus' })).status).toBe(401);
  });

  test('whoami reports the admin scope', async () => {
    const res = await api('/api/v1/auth/whoami', { token: adminToken });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { tokenName: string; isFullAdmin: boolean };
    expect(body.tokenName).toBe('admin');
    expect(body.isFullAdmin).toBe(true);
  });

  test('device registration returns an agent token and signing secret', () => {
    expect(deviceId.startsWith('dev_')).toBe(true);
    expect(agentToken.startsWith('agt_')).toBe(true);
    expect(signingSecret.startsWith('sig_')).toBe(true);
    expect(registeredDevice.agentToken).toBe(agentToken);
    expect(registeredDevice.signingSecret).toBe(signingSecret);
  });

  test('agent heartbeat updates telemetry and reports interval by profile', async () => {
    const res = await api(`/api/v1/devices/${deviceId}/heartbeat`, {
      method: 'POST',
      token: agentToken,
      body: {
        os: 'linux',
        arch: 'x64',
        hostname: 'edge-1.local',
        directUrl: 'http://edge-1.local:8787',
        metrics: {
          cpuPercent: 12.5,
          memoryTotalBytes: 8_000_000_000,
          memoryUsedBytes: 2_000_000_000,
          memoryPercent: 25,
          uptimeSeconds: 3600,
          disks: [],
          collectedAt: new Date().toISOString(),
        },
        capabilities: [{ name: 'docker', version: '27.0.0', available: true }],
        ports: [{ port: 8080, protocol: 'tcp', address: '0.0.0.0' }],
        services: [],
      },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      ok: boolean;
      profile: string;
      heartbeatIntervalSeconds: number;
      pendingCommands: unknown[];
    };
    expect(body.ok).toBe(true);
    expect(body.profile).toBe('standard');
    expect(body.heartbeatIntervalSeconds).toBe(30);
    expect(body.pendingCommands).toEqual([]);

    const deviceRes = await api(`/api/v1/devices/${deviceId}`, { token: adminToken });
    const deviceBody = (await deviceRes.json()) as {
      device: {
        status: string;
        directUrl: string;
        metrics: { cpuPercent: number };
        capabilities: unknown[];
        ports: unknown[];
        lastSeenAt: string | null;
      };
    };
    expect(deviceBody.device.status).toBe('online');
    expect(deviceBody.device.directUrl).toBe('http://edge-1.local:8787');
    expect(deviceBody.device.metrics.cpuPercent).toBe(12.5);
    expect(deviceBody.device.capabilities).toHaveLength(1);
    expect(deviceBody.device.ports).toHaveLength(1);
    expect(deviceBody.device.lastSeenAt).not.toBeNull();

    const portsRes = await api(`/api/v1/devices/${deviceId}/ports`, { token: adminToken });
    const portsBody = (await portsRes.json()) as { ports: Array<{ port: number }> };
    expect(portsBody.ports[0]?.port).toBe(8080);
  });

  test('heartbeat rejects an invalid agent token', async () => {
    const res = await api(`/api/v1/devices/${deviceId}/heartbeat`, {
      method: 'POST',
      token: 'agt_invalid',
      body: {},
    });
    expect(res.status).toBe(401);
  });

  test('device status is computed from last_seen_at, grace and sleep policy', async () => {
    const stale = new Date(Date.now() - 60_000).toISOString();
    await db.run(
      'UPDATE devices SET sleep_policy = ?, offline_grace_seconds = ?, last_seen_at = ? WHERE id = ?',
      ['allow_sleep', 10, stale, deviceId],
    );

    let res = await api(`/api/v1/devices/${deviceId}`, { token: adminToken });
    expect(((await res.json()) as { device: { status: string } }).device.status).toBe('sleeping');

    await db.run('UPDATE devices SET sleep_policy = ? WHERE id = ?', ['always_on', deviceId]);
    res = await api(`/api/v1/devices/${deviceId}`, { token: adminToken });
    expect(((await res.json()) as { device: { status: string } }).device.status).toBe('offline');

    const overviewRes = await api('/api/v1/overview', { token: adminToken });
    const overview = (await overviewRes.json()) as {
      counts: { devicesTotal: number; devicesOffline: number; tokensActive: number };
    };
    expect(overview.counts.devicesTotal).toBe(1);
    expect(overview.counts.devicesOffline).toBe(1);
    expect(overview.counts.tokensActive).toBeGreaterThanOrEqual(1);

    await db.run('UPDATE devices SET last_seen_at = ? WHERE id = ?', [
      new Date().toISOString(),
      deviceId,
    ]);
    res = await api(`/api/v1/devices/${deviceId}`, { token: adminToken });
    expect(((await res.json()) as { device: { status: string } }).device.status).toBe('online');
  });

  test('services can be created and updated with recovery/alert toggles', async () => {
    const createRes = await api('/api/v1/services', {
      method: 'POST',
      token: adminToken,
      body: {
        deviceId,
        name: 'web-api',
        runner: 'process',
        command: 'node server.js',
        cwd: '/srv/app',
        ports: [8080],
        env: { NODE_ENV: 'production' },
        autoRecover: true,
        maxRestarts: 5,
        alertOnDown: true,
      },
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as {
      service: { id: string; autoRecover: boolean; alertOnDown: boolean };
    };
    serviceId = created.service.id;
    expect(created.service.autoRecover).toBe(true);
    expect(created.service.alertOnDown).toBe(true);

    const patchRes = await api(`/api/v1/services/${serviceId}`, {
      method: 'PATCH',
      token: adminToken,
      body: { autoRecover: false, alertOnDown: false, maxRestarts: 2 },
    });
    expect(patchRes.status).toBe(200);
    const patched = (await patchRes.json()) as {
      service: { autoRecover: boolean; alertOnDown: boolean; maxRestarts: number };
    };
    expect(patched.service.autoRecover).toBe(false);
    expect(patched.service.alertOnDown).toBe(false);
    expect(patched.service.maxRestarts).toBe(2);

    const heartbeat = await api(`/api/v1/devices/${deviceId}/heartbeat`, {
      method: 'POST',
      token: agentToken,
      body: {
        services: [
          {
            id: serviceId,
            name: 'web-api',
            runner: 'process',
            healthStatus: 'healthy',
            pid: 4242,
            ports: [8080],
            restartCount: 1,
            lastError: null,
          },
        ],
      },
    });
    expect(heartbeat.status).toBe(200);

    const listRes = await api(`/api/v1/services?deviceId=${deviceId}`, { token: adminToken });
    const list = (await listRes.json()) as {
      services: Array<{
        id: string;
        healthStatus: string;
        pid: number;
        restartCount: number;
        env: Record<string, string>;
      }>;
    };
    const service = list.services.find((item) => item.id === serviceId);
    expect(service?.healthStatus).toBe('healthy');
    expect(service?.pid).toBe(4242);
    expect(service?.restartCount).toBe(1);
    expect(service?.env.NODE_ENV).toBe('production');
  });

  test('secrets are encrypted and scoped inject_only tokens cannot read plaintext', async () => {
    const putRes = await api('/api/v1/secrets', {
      method: 'PUT',
      token: adminToken,
      body: {
        key: 'prod/db',
        value: 'super-secret-db-pass',
        scope: 'prod',
        deviceId,
        description: 'production database credential',
      },
    });
    expect(putRes.status).toBe(201);
    const putBody = (await putRes.json()) as { secret: Record<string, unknown> };
    expect(putBody.secret.key).toBe('prod/db');
    expect(putBody.secret.value).toBeUndefined();

    const stored = await db.queryOne<{ ciphertext: string }>(
      'SELECT ciphertext FROM secrets WHERE key = ?',
      ['prod/db'],
    );
    expect(stored?.ciphertext.startsWith('v1.')).toBe(true);
    expect(stored?.ciphertext).not.toContain('super-secret-db-pass');

    const adminRead = await api('/api/v1/secrets/prod%2Fdb', { token: adminToken });
    expect(adminRead.status).toBe(200);
    expect(((await adminRead.json()) as { value: string }).value).toBe('super-secret-db-pass');

    const tokenRes = await api('/api/v1/tokens', {
      method: 'POST',
      token: adminToken,
      body: {
        name: 'deployer',
        scope: {
          isFullAdmin: false,
          devices: ['*'],
          actions: ['exec'],
          secretMode: 'inject_only',
          secretScopes: ['prod'],
        },
        expiresInDays: 30,
      },
    });
    expect(tokenRes.status).toBe(201);
    const tokenBody = (await tokenRes.json()) as { plainToken: string };
    scopedToken = tokenBody.plainToken;

    const denied = await api('/api/v1/secrets/prod%2Fdb', { token: scopedToken });
    expect(denied.status).toBe(403);

    const listRes = await api('/api/v1/secrets?scope=prod', { token: scopedToken });
    expect(listRes.status).toBe(200);
    const list = (await listRes.json()) as {
      secrets: Array<{ key: string; value?: string }>;
    };
    expect(list.secrets[0]?.key).toBe('prod/db');
    expect(list.secrets[0]?.value).toBeUndefined();
  });

  test('inject_only token can issue a direct ticket with injected secrets', async () => {
    const res = await api('/api/v1/tickets', {
      method: 'POST',
      token: scopedToken,
      body: {
        deviceId,
        action: 'exec',
        secretRefs: ['prod'],
        ttlSeconds: 60,
      },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      ticket: string;
      expiresAt: number;
      injectedEnv: Record<string, string>;
      payload: { deviceId: string; action: string };
    };
    expect(body.ticket.length).toBeGreaterThan(10);
    expect(body.payload.deviceId).toBe(deviceId);
    expect(body.payload.action).toBe('exec');
    expect(body.injectedEnv['prod/db']).toBe('super-secret-db-pass');

    const verified = await verifyTicket(body.ticket, signingSecret);
    expect(verified.deviceId).toBe(deviceId);
    expect(verified.action).toBe('exec');
  });

  test('actions outside the scoped token are rejected', async () => {
    const res = await api(`/api/v1/devices/${deviceId}/heartbeat`, {
      method: 'POST',
      token: scopedToken,
      body: {},
    });
    expect(res.status).toBe(401);
  });

  test('audit log records trusted operations', async () => {
    const res = await api('/api/v1/audit?limit=100', { token: adminToken });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      logs: Array<{ action: string; status: string; deviceId: string | null }>;
    };
    const actions = body.logs.map((log) => log.action);
    expect(actions).toContain('device.create');
    expect(actions).toContain('service.create');
    expect(actions).toContain('secret.write');
    expect(actions).toContain('secret.read');
    expect(actions).toContain('ticket.issue');

    const filtered = await api(`/api/v1/audit?deviceId=${deviceId}`, { token: adminToken });
    const filteredBody = (await filtered.json()) as { logs: Array<{ deviceId: string | null }> };
    expect(filteredBody.logs.every((log) => log.deviceId === deviceId)).toBe(true);
  });

  test('offline alert check notifies once and de-duplicates', async () => {
    const stale = new Date(Date.now() - 3_600_000).toISOString();
    await db.run(
      'UPDATE devices SET sleep_policy = ?, offline_alert = 1, offline_grace_seconds = 180, last_seen_at = ? WHERE id = ?',
      ['always_on', stale, deviceId],
    );

    const sent: Array<{ to: string; subject: string; text: string }> = [];
    const now = Date.now();
    const first = await checkOfflineAlerts({
      db,
      alertEmailTo: 'ops@tarmac.test',
      sendEmail: async (msg) => {
        sent.push(msg);
      },
      now,
    });
    expect(first.alerted).toBe(1);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.subject).toContain('edge-1');

    const second = await checkOfflineAlerts({
      db,
      alertEmailTo: 'ops@tarmac.test',
      sendEmail: async (msg) => {
        sent.push(msg);
      },
      now: now + 60_000,
    });
    expect(second.alerted).toBe(0);
    expect(sent).toHaveLength(1);
  });

  test('heartbeat sends device_recovered notification once when an alerted offline device comes back online', async () => {
    const stale = new Date(Date.now() - 3_600_000).toISOString();
    await db.run(
      'UPDATE devices SET sleep_policy = ?, offline_alert = 1, offline_grace_seconds = 180, last_seen_at = ? WHERE id = ?',
      ['always_on', stale, deviceId],
    );
    await db.run("DELETE FROM alert_events WHERE device_id = ? AND type IN ('device_offline', 'device_recovered')", [
      deviceId,
    ]);

    const offlineRes = await checkOfflineAlerts({
      db,
      alertEmailTo: 'ops@tarmac.test',
      sendEmail: async () => {},
      now: Date.now(),
    });
    expect(offlineRes.alerted).toBe(1);

    const before = notificationMessages.length;
    const hb1 = await api(`/api/v1/devices/${deviceId}/heartbeat`, {
      method: 'POST',
      token: agentToken,
      body: {},
    });
    expect(hb1.status).toBe(200);
    expect(notificationMessages.length).toBe(before + 1);
    expect(notificationMessages[before]?.subject).toContain('is back online');
    expect(notificationMessages[before]?.metadata?.type).toBe('device_recovered');

    const alertsRes = await api(`/api/v1/alerts?deviceId=${deviceId}&limit=10`, { token: adminToken });
    const alertsBody = (await alertsRes.json()) as {
      alerts: Array<{ type: string; notified: boolean; message: string }>;
    };
    const recAlert = alertsBody.alerts.find((a) => a.type === 'device_recovered');
    expect(recAlert).toBeDefined();
    expect(recAlert?.notified).toBe(true);
    expect(recAlert?.message).toContain('is back online');

    // Subsequent immediate heartbeat does not duplicate recovery notification
    const hb2 = await api(`/api/v1/devices/${deviceId}/heartbeat`, {
      method: 'POST',
      token: agentToken,
      body: {},
    });
    expect(hb2.status).toBe(200);
    expect(notificationMessages.length).toBe(before + 1);

    // Stale without a prior device_offline alert does NOT emit a spurious recovery notification
    await db.run('UPDATE devices SET last_seen_at = ? WHERE id = ?', [stale, deviceId]);
    const hb3 = await api(`/api/v1/devices/${deviceId}/heartbeat`, {
      method: 'POST',
      token: agentToken,
      body: {},
    });
    expect(hb3.status).toBe(200);
    expect(notificationMessages.length).toBe(before + 1);
  });

  test('tokens can be revoked', async () => {
    const listRes = await api('/api/v1/tokens', { token: adminToken });
    const list = (await listRes.json()) as { tokens: Array<{ id: string; name: string }> };
    const deployer = list.tokens.find((token) => token.name === 'deployer');
    expect(deployer).toBeDefined();

    const del = await api(`/api/v1/tokens/${deployer!.id}`, {
      method: 'DELETE',
      token: adminToken,
    });
    expect(del.status).toBe(200);

    const denied = await api('/api/v1/overview', { token: scopedToken });
    expect(denied.status).toBe(401);
  });

  test('device events respect alert_on_down and update service health', async () => {
    const createService = async (name: string, port: number, alertOnDown: boolean) => {
      const res = await api('/api/v1/services', {
        method: 'POST',
        token: adminToken,
        body: {
          deviceId,
          name,
          runner: 'process',
          command: 'node service.js',
          ports: [port],
          alertOnDown,
        },
      });
      expect(res.status).toBe(201);
      const body = (await res.json()) as { service: { id: string } };
      return body.service.id;
    };

    const noisyServiceId = await createService('noisy-service', 9200, true);
    const silentServiceId = await createService('silent-service', 9201, false);

    const beforeNoisy = notificationMessages.length;
    const noisyRes = await api(`/api/v1/devices/${deviceId}/events`, {
      method: 'POST',
      token: agentToken,
      body: {
        type: 'service.down',
        serviceId: noisyServiceId,
        serviceName: 'noisy-service',
        message: 'noisy-service crashed',
      },
    });
    expect(noisyRes.status).toBe(200);
    const noisyBody = (await noisyRes.json()) as {
      ok: boolean;
      notified: boolean;
      eventId: string;
    };
    expect(noisyBody.ok).toBe(true);
    expect(noisyBody.notified).toBe(true);
    expect(noisyBody.eventId.startsWith('alr_')).toBe(true);
    expect(notificationMessages.length).toBe(beforeNoisy + 1);

    let listRes = await api(`/api/v1/services?deviceId=${deviceId}`, { token: adminToken });
    let list = (await listRes.json()) as {
      services: Array<{ id: string; healthStatus: string }>;
    };
    expect(list.services.find((svc) => svc.id === noisyServiceId)?.healthStatus).toBe('unhealthy');

    const beforeSilent = notificationMessages.length;
    const silentRes = await api(`/api/v1/devices/${deviceId}/events`, {
      method: 'POST',
      token: agentToken,
      body: {
        type: 'service.down',
        serviceId: silentServiceId,
        serviceName: 'silent-service',
        message: 'silent-service crashed',
      },
    });
    expect(silentRes.status).toBe(200);
    const silentBody = (await silentRes.json()) as { notified: boolean };
    expect(silentBody.notified).toBe(false);
    expect(notificationMessages.length).toBe(beforeSilent);

    listRes = await api(`/api/v1/services?deviceId=${deviceId}`, { token: adminToken });
    list = (await listRes.json()) as {
      services: Array<{ id: string; healthStatus: string }>;
    };
    expect(list.services.find((svc) => svc.id === silentServiceId)?.healthStatus).toBe('unhealthy');

    const recoverRes = await api(`/api/v1/devices/${deviceId}/events`, {
      method: 'POST',
      token: agentToken,
      body: { type: 'service.recovered', serviceId: noisyServiceId, message: 'recovered' },
    });
    expect(recoverRes.status).toBe(200);

    listRes = await api(`/api/v1/services?deviceId=${deviceId}`, { token: adminToken });
    list = (await listRes.json()) as {
      services: Array<{ id: string; healthStatus: string }>;
    };
    expect(list.services.find((svc) => svc.id === noisyServiceId)?.healthStatus).toBe('healthy');
  });

  test('device events reject an invalid agent token', async () => {
    const res = await api(`/api/v1/devices/${deviceId}/events`, {
      method: 'POST',
      token: 'agt_invalid',
      body: { type: 'service.down', message: 'nope' },
    });
    expect(res.status).toBe(401);
  });

  test('port suggestions skip occupied device and service ports', async () => {
    const res = await api(`/api/v1/devices/${deviceId}/ports/suggest?start=8080`, {
      token: adminToken,
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { deviceId: string; port: number };
    expect(body.deviceId).toBe(deviceId);
    expect(body.port).toBe(8081);

    const defaultRes = await api(`/api/v1/devices/${deviceId}/ports/suggest`, {
      token: adminToken,
    });
    expect(defaultRes.status).toBe(200);
    const defaultBody = (await defaultRes.json()) as { port: number };
    expect(defaultBody.port).toBe(8000);
  });

  test('alerts can be listed newest first and filtered by device', async () => {
    const res = await api('/api/v1/alerts?limit=100', { token: adminToken });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      alerts: Array<{
        id: string;
        deviceId: string | null;
        serviceId: string | null;
        type: string;
        message: string | null;
        notified: boolean;
        createdAt: string;
      }>;
    };
    expect(Array.isArray(body.alerts)).toBe(true);
    expect(body.alerts.length).toBeGreaterThan(0);
    const first = body.alerts[0]!;
    expect(typeof first.id).toBe('string');
    expect('deviceId' in first).toBe(true);
    expect('serviceId' in first).toBe(true);
    expect(typeof first.type).toBe('string');
    expect(typeof first.notified).toBe('boolean');
    expect(typeof first.createdAt).toBe('string');

    for (let i = 1; i < body.alerts.length; i += 1) {
      const previous = Date.parse(body.alerts[i - 1]!.createdAt);
      const current = Date.parse(body.alerts[i]!.createdAt);
      expect(previous >= current).toBe(true);
    }

    const filteredRes = await api(`/api/v1/alerts?deviceId=${deviceId}`, { token: adminToken });
    expect(filteredRes.status).toBe(200);
    const filtered = (await filteredRes.json()) as {
      alerts: Array<{ deviceId: string | null }>;
    };
    expect(filtered.alerts.every((alert) => alert.deviceId === deviceId)).toBe(true);
  });

  test('admin can trigger a test alert and it is recorded', async () => {
    const before = notificationMessages.length;
    const res = await api('/api/v1/alerts/test', { method: 'POST', token: adminToken });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      ok: boolean;
      notified: boolean;
      channels: string[];
    };
    expect(body.ok).toBe(true);
    expect(body.notified).toBe(true);
    expect(body.channels).toContain('test');
    expect(notificationMessages.length).toBe(before + 1);

    const alertsRes = await api('/api/v1/alerts?limit=100', { token: adminToken });
    const alerts = (await alertsRes.json()) as { alerts: Array<{ type: string }> };
    expect(alerts.alerts.some((alert) => alert.type === 'alert.test')).toBe(true);

    const auditRes = await api('/api/v1/audit?limit=100', { token: adminToken });
    const audit = (await auditRes.json()) as { logs: Array<{ action: string }> };
    expect(audit.logs.some((log) => log.action === 'alert.test')).toBe(true);
  });

  test('admin can configure alert recipient emails and webhook URL online', async () => {
    const initialRes = await api('/api/v1/alerts/settings', { token: adminToken });
    expect(initialRes.status).toBe(200);
    const initial = (await initialRes.json()) as {
      emailTo: string;
      envEmailTo: string | null;
      overrideEmailTo: string | null;
      emailSenderConfigured: boolean;
    };
    expect(initial.emailTo).toBe('default-ops@tarmac.test');
    expect(initial.envEmailTo).toBe('default-ops@tarmac.test');
    expect(initial.overrideEmailTo).toBeNull();
    expect(initial.emailSenderConfigured).toBe(true);

    // Invalid email / webhook URL return 400
    const badEmailRes = await api('/api/v1/alerts/settings', {
      method: 'PUT',
      token: adminToken,
      body: { emailTo: 'not-an-email' },
    });
    expect(badEmailRes.status).toBe(400);

    const badWebhookRes = await api('/api/v1/alerts/settings', {
      method: 'PUT',
      token: adminToken,
      body: { webhookUrl: 'ftp://invalid.example.com/hook' },
    });
    expect(badWebhookRes.status).toBe(400);

    // Update recipient list + webhook URL
    const updateRes = await api('/api/v1/alerts/settings', {
      method: 'PUT',
      token: adminToken,
      body: {
        emailTo: 'primary@tarmac.test, second@tarmac.test',
        webhookUrl: 'https://hooks.example.com/tarmac-alerts',
      },
    });
    expect(updateRes.status).toBe(200);
    const updated = (await updateRes.json()) as {
      emailTo: string;
      webhookUrl: string;
      overrideEmailTo: string | null;
      channels: string[];
    };
    expect(updated.emailTo).toBe('primary@tarmac.test, second@tarmac.test');
    expect(updated.overrideEmailTo).toBe('primary@tarmac.test, second@tarmac.test');
    expect(updated.webhookUrl).toBe('https://hooks.example.com/tarmac-alerts');
    expect(updated.channels).toContain('webhook');

    // Sending test alert uses overridden recipients + webhook
    const before = notificationMessages.length;
    const testRes = await api('/api/v1/alerts/test', { method: 'POST', token: adminToken });
    expect(testRes.status).toBe(200);
    const lastMsg = notificationMessages[before];
    expect(lastMsg?.to).toBe('primary@tarmac.test, second@tarmac.test');
    expect(lastMsg?.webhookUrl).toBe('https://hooks.example.com/tarmac-alerts');

    // checkOfflineAlerts also reads persisted alert settings override
    const stale = new Date(Date.now() - 7_200_000).toISOString();
    await db.run(
      'UPDATE devices SET sleep_policy = ?, offline_alert = 1, offline_grace_seconds = 60, last_seen_at = ? WHERE id = ?',
      ['always_on', stale, deviceId],
    );
    await db.run("DELETE FROM alert_events WHERE device_id = ? AND type = 'device_offline'", [deviceId]);
    const sentEmails: Array<{ to: string; subject: string; text: string }> = [];
    const offlineCheck = await checkOfflineAlerts({
      db,
      alertEmailTo: 'default-ops@tarmac.test',
      sendEmail: async (msg) => {
        sentEmails.push(msg);
      },
      now: Date.now(),
    });
    expect(offlineCheck.alerted).toBe(1);
    expect(sentEmails[0]?.to).toBe('primary@tarmac.test, second@tarmac.test');

    // Clearing overrides reverts to env default
    const clearRes = await api('/api/v1/alerts/settings', {
      method: 'PUT',
      token: adminToken,
      body: { emailTo: '', webhookUrl: '' },
    });
    expect(clearRes.status).toBe(200);
    const cleared = (await clearRes.json()) as {
      emailTo: string;
      webhookUrl: string;
      overrideEmailTo: string | null;
    };
    expect(cleared.overrideEmailTo).toBeNull();
    expect(cleared.emailTo).toBe('default-ops@tarmac.test');
    expect(cleared.webhookUrl).toBe('');
  });

  test('tasks can be created, listed, fetched and updated', async () => {
    const createRes = await api('/api/v1/tasks', {
      method: 'POST',
      token: adminToken,
      body: {
        deviceId,
        name: 'nightly-backup',
        command: 'sh backup.sh',
        cwd: '/srv/app',
        scheduleCron: '*/5 * * * *',
        secretRefs: ['prod/db'],
        timeoutSeconds: 300,
        enabled: true,
        alertOnFailure: true,
        notes: 'nightly backup',
      },
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as {
      task: {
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
      };
    };
    taskId = created.task.id;
    expect(taskId.startsWith('tsk_')).toBe(true);
    expect(created.task.deviceId).toBe(deviceId);
    expect(created.task.name).toBe('nightly-backup');
    expect(created.task.command).toBe('sh backup.sh');
    expect(created.task.cwd).toBe('/srv/app');
    expect(created.task.scheduleCron).toBe('*/5 * * * *');
    expect(created.task.secretRefs).toEqual(['prod/db']);
    expect(created.task.timeoutSeconds).toBe(300);
    expect(created.task.enabled).toBe(true);
    expect(created.task.alertOnFailure).toBe(true);
    expect(created.task.lastRunAt).toBeNull();
    expect(created.task.lastStatus).toBeNull();

    const duplicate = await api('/api/v1/tasks', {
      method: 'POST',
      token: adminToken,
      body: { deviceId, name: 'nightly-backup', command: 'true' },
    });
    expect(duplicate.status).toBe(409);

    const listRes = await api(`/api/v1/tasks?deviceId=${deviceId}`, { token: adminToken });
    expect(listRes.status).toBe(200);
    const list = (await listRes.json()) as { tasks: Array<{ id: string }> };
    expect(list.tasks.some((task) => task.id === taskId)).toBe(true);

    const getRes = await api(`/api/v1/tasks/${taskId}`, { token: adminToken });
    expect(getRes.status).toBe(200);
    const fetched = (await getRes.json()) as { task: { id: string; name: string } };
    expect(fetched.task.id).toBe(taskId);
    expect(fetched.task.name).toBe('nightly-backup');

    expect((await api('/api/v1/tasks/tsk_missing', { token: adminToken })).status).toBe(404);

    const patchRes = await api(`/api/v1/tasks/${taskId}`, {
      method: 'PATCH',
      token: adminToken,
      body: {
        name: 'nightly-backup-v2',
        command: 'sh backup2.sh',
        timeoutSeconds: 600,
        notes: 'updated backup',
      },
    });
    expect(patchRes.status).toBe(200);
    const patched = (await patchRes.json()) as {
      task: { name: string; command: string; timeoutSeconds: number; notes: string | null };
    };
    expect(patched.task.name).toBe('nightly-backup-v2');
    expect(patched.task.command).toBe('sh backup2.sh');
    expect(patched.task.timeoutSeconds).toBe(600);
    expect(patched.task.notes).toBe('updated backup');
  });

  test('heartbeat advertises enabled cron tasks for agent-side scheduling', async () => {
    const disabledRes = await api('/api/v1/tasks', {
      method: 'POST',
      token: adminToken,
      body: {
        deviceId,
        name: 'disabled-task',
        command: 'true',
        scheduleCron: '0 * * * *',
        enabled: false,
      },
    });
    expect(disabledRes.status).toBe(201);
    const disabledTask = (await disabledRes.json()) as { task: { id: string } };

    const manualRes = await api('/api/v1/tasks', {
      method: 'POST',
      token: adminToken,
      body: {
        deviceId,
        name: 'manual-only',
        command: 'true',
        scheduleCron: null,
        enabled: true,
      },
    });
    expect(manualRes.status).toBe(201);
    const manualTask = (await manualRes.json()) as { task: { id: string } };

    const res = await api(`/api/v1/devices/${deviceId}/heartbeat`, {
      method: 'POST',
      token: agentToken,
      body: {},
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      scheduledTasks: Array<{
        id: string;
        name: string;
        command: string;
        cwd: string | null;
        scheduleCron: string | null;
        timeoutSeconds: number;
      }>;
    };
    expect(Array.isArray(body.scheduledTasks)).toBe(true);

    const scheduled = body.scheduledTasks.find((task) => task.id === taskId);
    expect(scheduled).toMatchObject({
      name: 'nightly-backup-v2',
      command: 'sh backup2.sh',
      cwd: '/srv/app',
      scheduleCron: '*/5 * * * *',
      timeoutSeconds: 600,
    });
    expect(body.scheduledTasks.some((task) => task.id === disabledTask.task.id)).toBe(false);
    expect(body.scheduledTasks.some((task) => task.id === manualTask.task.id)).toBe(false);
  });

  test('task runs update status and agent failures alert only when configured', async () => {
    const successRes = await api(`/api/v1/tasks/${taskId}/runs`, {
      method: 'POST',
      token: adminToken,
      body: {
        taskId,
        trigger: 'manual',
        status: 'success',
        exitCode: 0,
        stdout: 'backup complete',
        stderr: '',
        durationMs: 1234,
      },
    });
    expect(successRes.status).toBe(201);
    const success = (await successRes.json()) as {
      run: {
        id: string;
        taskId: string;
        trigger: string;
        status: string;
        exitCode: number | null;
        stdout: string;
        durationMs: number;
      };
      notified: boolean;
    };
    expect(success.run.id.startsWith('run_')).toBe(true);
    expect(success.run.taskId).toBe(taskId);
    expect(success.run.trigger).toBe('manual');
    expect(success.run.status).toBe('success');
    expect(success.run.exitCode).toBe(0);
    expect(success.run.stdout).toBe('backup complete');
    expect(success.run.durationMs).toBe(1234);
    expect(success.notified).toBe(false);

    let taskRes = await api(`/api/v1/tasks/${taskId}`, { token: adminToken });
    let taskBody = (await taskRes.json()) as {
      task: { lastRunAt: string | null; lastStatus: string | null };
    };
    expect(taskBody.task.lastStatus).toBe('success');
    expect(taskBody.task.lastRunAt).not.toBeNull();

    const beforeAlert = notificationMessages.length;
    const failedRes = await api(`/api/v1/tasks/${taskId}/runs`, {
      method: 'POST',
      token: adminToken,
      body: {
        taskId,
        trigger: 'cron',
        status: 'failed',
        exitCode: 17,
        stdout: '',
        stderr: 'disk full',
        durationMs: 987,
      },
    });
    expect(failedRes.status).toBe(201);
    const failed = (await failedRes.json()) as { run: { status: string }; notified: boolean };
    expect(failed.run.status).toBe('failed');
    expect(failed.notified).toBe(true);
    expect(notificationMessages.length).toBe(beforeAlert + 1);
    expect(notificationMessages[notificationMessages.length - 1]?.subject).toContain(
      'nightly-backup-v2',
    );

    taskRes = await api(`/api/v1/tasks/${taskId}`, { token: adminToken });
    taskBody = (await taskRes.json()) as {
      task: { lastRunAt: string | null; lastStatus: string | null };
    };
    expect(taskBody.task.lastStatus).toBe('failed');

    const alertsRes = await api('/api/v1/alerts?limit=100', { token: adminToken });
    const alerts = (await alertsRes.json()) as {
      alerts: Array<{ type: string; deviceId: string | null; message: string | null }>;
    };
    const taskAlert = alerts.alerts.find((alert) => alert.type === 'task.failed');
    expect(taskAlert).toBeDefined();
    expect(taskAlert?.deviceId).toBe(deviceId);
    expect(taskAlert?.message).toContain('disk full');

    const quietRes = await api('/api/v1/tasks', {
      method: 'POST',
      token: adminToken,
      body: {
        deviceId,
        name: 'quiet-task',
        command: 'false',
        alertOnFailure: false,
      },
    });
    expect(quietRes.status).toBe(201);
    const quietTask = (await quietRes.json()) as { task: { id: string } };

    const beforeQuiet = notificationMessages.length;
    const quietRunRes = await api(`/api/v1/devices/${deviceId}/task-runs`, {
      method: 'POST',
      token: agentToken,
      body: {
        taskId: quietTask.task.id,
        trigger: 'cron',
        status: 'failed',
        exitCode: 1,
        stdout: '',
        stderr: 'ignored',
        durationMs: 10,
      },
    });
    expect(quietRunRes.status).toBe(201);
    const quietRun = (await quietRunRes.json()) as {
      run: { taskId: string; status: string };
      notified: boolean;
    };
    expect(quietRun.run.taskId).toBe(quietTask.task.id);
    expect(quietRun.run.status).toBe('failed');
    expect(quietRun.notified).toBe(false);
    expect(notificationMessages.length).toBe(beforeQuiet);

    const agentRunQuery = await db.queryOne<{ total: number }>(
      'SELECT COUNT(*) AS total FROM task_runs WHERE task_id = ?',
      [quietTask.task.id],
    );
    expect(Number(agentRunQuery?.total ?? 0)).toBe(1);

    const runsRes = await api(`/api/v1/tasks/${taskId}/runs?limit=1`, { token: adminToken });
    expect(runsRes.status).toBe(200);
    const runs = (await runsRes.json()) as { runs: Array<{ taskId: string; status: string }> };
    expect(runs.runs).toHaveLength(1);
    expect(runs.runs[0]?.taskId).toBe(taskId);
    expect(runs.runs[0]?.status).toBe('failed');

    const deleteRes = await api(`/api/v1/tasks/${quietTask.task.id}`, {
      method: 'DELETE',
      token: adminToken,
    });
    expect(deleteRes.status).toBe(200);
    expect(((await deleteRes.json()) as { ok: boolean }).ok).toBe(true);
    expect((await api(`/api/v1/tasks/${quietTask.task.id}`, { token: adminToken })).status).toBe(
      404,
    );
    const remainingRuns = await db.queryOne<{ total: number }>(
      'SELECT COUNT(*) AS total FROM task_runs WHERE task_id = ?',
      [quietTask.task.id],
    );
    expect(Number(remainingRuns?.total ?? 0)).toBe(0);
  });
});

describe('Better Auth First-Time Setup Gate & Multi-User RBAC', () => {
  test('blocks API until first super_admin verifies email, then locks self-signup and allows inviting users', async () => {
    const authDb = new BunSqliteDriver(':memory:');
    await createTables(authDb);

    let capturedOtp = '';
    const authApp = createApp({
      db: authDb,
      masterKey: 'test-better-auth-secret-32-chars-minimum',
      runtime: 'bun',
      authBaseUrl: 'http://localhost',
      requireSetup: true,
      onOtpGenerated: ({ otp }) => {
        capturedOtp = otp;
      },
    });

    // 1. Before setup: /api/v1/setup/status reports initialized: false, protected routes return 503
    const statusBefore = await authApp.request('http://localhost/api/v1/setup/status');
    expect(statusBefore.status).toBe(200);
    expect((await statusBefore.json()) as { initialized: boolean }).toMatchObject({
      initialized: false,
      userCount: 0,
    });

    const blockedApi = await authApp.request('http://localhost/api/v1/devices');
    expect(blockedApi.status).toBe(503);

    // 2. First email sends OTP and verifies -> automatically promoted to super_admin
    const sendRes = await authApp.request(
      'http://localhost/api/auth/email-otp/send-verification-otp',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'owner@example.com', type: 'sign-in' }),
      },
    );
    expect(sendRes.status).toBe(200);
    expect(capturedOtp).toMatch(/^\d{6}$/);

    const signInRes = await authApp.request('http://localhost/api/auth/sign-in/email-otp', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'owner@example.com', otp: capturedOtp }),
    });
    expect(signInRes.status).toBe(200);
    const ownerCookie = signInRes.headers
      .getSetCookie()
      .map((c) => c.split(';')[0])
      .join('; ');

    // Setup status is now initialized
    const statusAfter = await authApp.request('http://localhost/api/v1/setup/status');
    expect((await statusAfter.json()) as { initialized: boolean }).toMatchObject({
      initialized: true,
      userCount: 1,
    });

    // 3. Owner whoami reports super_admin
    const whoamiRes = await authApp.request('http://localhost/api/v1/auth/whoami', {
      headers: { cookie: ownerCookie },
    });
    expect(whoamiRes.status).toBe(200);
    expect((await whoamiRes.json()) as { name: string; role: string }).toMatchObject({
      name: 'owner@example.com',
      role: 'super_admin',
    });

    // 4. Uninvited stranger is now blocked (403)
    const strangerRes = await authApp.request(
      'http://localhost/api/auth/email-otp/send-verification-otp',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'stranger@example.com', type: 'sign-in' }),
      },
    );
    expect(strangerRes.status).toBe(403);

    // 5. Super admin adds a viewer user
    const inviteRes = await authApp.request('http://localhost/api/v1/users', {
      method: 'POST',
      headers: { cookie: ownerCookie, 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'viewer@example.com', role: 'viewer' }),
    });
    expect(inviteRes.status).toBe(201);

    // 6. Invited viewer can sign in via Email OTP, can read devices, but CANNOT add users
    capturedOtp = '';
    const vSend = await authApp.request(
      'http://localhost/api/auth/email-otp/send-verification-otp',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'viewer@example.com', type: 'sign-in' }),
      },
    );
    expect(vSend.status).toBe(200);
    expect(capturedOtp).toMatch(/^\d{6}$/);

    const vSignIn = await authApp.request('http://localhost/api/auth/sign-in/email-otp', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'viewer@example.com', otp: capturedOtp }),
    });
    expect(vSignIn.status).toBe(200);
    const viewerCookie = vSignIn.headers
      .getSetCookie()
      .map((c) => c.split(';')[0])
      .join('; ');

    const viewerDevices = await authApp.request('http://localhost/api/v1/devices', {
      headers: { cookie: viewerCookie },
    });
    expect(viewerDevices.status).toBe(200);

    const viewerInviteBlocked = await authApp.request('http://localhost/api/v1/users', {
      method: 'POST',
      headers: { cookie: viewerCookie, 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'hacker@example.com', role: 'admin' }),
    });
    expect(viewerInviteBlocked.status).toBe(403);

    // 7. Browser Device Authorization Flow (like `cf auth login`)
    const startDevAuth = await authApp.request('http://localhost/api/v1/auth/device/start', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'antigravity-cli' }),
    });
    expect(startDevAuth.status).toBe(201);
    const started = (await startDevAuth.json()) as {
      deviceCode: string;
      userCode: string;
      verificationUrl: string;
    };
    expect(started.userCode).toMatch(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/);
    expect(started.verificationUrl).toContain(`/authorize?code=${started.userCode}`);

    const pollPending = await authApp.request('http://localhost/api/v1/auth/device/poll', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ deviceCode: started.deviceCode }),
    });
    expect((await pollPending.json()) as { status: string }).toMatchObject({ status: 'pending' });

    const approveRes = await authApp.request('http://localhost/api/v1/auth/device/approve', {
      method: 'POST',
      headers: { cookie: ownerCookie, 'content-type': 'application/json' },
      body: JSON.stringify({ userCode: started.userCode, decision: 'approve' }),
    });
    expect(approveRes.status).toBe(200);

    const pollApproved = await authApp.request('http://localhost/api/v1/auth/device/poll', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ deviceCode: started.deviceCode }),
    });
    const approvedBody = (await pollApproved.json()) as { status: string; token: string };
    expect(approvedBody.status).toBe('approved');
    expect(approvedBody.token.startsWith('tmc_')).toBe(true);

    // Second poll is rejected / expired (one-time retrieval)
    const pollTwice = await authApp.request('http://localhost/api/v1/auth/device/poll', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ deviceCode: started.deviceCode }),
    });
    expect((await pollTwice.json()) as { status: string }).toMatchObject({ status: 'expired' });

    // Issued token works immediately on /api/v1/auth/whoami
    const cliWhoami = await authApp.request('http://localhost/api/v1/auth/whoami', {
      headers: { authorization: `Bearer ${approvedBody.token}` },
    });
    expect(cliWhoami.status).toBe(200);

    authDb.close();
  });

  test('migrates legacy devices table, tracks agentVersion, and manages pendingUpgrade lifecycle', async () => {
    const legacyDb = new BunSqliteDriver(':memory:');
    // Create pre-0.2.2 devices table missing agent_version & pending_upgrade_json
    await legacyDb.exec(`
      CREATE TABLE devices (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL UNIQUE,
        hostname TEXT,
        os TEXT,
        arch TEXT,
        profile TEXT NOT NULL DEFAULT 'standard',
        sleep_policy TEXT NOT NULL DEFAULT 'always_on',
        offline_alert INTEGER NOT NULL DEFAULT 0,
        offline_grace_seconds INTEGER NOT NULL DEFAULT 180,
        disk_alert_percent INTEGER NOT NULL DEFAULT 85,
        direct_url TEXT,
        agent_token_hash TEXT,
        signing_secret_enc TEXT,
        tags_json TEXT NOT NULL DEFAULT '[]',
        access_endpoints_json TEXT NOT NULL DEFAULT '[]',
        capabilities_json TEXT NOT NULL DEFAULT '[]',
        metrics_json TEXT,
        ports_json TEXT NOT NULL DEFAULT '[]',
        notes TEXT,
        last_seen_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);

    await createTables(legacyDb);
    const cols = await legacyDb.query<{ name: string }>('PRAGMA table_info(devices)');
    expect(cols.map((c) => c.name)).toContain('agent_version');
    expect(cols.map((c) => c.name)).toContain('pending_upgrade_json');

    const vApp = createApp({ db: legacyDb, masterKey: MASTER_KEY, runtime: 'bun', localMode: true });

    const regLegacy = await vApp.request('http://localhost/api/v1/devices', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'legacy-box', os: 'linux', arch: 'x64' }),
    });
    expect(regLegacy.status).toBe(201);
    const regBody = (await regLegacy.json()) as { device: { id: string }; agentToken: string };
    const legacyDevId = regBody.device.id;

    // Legacy 0.2.1 heartbeat
    await vApp.request(`http://localhost/api/v1/devices/${legacyDevId}/heartbeat`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${regBody.agentToken}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ agentVersion: '0.2.1' }),
    });

    const inspectLegacy = (
      (await (await vApp.request(`http://localhost/api/v1/devices/${legacyDevId}`)).json()) as {
        device: {
          agentVersion: string;
          coreVersion: string;
          updateAvailable: boolean;
          supportsSelfUpdate: boolean;
        };
      }
    ).device;
    expect(inspectLegacy.agentVersion).toBe('0.2.1');
    expect(inspectLegacy.coreVersion).toBe(TARMAC_VERSION);
    expect(inspectLegacy.updateAvailable).toBe(true);
    expect(inspectLegacy.supportsSelfUpdate).toBe(false);

    const overviewRes = (await (
      await vApp.request('http://localhost/api/v1/overview')
    ).json()) as {
      coreVersion: string;
      counts: { outdatedDevices: number };
    };
    expect(overviewRes.coreVersion).toBe(TARMAC_VERSION);
    expect(overviewRes.counts.outdatedDevices).toBe(1);

    // Queueing upgrade on 0.2.1 reports cli_required
    const reqLegacyUpgrade = (await (
      await vApp.request(`http://localhost/api/v1/devices/${legacyDevId}/upgrade`, {
        method: 'POST',
      })
    ).json()) as { mode: string; supportsSelfUpdate: boolean };
    expect(reqLegacyUpgrade.mode).toBe('cli_required');
    expect(reqLegacyUpgrade.supportsSelfUpdate).toBe(false);

    // Cancel works cleanly
    const delUpgrade = await vApp.request(
      `http://localhost/api/v1/devices/${legacyDevId}/upgrade`,
      { method: 'DELETE' },
    );
    expect(delUpgrade.status).toBe(200);

    // Simulate self-updatable agent (0.2.2) targeting 0.2.3
    await vApp.request(`http://localhost/api/v1/devices/${legacyDevId}/heartbeat`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${regBody.agentToken}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ agentVersion: '0.2.2' }),
    });

    const reqModernUpgrade = (await (
      await vApp.request(`http://localhost/api/v1/devices/${legacyDevId}/upgrade`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ targetVersion: '0.2.3' }),
      })
    ).json()) as { mode: string; supportsSelfUpdate: boolean; pendingUpgrade: { status: string } };
    expect(reqModernUpgrade.mode).toBe('heartbeat_queued');
    expect(reqModernUpgrade.supportsSelfUpdate).toBe(true);
    expect(reqModernUpgrade.pendingUpgrade.status).toBe('queued');

    // First 0.2.2 heartbeat receives pendingUpgrade and transitions DB to in_progress
    const hbDispatch = (await (
      await vApp.request(`http://localhost/api/v1/devices/${legacyDevId}/heartbeat`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${regBody.agentToken}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ agentVersion: '0.2.2' }),
      })
    ).json()) as { pendingUpgrade: { targetVersion: string; status: string } | null };
    expect(hbDispatch.pendingUpgrade?.targetVersion).toBe('0.2.3');

    const duringUpgrade = (
      (await (await vApp.request(`http://localhost/api/v1/devices/${legacyDevId}`)).json()) as {
        device: { pendingUpgrade: { status: string } | null };
      }
    ).device;
    expect(duringUpgrade.pendingUpgrade?.status).toBe('in_progress');

    // Failure report marks pendingUpgrade failed
    await vApp.request(`http://localhost/api/v1/devices/${legacyDevId}/heartbeat`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${regBody.agentToken}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        agentVersion: '0.2.2',
        upgradeResult: { status: 'failed', error: 'Checksum mismatch' },
      }),
    });
    const failedState = (
      (await (await vApp.request(`http://localhost/api/v1/devices/${legacyDevId}`)).json()) as {
        device: { pendingUpgrade: { status: string; error: string | null } | null };
      }
    ).device;
    expect(failedState.pendingUpgrade?.status).toBe('failed');
    expect(failedState.pendingUpgrade?.error).toBe('Checksum mismatch');

    // Upgraded agent heartbeat (0.2.3) automatically clears pendingUpgrade
    await vApp.request(`http://localhost/api/v1/devices/${legacyDevId}/heartbeat`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${regBody.agentToken}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ agentVersion: '0.2.3' }),
    });
    const clearedState = (
      (await (await vApp.request(`http://localhost/api/v1/devices/${legacyDevId}`)).json()) as {
        device: {
          agentVersion: string;
          updateAvailable: boolean;
          pendingUpgrade: unknown;
        };
      }
    ).device;
    expect(clearedState.agentVersion).toBe('0.2.3');
    expect(clearedState.updateAvailable).toBe(false);
    expect(clearedState.pendingUpgrade).toBeNull();

    // Explicit targetVersion: 'latest' dispatches once on first heartbeat, then clears on next heartbeat
    await vApp.request(`http://localhost/api/v1/devices/${legacyDevId}/upgrade`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ targetVersion: 'latest' }),
    });
    const latestDispatch = (await (
      await vApp.request(`http://localhost/api/v1/devices/${legacyDevId}/heartbeat`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${regBody.agentToken}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ agentVersion: TARMAC_VERSION }),
      })
    ).json()) as { pendingUpgrade: { targetVersion: string } | null };
    expect(latestDispatch.pendingUpgrade?.targetVersion).toBe('latest');

    await vApp.request(`http://localhost/api/v1/devices/${legacyDevId}/heartbeat`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${regBody.agentToken}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ agentVersion: TARMAC_VERSION }),
    });
    const afterLatest = (
      (await (await vApp.request(`http://localhost/api/v1/devices/${legacyDevId}`)).json()) as {
        device: { pendingUpgrade: unknown };
      }
    ).device;
    expect(afterLatest.pendingUpgrade).toBeNull();

    legacyDb.close();
  });

  test('invalidates stale process PIDs on bootId change and serves desired-services with scoped secrets', async () => {
    const rDb = new BunSqliteDriver(':memory:');
    await createTables(rDb);
    const rApp = createApp({ db: rDb, masterKey: MASTER_KEY, runtime: 'bun', localMode: true });

    const cols = await rDb.query<{ name: string }>('PRAGMA table_info(devices)');
    expect(cols.map((c) => c.name)).toContain('agent_boot_id');

    const reg = await rApp.request('http://localhost/api/v1/devices', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'rehydrate-box', os: 'linux', arch: 'x64' }),
    });
    const { device, agentToken: devToken } = (await reg.json()) as {
      device: { id: string };
      agentToken: string;
    };

    // Register another device to verify device-scoped secrets are NOT leaked
    const regOther = await rApp.request('http://localhost/api/v1/devices', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'other-box', os: 'linux', arch: 'x64' }),
    });
    const { device: otherDevice } = (await regOther.json()) as { device: { id: string } };

    // Upsert global, device-specific, and other-device secrets
    await rApp.request('http://localhost/api/v1/secrets', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ key: 'APP_KEY', value: 'global-val', scope: 'app/prod' }),
    });
    await rApp.request('http://localhost/api/v1/secrets', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        key: 'DEV_KEY',
        value: 'device-val',
        scope: 'app/prod',
        deviceId: device.id,
      }),
    });
    await rApp.request('http://localhost/api/v1/secrets', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        key: 'OTHER_KEY',
        value: 'secret-other',
        scope: 'app/prod',
        deviceId: otherDevice.id,
      }),
    });

    // Create one autoRecover process service and one non-autoRecover service
    await rApp.request('http://localhost/api/v1/services', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        deviceId: device.id,
        name: 'worker-api',
        runner: 'process',
        command: 'node server.js',
        ports: [9001],
        secretRefs: ['app/prod'],
        autoRecover: true,
        maxRestarts: 5,
      }),
    });
    await rApp.request('http://localhost/api/v1/services', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        deviceId: device.id,
        name: 'oneshot-svc',
        runner: 'process',
        command: 'echo hi',
        autoRecover: false,
      }),
    });

    // Heartbeat with boot-1 reports worker-api healthy with pid 4242
    const hb1 = (await (
      await rApp.request(`http://localhost/api/v1/devices/${device.id}/heartbeat`, {
        method: 'POST',
        headers: { authorization: `Bearer ${devToken}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          agentVersion: TARMAC_VERSION,
          bootId: 'boot-1',
          services: [
            {
              name: 'worker-api',
              runner: 'process',
              healthStatus: 'healthy',
              pid: 4242,
              ports: [9001],
              restartCount: 0,
            },
          ],
        }),
      })
    ).json()) as { rehydrateServices: boolean };
    expect(hb1.rehydrateServices).toBe(false);

    // Heartbeat with boot-2 and empty services invalidates stale pid/status and sets rehydrateServices=true
    const hb2 = (await (
      await rApp.request(`http://localhost/api/v1/devices/${device.id}/heartbeat`, {
        method: 'POST',
        headers: { authorization: `Bearer ${devToken}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          agentVersion: TARMAC_VERSION,
          bootId: 'boot-2',
          services: [],
        }),
      })
    ).json()) as { rehydrateServices: boolean };
    expect(hb2.rehydrateServices).toBe(true);

    const svcList = (await (
      await rApp.request(`http://localhost/api/v1/services?deviceId=${device.id}`)
    ).json()) as { services: Array<{ name: string; healthStatus: string; pid: number | null }> };
    const workerAfterReboot = svcList.services.find((s) => s.name === 'worker-api');
    expect(workerAfterReboot?.healthStatus).toBe('stopped');
    expect(workerAfterReboot?.pid).toBeNull();

    // Rejects invalid agent token
    const badRes = await rApp.request(
      `http://localhost/api/v1/devices/${device.id}/desired-services`,
      { headers: { authorization: 'Bearer wrong-token' } },
    );
    expect(badRes.status).toBe(401);

    // Returns only autoRecover=true process services with global + device-scoped Vault secrets
    const desiredRes = await rApp.request(
      `http://localhost/api/v1/devices/${device.id}/desired-services`,
      { headers: { authorization: `Bearer ${devToken}` } },
    );
    expect(desiredRes.status).toBe(200);
    const desiredBody = (await desiredRes.json()) as {
      services: Array<{ name: string; env: Record<string, string> }>;
    };
    expect(desiredBody.services.map((s) => s.name)).toEqual(['worker-api']);
    expect(desiredBody.services[0]!.env).toEqual({
      APP_KEY: 'global-val',
      DEV_KEY: 'device-val',
    });

    rDb.close();
  });
});
