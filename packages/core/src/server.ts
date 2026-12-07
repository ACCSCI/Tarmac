import { existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateId, generateRandomToken, hashToken } from '@tarmac/shared';
import { createApp, checkOfflineAlerts } from './app.ts';
import { BunSqliteDriver } from './db/driver.ts';
import { createTables } from './db/schema.ts';
import { createNotifier } from './notifier.ts';

const port = Number(process.env.PORT ?? 8787);
const dbPath = process.env.TARMAC_DB_PATH ?? './tarmac.db';
const masterKey = process.env.TARMAC_MASTER_KEY;

if (!masterKey) {
  console.error(
    'FATAL: TARMAC_MASTER_KEY is required (used for AES-256-GCM secret encryption).',
  );
  process.exit(1);
}

const db = new BunSqliteDriver(dbPath);
await createTables(db);

const tokenCount = await db.queryOne<{ total: number }>('SELECT COUNT(*) AS total FROM tokens');
if (!tokenCount || Number(tokenCount.total) === 0) {
  const adminToken = process.env.TARMAC_ADMIN_TOKEN ?? generateRandomToken('tmc');
  const tokenHash = await hashToken(adminToken);
  const timestamp = new Date().toISOString();
  await db.run(
    `INSERT INTO tokens
      (id, name, token_hash, scope_json, expires_at, revoked_at, last_used_at, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      generateId('tok'),
      'bootstrap-admin',
      tokenHash,
      JSON.stringify({
        isFullAdmin: true,
        devices: ['*'],
        actions: ['admin'],
        secretMode: 'write',
        secretScopes: ['*'],
      }),
      null,
      null,
      timestamp,
      timestamp,
    ],
  );

  console.log('');
  console.log('============================================================');
  console.log('  Tarmac Core bootstrap: initial Full Admin Token created');
  console.log('------------------------------------------------------------');
  console.log(`  Token: ${adminToken}`);
  console.log('  Store this token securely. It will not be shown again.');
  console.log('============================================================');
  console.log('');
}

const notifier = createNotifier({
  cfAccountId: process.env.CF_ACCOUNT_ID,
  cfEmailApiToken: process.env.CF_EMAIL_API_TOKEN,
  resendApiKey: process.env.RESEND_API_KEY,
  emailFrom: process.env.TARMAC_EMAIL_FROM,
  emailTo: process.env.TARMAC_ALERT_EMAIL_TO,
  webhookUrl: process.env.TARMAC_ALERT_WEBHOOK_URL,
});

const requireSetup = process.env.TARMAC_REQUIRE_SETUP !== 'false';

const app = createApp({
  db,
  masterKey,
  runtime: 'bun',
  notifier,
  alertEmailTo: process.env.TARMAC_ALERT_EMAIL_TO,
  authBaseUrl: process.env.BETTER_AUTH_URL ?? `http://127.0.0.1:${port}`,
  allowedEmails: process.env.TARMAC_ALLOWED_EMAILS?.split(','),
  requireSetup,
});

const userCountRow = await db.queryOne<{ total: number }>('SELECT COUNT(*) AS total FROM tarmac_users');
if (requireSetup && Number(userCountRow?.total ?? 0) === 0) {
  console.log('');
  console.log('============================================================');
  console.log('  Tarmac First-Time Setup Required');
  console.log('  Open the Web Dashboard and verify your Super Admin email');
  console.log('  before using the control plane.');
  console.log('============================================================');
  console.log('');
}

const moduleDir = path.dirname(fileURLToPath(import.meta.url));
const webDistDir = path.resolve(moduleDir, '../../web/dist');
const webIndexFile = path.join(webDistDir, 'index.html');
const hasWebDist = existsSync(webIndexFile);

function serveStatic(pathname: string): Response {
  let decoded = pathname;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    decoded = pathname;
  }
  const relative = path.normalize(decoded).replace(/^[/\\]+/, '');
  const candidate = path.resolve(webDistDir, relative);
  if (
    candidate === webDistDir ||
    candidate.startsWith(`${webDistDir}${path.sep}`)
  ) {
    try {
      if (existsSync(candidate) && statSync(candidate).isFile()) {
        return new Response(Bun.file(candidate));
      }
    } catch {
      // Fall through to index.html.
    }
  }
  return new Response(Bun.file(webIndexFile));
}

const server = Bun.serve({
  hostname: process.env.HOST ?? '0.0.0.0',
  port,
  fetch: async (request) => {
    const url = new URL(request.url);
    if (hasWebDist && !url.pathname.startsWith('/api/')) {
      return serveStatic(url.pathname);
    }
    return app.fetch(request);
  },
});

console.log(`[tarmac:core] listening on http://localhost:${server.port} (bun/${dbPath})`);
if (hasWebDist) {
  console.log(`[tarmac:core] serving web panel from ${webDistDir}`);
}

const OFFLINE_CHECK_INTERVAL_MS = 60_000;
const offlineTimer = setInterval(() => {
  void checkOfflineAlerts({ db, notifier }).catch((err) => {
    console.error('[tarmac:core] offline alert check failed', err);
  });
}, OFFLINE_CHECK_INTERVAL_MS);

const shutdown = (): void => {
  clearInterval(offlineTimer);
  server.stop(true);
  db.close();
  process.exit(0);
};

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
