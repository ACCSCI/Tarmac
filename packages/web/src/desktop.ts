export type AppMode = 'local' | 'cloud';
export type DesktopPlatform = 'windows' | 'macos' | 'linux' | 'web';

interface TauriInternals {
  invoke: <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
  transformCallback: (cb: (payload: unknown) => void, once?: boolean) => number;
}

declare global {
  interface Window {
    __TAURI_INTERNALS__?: TauriInternals;
  }
}

const MODE_KEY = 'tarmac_app_mode';
const CLOUD_URL_KEY = 'tarmac_cloud_url';
const CLOUD_TOKEN_KEY = 'tarmac_cloud_token';
const KEEP_LOCAL_ALIVE_KEY = 'tarmac_keep_local_alive';

export function isDesktopApp(): boolean {
  return typeof window !== 'undefined' && typeof window.__TAURI_INTERNALS__?.invoke === 'function';
}

export function getSavedAppMode(): AppMode | null {
  const v = localStorage.getItem(MODE_KEY);
  return v === 'local' || v === 'cloud' ? v : null;
}

export function saveAppMode(mode: AppMode) {
  localStorage.setItem(MODE_KEY, mode);
}

export function normalizeCloudUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed || trimmed === 'https://' || trimmed === 'http://') return '';
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return `https://${trimmed}`;
}

export function getSavedCloudUrl(): string {
  return normalizeCloudUrl(localStorage.getItem(CLOUD_URL_KEY) || '');
}

export function saveCloudUrl(url: string) {
  const normalized = normalizeCloudUrl(url);
  if (normalized) {
    localStorage.setItem(CLOUD_URL_KEY, normalized);
  }
}

export function getSavedCloudToken(): string {
  return localStorage.getItem(CLOUD_TOKEN_KEY) || '';
}

export function saveCloudToken(token: string) {
  const clean = token.trim();
  if (clean) {
    localStorage.setItem(CLOUD_TOKEN_KEY, clean);
  } else {
    localStorage.removeItem(CLOUD_TOKEN_KEY);
  }
}

export function clearCloudToken() {
  localStorage.removeItem(CLOUD_TOKEN_KEY);
}

export function getKeepLocalAlive(): boolean {
  const v = localStorage.getItem(KEEP_LOCAL_ALIVE_KEY);
  return v === null ? true : v === 'true';
}

export function saveKeepLocalAlive(keep: boolean) {
  localStorage.setItem(KEEP_LOCAL_ALIVE_KEY, keep ? 'true' : 'false');
}

export async function getLocalBackendStatus(): Promise<{ running: boolean; url: string }> {
  if (!window.__TAURI_INTERNALS__) {
    return { running: false, url: 'http://127.0.0.1:19787' };
  }
  return window.__TAURI_INTERNALS__.invoke<{ running: boolean; url: string }>('get_backend_status');
}

export async function startLocalBackend(): Promise<{ running: boolean; url: string }> {
  if (!window.__TAURI_INTERNALS__) {
    return { running: false, url: 'http://127.0.0.1:19787' };
  }
  return window.__TAURI_INTERNALS__.invoke<{ running: boolean; url: string }>('start_local_backend');
}

export async function stopLocalBackend(): Promise<{ running: boolean; url: string }> {
  if (!window.__TAURI_INTERNALS__) {
    return { running: false, url: 'http://127.0.0.1:19787' };
  }
  return window.__TAURI_INTERNALS__.invoke<{ running: boolean; url: string }>('stop_local_backend');
}

export async function openExternalUrl(url: string): Promise<void> {
  if (window.__TAURI_INTERNALS__) {
    await window.__TAURI_INTERNALS__.invoke('open_external_url', { url });
    return;
  }
  window.open(url, '_blank', 'noopener,noreferrer');
}

export function guessDesktopPlatform(): DesktopPlatform {
  if (!isDesktopApp()) return 'web';
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent.toLowerCase() : '';
  if (ua.includes('windows')) return 'windows';
  if (ua.includes('mac os') || ua.includes('macintosh')) return 'macos';
  return 'linux';
}

export async function getDesktopPlatform(): Promise<DesktopPlatform> {
  if (!window.__TAURI_INTERNALS__) return 'web';
  try {
    const p = await window.__TAURI_INTERNALS__.invoke<string>('get_platform');
    if (p === 'windows' || p === 'macos' || p === 'linux') return p;
  } catch {
    // fallback to UA guess
  }
  return guessDesktopPlatform();
}

export async function minimizeWindow(): Promise<void> {
  if (!window.__TAURI_INTERNALS__) return;
  await window.__TAURI_INTERNALS__.invoke('window_minimize').catch(() => {});
}

export async function toggleMaximizeWindow(): Promise<boolean> {
  if (!window.__TAURI_INTERNALS__) return false;
  return window.__TAURI_INTERNALS__.invoke<boolean>('window_toggle_maximize').catch(() => false);
}

export async function closeWindow(): Promise<void> {
  if (!window.__TAURI_INTERNALS__) return;
  await window.__TAURI_INTERNALS__.invoke('window_close').catch(() => {});
}

export async function startWindowDragging(): Promise<void> {
  if (!window.__TAURI_INTERNALS__) return;
  await window.__TAURI_INTERNALS__.invoke('window_start_dragging').catch(() => {});
}

export interface CliSkillStatus {
  guiVersion?: string;
  cliInstalled: boolean;
  cliPath: string | null;
  cliVersion?: string | null;
  cliOutdated?: boolean;
  cliInPath: boolean;
  skillInstalled: boolean;
  skillOutdated?: boolean;
  skillPath: string;
  claudeSkillInstalled: boolean;
  claudeSkillPath: string;
}

export interface InstallActionResult {
  ok: boolean;
  message: string;
  status: CliSkillStatus;
}

export async function getCliSkillStatus(): Promise<CliSkillStatus> {
  if (!window.__TAURI_INTERNALS__) {
    return {
      cliInstalled: false,
      cliPath: null,
      cliInPath: false,
      skillInstalled: false,
      skillPath: '~/.agents/skills/tarmac/SKILL.md',
      claudeSkillInstalled: false,
      claudeSkillPath: '~/.claude/skills/tarmac/SKILL.md',
    };
  }
  return window.__TAURI_INTERNALS__.invoke<CliSkillStatus>('get_cli_skill_status');
}

export async function installTarmacCli(): Promise<InstallActionResult> {
  if (!window.__TAURI_INTERNALS__) {
    throw new Error('Desktop runtime required for one-click binary installation');
  }
  return window.__TAURI_INTERNALS__.invoke<InstallActionResult>('install_tarmac_cli');
}

export async function installAgentSkill(): Promise<InstallActionResult> {
  if (!window.__TAURI_INTERNALS__) {
    throw new Error('Desktop runtime required for one-click skill installation');
  }
  return window.__TAURI_INTERNALS__.invoke<InstallActionResult>('install_agent_skill');
}

export interface HostInfo {
  hostname: string;
  os: 'windows' | 'macos' | 'linux';
}

export async function getHostInfo(): Promise<HostInfo> {
  if (!window.__TAURI_INTERNALS__) {
    const p = guessDesktopPlatform();
    return {
      hostname: 'my-device',
      os: p === 'macos' || p === 'linux' ? p : 'windows',
    };
  }
  return window.__TAURI_INTERNALS__.invoke<HostInfo>('get_host_info');
}

export async function configureCliProfile(params: {
  profile: string;
  url: string;
  token?: string;
  setDefault?: boolean;
}): Promise<string> {
  if (!window.__TAURI_INTERNALS__) {
    throw new Error('Desktop runtime required');
  }
  return window.__TAURI_INTERNALS__.invoke<string>('configure_cli_profile', {
    profile: params.profile,
    url: params.url,
    token: params.token ?? null,
    setDefault: params.setDefault ?? true,
  });
}

export async function installLocalAgent(params: {
  coreUrl: string;
  deviceId: string;
  agentToken: string;
  signingSecret: string;
  profile?: string;
  directUrl?: string;
}): Promise<string> {
  if (!window.__TAURI_INTERNALS__) {
    throw new Error('Desktop runtime required');
  }
  return window.__TAURI_INTERNALS__.invoke<string>('install_local_agent', {
    coreUrl: params.coreUrl,
    deviceId: params.deviceId,
    agentToken: params.agentToken,
    signingSecret: params.signingSecret,
    profile: params.profile ?? 'standard',
    directUrl: params.directUrl ?? null,
  });
}

export async function listenTrayModeSwitch(handler: (mode: AppMode) => void): Promise<() => void> {
  const internals = window.__TAURI_INTERNALS__;
  if (!internals) return () => {};
  try {
    const callbackId = internals.transformCallback((event: unknown) => {
      const payload = (event as { payload?: unknown })?.payload;
      if (payload === 'local' || payload === 'cloud') {
        handler(payload);
      }
    });
    const eventId = await internals.invoke<number>('plugin:event|listen', {
      event: 'tarmac:switch-mode',
      target: { kind: 'Any' },
      handler: callbackId,
    });
    return () => {
      void internals.invoke('plugin:event|unlisten', { event: 'tarmac:switch-mode', eventId }).catch(() => {});
    };
  } catch {
    return () => {};
  }
}
