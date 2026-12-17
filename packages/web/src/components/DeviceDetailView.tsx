import React, { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowLeft,
  ArrowUpCircle,
  Bell,
  Box,
  Check,
  ChevronRight,
  Clock,
  Copy,
  Cpu,
  HardDrive,
  Network,
  RefreshCw,
  Save,
  Search,
  Server,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import { buildReleaseArchiveUrl, TARMAC_VERSION, type PerformanceProfile, type SleepPolicy } from '@tarmac/shared';
import {
  formatBytes,
  formatRelativeTime,
  TarmacApi,
  type AlertEventRecord,
  type DeviceRecord,
  type ServiceRecord,
  type TaskRecord,
} from '../api.ts';
import type { Locale } from '../i18n.ts';
import { MarqueeCopyText, MetricBar, StatusBadge, ToggleSwitch } from './Primitives.tsx';

interface DeviceDetailViewProps {
  device: DeviceRecord;
  services: ServiceRecord[];
  tasks: TaskRecord[];
  alerts: AlertEventRecord[];
  api: TarmacApi;
  locale: Locale;
  canBackLabel?: string;
  onBack: () => void;
  onSelectService: (serviceId: string) => void;
  onRefresh: () => Promise<void> | void;
  onDeleted: () => void;
  onNotify: (msg: string) => void;
}

const HEARTBEAT_INTERVAL_SEC: Record<PerformanceProfile, number> = {
  full: 10,
  standard: 30,
  eco: 60,
};

function formatUpgradeTarget(version: string, zh: boolean): string {
  const clean = version.trim();
  if (!clean || clean.toLowerCase() === 'latest') {
    return zh ? '最新版本 (latest)' : 'latest release';
  }
  return `v${clean.replace(/^v/i, '')}`;
}

function formatUptime(seconds?: number): string {
  if (seconds == null || !Number.isFinite(seconds) || seconds < 0) return '—';
  const total = Math.floor(seconds);
  const days = Math.floor(total / 86400);
  const hours = Math.floor((total % 86400) / 3600);
  const mins = Math.floor((total % 3600) / 60);
  if (days > 0) return `${days}d ${hours}h ${mins}m`;
  if (hours > 0) return `${hours}h ${mins}m`;
  return `${mins}m`;
}

export function DeviceDetailView({
  device,
  services,
  tasks,
  alerts,
  api,
  locale,
  canBackLabel,
  onBack,
  onSelectService,
  onRefresh,
  onDeleted,
  onNotify,
}: DeviceDetailViewProps) {
  const zh = locale === 'zh';
  const [name, setName] = useState(device.name);
  const [hostname, setHostname] = useState(device.hostname ?? '');
  const [profile, setProfile] = useState<PerformanceProfile>(device.profile);
  const [sleepPolicy, setSleepPolicy] = useState<SleepPolicy>(device.sleepPolicy);
  const [offlineAlert, setOfflineAlert] = useState(device.offlineAlert);
  const [offlineGraceSeconds, setOfflineGraceSeconds] = useState(device.offlineGraceSeconds);
  const [diskAlertPercent, setDiskAlertPercent] = useState(device.diskAlertPercent);
  const [directUrl, setDirectUrl] = useState(device.directUrl ?? '');
  const [tagsText, setTagsText] = useState(device.tags.join(', '));
  const [notes, setNotes] = useState(device.notes ?? '');
  const [saving, setSaving] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [upgrading, setUpgrading] = useState(false);
  const [cancelingUpgrade, setCancelingUpgrade] = useState(false);
  const [nowTick, setNowTick] = useState(() => Date.now());
  const [portQuery, setPortQuery] = useState('');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const upgradingActive =
    device.pendingUpgrade?.status === 'queued' || device.pendingUpgrade?.status === 'in_progress';

  useEffect(() => {
    if (!upgradingActive) return;
    setNowTick(Date.now());
    const secTimer = window.setInterval(() => setNowTick(Date.now()), 1000);
    const pollTimer = window.setInterval(() => {
      void onRefresh();
    }, 5000);
    return () => {
      window.clearInterval(secTimer);
      window.clearInterval(pollTimer);
    };
  }, [upgradingActive, onRefresh]);

  useEffect(() => {
    setName(device.name);
    setHostname(device.hostname ?? '');
    setProfile(device.profile);
    setSleepPolicy(device.sleepPolicy);
    setOfflineAlert(device.offlineAlert);
    setOfflineGraceSeconds(device.offlineGraceSeconds);
    setDiskAlertPercent(device.diskAlertPercent);
    setDirectUrl(device.directUrl ?? '');
    setTagsText(device.tags.join(', '));
    setNotes(device.notes ?? '');
  }, [device.id, device.updatedAt]);

  const deviceServices = useMemo(
    () => services.filter((s) => s.deviceId === device.id),
    [services, device.id],
  );
  const deviceTasks = useMemo(
    () => tasks.filter((t) => t.deviceId === device.id),
    [tasks, device.id],
  );
  const deviceAlerts = useMemo(
    () => alerts.filter((a) => a.deviceId === device.id),
    [alerts, device.id],
  );

  const filteredPorts = useMemo(() => {
    const q = portQuery.trim().toLowerCase();
    if (!q) return device.ports;
    return device.ports.filter(
      (p) =>
        String(p.port).includes(q) ||
        (p.processName?.toLowerCase().includes(q) ?? false) ||
        p.address.toLowerCase().includes(q) ||
        p.protocol.toLowerCase().includes(q) ||
        (p.pid != null && String(p.pid).includes(q)),
    );
  }, [device.ports, portQuery]);

  const copyText = async (key: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey((curr) => (curr === key ? null : curr)), 1600);
      onNotify(zh ? '已复制' : 'Copied');
    } catch {
      onNotify(zh ? '复制失败' : 'Copy failed');
    }
  };

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      await onRefresh();
    } finally {
      setRefreshing(false);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedName = name.trim();
    if (!trimmedName) {
      onNotify(zh ? '设备名称不能为空' : 'Device name is required');
      return;
    }
    const trimmedDirect = directUrl.trim();
    if (trimmedDirect) {
      try {
        new URL(trimmedDirect);
      } catch {
        onNotify(zh ? '直连地址格式无效，需包含 http:// 或 https://' : 'Direct URL must be a valid URL (http:// or https://)');
        return;
      }
    }
    setSaving(true);
    try {
      const tags = tagsText
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const grace = Math.min(86400, Math.max(10, Math.round(Number(offlineGraceSeconds) || 180)));
      const diskPct = Math.min(99, Math.max(50, Math.round(Number(diskAlertPercent) || 85)));

      await api.updateDevice(device.id, {
        name: trimmedName,
        ...(hostname.trim() ? { hostname: hostname.trim() } : {}),
        profile,
        sleepPolicy,
        offlineAlert,
        offlineGraceSeconds: grace,
        diskAlertPercent: diskPct,
        ...(trimmedDirect ? { directUrl: trimmedDirect } : {}),
        tags,
        notes: notes.trim(),
      });
      onNotify(zh ? '设备配置已保存' : 'Device configuration saved');
      await onRefresh();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : zh ? '保存失败' : 'Failed to save');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    const ok = confirm(
      zh
        ? `确定删除设备「${device.name}」吗？相关服务和任务记录也会受影响。`
        : `Delete device ${device.name}?`,
    );
    if (!ok) return;
    try {
      await api.deleteDevice(device.id);
      onNotify(zh ? `已删除 ${device.name}` : `Deleted ${device.name}`);
      onDeleted();
      await onRefresh();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : zh ? '删除失败' : 'Delete failed');
    }
  };

  const handleTriggerUpgrade = async (targetVersionOverride?: string) => {
    setUpgrading(true);
    try {
      const res = await api.upgradeDevice(
        device.id,
        targetVersionOverride ? { targetVersion: targetVersionOverride } : undefined,
      );
      onNotify(
        res.mode === 'heartbeat_queued'
          ? zh
            ? `已下发升级任务至 ${device.name}（将在下次心跳自动升级）`
            : `Queued agent upgrade for ${device.name} on next heartbeat`
          : zh
            ? `已标记升级意向；由于当前为旧版 Agent，请按下方命令一键升级`
            : `Upgrade marked; legacy agent requires one-time CLI/shell upgrade below`,
      );
      await onRefresh();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : zh ? '触发升级失败' : 'Failed to trigger upgrade');
    } finally {
      setUpgrading(false);
    }
  };

  const handleCancelUpgrade = async () => {
    setCancelingUpgrade(true);
    try {
      await api.cancelDeviceUpgrade(device.id);
      onNotify(zh ? '已清除升级状态' : 'Cleared pending upgrade state');
      await onRefresh();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : zh ? '取消失败' : 'Failed to clear upgrade');
    } finally {
      setCancelingUpgrade(false);
    }
  };

  const disks = device.metrics?.disks ?? [];
  const gpus = device.metrics?.gpus ?? [];
  const hw = device.metrics?.hardware;
  const targetVersion = device.coreVersion ?? TARMAC_VERSION;
  const pendingUpgrade = device.pendingUpgrade ?? null;
  const isUpgradingState =
    pendingUpgrade?.status === 'queued' || pendingUpgrade?.status === 'in_progress';
  const showUpgradeSection = Boolean(device.updateAvailable || pendingUpgrade);
  const releaseArchiveUrl = buildReleaseArchiveUrl(device.os, device.arch, targetVersion);
  const cliUpgradeCmd = `tarmac devices upgrade ${device.name} --json`;
  const shellUpgradeCmd =
    device.os.toLowerCase().startsWith('win')
      ? `$u='${releaseArchiveUrl ?? 'https://github.com/ACCSCI/Tarmac/releases/latest/download/tarmac-windows-x64.zip'}'; $z="$env:TEMP\\ta.zip"; $e="$env:TEMP\\ta-ext"; iwr $u -OutFile $z -UseBasicParsing; Expand-Archive $z $e -Force; $b=(gci $e -Recurse -Filter tarmac-agent.exe|select -First 1).FullName; Stop-ScheduledTask TarmacAgent -EA SilentlyContinue; Stop-Process -Name tarmac-agent -Force -EA SilentlyContinue; Copy-Item $b "$env:LOCALAPPDATA\\TarmacAgent\\tarmac-agent.exe" -Force; Start-ScheduledTask TarmacAgent`
      : device.os === 'darwin'
        ? `U='${releaseArchiveUrl ?? 'https://github.com/ACCSCI/Tarmac/releases/latest/download/tarmac-darwin-arm64.tar.gz'}'; T=$(mktemp -d); curl -fsSL "$U" -o "$T/a.tgz"; tar -xzf "$T/a.tgz" -C "$T"; B=$(find "$T" -name tarmac-agent -type f|head -n1); cp "$B" ~/.tarmac-agent/tarmac-agent.new && chmod 755 ~/.tarmac-agent/tarmac-agent.new && mv -f ~/.tarmac-agent/tarmac-agent.new ~/.tarmac-agent/tarmac-agent && launchctl kickstart -k "gui/$(id -u)/com.tarmac.agent"`
        : `U='${releaseArchiveUrl ?? 'https://github.com/ACCSCI/Tarmac/releases/latest/download/tarmac-linux-x64.tar.gz'}'; T=$(mktemp -d); curl -fsSL "$U" -o "$T/a.tgz"; tar -xzf "$T/a.tgz" -C "$T"; B=$(find "$T" -name tarmac-agent -type f|head -n1); if [ -f /etc/systemd/system/tarmac-agent.service ]; then sudo cp "$B" /opt/tarmac-agent/tarmac-agent.new && sudo chmod 755 /opt/tarmac-agent/tarmac-agent.new && sudo mv -f /opt/tarmac-agent/tarmac-agent.new /opt/tarmac-agent/tarmac-agent && sudo systemctl restart tarmac-agent; else cp "$B" ~/.local/share/tarmac-agent/tarmac-agent.new && chmod 755 ~/.local/share/tarmac-agent/tarmac-agent.new && mv -f ~/.local/share/tarmac-agent/tarmac-agent.new ~/.local/share/tarmac-agent/tarmac-agent && systemctl --user restart tarmac-agent; fi`;

  return (
    <div className="space-y-6">
      {/* Header & Breadcrumb */}
      <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-panel)] p-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-2">
            <button
              type="button"
              onClick={onBack}
              className="inline-flex items-center gap-1.5 rounded border border-[var(--border-hairline)] bg-[var(--bg-apron)] px-2.5 py-1 text-xs text-[var(--ink-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--ink-primary)]"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              {canBackLabel ?? (zh ? '返回' : 'Back')}
            </button>

            <div className="flex flex-wrap items-center gap-2.5 pt-1">
              <Server className="h-5 w-5 text-[var(--accent)]" />
              <h1 className="text-lg font-semibold tracking-tight text-[var(--ink-primary)]">{device.name}</h1>
              <StatusBadge status={device.status} />
              <span className="rounded bg-[var(--bg-panel-elevated)] px-2 py-0.5 font-mono text-[11px] text-[var(--ink-secondary)]">
                {device.os} · {device.arch}
              </span>
              <span className="rounded bg-[var(--bg-panel-elevated)] px-2 py-0.5 font-mono text-[11px] text-[var(--ink-secondary)]">
                profile: {device.profile}
              </span>
              <span className="rounded bg-[var(--bg-panel-elevated)] px-2 py-0.5 font-mono text-[11px] text-[var(--ink-secondary)]">
                {device.sleepPolicy}
              </span>
              {device.agentVersion ? (
                <span className="rounded bg-[var(--bg-panel-elevated)] px-2 py-0.5 font-mono text-[11px] text-[var(--ink-secondary)]">
                  Agent v{device.agentVersion}
                  {!device.updateAvailable && !pendingUpgrade ? (zh ? ' · 最新' : ' · Up to date') : ''}
                </span>
              ) : null}
              {device.updateAvailable ? (
                <span className="rounded border border-[#F59E0B]/45 bg-[var(--accent-soft)] px-2 py-0.5 font-mono text-[11px] font-medium text-[var(--accent-text)]">
                  {zh ? `可升级 → v${targetVersion}` : `Update → v${targetVersion}`}
                </span>
              ) : null}
            </div>

            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 font-mono text-[11px] text-[var(--ink-muted)]">
              <button
                type="button"
                onClick={() => void copyText('id', device.id)}
                className="inline-flex items-center gap-1 hover:text-[var(--ink-primary)]"
                title={zh ? '复制设备 ID' : 'Copy Device ID'}
              >
                <span>ID: {device.id}</span>
                {copiedKey === 'id' ? <Check className="h-3 w-3 text-[var(--ok-text)]" /> : <Copy className="h-3 w-3" />}
              </button>
              <span>{zh ? '主机名' : 'Host'}: {device.hostname || '—'}</span>
              <span>{zh ? '最近心跳' : 'Last seen'}: {formatRelativeTime(device.lastSeenAt)}</span>
              <span>{zh ? '创建于' : 'Created'}: {new Date(device.createdAt).toLocaleString()}</span>
              <span>{zh ? '更新于' : 'Updated'}: {new Date(device.updatedAt).toLocaleString()}</span>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {device.updateAvailable && device.supportsSelfUpdate && !isUpgradingState ? (
              <button
                type="button"
                disabled={upgrading}
                onClick={() => void handleTriggerUpgrade()}
                className="inline-flex items-center gap-1.5 rounded bg-[var(--accent)] px-3 py-1.5 text-xs font-semibold text-[var(--accent-ink)] hover:bg-[var(--accent-hover)] disabled:opacity-50"
              >
                <ArrowUpCircle className="h-3.5 w-3.5" />
                {upgrading ? (zh ? '下发中…' : 'Queueing…') : zh ? '升级 Agent' : 'Upgrade Agent'}
              </button>
            ) : null}
            <button
              type="button"
              onClick={() => void handleRefresh()}
              className="inline-flex items-center gap-1.5 rounded border border-[var(--border-hairline)] bg-[var(--bg-apron)] px-3 py-1.5 text-xs text-[var(--ink-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--ink-primary)]"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
              {zh ? '刷新' : 'Refresh'}
            </button>
            <button
              type="button"
              onClick={() => void handleDelete()}
              className="inline-flex items-center gap-1.5 rounded border border-[#EF4444]/40 bg-[#EF4444]/10 px-3 py-1.5 text-xs text-[var(--danger-text)] hover:bg-[#EF4444]/20"
            >
              <Trash2 className="h-3.5 w-3.5" />
              {zh ? '删除设备' : 'Delete'}
            </button>
          </div>
        </div>
      </div>

      {/* Agent Version & Remote Upgrade */}
      {showUpgradeSection ? (
        <div
          className={`rounded-lg border p-4 space-y-3 ${
            pendingUpgrade?.status === 'failed'
              ? 'border-[#EF4444]/40 bg-[#EF4444]/10'
              : isUpgradingState
                ? 'border-[#3B82F6]/40 bg-[#3B82F6]/10'
                : 'border-[#F59E0B]/40 bg-[var(--accent-soft)]'
          }`}
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="space-y-1">
              <div className="inline-flex items-center gap-2 text-sm font-semibold text-[var(--ink-primary)]">
                <ArrowUpCircle className="h-4 w-4 text-[var(--accent)]" />
                {zh ? 'Agent 版本与远程升级' : 'Agent Version & Remote Upgrade'}
              </div>
              <p className="text-xs text-[var(--ink-secondary)]">
                {(() => {
                  const intervalSec = HEARTBEAT_INTERVAL_SEC[device.profile] ?? 30;
                  const lastSeenMs = device.lastSeenAt ? Date.parse(device.lastSeenAt) : NaN;
                  const remainingSec = Number.isFinite(lastSeenMs)
                    ? Math.max(0, Math.ceil((lastSeenMs + intervalSec * 1000 - nowTick) / 1000))
                    : null;
                  const targetLabel = pendingUpgrade ? formatUpgradeTarget(pendingUpgrade.targetVersion, zh) : '';

                  if (pendingUpgrade?.status === 'queued') {
                    if (device.status !== 'online') {
                      return zh
                        ? `已排队升级到 ${targetLabel}，将在设备重新上线后的首次心跳自动拉取并重启（当前状态每 5 秒自动刷新）。`
                        : `Queued upgrade to ${targetLabel}; it will run on the first heartbeat after reconnection (auto-refreshing every 5s).`;
                    }
                    const etaText =
                      remainingSec != null && remainingSec > 0
                        ? zh
                          ? `预计约 ${remainingSec} 秒内`
                          : `est. in ~${remainingSec}s`
                        : zh
                          ? '即将到达'
                          : 'imminent';
                    return zh
                      ? `已排队升级到 ${targetLabel}，等待下次心跳拉取并重启（profile: ${device.profile}，每 ${intervalSec}s 一次，${etaText}，页面每 5s 自动刷新）…`
                      : `Queued upgrade to ${targetLabel}; waiting for next heartbeat (profile: ${device.profile}, every ${intervalSec}s, ${etaText}, auto-refreshing every 5s)…`;
                  }
                  if (pendingUpgrade?.status === 'in_progress') {
                    return zh
                      ? `受控端正在下载并替换新版 Agent（${targetLabel}），完成后将自动上线（每 5s 自动刷新）…`
                      : `Agent is downloading and swapping to ${targetLabel}; it will reconnect shortly (auto-refreshing every 5s)…`;
                  }
                  if (pendingUpgrade?.status === 'failed') {
                    return `${zh ? '升级失败：' : 'Upgrade failed: '}${pendingUpgrade.error || 'Unknown error'}`;
                  }
                  if (device.supportsSelfUpdate) {
                    return zh
                      ? `当前受控端版本为 v${device.agentVersion}，控制面版本为 v${targetVersion}，支持心跳通道远程一键升级。`
                      : `Agent is running v${device.agentVersion} (control plane v${targetVersion}). Supports one-click remote self-update.`;
                  }
                  return zh
                    ? `当前受控端为 v${device.agentVersion}（低于 v0.2.2，尚无云端自更新端点）。使用下方 CLI 一键命令即可升级到 v${targetVersion}，之后便可直接面板一键升级。`
                    : `Agent v${device.agentVersion} predates v0.2.2 self-update. Run the one-time CLI or shell command below to upgrade to v${targetVersion}.`;
                })()}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {device.supportsSelfUpdate && !isUpgradingState ? (
                <button
                  type="button"
                  disabled={upgrading}
                  onClick={() => void handleTriggerUpgrade()}
                  className="inline-flex items-center gap-1.5 rounded bg-[var(--accent)] px-3 py-1.5 text-xs font-semibold text-[var(--accent-ink)] hover:bg-[var(--accent-hover)] disabled:opacity-50"
                >
                  <ArrowUpCircle className="h-3.5 w-3.5" />
                  {upgrading
                    ? zh
                      ? '正在下发…'
                      : 'Sending…'
                    : pendingUpgrade?.status === 'failed'
                      ? zh
                        ? '重试远程升级'
                        : 'Retry Upgrade'
                      : zh
                        ? '远程一键升级'
                        : 'One-Click Remote Upgrade'}
                </button>
              ) : null}
              {pendingUpgrade ? (
                <button
                  type="button"
                  disabled={cancelingUpgrade}
                  onClick={() => void handleCancelUpgrade()}
                  className="inline-flex items-center gap-1 rounded border border-[var(--border-strong)] bg-[var(--bg-panel)] px-2.5 py-1.5 text-xs text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] disabled:opacity-50"
                >
                  <X className="h-3.5 w-3.5" />
                  {zh ? '清除状态' : 'Clear'}
                </button>
              ) : null}
            </div>
          </div>

          {!device.supportsSelfUpdate ? (
            <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
              <div className="rounded border border-[var(--border-hairline)] bg-[var(--bg-panel)] p-2.5 space-y-1.5">
                <div className="flex items-center justify-between text-[11px] text-[var(--ink-muted)]">
                  <span>{zh ? '方式 1：通过本机 CLI 一键远程升级（推荐）' : 'Option 1: One-click CLI upgrade (Recommended)'}</span>
                  <button
                    type="button"
                    onClick={() => void copyText('upgrade-cli', cliUpgradeCmd)}
                    className="inline-flex items-center gap-1 text-[var(--accent-text)] hover:underline"
                  >
                    {copiedKey === 'upgrade-cli' ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                    {copiedKey === 'upgrade-cli' ? (zh ? '已复制' : 'Copied') : zh ? '复制' : 'Copy'}
                  </button>
                </div>
                <pre className="overflow-x-auto font-mono text-[11px] text-[var(--ink-primary)]">{cliUpgradeCmd}</pre>
              </div>
              <div className="rounded border border-[var(--border-hairline)] bg-[var(--bg-panel)] p-2.5 space-y-1.5">
                <div className="flex items-center justify-between text-[11px] text-[var(--ink-muted)]">
                  <span>{zh ? `方式 2：在 ${device.name} 本机执行升级` : `Option 2: Run directly on ${device.name}`}</span>
                  <button
                    type="button"
                    onClick={() => void copyText('upgrade-shell', shellUpgradeCmd)}
                    className="inline-flex items-center gap-1 text-[var(--accent-text)] hover:underline"
                  >
                    {copiedKey === 'upgrade-shell' ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                    {copiedKey === 'upgrade-shell' ? (zh ? '已复制' : 'Copied') : zh ? '复制' : 'Copy'}
                  </button>
                </div>
                <pre className="max-h-16 overflow-x-auto whitespace-pre-wrap break-all font-mono text-[10px] text-[var(--ink-secondary)]">
                  {shellUpgradeCmd}
                </pre>
              </div>
            </div>
          ) : null}
        </div>
      ) : null}

      {/* Resource Telemetry + Hardware */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-panel)] p-4 space-y-3 lg:col-span-2">
          <div className="flex items-center justify-between">
            <h2 className="inline-flex items-center gap-2 text-sm font-semibold">
              <Cpu className="h-4 w-4 text-[var(--accent)]" />
              {zh ? '实时资源与算力状态' : 'Compute & Resource Telemetry'}
            </h2>
            <span className="font-mono text-[11px] text-[var(--ink-muted)]">
              {device.metrics?.collectedAt ? `${zh ? '采集于' : 'Collected'} ${formatRelativeTime(device.metrics.collectedAt)}` : zh ? '等待上报…' : 'Waiting for telemetry…'}
            </span>
          </div>

          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <MetricBar
              label="CPU"
              percent={device.metrics?.cpuPercent}
              detail={
                [
                  hw?.cpuCores ? `${hw.cpuCores}C` : null,
                  device.metrics?.loadAvg1m != null ? `load ${device.metrics.loadAvg1m.toFixed(2)}` : null,
                ]
                  .filter(Boolean)
                  .join(' · ') || undefined
              }
            />
            <MetricBar
              label={zh ? '内存 (RAM)' : 'Memory (RAM)'}
              percent={device.metrics?.memoryPercent}
              detail={
                device.metrics
                  ? `${formatBytes(device.metrics.memoryUsedBytes)} / ${formatBytes(device.metrics.memoryTotalBytes)}`
                  : undefined
              }
            />
          </div>

          {gpus.length > 0 ? (
            <div className="space-y-2.5 border-t border-[var(--border-hairline)] pt-3">
              <div className="text-xs font-medium text-[var(--ink-secondary)]">
                {zh ? `显卡 (GPU · ${gpus.length})` : `GPUs (${gpus.length})`}
              </div>
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                {gpus.map((g) => {
                  const vramPct = g.memoryTotalMb > 0 ? (g.memoryUsedMb / g.memoryTotalMb) * 100 : 0;
                  return (
                    <div key={g.index} className="rounded border border-[var(--border-hairline)] bg-[var(--bg-apron)] p-3">
                      <MetricBar
                        label={`GPU ${g.index} · ${g.name}`}
                        percent={vramPct}
                        detail={`${g.memoryUsedMb}/${g.memoryTotalMb} MiB${g.utilizationPercent != null ? ` · ${g.utilizationPercent}%` : ''}${g.temperatureC != null ? ` · ${g.temperatureC}°C` : ''}`}
                      />
                    </div>
                  );
                })}
              </div>
            </div>
          ) : null}

          <div className="grid grid-cols-2 gap-3 border-t border-[var(--border-hairline)] pt-3 text-xs sm:grid-cols-4">
            <div>
              <div className="text-[var(--ink-muted)]">{zh ? '系统版本' : 'OS'}</div>
              <div className="mt-0.5 font-mono text-[var(--ink-primary)] break-words">{hw?.osPretty || `${device.os} ${device.arch}`}</div>
            </div>
            <div>
              <div className="text-[var(--ink-muted)]">{zh ? '处理器' : 'CPU Model'}</div>
              <div className="mt-0.5 font-mono text-[var(--ink-primary)] break-words">{hw?.cpuModel || '—'}</div>
            </div>
            <div>
              <div className="text-[var(--ink-muted)]">{zh ? '设备型号' : 'Machine'}</div>
              <div className="mt-0.5 font-mono text-[var(--ink-primary)] break-words">{hw?.machineModel || '—'}</div>
            </div>
            <div>
              <div className="text-[var(--ink-muted)]">{zh ? '运行时长' : 'Uptime'}</div>
              <div className="mt-0.5 font-mono text-[var(--ink-primary)]">{formatUptime(device.metrics?.uptimeSeconds)}</div>
            </div>
          </div>
        </div>

        {/* Access Endpoints & CLI Quick Actions */}
        <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-panel)] p-4 space-y-3">
          <h2 className="inline-flex items-center gap-2 text-sm font-semibold">
            <Network className="h-4 w-4 text-[var(--accent)]" />
            {zh ? '连接端点与快捷命令' : 'Endpoints & CLI'}
          </h2>

          <div className="space-y-1.5 text-xs">
            <div className="text-[var(--ink-secondary)]">
              {zh ? `接入端点 (${device.accessEndpoints.length})` : `Access Endpoints (${device.accessEndpoints.length})`}
            </div>
            {device.directUrl ? (
              <div className="flex min-w-0 items-center gap-2 rounded border border-[var(--accent)]/30 bg-[var(--accent-soft)]/50 px-2.5 py-1.5 font-mono text-[11px]">
                <span className="shrink-0 text-[var(--accent-text)]">direct:</span>
                <MarqueeCopyText
                  text={device.directUrl}
                  className="flex-1 text-[var(--accent-text)]"
                  onCopied={() => onNotify(zh ? '已复制直连地址' : 'Copied direct URL')}
                />
              </div>
            ) : null}
            <div className="space-y-1 max-h-40 overflow-y-auto">
              {device.accessEndpoints.map((ep, idx) => {
                const epValue = `${ep.address}${ep.port && !ep.address.includes(`:${ep.port}`) ? `:${ep.port}` : ''}`;
                return (
                  <div
                    key={`${ep.type}-${ep.address}-${idx}`}
                    className="flex min-w-0 items-center gap-1.5 rounded border border-[var(--border-hairline)] bg-[var(--bg-apron)] px-2.5 py-1.5 font-mono text-[11px]"
                  >
                    <span className="shrink-0 text-[var(--ink-muted)]">[{ep.label || ep.type}]</span>
                    <MarqueeCopyText
                      text={epValue}
                      className="flex-1 text-[var(--ink-primary)]"
                      onCopied={() => onNotify(zh ? '已复制地址' : 'Copied endpoint')}
                    />
                  </div>
                );
              })}
              {device.accessEndpoints.length === 0 && !device.directUrl ? (
                <div className="text-[var(--ink-muted)]">{zh ? '暂无上报端点' : 'No endpoints reported'}</div>
              ) : null}
            </div>
          </div>

          <div className="space-y-1.5 border-t border-[var(--border-hairline)] pt-3 text-xs">
            <div className="inline-flex items-center gap-1.5 text-[var(--ink-secondary)]">
              <Terminal className="h-3.5 w-3.5" />
              {zh ? '常用 CLI 指令' : 'CLI Snippets'}
            </div>
            {[
              { id: 'cmd-inspect', cmd: `tarmac devices inspect ${device.id}` },
              { id: 'cmd-exec', cmd: `tarmac exec --device ${device.name} "hostname"` },
              { id: 'cmd-ssh', cmd: `tarmac ssh ${device.name}` },
            ].map((item) => (
              <div
                key={item.id}
                className="flex items-center justify-between gap-2 rounded border border-[var(--border-hairline)] bg-[var(--bg-apron)] px-2.5 py-1.5 font-mono text-[11px]"
              >
                <span className="truncate text-[var(--ink-primary)]">{item.cmd}</span>
                <button
                  type="button"
                  onClick={() => void copyText(item.id, item.cmd)}
                  className="shrink-0 text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
                >
                  {copiedKey === item.id ? <Check className="h-3 w-3 text-[var(--ok-text)]" /> : <Copy className="h-3 w-3" />}
                </button>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* ALL Disks / Drives */}
      <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-panel)] p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="inline-flex items-center gap-2 text-sm font-semibold">
            <HardDrive className="h-4 w-4 text-[var(--accent)]" />
            {zh ? `全部磁盘与盘符占用 (${disks.length})` : `All Disks & Partitions (${disks.length})`}
          </h2>
          <span className="font-mono text-[11px] text-[var(--ink-muted)]">
            {zh ? `磁盘告警阈值：${device.diskAlertPercent}%` : `Disk alert threshold: ${device.diskAlertPercent}%`}
          </span>
        </div>

        {disks.length === 0 ? (
          <div className="rounded border border-dashed border-[var(--border-strong)] p-5 text-center text-xs text-[var(--ink-muted)]">
            {zh ? '暂无磁盘/盘符上报数据' : 'Waiting for disk telemetry from agent…'}
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
            {disks.map((disk) => {
              const high = disk.usedPercent >= device.diskAlertPercent;
              return (
                <div
                  key={disk.mount}
                  className={`min-w-0 overflow-hidden rounded border p-3 space-y-2 ${
                    high
                      ? 'border-[#EF4444]/40 bg-[#EF4444]/5'
                      : 'border-[var(--border-hairline)] bg-[var(--bg-apron)]'
                  }`}
                >
                  <div className="flex min-w-0 items-center justify-between gap-2">
                    <div className="flex min-w-0 flex-1 items-center gap-2 font-mono text-xs font-semibold text-[var(--ink-primary)]">
                      <MarqueeCopyText
                        text={disk.mount}
                        className="min-w-0 flex-1 font-mono text-xs font-semibold text-[var(--ink-primary)]"
                        onCopied={() => onNotify(zh ? '已复制路径' : 'Copied path')}
                      />
                      {disk.fsType ? (
                        <span className="shrink-0 rounded bg-[var(--bg-panel-elevated)] px-1.5 py-0.5 text-[10px] font-normal text-[var(--ink-secondary)]">
                          {disk.fsType}
                        </span>
                      ) : null}
                    </div>
                    {high ? (
                      <span className="inline-flex shrink-0 items-center gap-1 rounded border border-[#EF4444]/40 bg-[#EF4444]/15 px-1.5 py-0.5 font-mono text-[10px] text-[var(--danger-text)]">
                        <AlertTriangle className="h-3 w-3" />
                        HIGH
                      </span>
                    ) : null}
                  </div>
                  <MetricBar
                    label={`${formatBytes(disk.usedBytes)} / ${formatBytes(disk.totalBytes)}`}
                    percent={disk.usedPercent}
                    warnAt={device.diskAlertPercent}
                    detail={`${formatBytes(disk.freeBytes)} ${zh ? '可用' : 'free'}`}
                  />
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Full Configuration Editor */}
      <form onSubmit={handleSave} className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-panel)] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold">{zh ? '设备全部配置' : 'Device Configuration'}</h2>
            <p className="text-xs text-[var(--ink-secondary)]">
              {zh ? '查看或修改设备调度档位、休眠策略、离线/磁盘告警阈值、直连地址、标签与备注。' : 'Inspect and update profile, sleep policy, alert thresholds, direct URL, tags, and notes.'}
            </p>
          </div>
          <button
            type="submit"
            disabled={saving}
            className="inline-flex items-center gap-1.5 rounded bg-[var(--accent)] px-3.5 py-1.5 text-xs font-semibold text-[var(--accent-ink)] hover:bg-[var(--accent-hover)] disabled:opacity-50"
          >
            <Save className="h-3.5 w-3.5" />
            {saving ? (zh ? '保存中…' : 'Saving…') : (zh ? '保存配置' : 'Save Changes')}
          </button>
        </div>

        <div className="grid grid-cols-1 gap-4 text-xs md:grid-cols-3">
          <label className="space-y-1">
            <span className="text-[var(--ink-secondary)]">{zh ? '设备名称 (name)' : 'Name'}</span>
            <input
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="w-full rounded border border-[var(--border-strong)] bg-[var(--bg-apron)] px-2.5 py-1.5 font-mono text-[var(--ink-primary)]"
            />
          </label>
          <label className="space-y-1">
            <span className="text-[var(--ink-secondary)]">{zh ? '主机名 (hostname)' : 'Hostname'}</span>
            <input
              value={hostname}
              onChange={(e) => setHostname(e.target.value)}
              className="w-full rounded border border-[var(--border-strong)] bg-[var(--bg-apron)] px-2.5 py-1.5 font-mono text-[var(--ink-primary)]"
            />
          </label>
          <label className="space-y-1">
            <span className="text-[var(--ink-secondary)]">{zh ? '性能与采集档位 (profile)' : 'Profile'}</span>
            <select
              value={profile}
              onChange={(e) => setProfile(e.target.value as PerformanceProfile)}
              className="w-full rounded border border-[var(--border-strong)] bg-[var(--bg-apron)] px-2.5 py-1.5 font-mono text-[var(--ink-primary)]"
            >
              <option value="eco">eco</option>
              <option value="standard">standard</option>
              <option value="full">full</option>
            </select>
          </label>

          <label className="space-y-1">
            <span className="text-[var(--ink-secondary)]">{zh ? '休眠策略 (sleepPolicy)' : 'Sleep Policy'}</span>
            <select
              value={sleepPolicy}
              onChange={(e) => setSleepPolicy(e.target.value as SleepPolicy)}
              className="w-full rounded border border-[var(--border-strong)] bg-[var(--bg-apron)] px-2.5 py-1.5 font-mono text-[var(--ink-primary)]"
            >
              <option value="always_on">always_on ({zh ? '常在线服务器' : 'Server'})</option>
              <option value="allow_sleep">allow_sleep ({zh ? '允许休眠桌面机' : 'Workstation'})</option>
            </select>
          </label>
          <label className="space-y-1">
            <span className="text-[var(--ink-secondary)]">{zh ? '离线宽限时间 (秒, 10–86400)' : 'Offline Grace (sec)'}</span>
            <input
              type="number"
              min={10}
              max={86400}
              value={offlineGraceSeconds}
              onChange={(e) => setOfflineGraceSeconds(Number(e.target.value))}
              className="w-full rounded border border-[var(--border-strong)] bg-[var(--bg-apron)] px-2.5 py-1.5 font-mono text-[var(--ink-primary)]"
            />
          </label>
          <label className="space-y-1">
            <span className="text-[var(--ink-secondary)]">{zh ? '磁盘告警阈值 (%, 50–99)' : 'Disk Alert (%)'}</span>
            <input
              type="number"
              min={50}
              max={99}
              value={diskAlertPercent}
              onChange={(e) => setDiskAlertPercent(Number(e.target.value))}
              className="w-full rounded border border-[var(--border-strong)] bg-[var(--bg-apron)] px-2.5 py-1.5 font-mono text-[var(--ink-primary)]"
            />
          </label>

          <label className="space-y-1 md:col-span-2">
            <span className="text-[var(--ink-secondary)]">{zh ? '直连 Agent URL (directUrl)' : 'Direct URL'}</span>
            <input
              value={directUrl}
              placeholder="http://100.x.y.z:8788"
              onChange={(e) => setDirectUrl(e.target.value)}
              className="w-full rounded border border-[var(--border-strong)] bg-[var(--bg-apron)] px-2.5 py-1.5 font-mono text-[var(--ink-primary)]"
            />
          </label>
          <div className="flex items-end pb-1">
            <ToggleSwitch
              checked={offlineAlert}
              onChange={setOfflineAlert}
              label={zh ? '离线告警通知 (offlineAlert)' : 'Offline Alert'}
            />
          </div>

          <label className="space-y-1 md:col-span-3">
            <span className="text-[var(--ink-secondary)]">{zh ? '标签 (tags, 英文逗号分隔)' : 'Tags (comma-separated)'}</span>
            <input
              value={tagsText}
              placeholder="gpu, windows, workstation"
              onChange={(e) => setTagsText(e.target.value)}
              className="w-full rounded border border-[var(--border-strong)] bg-[var(--bg-apron)] px-2.5 py-1.5 font-mono text-[var(--ink-primary)]"
            />
          </label>
          <label className="space-y-1 md:col-span-3">
            <span className="text-[var(--ink-secondary)]">{zh ? '备注 (notes)' : 'Notes'}</span>
            <textarea
              rows={2}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              className="w-full rounded border border-[var(--border-strong)] bg-[var(--bg-apron)] px-2.5 py-1.5 text-[var(--ink-primary)]"
            />
          </label>
        </div>
      </form>

      {/* Capabilities & ALL Listening Ports */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-panel)] p-4 space-y-3">
          <h2 className="inline-flex items-center gap-2 text-sm font-semibold">
            <Activity className="h-4 w-4 text-[var(--accent)]" />
            {zh ? `运行时探测 (${device.capabilities.length})` : `Capabilities (${device.capabilities.length})`}
          </h2>
          {device.capabilities.length === 0 ? (
            <div className="text-xs text-[var(--ink-muted)]">{zh ? '等待设备心跳探测…' : 'Waiting for capability probe…'}</div>
          ) : (
            <div className="space-y-1.5">
              {device.capabilities.map((c) => (
                <div
                  key={c.name}
                  className={`flex items-center justify-between gap-2 rounded border px-2.5 py-1.5 font-mono text-[11px] ${
                    c.available
                      ? 'border-[var(--border-hairline)] bg-[var(--bg-apron)] text-[var(--ink-primary)]'
                      : 'border-dashed border-[var(--border-hairline)] bg-transparent text-[var(--ink-muted)] opacity-60'
                  }`}
                >
                  <span>{c.name}</span>
                  <span className="truncate text-[10px]">
                    {c.available ? c.version || 'available' : zh ? '未安装' : 'not found'}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-panel)] p-4 space-y-3 lg:col-span-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold">
              {zh ? `全部监听端口 (${device.ports.length})` : `All Listening Ports (${device.ports.length})`}
            </h2>
            <div className="relative">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-[var(--ink-muted)]" />
              <input
                value={portQuery}
                onChange={(e) => setPortQuery(e.target.value)}
                placeholder={zh ? '搜索端口 / 进程 / PID…' : 'Filter port, process, PID…'}
                className="rounded border border-[var(--border-strong)] bg-[var(--bg-apron)] py-1 pr-2.5 pl-8 font-mono text-xs text-[var(--ink-primary)]"
              />
            </div>
          </div>

          {filteredPorts.length === 0 ? (
            <div className="rounded border border-dashed border-[var(--border-hairline)] p-5 text-center text-xs text-[var(--ink-muted)]">
              {device.ports.length === 0
                ? (zh ? '暂未扫描到监听端口' : 'No listening ports reported')
                : (zh ? '没有匹配的端口' : 'No ports match the filter')}
            </div>
          ) : (
            <div className="max-h-72 overflow-y-auto rounded border border-[var(--border-hairline)]">
              <table className="w-full text-left font-mono text-xs">
                <thead className="sticky top-0 border-b border-[var(--border-hairline)] bg-[var(--bg-sidebar)] text-[11px] text-[var(--ink-secondary)]">
                  <tr>
                    <th className="px-3 py-2">Port</th>
                    <th className="px-3 py-2">Proto</th>
                    <th className="px-3 py-2">Bind Address</th>
                    <th className="px-3 py-2">PID</th>
                    <th className="px-3 py-2">Process</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-hairline)]">
                  {filteredPorts.map((p, idx) => (
                    <tr key={`${p.protocol}-${p.address}-${p.port}-${idx}`} className="hover:bg-[var(--bg-panel-elevated)]/60">
                      <td className="px-3 py-1.5 font-semibold text-[var(--accent-text)]">:{p.port}</td>
                      <td className="px-3 py-1.5 text-[var(--ink-secondary)]">{p.protocol}</td>
                      <td className="px-3 py-1.5 text-[var(--ink-primary)]">{p.address}</td>
                      <td className="px-3 py-1.5 text-[var(--ink-muted)]">{p.pid ?? '—'}</td>
                      <td className="px-3 py-1.5 text-[var(--ink-secondary)]">{p.processName || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>

      {/* Hosted Services & Tasks on this Device */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-panel)] p-4 space-y-3">
          <h2 className="inline-flex items-center gap-2 text-sm font-semibold">
            <Box className="h-4 w-4 text-[var(--accent)]" />
            {zh ? `此设备上的托管服务 (${deviceServices.length})` : `Hosted Services (${deviceServices.length})`}
          </h2>
          {deviceServices.length === 0 ? (
            <div className="rounded border border-dashed border-[var(--border-hairline)] p-5 text-center text-xs text-[var(--ink-muted)]">
              {zh ? '该设备尚未注册托管服务' : 'No services registered on this device'}
            </div>
          ) : (
            <div className="divide-y divide-[var(--border-hairline)] rounded border border-[var(--border-hairline)]">
              {deviceServices.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => onSelectService(s.id)}
                  className="flex w-full items-center justify-between gap-3 px-3.5 py-2.5 text-left text-xs hover:bg-[var(--bg-panel-elevated)] transition-colors"
                >
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex items-center gap-2">
                      <span className="font-semibold text-[var(--ink-primary)]">{s.name}</span>
                      <span className="rounded bg-[var(--bg-apron)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--ink-secondary)]">
                        {s.runner}
                      </span>
                      {s.ports.length > 0 ? (
                        <span className="font-mono text-[10px] text-[var(--accent-text)]">:{s.ports.join(',')}</span>
                      ) : null}
                    </div>
                    {s.command ? <div className="truncate font-mono text-[11px] text-[var(--ink-muted)]">{s.command}</div> : null}
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <StatusBadge status={s.healthStatus} />
                    <ChevronRight className="h-4 w-4 text-[var(--ink-muted)]" />
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-panel)] p-4 space-y-3">
          <h2 className="inline-flex items-center gap-2 text-sm font-semibold">
            <Clock className="h-4 w-4 text-[var(--accent)]" />
            {zh ? `此设备上的自动化任务 (${deviceTasks.length})` : `Scheduled Tasks (${deviceTasks.length})`}
          </h2>
          {deviceTasks.length === 0 ? (
            <div className="rounded border border-dashed border-[var(--border-hairline)] p-5 text-center text-xs text-[var(--ink-muted)]">
              {zh ? '该设备暂无自动化任务' : 'No tasks scheduled on this device'}
            </div>
          ) : (
            <div className="divide-y divide-[var(--border-hairline)] rounded border border-[var(--border-hairline)]">
              {deviceTasks.map((task) => (
                <div key={task.id} className="px-3.5 py-2.5 text-xs space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium text-[var(--ink-primary)]">{task.name}</span>
                    <div className="flex items-center gap-2 font-mono text-[10px]">
                      <span className="text-[var(--accent-text)]">{task.scheduleCron || 'manual'}</span>
                      <span className={task.enabled ? 'text-[var(--ok-text)]' : 'text-[var(--ink-muted)]'}>
                        {task.enabled ? 'ENABLED' : 'PAUSED'}
                      </span>
                    </div>
                  </div>
                  <div className="truncate font-mono text-[11px] text-[var(--ink-muted)]">{task.command}</div>
                  {task.lastStatus ? (
                    <div className="font-mono text-[10px] text-[var(--ink-secondary)]">
                      last: {task.lastStatus} ({formatRelativeTime(task.lastRunAt)})
                    </div>
                  ) : null}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Recent Alerts for this Device */}
      {deviceAlerts.length > 0 ? (
        <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-panel)] p-4 space-y-3">
          <h2 className="inline-flex items-center gap-2 text-sm font-semibold">
            <Bell className="h-4 w-4 text-[var(--accent)]" />
            {zh ? `设备相关告警 (${deviceAlerts.length})` : `Device Alerts (${deviceAlerts.length})`}
          </h2>
          <div className="overflow-x-auto rounded border border-[var(--border-hairline)]">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-[var(--border-hairline)] bg-[var(--bg-sidebar)] font-mono text-[11px] text-[var(--ink-secondary)]">
                <tr>
                  <th className="px-3 py-2">Time</th>
                  <th className="px-3 py-2">Type</th>
                  <th className="px-3 py-2">Service</th>
                  <th className="px-3 py-2">Message</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-hairline)]">
                {deviceAlerts.slice(0, 15).map((a) => {
                  const svc = a.serviceId ? services.find((s) => s.id === a.serviceId) : undefined;
                  return (
                    <tr key={a.id} className="hover:bg-[var(--bg-panel-elevated)]/60">
                      <td className="px-3 py-2 font-mono text-[var(--ink-muted)]">{new Date(a.createdAt).toLocaleString()}</td>
                      <td className="px-3 py-2 font-mono text-[var(--accent-text)]">{a.type}</td>
                      <td className="px-3 py-2 font-mono">
                        {a.serviceId ? (
                          <button
                            type="button"
                            onClick={() => onSelectService(a.serviceId!)}
                            className="text-[var(--accent)] hover:underline"
                          >
                            {svc?.name ?? a.serviceId}
                          </button>
                        ) : '—'}
                      </td>
                      <td className="px-3 py-2 text-[var(--ink-primary)]">{a.message}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      ) : null}
    </div>
  );
}
