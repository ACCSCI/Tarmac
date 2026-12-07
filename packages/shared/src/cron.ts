function matchField(field: string, value: number, min: number, max: number): boolean {
  const parts = field.split(',');
  for (const part of parts) {
    const trimmed = part.trim();
    if (!trimmed) continue;

    let rangePart = trimmed;
    let step = 1;
    if (trimmed.includes('/')) {
      const [r, s] = trimmed.split('/');
      rangePart = r ?? '*';
      step = Number(s);
      if (!Number.isInteger(step) || step <= 0) return false;
    }

    if (rangePart === '*') {
      if ((value - min) % step === 0) return true;
      continue;
    }

    if (rangePart.includes('-')) {
      const [startStr, endStr] = rangePart.split('-');
      const start = Number(startStr);
      const end = Number(endStr);
      if (!Number.isInteger(start) || !Number.isInteger(end)) return false;
      if (start < min || end > max || start > end) return false;
      if (value >= start && value <= end && (value - start) % step === 0) return true;
      continue;
    }

    const exact = Number(rangePart);
    if (!Number.isInteger(exact) || exact < min || exact > max) return false;
    if (value === exact) return true;
  }
  return false;
}

const PRESETS: Record<string, string> = {
  '@yearly': '0 0 1 1 *',
  '@annually': '0 0 1 1 *',
  '@monthly': '0 0 1 * *',
  '@weekly': '0 0 * * 0',
  '@daily': '0 0 * * *',
  '@midnight': '0 0 * * *',
  '@hourly': '0 * * * *',
};

/**
 * Lightweight zero-dependency 5-field cron matcher (minute hour dom month dow).
 * Works identically in Cloudflare Workers, Bun, and Node.
 */
export function matchesCron(expression: string, date: Date): boolean {
  const trimmed = expression.trim();
  const normalized = PRESETS[trimmed.toLowerCase()] ?? trimmed;
  const fields = normalized.split(/\s+/);
  if (fields.length !== 5) return false;

  const [minF, hourF, domF, monF, dowF] = fields as [string, string, string, string, string];
  return (
    matchField(minF, date.getMinutes(), 0, 59) &&
    matchField(hourF, date.getHours(), 0, 23) &&
    matchField(domF, date.getDate(), 1, 31) &&
    matchField(monF, date.getMonth() + 1, 1, 12) &&
    matchField(dowF, date.getDay(), 0, 6)
  );
}
