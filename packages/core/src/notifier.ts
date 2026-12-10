export type NotificationSeverity = 'info' | 'warning' | 'critical';

export interface NotificationMessage {
  to?: string | string[];
  webhookUrl?: string;
  subject: string;
  text: string;
  html?: string;
  severity?: NotificationSeverity;
  metadata?: Record<string, unknown>;
}

/** Split comma/semicolon/newline separated recipient addresses into a clean list. */
export function parseEmailRecipients(to?: string | string[]): string[] {
  if (!to) return [];
  const raw = Array.isArray(to) ? to : [to];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of raw) {
    for (const part of item.split(/[,;\r\n]+/)) {
      const trimmed = part.trim();
      if (trimmed && !seen.has(trimmed)) {
        seen.add(trimmed);
        result.push(trimmed);
      }
    }
  }
  return result;
}

export interface NotificationResult {
  notified: boolean;
  channels: string[];
}

export interface Notifier {
  channels: string[];
  send(msg: NotificationMessage): Promise<NotificationResult>;
}

export interface CloudflareEmailBinding {
  send(message: {
    to: string | string[];
    from: { email: string; name?: string } | string;
    subject: string;
    text: string;
    html?: string;
  }): Promise<unknown>;
}

export interface NotifierConfig {
  /** Cloudflare Workers Email Service binding (`"send_email": [{ "name": "EMAIL" }]`) */
  cfEmailBinding?: CloudflareEmailBinding;
  /** Cloudflare Email Service REST API (for VPS / Bun / external deployments) */
  cfAccountId?: string;
  cfEmailApiToken?: string;
  /** Optional Resend fallback */
  resendApiKey?: string;
  emailFrom?: string;
  emailFromName?: string;
  emailTo?: string;
  webhookUrl?: string;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function textToSimpleHtml(text: string): string {
  return `<div style="font-family:system-ui,-apple-system,sans-serif;line-height:1.6;color:#111827">${escapeHtml(text).replace(/\n/g, '<br/>')}</div>`;
}

export function createNotifier(config: NotifierConfig): Notifier {
  const fromName = config.emailFromName ?? 'Tarmac';
  const channels: string[] = [];
  if (config.cfEmailBinding && config.emailFrom) {
    channels.push('cloudflare-email-binding');
  }
  if (config.cfAccountId && config.cfEmailApiToken && config.emailFrom) {
    channels.push('cloudflare-email-rest');
  }
  if (config.resendApiKey && config.emailFrom) {
    channels.push('resend');
  }
  if (config.webhookUrl) {
    channels.push('webhook');
  }

  const send = async (msg: NotificationMessage): Promise<NotificationResult> => {
    const severity = msg.severity ?? 'info';
    const metadata = msg.metadata ?? {};
    const timestamp = new Date().toISOString();
    const recipients = parseEmailRecipients(msg.to !== undefined ? msg.to : config.emailTo);
    const effectiveWebhookUrl = (msg.webhookUrl !== undefined ? msg.webhookUrl : config.webhookUrl)?.trim() || '';
    const html = msg.html ?? textToSimpleHtml(msg.text);
    const delivered: string[] = [];

    // 1. Cloudflare Workers Email Service Binding (preferred on Workers, zero API keys)
    if (config.cfEmailBinding && config.emailFrom && recipients.length > 0) {
      try {
        await config.cfEmailBinding.send({
          to: recipients.length === 1 ? recipients[0]! : recipients,
          from: { email: config.emailFrom, name: fromName },
          subject: msg.subject,
          html,
          text: msg.text,
        });
        delivered.push('cloudflare-email-binding');
      } catch {
        // Failures in one channel must not affect the primary request.
      }
    }

    // 2. Cloudflare Email Service REST API (works on VPS / Bun / Node)
    if (
      !delivered.includes('cloudflare-email-binding') &&
      config.cfAccountId &&
      config.cfEmailApiToken &&
      config.emailFrom &&
      recipients.length > 0
    ) {
      try {
        const res = await fetch(
          `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(config.cfAccountId)}/email/sending/send`,
          {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              authorization: `Bearer ${config.cfEmailApiToken}`,
            },
            body: JSON.stringify({
              from: { address: config.emailFrom, name: fromName },
              to: recipients,
              subject: msg.subject,
              html,
              text: msg.text,
            }),
          },
        );
        if (res.ok) delivered.push('cloudflare-email-rest');
      } catch {
        // Ignore per-channel failures.
      }
    }

    // 3. Optional Resend fallback
    if (config.resendApiKey && config.emailFrom && recipients.length > 0) {
      try {
        const res = await fetch('https://api.resend.com/emails', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${config.resendApiKey}`,
          },
          body: JSON.stringify({
            from: `${fromName} <${config.emailFrom}>`,
            to: recipients.length === 1 ? recipients[0]! : recipients,
            subject: msg.subject,
            html,
            text: msg.text,
          }),
        });
        if (res.ok) delivered.push('resend');
      } catch {
        // Ignore per-channel failures.
      }
    }

    // 4. Optional Webhook (alerts / ops notifications)
    if (effectiveWebhookUrl && metadata.type !== 'auth.otp') {
      try {
        const res = await fetch(effectiveWebhookUrl, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            subject: msg.subject,
            text: msg.text,
            severity,
            metadata,
            timestamp,
          }),
        });
        if (res.ok) delivered.push('webhook');
      } catch {
        // Ignore per-channel failures.
      }
    }

    return { notified: delivered.length > 0, channels: delivered };
  };

  return { channels, send };
}
