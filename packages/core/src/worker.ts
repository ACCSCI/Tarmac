import { createApp, checkOfflineAlerts } from './app.ts';
import { D1SqlDriver } from './db/driver.ts';
import { createTables } from './db/schema.ts';
import { createNotifier, type CloudflareEmailBinding, type Notifier } from './notifier.ts';

interface Env {
  DB: D1Database;
  MASTER_KEY: string;
  BETTER_AUTH_URL?: string;
  ALLOWED_EMAILS?: string;
  ALERT_EMAIL_TO?: string;
  ALERT_FROM?: string;
  EMAIL_FROM?: string;
  ALERT_WEBHOOK_URL?: string;
  CF_ACCOUNT_ID?: string;
  CF_EMAIL_API_TOKEN?: string;
  RESEND_API_KEY?: string;
  EMAIL?: CloudflareEmailBinding;
}

const schemaPromises = new WeakMap<D1Database, Promise<void>>();

function ensureSchema(db: D1SqlDriver, d1: D1Database): Promise<void> {
  let promise = schemaPromises.get(d1);
  if (!promise) {
    promise = createTables(db).catch((err: unknown) => {
      schemaPromises.delete(d1);
      throw err;
    });
    schemaPromises.set(d1, promise);
  }
  return promise;
}

function buildNotifier(env: Env): Notifier {
  return createNotifier({
    cfEmailBinding: env.EMAIL,
    cfAccountId: env.CF_ACCOUNT_ID,
    cfEmailApiToken: env.CF_EMAIL_API_TOKEN,
    resendApiKey: env.RESEND_API_KEY,
    emailFrom: env.EMAIL_FROM ?? env.ALERT_FROM,
    emailTo: env.ALERT_EMAIL_TO,
    webhookUrl: env.ALERT_WEBHOOK_URL,
  });
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const db = new D1SqlDriver(env.DB);
    await ensureSchema(db, env.DB);
    const app = createApp({
      db,
      masterKey: env.MASTER_KEY,
      runtime: 'cloudflare',
      notifier: buildNotifier(env),
      alertEmailTo: env.ALERT_EMAIL_TO,
      alertWebhookUrl: env.ALERT_WEBHOOK_URL,
      authBaseUrl: env.BETTER_AUTH_URL ?? new URL(request.url).origin,
      allowedEmails: env.ALLOWED_EMAILS?.split(','),
    });
    return app.fetch(request, env, ctx);
  },

  async scheduled(_event: ScheduledEvent, env: Env, _ctx: ExecutionContext): Promise<void> {
    const db = new D1SqlDriver(env.DB);
    await ensureSchema(db, env.DB);
    await checkOfflineAlerts({
      db,
      notifier: buildNotifier(env),
      alertEmailTo: env.ALERT_EMAIL_TO,
      alertWebhookUrl: env.ALERT_WEBHOOK_URL,
    });
  },
};
