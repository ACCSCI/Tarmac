import React, { useCallback, useEffect, useState } from 'react';
import {
  Bot,
  Check,
  CheckCircle2,
  Copy,
  Download,
  RefreshCw,
  Sparkles,
  Terminal,
} from 'lucide-react';
import type { Locale } from '../i18n.ts';
import {
  configureCliProfile,
  getCliSkillStatus,
  installAgentSkill,
  installTarmacCli,
  type CliSkillStatus,
  type DesktopPlatform,
} from '../desktop.ts';

type TargetOs = 'win' | 'unix';

const INSTALL_PS1 = 'https://accsci.github.io/Tarmac/install.ps1';
const INSTALL_SH = 'https://accsci.github.io/Tarmac/install.sh';

function defaultOs(platform: DesktopPlatform): TargetOs {
  if (platform === 'windows') return 'win';
  if (platform === 'macos' || platform === 'linux') return 'unix';
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent.toLowerCase() : '';
  return ua.includes('win') ? 'win' : 'unix';
}

export function CliSkillInstaller({
  locale,
  isDesktop,
  platform,
  compact = false,
  activeProfile,
  activeUrl,
  activeToken,
  onNotify,
}: {
  locale: Locale;
  isDesktop: boolean;
  platform: DesktopPlatform;
  compact?: boolean;
  activeProfile?: 'local' | 'cloud';
  activeUrl?: string;
  activeToken?: string;
  onNotify?: (msg: string) => void;
}) {
  const isZh = locale === 'zh';
  const [targetOs, setTargetOs] = useState<TargetOs>(() => defaultOs(platform));
  const [status, setStatus] = useState<CliSkillStatus | null>(null);
  const [loadingStatus, setLoadingStatus] = useState(false);
  const [busyAction, setBusyAction] = useState<'cli' | 'skill' | 'all' | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<'all' | 'skill' | null>(null);

  const refreshStatus = useCallback(async () => {
    if (!isDesktop) return;
    setLoadingStatus(true);
    try {
      const next = await getCliSkillStatus();
      setStatus(next);
    } catch {
      // Ignore probe errors cleanly
    } finally {
      setLoadingStatus(false);
    }
  }, [isDesktop]);

  useEffect(() => {
    void refreshStatus();
  }, [refreshStatus]);

  useEffect(() => {
    if (platform === 'windows') setTargetOs('win');
    else if (platform === 'macos' || platform === 'linux') setTargetOs('unix');
  }, [platform]);

  const handleInstallCli = async () => {
    setBusyAction('cli');
    setActionError(null);
    try {
      const res = await installTarmacCli();
      setStatus(res.status);
      onNotify?.(
        isZh
          ? `CLI 安装完成：${res.status.cliPath ?? 'tarmac'}`
          : `Installed CLI: ${res.status.cliPath ?? 'tarmac'}`,
      );
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleInstallSkill = async () => {
    setBusyAction('skill');
    setActionError(null);
    try {
      const res = await installAgentSkill();
      setStatus(res.status);
      onNotify?.(
        isZh
          ? '全局 Tarmac Agent Skill 已安装并同步到 ~/.claude/skills/tarmac'
          : 'Installed global Tarmac Agent Skill & synced ~/.claude/skills/tarmac',
      );
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleInstallBoth = async () => {
    setBusyAction('all');
    setActionError(null);
    try {
      const cliRes = await installTarmacCli();
      setStatus(cliRes.status);
      const skillRes = await installAgentSkill();
      setStatus(skillRes.status);
      let boundProfileMsg = '';
      if (activeProfile && activeUrl) {
        try {
          await configureCliProfile({
            profile: activeProfile,
            url: activeUrl,
            token: activeProfile === 'local' ? undefined : activeToken,
            setDefault: true,
          });
          boundProfileMsg = isZh ? ` + 已绑定 ${activeProfile} 配置` : ` + bound ${activeProfile} profile`;
        } catch {
          // Non-fatal if token isn't issued yet
        }
      }
      onNotify?.(
        isZh
          ? `已一键完成本机 Tarmac CLI 与全局 Skill 配置${boundProfileMsg}`
          : `Configured local Tarmac CLI & global Skill${boundProfileMsg}`,
      );
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(null);
    }
  };

  const cmdAll =
    targetOs === 'win'
      ? `irm ${INSTALL_PS1} | iex`
      : `curl -fsSL ${INSTALL_SH} | bash`;

  const cmdSkillOnly =
    targetOs === 'win'
      ? `& ([scriptblock]::Create((irm ${INSTALL_PS1}))) -SkillOnly`
      : `curl -fsSL ${INSTALL_SH} | bash -s -- --skill-only`;

  const copyCmd = async (id: 'all' | 'skill', text: string) => {
    await navigator.clipboard.writeText(text);
    setCopiedId(id);
    onNotify?.(isZh ? '已复制安装命令到剪贴板' : 'Copied install command');
    setTimeout(() => setCopiedId((curr) => (curr === id ? null : curr)), 1600);
  };

  const bothReady = Boolean(status?.cliInstalled && status?.skillInstalled && status?.claudeSkillInstalled);
  const needsUpdate = Boolean(status?.cliOutdated || status?.skillOutdated);

  return (
    <div className="space-y-3.5 text-xs">
      {isDesktop ? (
        <div className="space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-[11px] text-[var(--ink-secondary)]">
              {isZh
                ? '本机已安装桌面端时，可直接一键安装或更新本机 tarmac CLI 与全局 AI Agent Skill：'
                : 'Install or update the local tarmac CLI and global AI Agent Skill right from this app:'}
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={loadingStatus || busyAction !== null}
                onClick={() => void refreshStatus()}
                className="inline-flex items-center gap-1 rounded border border-[var(--border-strong)] bg-[var(--bg-apron)] px-2 py-1 text-[11px] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] disabled:opacity-50"
              >
                <RefreshCw className={`h-3 w-3 ${loadingStatus ? 'animate-spin' : ''}`} />
                {isZh ? '检测状态' : 'Refresh'}
              </button>
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => void handleInstallBoth()}
                className="inline-flex items-center gap-1.5 rounded bg-[var(--accent)] px-3 py-1 text-[11px] font-semibold text-[var(--accent-ink)] hover:bg-[var(--accent-hover)] disabled:opacity-50"
              >
                <Sparkles className="h-3 w-3" />
                  {busyAction === 'all'
                  ? isZh
                    ? '安装中…'
                    : 'Installing…'
                  : needsUpdate
                    ? isZh
                      ? '一键升级全部 (CLI + Skill)'
                      : 'Upgrade All (CLI + Skill)'
                    : bothReady
                      ? isZh
                        ? '一键更新全部 (CLI + Skill + 本机配置)'
                        : 'Update All (CLI + Skill + Config)'
                      : isZh
                        ? '一键全部配置 (CLI + Skill + 本机配置)'
                        : 'One-Click Setup (CLI + Skill + Config)'}
              </button>
            </div>
          </div>

          {actionError ? (
            <div className="rounded border border-[#EF4444]/40 bg-[#EF4444]/10 p-2.5 text-[11px] text-[var(--danger-text)]">
              {actionError}
            </div>
          ) : null}

          <div className={`grid gap-2.5 ${compact ? 'grid-cols-1' : 'grid-cols-1 sm:grid-cols-2'}`}>
            {/* CLI row */}
            <div className="flex items-center justify-between gap-3 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-apron)] p-3">
              <div className="min-w-0 space-y-1">
                <div className="flex items-center gap-1.5">
                  <Terminal className="h-3.5 w-3.5 text-[var(--accent)]" />
                  <span className="font-semibold text-[var(--ink-primary)]">Tarmac CLI</span>
                  {status?.cliInstalled ? (
                    <span className="inline-flex items-center gap-1 rounded bg-[#10B981]/15 px-1.5 py-0.5 font-mono text-[10px] text-[var(--ok-text)]">
                      <CheckCircle2 className="h-2.5 w-2.5" />
                      {status.cliVersion ? `v${status.cliVersion}` : isZh ? '已安装' : 'Installed'}
                      {status.cliInPath ? ' · PATH' : ''}
                    </span>
                  ) : (
                    <span className="rounded bg-[var(--bg-panel)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--ink-muted)]">
                      {isZh ? '未安装' : 'Not Installed'}
                    </span>
                  )}
                  {status?.cliOutdated && status?.guiVersion ? (
                    <span className="rounded border border-[#F59E0B]/45 bg-[var(--accent-soft)] px-1.5 py-0.5 font-mono text-[10px] font-medium text-[var(--accent-text)]">
                      {status.cliVersion ? `v${status.cliVersion} → v${status.guiVersion}` : `→ v${status.guiVersion}`}
                    </span>
                  ) : null}
                </div>
                <div className="truncate font-mono text-[10.5px] text-[var(--ink-muted)]" title={status?.cliPath ?? ''}>
                  {status?.cliPath ?? (targetOs === 'win' ? '%USERPROFILE%\\.local\\bin\\tarmac.exe' : '~/.local/bin/tarmac')}
                </div>
              </div>
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => void handleInstallCli()}
                className={`shrink-0 inline-flex items-center gap-1 rounded px-2.5 py-1.5 text-[11px] font-medium disabled:opacity-50 ${
                  status?.cliOutdated
                    ? 'bg-[var(--accent)] font-semibold text-[var(--accent-ink)] hover:bg-[var(--accent-hover)]'
                    : 'border border-[var(--border-strong)] bg-[var(--bg-panel)] text-[var(--ink-primary)] hover:border-[#F59E0B]'
                }`}
              >
                <Download className="h-3 w-3" />
                {busyAction === 'cli'
                  ? isZh
                    ? '安装中…'
                    : 'Installing…'
                  : status?.cliInstalled
                    ? isZh
                      ? '更新 CLI'
                      : 'Update CLI'
                    : isZh
                      ? '安装 CLI'
                      : 'Install CLI'}
              </button>
            </div>

            {/* Skill row */}
            <div className="flex items-center justify-between gap-3 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-apron)] p-3">
              <div className="min-w-0 space-y-1">
                <div className="flex items-center gap-1.5">
                  <Bot className="h-3.5 w-3.5 text-[var(--accent)]" />
                  <span className="font-semibold text-[var(--ink-primary)]">
                    {isZh ? '全局 Agent Skill' : 'Global Agent Skill'}
                  </span>
                  {status?.skillInstalled && status?.claudeSkillInstalled ? (
                    <span className="inline-flex items-center gap-1 rounded bg-[#10B981]/15 px-1.5 py-0.5 font-mono text-[10px] text-[var(--ok-text)]">
                      <CheckCircle2 className="h-2.5 w-2.5" />
                      {isZh ? '已安装并同步' : 'Installed & Synced'}
                    </span>
                  ) : status?.skillInstalled ? (
                    <span className="rounded bg-[#F59E0B]/15 px-1.5 py-0.5 font-mono text-[10px] text-[var(--accent-text)]">
                      {isZh ? '仅 .agents 已安装' : '.agents Only'}
                    </span>
                  ) : (
                    <span className="rounded bg-[var(--bg-panel)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--ink-muted)]">
                      {isZh ? '未安装' : 'Not Installed'}
                    </span>
                  )}
                  {status?.skillOutdated && status?.guiVersion ? (
                    <span className="rounded border border-[#F59E0B]/45 bg-[var(--accent-soft)] px-1.5 py-0.5 font-mono text-[10px] font-medium text-[var(--accent-text)]">
                      {isZh ? `可更新到 v${status.guiVersion}` : `Update → v${status.guiVersion}`}
                    </span>
                  ) : null}
                </div>
                <div className="truncate font-mono text-[10.5px] text-[var(--ink-muted)]" title={status?.skillPath ?? ''}>
                  ~/.agents/skills/tarmac + ~/.claude/skills/tarmac
                </div>
              </div>
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => void handleInstallSkill()}
                className={`shrink-0 inline-flex items-center gap-1 rounded px-2.5 py-1.5 text-[11px] font-medium disabled:opacity-50 ${
                  status?.skillOutdated
                    ? 'bg-[var(--accent)] font-semibold text-[var(--accent-ink)] hover:bg-[var(--accent-hover)]'
                    : 'border border-[var(--border-strong)] bg-[var(--bg-panel)] text-[var(--ink-primary)] hover:border-[#F59E0B]'
                }`}
              >
                <Download className="h-3 w-3" />
                {busyAction === 'skill'
                  ? isZh
                    ? '写入中…'
                    : 'Installing…'
                  : status?.skillInstalled && status?.claudeSkillInstalled
                    ? isZh
                      ? '更新 Skill'
                      : 'Update Skill'
                    : isZh
                      ? '安装 Skill'
                      : 'Install Skill'}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {/* One-line copy commands (primary on Web Panel, also useful for other machines on Desktop) */}
      <div className="space-y-2.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-apron)]/70 p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="font-medium text-[var(--ink-primary)]">
            {isDesktop
              ? isZh
                ? '在其他电脑 / 服务器上的一键安装命令：'
                : 'One-line installer for another machine:'
              : isZh
                ? '一键安装 / 升级本机 CLI、Agent 与全局 AI Agent Skill：'
                : 'One-line install / upgrade for local CLI, Agent & global AI Agent Skill:'}
          </span>
          <div className="inline-flex rounded border border-[var(--border-strong)] bg-[var(--bg-panel)] p-0.5 text-[11px]">
            <button
              type="button"
              onClick={() => setTargetOs('win')}
              className={`rounded px-2 py-0.5 transition-colors ${
                targetOs === 'win'
                  ? 'bg-[var(--accent)] font-medium text-[var(--accent-ink)]'
                  : 'text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
              }`}
            >
              Windows PowerShell
            </button>
            <button
              type="button"
              onClick={() => setTargetOs('unix')}
              className={`rounded px-2 py-0.5 transition-colors ${
                targetOs === 'unix'
                  ? 'bg-[var(--accent)] font-medium text-[var(--accent-ink)]'
                  : 'text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
              }`}
            >
              macOS / Linux
            </button>
          </div>
        </div>

        <div className="space-y-1">
          <div className="flex items-center justify-between text-[11px] text-[var(--ink-secondary)]">
            <span>{isZh ? '完整安装：CLI + Agent + 全局 Skill' : 'Full Install: CLI + Agent + Global Skill'}</span>
          </div>
          <div className="flex items-center gap-2 rounded border border-[var(--border-hairline)] bg-[var(--bg-panel)] px-2.5 py-2">
            <code className="flex-1 overflow-x-auto whitespace-nowrap font-mono text-[11px] text-[var(--ink-primary)]">
              {cmdAll}
            </code>
            <button
              type="button"
              onClick={() => void copyCmd('all', cmdAll)}
              className="shrink-0 inline-flex items-center gap-1 rounded bg-[var(--accent)] px-2.5 py-1 text-[11px] font-semibold text-[var(--accent-ink)] hover:bg-[var(--accent-hover)]"
            >
              {copiedId === 'all' ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
              {copiedId === 'all' ? (isZh ? '已复制' : 'Copied') : isZh ? '复制' : 'Copy'}
            </button>
          </div>
        </div>

        <div className="space-y-1">
          <div className="flex items-center justify-between text-[11px] text-[var(--ink-secondary)]">
            <span>
              {isZh
                ? '仅安装 / 更新全局 Skill（~/.agents/skills/tarmac & ~/.claude/skills/tarmac）'
                : 'Agent Skill Only (~/.agents/skills/tarmac & ~/.claude/skills/tarmac)'}
            </span>
          </div>
          <div className="flex items-center gap-2 rounded border border-[var(--border-hairline)] bg-[var(--bg-panel)] px-2.5 py-2">
            <code className="flex-1 overflow-x-auto whitespace-nowrap font-mono text-[11px] text-[var(--ink-primary)]">
              {cmdSkillOnly}
            </code>
            <button
              type="button"
              onClick={() => void copyCmd('skill', cmdSkillOnly)}
              className="shrink-0 inline-flex items-center gap-1 rounded border border-[var(--border-strong)] bg-[var(--bg-apron)] px-2.5 py-1 text-[11px] font-medium text-[var(--ink-primary)] hover:border-[#F59E0B]"
            >
              {copiedId === 'skill' ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
              {copiedId === 'skill' ? (isZh ? '已复制' : 'Copied') : isZh ? '复制' : 'Copy'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
