import { describe, expect, test } from 'bun:test';
import {
  canAccessDevice,
  canAccessSecret,
  canPerformAction,
  decryptSecret,
  encryptSecret,
  generateRandomToken,
  hashToken,
  matchesCron,
  signTicket,
  verifyTicket,
} from './index.ts';

describe('@tarmac/shared crypto', () => {
  test('AES-256-GCM encrypt/decrypt roundtrip', async () => {
    const cipher = await encryptSecret('super-secret-db-pass', 'master-key-123');
    expect(cipher.startsWith('v1.')).toBe(true);
    const plain = await decryptSecret(cipher, 'master-key-123');
    expect(plain).toBe('super-secret-db-pass');
  });

  test('HMAC ticket sign and verify', async () => {
    const now = 1_700_000_000;
    const ticket = await signTicket(
      {
        jti: 'jti_1',
        deviceId: 'dev_1',
        tokenId: 'tok_1',
        action: 'exec',
        iat: now,
        exp: now + 60,
      },
      'agent-secret-xyz',
    );
    const verified = await verifyTicket(ticket, 'agent-secret-xyz', now + 30);
    expect(verified.deviceId).toBe('dev_1');
    expect(verified.action).toBe('exec');

    await expect(verifyTicket(ticket, 'agent-secret-xyz', now + 61)).rejects.toThrow('expired');
    await expect(verifyTicket(ticket, 'wrong-secret', now + 10)).rejects.toThrow('signature');
  });

  test('token generation and hashing', async () => {
    const token = generateRandomToken('tmc');
    expect(token.startsWith('tmc_')).toBe(true);
    const h1 = await hashToken(token);
    const h2 = await hashToken(token);
    expect(h1).toBe(h2);
    expect(h1.length).toBe(64);
  });
});

describe('@tarmac/shared scopes', () => {
  test('full admin bypasses restrictions', () => {
    const scope = {
      isFullAdmin: true,
      devices: [],
      actions: [],
      secretMode: 'none' as const,
      secretScopes: [],
    };
    expect(canPerformAction(scope, 'deploy')).toBe(true);
    expect(canAccessDevice(scope, 'dev_x')).toBe(true);
    expect(canAccessSecret(scope, 'prod/db', 'write')).toBe(true);
  });

  test('scoped token enforces device, action, and secret boundaries', () => {
    const scope = {
      isFullAdmin: false,
      devices: ['dev_vps1', 'tag:staging'],
      actions: ['read' as const, 'deploy' as const],
      secretMode: 'inject_only' as const,
      secretScopes: ['app/*'],
    };
    expect(canPerformAction(scope, 'deploy')).toBe(true);
    expect(canPerformAction(scope, 'exec')).toBe(false);
    expect(canAccessDevice(scope, 'dev_vps1')).toBe(true);
    expect(canAccessDevice(scope, 'dev_2', ['staging'])).toBe(true);
    expect(canAccessDevice(scope, 'dev_3', ['prod'])).toBe(false);
    expect(canAccessSecret(scope, 'app/api', 'inject_only')).toBe(true);
    expect(canAccessSecret(scope, 'app/api', 'read')).toBe(false);
    expect(canAccessSecret(scope, 'infra/root', 'inject_only')).toBe(false);
  });
});

describe('@tarmac/shared cron', () => {
  test('matches standard 5-field cron and presets', () => {
    const d = new Date(2026, 11, 7, 3, 15, 0); // Mon Dec 7 2026 03:15 (dow=1)
    expect(matchesCron('15 3 * * *', d)).toBe(true);
    expect(matchesCron('*/5 3 * * 1-5', d)).toBe(true);
    expect(matchesCron('0 3 * * *', d)).toBe(false);
    expect(matchesCron('@daily', new Date(2026, 11, 7, 0, 0, 0))).toBe(true);
    expect(matchesCron('@hourly', new Date(2026, 11, 7, 14, 0, 0))).toBe(true);
  });
});
