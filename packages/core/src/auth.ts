import { betterAuth } from 'better-auth';
import { emailOTP } from 'better-auth/plugins';
import { BunSqliteDriver, D1SqlDriver, type SqlDriver } from './db/driver.ts';
import type { Notifier } from './notifier.ts';

export interface CreateBetterAuthOptions {
  db: SqlDriver;
  secret: string;
  baseURL?: string;
  trustedOrigins?: string[];
  allowedEmails?: string[];
  notifier?: Notifier;
  onOtpGenerated?: (info: { email: string; otp: string; type: string }) => Promise<void> | void;
}

export function createBetterAuth(options: CreateBetterAuthOptions) {
  const { db, secret, baseURL, trustedOrigins, allowedEmails, notifier, onOtpGenerated } = options;

  let database: unknown;
  if (db instanceof BunSqliteDriver) {
    database = db.getRawDb();
  } else if (db instanceof D1SqlDriver) {
    database = db.getRawDb();
  } else {
    throw new Error('Unsupported SqlDriver for Better Auth');
  }

  const normalizedAllowed = (allowedEmails ?? [])
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);

  const defaultOrigins = [
    'http://localhost:5173',
    'http://127.0.0.1:5173',
    'http://localhost:8787',
    'http://127.0.0.1:8787',
    'http://tauri.localhost',
    'https://tauri.localhost',
    'tauri://localhost',
  ];
  if (baseURL) {
    try {
      defaultOrigins.push(new URL(baseURL).origin);
    } catch {
      // ignore invalid baseURL
    }
  }

  return betterAuth({
    secret,
    baseURL,
    trustedOrigins:
      trustedOrigins && trustedOrigins.length > 0 ? trustedOrigins : defaultOrigins,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    database: database as any,
    emailAndPassword: {
      enabled: false,
    },
    session: {
      expiresIn: 60 * 60 * 24 * 30, // 30 days
      updateAge: 60 * 60 * 24,      // refresh daily when active
      cookieCache: {
        enabled: true,
        maxAge: 5 * 60,
        strategy: 'compact',
      },
    },
    plugins: [
      emailOTP({
        otpLength: 6,
        expiresIn: 5 * 60,
        async sendVerificationOTP({ email, otp, type }) {
          const lower = email.trim().toLowerCase();
          if (normalizedAllowed.length > 0 && !normalizedAllowed.includes(lower)) {
            throw new Error('This email address is not allowed to sign in');
          }

          if (onOtpGenerated) {
            await onOtpGenerated({ email: lower, otp, type });
          }

          let delivered = false;
          if (notifier && notifier.channels.length > 0) {
            const res = await notifier.send({
              to: lower,
              subject: `[Tarmac] Your verification code: ${otp}`,
              text: `Your Tarmac one-time verification code is: ${otp}\n\nThis code expires in 5 minutes.\nTarget email: ${lower}`,
              html: `<div style="font-family:system-ui,-apple-system,sans-serif;max-width:460px;margin:0 auto;padding:24px;color:#111827"><h2 style="margin:0 0 12px;font-size:18px">Tarmac Verification Code</h2><p style="margin:0 0 16px;font-size:14px;color:#475569">Use the following 6-digit code to sign in to your Tarmac control plane:</p><div style="font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:28px;font-weight:700;letter-spacing:0.25em;padding:14px 18px;background:#f4f6f8;border:1px solid #e2e6ec;border-radius:8px;text-align:center">${otp}</div><p style="margin:16px 0 0;font-size:12px;color:#64748b">This code expires in 5 minutes. If you did not request it, you can ignore this email.</p></div>`,
              severity: 'info',
              metadata: { type: 'auth.otp', email: lower },
            });
            delivered = res.notified;
          }

          if (!delivered) {
            console.log('');
            console.log('------------------------------------------------------------');
            console.log(`  [tarmac:auth] Email OTP for ${lower}: ${otp}`);
            console.log('  (Configure Cloudflare Email / Resend to deliver by email)');
            console.log('------------------------------------------------------------');
            console.log('');
          }
        },
      }),
    ],
  });
}

export type TarmacBetterAuth = ReturnType<typeof createBetterAuth>;
