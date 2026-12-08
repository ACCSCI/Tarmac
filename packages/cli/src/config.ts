import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { mkdir, readFile, writeFile } from 'node:fs/promises';

export const DEFAULT_LOCAL_URL = 'http://127.0.0.1:19787';

export interface TarmacProfileEntry {
  url: string;
  token?: string;
}

export interface TarmacConfig {
  url?: string;
  token?: string;
  defaultProfile?: string;
  profiles?: Record<string, TarmacProfileEntry>;
}

export interface ResolvedCliConfig {
  url: string;
  token: string;
  profile?: string;
}

export function getConfigPath(): string {
  const override = process.env.TARMAC_CONFIG;
  if (override && override.trim().length > 0) return override;
  return join(homedir(), '.tarmac', 'config.json');
}

export function getLocalRuntimePath(): string {
  const override = process.env.TARMAC_LOCAL_RUNTIME;
  if (override && override.trim().length > 0) return override;
  return join(homedir(), '.tarmac', 'local-runtime.json');
}

function stripTrailingSlash(url: string): string {
  return url.trim().replace(/\/+$/, '');
}

function nonEmptyEnv(name: string): string | undefined {
  const value = process.env[name];
  return value && value.trim().length > 0 ? value.trim() : undefined;
}

export function isLoopbackUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase();
    return host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]';
  } catch {
    return false;
  }
}

function normalizeConfig(value: unknown): TarmacConfig {
  if (!value || typeof value !== 'object') return {};
  const record = value as Record<string, unknown>;
  const config: TarmacConfig = {};
  if (typeof record.url === 'string' && record.url.trim().length > 0) {
    config.url = stripTrailingSlash(record.url);
  }
  if (typeof record.token === 'string' && record.token.length > 0) {
    config.token = record.token;
  }
  if (typeof record.defaultProfile === 'string' && record.defaultProfile.trim().length > 0) {
    config.defaultProfile = record.defaultProfile.trim();
  }
  if (record.profiles && typeof record.profiles === 'object' && !Array.isArray(record.profiles)) {
    const profiles: Record<string, TarmacProfileEntry> = {};
    for (const [name, rawEntry] of Object.entries(record.profiles as Record<string, unknown>)) {
      const trimmedName = name.trim();
      if (!trimmedName || !rawEntry || typeof rawEntry !== 'object' || Array.isArray(rawEntry)) {
        continue;
      }
      const entry = rawEntry as Record<string, unknown>;
      if (typeof entry.url !== 'string' || entry.url.trim().length === 0) continue;
      profiles[trimmedName] = {
        url: stripTrailingSlash(entry.url),
        ...(typeof entry.token === 'string' && entry.token.length > 0
          ? { token: entry.token }
          : {}),
      };
    }
    if (Object.keys(profiles).length > 0) {
      config.profiles = profiles;
    }
  }
  return config;
}

export async function readConfig(path: string = getConfigPath()): Promise<TarmacConfig> {
  try {
    const text = await readFile(path, 'utf8');
    if (!text.trim()) return {};
    return normalizeConfig(JSON.parse(text));
  } catch {
    return {};
  }
}

export async function writeConfig(
  config: TarmacConfig,
  path: string = getConfigPath(),
): Promise<void> {
  const directory = dirname(path);
  await mkdir(directory, { recursive: true });
  const payload = `${JSON.stringify(normalizeConfig(config), null, 2)}\n`;
  await writeFile(path, payload, 'utf8');
}

export async function probeLocalHealth(url: string): Promise<boolean> {
  try {
    const response = await fetch(`${stripTrailingSlash(url)}/api/v1/health`, {
      signal: AbortSignal.timeout(400),
    });
    if (!response.ok) return false;
    const data = (await response.json()) as { ok?: unknown; runtime?: unknown };
    return data?.ok === true && typeof data.runtime === 'string';
  } catch {
    return false;
  }
}

export async function detectLocalBackendUrl(
  runtimePath: string = getLocalRuntimePath(),
): Promise<string | undefined> {
  const candidates: string[] = [];
  try {
    const text = await readFile(runtimePath, 'utf8');
    if (text.trim().length > 0) {
      const parsed = JSON.parse(text) as { url?: unknown; port?: unknown };
      if (typeof parsed.url === 'string' && parsed.url.trim().length > 0) {
        const cleaned = stripTrailingSlash(parsed.url);
        if (isLoopbackUrl(cleaned)) candidates.push(cleaned);
      } else if (
        typeof parsed.port === 'number' &&
        Number.isInteger(parsed.port) &&
        parsed.port > 0
      ) {
        candidates.push(`http://127.0.0.1:${parsed.port}`);
      }
    }
  } catch {
    // Ignore missing or unreadable runtime discovery file.
  }

  if (!candidates.includes(DEFAULT_LOCAL_URL)) {
    candidates.push(DEFAULT_LOCAL_URL);
  }

  for (const candidate of candidates) {
    if (await probeLocalHealth(candidate)) {
      return candidate;
    }
  }
  return undefined;
}

export async function upsertProfile(
  name: string,
  entry: TarmacProfileEntry,
  options: { setDefault?: boolean; configPath?: string } = {},
): Promise<TarmacConfig> {
  const profileName = name.trim();
  if (!profileName) {
    throw new Error('Profile name cannot be empty');
  }
  const configPath = options.configPath ?? getConfigPath();
  const existing = await readConfig(configPath);
  const profiles: Record<string, TarmacProfileEntry> = { ...(existing.profiles ?? {}) };

  if (Object.keys(profiles).length === 0 && existing.url) {
    const legacyName = isLoopbackUrl(existing.url) ? 'local' : 'cloud';
    if (legacyName !== profileName) {
      profiles[legacyName] = {
        url: existing.url,
        ...(existing.token ? { token: existing.token } : {}),
      };
    }
  }

  const normalizedEntry: TarmacProfileEntry = {
    url: stripTrailingSlash(entry.url),
    ...(entry.token && entry.token.length > 0 ? { token: entry.token } : {}),
  };
  profiles[profileName] = normalizedEntry;

  const shouldSetDefault = options.setDefault !== false || !existing.defaultProfile;
  const next: TarmacConfig = {
    defaultProfile: shouldSetDefault ? profileName : existing.defaultProfile,
    profiles,
    ...(shouldSetDefault
      ? {
          url: normalizedEntry.url,
          ...(normalizedEntry.token ? { token: normalizedEntry.token } : {}),
        }
      : {
          ...(existing.url ? { url: existing.url } : {}),
          ...(existing.token ? { token: existing.token } : {}),
        }),
  };

  await writeConfig(next, configPath);
  return normalizeConfig(next);
}

export async function setDefaultProfile(
  name: string,
  configPath: string = getConfigPath(),
): Promise<TarmacConfig> {
  const profileName = name.trim();
  if (!profileName) {
    throw new Error('Profile name cannot be empty');
  }
  const existing = await readConfig(configPath);
  const profiles: Record<string, TarmacProfileEntry> = { ...(existing.profiles ?? {}) };

  if (Object.keys(profiles).length === 0 && existing.url) {
    const legacyName = isLoopbackUrl(existing.url) ? 'local' : 'cloud';
    profiles[legacyName] = {
      url: existing.url,
      ...(existing.token ? { token: existing.token } : {}),
    };
  }

  const target = profiles[profileName];
  if (!target && profileName !== 'local') {
    throw new Error(
      `Profile "${profileName}" does not exist. Run "tarmac auth login --profile ${profileName} --url <url>" first.`,
    );
  }

  const next: TarmacConfig = {
    defaultProfile: profileName,
    ...(Object.keys(profiles).length > 0 ? { profiles } : {}),
    ...(target
      ? {
          url: target.url,
          ...(target.token ? { token: target.token } : {}),
        }
      : {}),
  };

  await writeConfig(next, configPath);
  return normalizeConfig(next);
}

export interface ResolveConfigOverrides {
  url?: string;
  token?: string;
  profile?: string;
  configPath?: string;
  detectLocal?: () => Promise<string | undefined>;
}

async function resolveNamedProfile(
  profileName: string,
  fileConfig: TarmacConfig,
  explicitToken: string | undefined,
  detectLocal: () => Promise<string | undefined>,
): Promise<ResolvedCliConfig> {
  if (profileName === 'local') {
    const configured =
      fileConfig.profiles?.local ??
      (fileConfig.url && isLoopbackUrl(fileConfig.url)
        ? { url: fileConfig.url, token: fileConfig.token }
        : undefined);
    if (configured) {
      return {
        url: stripTrailingSlash(configured.url),
        token: explicitToken ?? configured.token ?? '',
        profile: 'local',
      };
    }
    const localUrl = await detectLocal();
    if (localUrl) {
      return {
        url: stripTrailingSlash(localUrl),
        token: explicitToken ?? '',
        profile: 'local',
      };
    }
    throw new Error(
      `No running local Tarmac backend found (checked local-runtime.json and ${DEFAULT_LOCAL_URL}). Start Tarmac Desktop in Local Mode or run "TARMAC_LOCAL_MODE=true pnpm dev:core".`,
    );
  }

  const entry =
    fileConfig.profiles?.[profileName] ??
    (profileName === 'cloud' && fileConfig.url && !isLoopbackUrl(fileConfig.url)
      ? { url: fileConfig.url, token: fileConfig.token }
      : undefined);
  if (!entry) {
    throw new Error(
      `Profile "${profileName}" not found. Run "tarmac auth login --profile ${profileName} --url <url>" to configure it.`,
    );
  }
  const token = explicitToken ?? entry.token ?? '';
  if (!token && !isLoopbackUrl(entry.url)) {
    throw new Error(
      `Missing token for profile "${profileName}". Run "tarmac auth login --profile ${profileName} --url ${entry.url}".`,
    );
  }
  return {
    url: stripTrailingSlash(entry.url),
    token,
    profile: profileName,
  };
}

export async function resolveConfig(
  overrides: ResolveConfigOverrides = {},
): Promise<ResolvedCliConfig> {
  const detectLocal = overrides.detectLocal ?? (() => detectLocalBackendUrl());
  const explicitUrl = overrides.url ?? nonEmptyEnv('TARMAC_URL');
  const explicitToken = overrides.token ?? nonEmptyEnv('TARMAC_TOKEN');

  if (explicitUrl) {
    const cleaned = stripTrailingSlash(explicitUrl);
    if (explicitToken) {
      return { url: cleaned, token: explicitToken };
    }
    if (isLoopbackUrl(cleaned)) {
      return { url: cleaned, token: '', profile: 'local' };
    }
    throw new Error(
      'Missing Tarmac token. Run "tarmac auth login --url <url> --token <token>" or set TARMAC_TOKEN.',
    );
  }

  const fileConfig = await readConfig(overrides.configPath);
  const explicitProfile =
    overrides.profile?.trim() || nonEmptyEnv('TARMAC_PROFILE') || nonEmptyEnv('TARMAC_WORKSPACE');

  if (explicitProfile) {
    return resolveNamedProfile(explicitProfile, fileConfig, explicitToken, detectLocal);
  }

  if (fileConfig.defaultProfile) {
    return resolveNamedProfile(fileConfig.defaultProfile, fileConfig, explicitToken, detectLocal);
  }

  if (fileConfig.url) {
    const token = explicitToken ?? fileConfig.token ?? '';
    if (token || isLoopbackUrl(fileConfig.url)) {
      return {
        url: stripTrailingSlash(fileConfig.url),
        token,
        ...(isLoopbackUrl(fileConfig.url) ? { profile: 'local' } : {}),
      };
    }
  }

  const localUrl = await detectLocal();
  if (localUrl) {
    return {
      url: stripTrailingSlash(localUrl),
      token: explicitToken ?? '',
      profile: 'local',
    };
  }

  throw new Error(
    'Missing Tarmac connection. Start Tarmac Desktop in Local Mode for zero-config local use, or run "tarmac auth login --url <url> [--token <token>]" (or set TARMAC_URL / TARMAC_TOKEN).',
  );
}
