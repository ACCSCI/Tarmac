import React, { useState } from 'react';
import {
  BookOpen,
  CheckCircle2,
  Cloud,
  Download,
  ExternalLink,
  Globe,
  Laptop,
  Moon,
  RefreshCw,
  Settings,
  Smartphone,
  Sun,
} from 'lucide-react';
import type { TarmacApi } from '../api.ts';
import type { Locale } from '../i18n.ts';
import {
  normalizeCloudUrl,
  openExternalUrl,
  saveCloudUrl,
  type AppMode,
  type DesktopPlatform,
} from '../desktop.ts';
import { ToggleSwitch } from './Primitives.tsx';
import { CliSkillInstaller } from './CliSkillInstaller.tsx';
import { AiConnectPromptCard } from './AiConnectPromptCard.tsx';
import {
  DEFAULT_RELEASE_REPO,
  TARMAC_VERSION,
  compareSemver,
} from '@tarmac/shared';

export const APP_VERSION = TARMAC_VERSION;
const GITHUB_REPO = DEFAULT_RELEASE_REPO;
const GITHUB_RELEASES_API = `https://api.github.com/repos/${GITHUB_REPO}/releases/latest`;
const GITHUB_RELEASES_URL = `https://github.com/${GITHUB_REPO}/releases`;
const DOCS_URL = 'https://accsci.github.io/Tarmac/';

interface ReleaseInfo {
  tagName: string;
  version: string;
  name: string;
  htmlUrl: string;
  publishedAt: string | null;
  body: string;
}

interface SettingsViewProps {
  api: TarmacApi;
  locale: Locale;
  theme: 'dark' | 'light';
  isDesktop: boolean;
  platform: DesktopPlatform;
  appMode: AppMode | null;
  baseUrl: string;
  activeToken?: string;
  cloudUrlInput: string;
  switchingMode: boolean;
  keepLocalAlive: boolean;
  localBackendStatus: { running: boolean; url: string };
  onToggleKeepLocalAlive: (next: boolean) => void;
  onToggleTheme: () => void;
  onToggleLocale: () => void;
  onOpenOnboarding: () => void;
  onChangeCloudUrl: (url: string) => void;
  onSwitchMode: (mode: AppMode, explicitCloudUrl?: string) => void;
  canInstallPwa?: boolean;
  onInstallPwa?: () => void;
  onDeviceCreated?: () => void;
  onNotify: (msg: string) => void;
}

export function SettingsView({
  api,
  locale,
  theme,
  isDesktop,
  platform,
  appMode,
  baseUrl,
  activeToken,
  cloudUrlInput,
  switchingMode,
  keepLocalAlive,
  localBackendStatus,
  onToggleKeepLocalAlive,
  onToggleTheme,
  onToggleLocale,
  onOpenOnboarding,
  onChangeCloudUrl,
  onSwitchMode,
  canInstallPwa = false,
  onInstallPwa,
  onDeviceCreated,
  onNotify,
}: SettingsViewProps) {
  const isZh = locale === 'zh';
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [updateError, setUpdateError] = useState<string | null>(null);
  const [latestRelease, setLatestRelease] = useState<ReleaseInfo | null>(null);
  const [checkedAt, setCheckedAt] = useState<string | null>(null);

  const handleCheckUpdate = async () => {
    setCheckingUpdate(true);
    setUpdateError(null);
    try {
      const res = await fetch(GITHUB_RELEASES_API, {
        headers: { Accept: 'application/vnd.github+json' },
      });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      const data = (await res.json()) as {
        tag_name?: string;
        name?: string;
        html_url?: string;
        published_at?: string;
        body?: string;
      };
      const tag = data.tag_name || `v${APP_VERSION}`;
      const version = tag.replace(/^v/i, '');
      setLatestRelease({
        tagName: tag,
        version,
        name: data.name || tag,
        htmlUrl: data.html_url || GITHUB_RELEASES_URL,
        publishedAt: data.published_at ?? null,
        body: (data.body || '').trim(),
      });
      setCheckedAt(new Date().toLocaleTimeString());
    } catch (err) {
      setUpdateError(
        err instanceof Error
          ? `${isZh ? '检查更新失败：' : 'Update check failed: '}${err.message}`
          : isZh
            ? '无法连接 GitHub Releases'
            : 'Unable to reach GitHub Releases',
      );
    } finally {
      setCheckingUpdate(false);
    }
  };

  const hasNewVersion = latestRelease ? compareSemver(latestRelease.version, APP_VERSION) > 0 : false;

  const runtimeLabel = isDesktop
    ? platform === 'windows'
      ? 'Windows Desktop (Tauri v2)'
      : platform === 'macos'
        ? 'macOS Desktop (Tauri v2)'
        : 'Linux Desktop (Tauri v2)'
    : 'Web / PWA';

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <div className="flex items-center gap-2.5">
        <Settings className="h-5 w-5 text-[var(--accent)]" />
        <div>
          <h2 className="text-base font-semibold text-[var(--ink-primary)]">
            {isZh ? '系统设置' : 'Settings'}
          </h2>
          <p className="text-xs text-[var(--ink-secondary)]">
            {isZh ? '管理外观、运行模式、云端连接与版本更新' : 'Configure appearance, operating mode, cloud endpoint, and updates'}
          </p>
        </div>
      </div>

      {/* Appearance & General */}
      <section className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-panel)] p-5 space-y-4">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--ink-muted)]">
          {isZh ? '常规与外观' : 'Appearance & General'}
        </h3>

        <div className="divide-y divide-[var(--border-hairline)] text-xs">
          <div className="flex items-center justify-between gap-4 py-3 first:pt-0">
            <div>
              <div className="font-medium text-[var(--ink-primary)]">{isZh ? '界面主题' : 'Theme'}</div>
              <div className="text-[11px] text-[var(--ink-secondary)]">
                {isZh ? '在深色与浅色主题间切换' : 'Switch between dark and light themes'}
              </div>
            </div>
            <button
              type="button"
              onClick={onToggleTheme}
              className="inline-flex items-center gap-1.5 rounded border border-[var(--border-strong)] bg-[var(--bg-panel-elevated)] px-3 py-1.5 font-medium text-[var(--ink-primary)] hover:border-[#F59E0B]"
            >
              {theme === 'dark' ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
              {theme === 'dark' ? (isZh ? '切换为浅色' : 'Light Mode') : isZh ? '切换为深色' : 'Dark Mode'}
            </button>
          </div>

          <div className="flex items-center justify-between gap-4 py-3">
            <div>
              <div className="font-medium text-[var(--ink-primary)]">{isZh ? '显示语言' : 'Language'}</div>
              <div className="text-[11px] text-[var(--ink-secondary)]">
                {isZh ? '当前语言：简体中文' : 'Current language: English'}
              </div>
            </div>
            <button
              type="button"
              onClick={onToggleLocale}
              className="inline-flex items-center gap-1.5 rounded border border-[var(--border-strong)] bg-[var(--bg-panel-elevated)] px-3 py-1.5 font-medium text-[var(--ink-primary)] hover:border-[#F59E0B]"
            >
              <Globe className="h-3.5 w-3.5" />
              {isZh ? 'Switch to English' : '切换为简体中文'}
            </button>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 py-3 last:pb-0">
            <div>
              <div className="font-medium text-[var(--ink-primary)]">{isZh ? '新手使用指引' : 'Quick-Start Guide'}</div>
              <div className="text-[11px] text-[var(--ink-secondary)]">
                {isZh ? '重新查看设备接入、服务托管与 AI Agent（CLI / MCP）配置步骤' : 'Re-open the 4-step walkthrough for devices, services, and AI Agent CLI/MCP'}
              </div>
            </div>
            <button
              type="button"
              onClick={onOpenOnboarding}
              className="inline-flex items-center gap-1.5 rounded border border-[var(--border-strong)] bg-[var(--bg-panel-elevated)] px-3 py-1.5 font-medium text-[var(--ink-primary)] hover:border-[#F59E0B]"
            >
              <BookOpen className="h-3.5 w-3.5 text-[var(--accent)]" />
              {isZh ? '打开指引' : 'Open Guide'}
            </button>
          </div>

          {!isDesktop && canInstallPwa && onInstallPwa ? (
            <div className="flex flex-wrap items-center justify-between gap-3 py-3 last:pb-0">
              <div>
                <div className="font-medium text-[var(--ink-primary)]">
                  {isZh ? '安装为手机 / 桌面独立应用 (PWA)' : 'Install as Standalone App (PWA)'}
                </div>
                <div className="text-[11px] text-[var(--ink-secondary)]">
                  {isZh
                    ? '添加到手机主屏幕或桌面，享受全屏固定导航与快捷启动'
                    : 'Add to your home screen or desktop for full-screen launch'}
                </div>
              </div>
              <button
                type="button"
                onClick={onInstallPwa}
                className="inline-flex items-center gap-1.5 rounded bg-[var(--accent)] px-3 py-1.5 font-semibold text-[var(--accent-ink)] hover:bg-[var(--accent-hover)]"
              >
                <Smartphone className="h-3.5 w-3.5" />
                {isZh ? '安装应用 / 查看教程' : 'Install App'}
              </button>
            </div>
          ) : null}
        </div>
      </section>

      {/* Mode & Connection */}
      <section className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-panel)] p-5 space-y-4">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--ink-muted)]">
          {isDesktop ? (isZh ? '运行模式与云端连接' : 'Operating Mode & Cloud Endpoint') : isZh ? '当前连接' : 'Connection'}
        </h3>

        {isDesktop ? (
          <div className="space-y-4 text-xs">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <button
                type="button"
                disabled={switchingMode}
                onClick={() => onSwitchMode('local')}
                className={`flex items-start gap-3 rounded-lg border p-3.5 text-left transition-colors ${
                  appMode === 'local'
                    ? 'border-[#10B981]/50 bg-[#10B981]/10'
                    : 'border-[var(--border-hairline)] bg-[var(--bg-apron)] hover:border-[var(--border-strong)]'
                }`}
              >
                <Laptop className={`mt-0.5 h-4 w-4 shrink-0 ${appMode === 'local' ? 'text-[var(--ok-text)]' : 'text-[var(--ink-muted)]'}`} />
                <div className="space-y-0.5">
                  <div className="font-semibold text-[var(--ink-primary)]">{isZh ? '本机模式（免登录）' : 'Local Mode (No Login)'}</div>
                  <div className="text-[11px] text-[var(--ink-secondary)]">
                    {isZh ? '本机后台运行 SQLite（~/.tarmac/local.db）' : 'Local SQLite backend (~/.tarmac/local.db)'}
                  </div>
                </div>
              </button>

              <button
                type="button"
                disabled={switchingMode}
                onClick={() => onSwitchMode('cloud', cloudUrlInput)}
                className={`flex items-start gap-3 rounded-lg border p-3.5 text-left transition-colors ${
                  appMode === 'cloud'
                    ? 'border-[#F59E0B]/50 bg-[var(--accent-soft)]'
                    : 'border-[var(--border-hairline)] bg-[var(--bg-apron)] hover:border-[var(--border-strong)]'
                }`}
              >
                <Cloud className={`mt-0.5 h-4 w-4 shrink-0 ${appMode === 'cloud' ? 'text-[var(--accent)]' : 'text-[var(--ink-muted)]'}`} />
                <div className="space-y-0.5">
                  <div className="font-semibold text-[var(--ink-primary)]">{isZh ? '云端模式（纯客户端）' : 'Cloud Mode (Pure Client)'}</div>
                  <div className="text-[11px] text-[var(--ink-secondary)]">
                    {isZh ? '停止本机后端，直连自托管云端控制面' : 'Zero local backend; connects to your cloud control plane'}
                  </div>
                </div>
              </button>
            </div>

            <div className="flex items-center justify-between gap-4 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-apron)] px-3.5 py-3">
              <div className="space-y-0.5">
                <div className="flex items-center gap-2 font-medium text-[var(--ink-primary)]">
                  <span>{isZh ? '本机 + 云端同时运行（双工作区并行）' : 'Run Local & Cloud Simultaneously'}</span>
                  <span
                    className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-mono text-[10px] ${
                      localBackendStatus.running
                        ? 'bg-[#10B981]/15 text-[var(--ok-text)]'
                        : 'bg-[var(--bg-panel)] text-[var(--ink-muted)]'
                    }`}
                  >
                    <span
                      className={`h-1.5 w-1.5 rounded-full ${
                        localBackendStatus.running ? 'bg-[#10B981]' : 'bg-[var(--ink-muted)]'
                      }`}
                    />
                    {localBackendStatus.running
                      ? `${isZh ? '本机运行中' : 'Local Live'} · ${localBackendStatus.url.replace(/^https?:\/\//, '')}`
                      : isZh
                        ? '本机已停止'
                        : 'Local Stopped'}
                  </span>
                </div>
                <div className="text-[11px] text-[var(--ink-secondary)]">
                  {isZh
                    ? '切换到云端工作区时保持本机后端常驻，本机 Agent、定时任务与本地 AI CLI/MCP 不中断，且可毫秒级秒切回本机。关闭则在切云端时停止本机后端以节省内存。'
                    : 'Keep the local backend alive while viewing your Cloud workspace so local agents, Cron jobs, and CLI/MCP stay uninterrupted. Turn off to stop the local backend in Cloud mode.'}
                </div>
              </div>
              <ToggleSwitch checked={keepLocalAlive} onChange={onToggleKeepLocalAlive} />
            </div>

            <div className="space-y-1.5">
              <label className="block text-[var(--ink-secondary)]">
                {isZh ? '默认云端控制面地址（仅保存在本机）' : 'Saved Cloud Control Plane URL (stored locally)'}
              </label>
              <div className="flex gap-2">
                <input
                  value={cloudUrlInput}
                  onChange={(e) => onChangeCloudUrl(e.target.value)}
                  placeholder="https://ops.example.com"
                  className="flex-1 rounded border border-[var(--border-strong)] bg-[var(--bg-apron)] px-3 py-1.5 font-mono text-xs text-[var(--ink-primary)] focus:border-[#F59E0B] focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => {
                    const clean = normalizeCloudUrl(cloudUrlInput);
                    if (!clean) {
                      onNotify(isZh ? '请输入有效的云端地址' : 'Please enter a valid URL');
                      return;
                    }
                    saveCloudUrl(clean);
                    onChangeCloudUrl(clean);
                    onNotify(isZh ? `已保存云端地址：${clean}` : `Saved cloud URL: ${clean}`);
                  }}
                  className="rounded border border-[var(--border-strong)] bg-[var(--bg-panel-elevated)] px-3 py-1.5 font-medium text-[var(--ink-primary)] hover:border-[#F59E0B]"
                >
                  {isZh ? '保存地址' : 'Save'}
                </button>
              </div>
            </div>

            <div className="rounded border border-[var(--border-hairline)] bg-[var(--bg-apron)] px-3 py-2 font-mono text-[11px] text-[var(--ink-secondary)]">
              {isZh ? '当前活动端点：' : 'Active endpoint: '}
              <span className="text-[var(--ink-primary)]">{baseUrl || '—'}</span>
            </div>
          </div>
        ) : (
          <div className="rounded border border-[var(--border-hairline)] bg-[var(--bg-apron)] px-3 py-2.5 font-mono text-xs text-[var(--ink-secondary)]">
            {isZh ? '当前控制面地址：' : 'Control plane URL: '}
            <span className="text-[var(--ink-primary)]">{baseUrl || window.location.origin}</span>
          </div>
        )}
      </section>

      {/* CLI & AI Agent Skill */}
      <section className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-panel)] p-5 space-y-5">
        <div>
          <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--ink-muted)]">
            {isZh ? 'AI 一键接入提示词（按角色隔离）' : 'AI Quick-Connect Prompts (Role-Separated)'}
          </h3>
          <p className="mt-1 text-xs text-[var(--ink-secondary)]">
            {isZh
              ? '切换「仅控制端 / 仅被控端 / 双向节点」，一键复制发给 Claude Code、Cursor、Codex 或 Antigravity 自动安装并连上当前控制面。'
              : 'Pick Controller Only, Managed Host Only, or Both to copy a self-contained setup prompt for your AI coding agent.'}
          </p>
        </div>
        <AiConnectPromptCard
          api={api}
          apiBaseUrl={baseUrl}
          savedCloudUrl={cloudUrlInput}
          isLocalMode={isDesktop && appMode === 'local'}
          isDesktop={isDesktop}
          locale={locale}
          onNotify={onNotify}
          onDeviceCreated={onDeviceCreated}
        />

        <div className="border-t border-[var(--border-hairline)] pt-4 space-y-3">
          <div>
            <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--ink-muted)]">
              {isZh ? '本机 CLI 工具与 AI Agent Skill' : 'Local CLI & AI Agent Skill'}
            </h3>
            <p className="mt-1 text-xs text-[var(--ink-secondary)]">
              {isZh
                ? '让终端与本机 Agent 自动识别并调用 Tarmac。'
                : 'Equip your terminal and local AI coding agents with Tarmac CLI & global Skill.'}
            </p>
          </div>
          <CliSkillInstaller
            locale={locale}
            isDesktop={isDesktop}
            platform={platform}
            activeProfile={appMode === 'local' ? 'local' : 'cloud'}
            activeUrl={baseUrl}
            activeToken={activeToken}
            onNotify={onNotify}
          />
        </div>
      </section>

      {/* About & Updates */}
      <section className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-panel)] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--ink-muted)]">
              {isZh ? '关于与版本更新' : 'About & Updates'}
            </h3>
            <div className="mt-1.5 flex flex-wrap items-center gap-2 text-xs">
              <span className="font-mono font-semibold text-[var(--ink-primary)]">Tarmac v{APP_VERSION}</span>
              <span className="rounded border border-[var(--border-hairline)] bg-[var(--bg-apron)] px-2 py-0.5 font-mono text-[10px] text-[var(--ink-secondary)]">
                {runtimeLabel}
              </span>
              {checkedAt ? (
                <span className="text-[11px] text-[var(--ink-muted)]">
                  {isZh ? `上次检查：${checkedAt}` : `Checked at ${checkedAt}`}
                </span>
              ) : null}
            </div>
          </div>

          <button
            type="button"
            disabled={checkingUpdate}
            onClick={() => void handleCheckUpdate()}
            className="inline-flex items-center gap-1.5 rounded bg-[var(--accent)] px-3.5 py-1.5 text-xs font-semibold text-[var(--accent-ink)] hover:bg-[var(--accent-hover)] disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${checkingUpdate ? 'animate-spin' : ''}`} />
            {checkingUpdate ? (isZh ? '正在检查更新…' : 'Checking…') : isZh ? '检查更新' : 'Check for Updates'}
          </button>
        </div>

        {updateError ? (
          <div className="rounded border border-[#EF4444]/40 bg-[#EF4444]/10 p-3 text-xs text-[var(--danger-text)]">
            {updateError}
          </div>
        ) : null}

        {latestRelease ? (
          hasNewVersion ? (
            <div className="rounded-lg border border-[#F59E0B]/40 bg-[var(--accent-soft)] p-4 text-xs space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="font-semibold text-[var(--accent-text)]">
                  {isZh
                    ? `发现新版本：${latestRelease.tagName}（当前 v${APP_VERSION}）`
                    : `Update available: ${latestRelease.tagName} (current v${APP_VERSION})`}
                </div>
                <button
                  type="button"
                  onClick={() => void openExternalUrl(latestRelease.htmlUrl)}
                  className="inline-flex items-center gap-1.5 rounded bg-[var(--accent)] px-3 py-1 font-semibold text-[var(--accent-ink)] hover:bg-[var(--accent-hover)]"
                >
                  <Download className="h-3.5 w-3.5" />
                  {isZh ? '前往下载更新' : 'Download Update'}
                </button>
              </div>
              {latestRelease.body ? (
                <pre className="max-h-36 overflow-y-auto whitespace-pre-wrap rounded border border-[var(--border-hairline)] bg-[var(--bg-panel)] p-2.5 font-mono text-[11px] text-[var(--ink-secondary)]">
                  {latestRelease.body}
                </pre>
              ) : null}
            </div>
          ) : (
            <div className="flex items-center gap-2 rounded-lg border border-[#10B981]/35 bg-[#10B981]/10 px-3.5 py-2.5 text-xs text-[var(--ok-text)]">
              <CheckCircle2 className="h-4 w-4 shrink-0" />
              <span>
                {isZh
                  ? `当前已是最新版本（v${APP_VERSION}，最新 Release：${latestRelease.tagName}）`
                  : `You are up to date (v${APP_VERSION}, latest release: ${latestRelease.tagName})`}
              </span>
            </div>
          )
        ) : null}

        <div className="flex flex-wrap items-center gap-3 pt-1 text-xs">
          <button
            type="button"
            onClick={() => void openExternalUrl(GITHUB_RELEASES_URL)}
            className="inline-flex items-center gap-1 text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
          >
            <ExternalLink className="h-3.5 w-3.5" />
            {isZh ? 'GitHub Releases 历史版本' : 'GitHub Releases'}
          </button>
          <button
            type="button"
            onClick={() => void openExternalUrl(DOCS_URL)}
            className="inline-flex items-center gap-1 text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
          >
            <ExternalLink className="h-3.5 w-3.5" />
            {isZh ? '官方网站与使用文档' : 'Website & Docs'}
          </button>
        </div>
      </section>
    </div>
  );
}
