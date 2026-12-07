import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { mkdir, readFile, writeFile } from 'node:fs/promises';

export interface TarmacConfig {
  url?: string;
  token?: string;
}

export interface ResolvedCliConfig {
  url: string;
  token: string;
}

export function getConfigPath(): string {
  const override = process.env.TARMAC_CONFIG;
  if (override && override.trim().length > 0) return override;
  return join(homedir(), '.tarmac', 'config.json');
}

function normalizeConfig(value: unknown): TarmacConfig {
  if (!value || typeof value !== 'object') return {};
  const record = value as Record<string, unknown>;
  const config: TarmacConfig = {};
  if (typeof record.url === 'string' && record.url.length > 0) config.url = record.url;
  if (typeof record.token === 'string' && record.token.length > 0) {
    config.token = record.token;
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

export interface ResolveConfigOverrides {
  url?: string;
  token?: string;
  configPath?: string;
}

export async function resolveConfig(
  overrides: ResolveConfigOverrides = {},
): Promise<ResolvedCliConfig> {
  const fileConfig = await readConfig(overrides.configPath);
  const url =
    overrides.url ??
    (process.env.TARMAC_URL && process.env.TARMAC_URL.length > 0
      ? process.env.TARMAC_URL
      : undefined) ??
    fileConfig.url;
  const token =
    overrides.token ??
    (process.env.TARMAC_TOKEN && process.env.TARMAC_TOKEN.length > 0
      ? process.env.TARMAC_TOKEN
      : undefined) ??
    fileConfig.token;

  const missing: string[] = [];
  if (!url) missing.push('url');
  if (!token) missing.push('token');
  if (missing.length > 0) {
    throw new Error(
      `Missing Tarmac ${missing.join(' and ')}. Run "tarmac auth login --url <url> --token <token>" or set TARMAC_URL/TARMAC_TOKEN.`,
    );
  }

  return {
    url: url!.replace(/\/+$/, ''),
    token: token!,
  };
}
