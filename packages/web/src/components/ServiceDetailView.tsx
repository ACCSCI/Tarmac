import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Bell,
  Box,
  Check,
  ChevronRight,
  Copy,
  ExternalLink,
  RefreshCw,
  Save,
  Server,
  Terminal,
  Trash2,
} from 'lucide-react';
import type { HealthCheckConfig, ServiceRunner } from '@tarmac/shared';
import {
  formatRelativeTime,
  TarmacApi,
  type AlertEventRecord,
  type DeviceRecord,
  type ServiceRecord,
} from '../api.ts';
import type { Locale } from '../i18n.ts';
import { openExternalUrl } from '../desktop.ts';
import { StatusBadge, ToggleSwitch } from './Primitives.tsx';

interface ServiceDetailViewProps {
  service: ServiceRecord;
  device: DeviceRecord | undefined;
  alerts: AlertEventRecord[];
  api: TarmacApi;
  locale: Locale;
  canBackLabel?: string;
  onBack: () => void;
  onSelectDevice: (deviceId: string) => void;
  onRefresh: () => Promise<void> | void;
  onDeleted: () => void;
  onNotify: (msg: string) => void;
}

function envRecordToText(env: Record<string, string>): string {
  return Object.entries(env)
    .map(([k, v]) => `${k}=${v}`)
    .join('\n');
}

function parseEnvText(text: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIdx = line.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = line.slice(0, eqIdx).trim();
    const val = line.slice(eqIdx + 1);
    if (key) result[key] = val;
  }
  return result;
}

export function ServiceDetailView({
  service,
  device,
  alerts,
  api,
  locale,
  canBackLabel,
  onBack,
  onSelectDevice,
  onRefresh,
  onDeleted,
  onNotify,
}: ServiceDetailViewProps) {
  const zh = locale === 'zh';
  const [name, setName] = useState(service.name);
  const [runner, setRunner] = useState<ServiceRunner>(service.runner);
  const [command, setCommand] = useState(service.command ?? '');
  const [cwd, setCwd] = useState(service.cwd ?? '');
  const [unitName, setUnitName] = useState(service.unitName ?? '');
  const [composeFile, setComposeFile] = useState(service.composeFile ?? '');
  const [portsText, setPortsText] = useState(service.ports.join(', '));
  const [ingressUrl, setIngressUrl] = useState(service.ingressUrl ?? '');
  const [secretRefsText, setSecretRefsText] = useState(service.secretRefs.join(', '));
  const [envText, setEnvText] = useState(envRecordToText(service.env));
  const [autoRecover, setAutoRecover] = useState(service.autoRecover);
  const [maxRestarts, setMaxRestarts] = useState(service.maxRestarts);
  const [alertOnDown, setAlertOnDown] = useState(service.alertOnDown);
  const [hcType, setHcType] = useState<HealthCheckConfig['type']>(service.healthCheck?.type ?? 'process');
  const [hcTarget, setHcTarget] = useState(service.healthCheck?.target ?? '');
  const [hcInterval, setHcInterval] = useState(service.healthCheck?.intervalSeconds ?? 30);
  const [hcTimeout, setHcTimeout] = useState(service.healthCheck?.timeoutSeconds ?? 5);
  const [hcThreshold, setHcThreshold] = useState(service.healthCheck?.failureThreshold ?? 3);
  const [notes, setNotes] = useState(service.notes ?? '');

  const [saving, setSaving] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  useEffect(() => {
    setName(service.name);
    setRunner(service.runner);
    setCommand(service.command ?? '');
    setCwd(service.cwd ?? '');
    setUnitName(service.unitName ?? '');
    setComposeFile(service.composeFile ?? '');
    setPortsText(service.ports.join(', '));
    setIngressUrl(service.ingressUrl ?? '');
    setSecretRefsText(service.secretRefs.join(', '));
    setEnvText(envRecordToText(service.env));
    setAutoRecover(service.autoRecover);
    setMaxRestarts(service.maxRestarts);
    setAlertOnDown(service.alertOnDown);
    setHcType(service.healthCheck?.type ?? 'process');
    setHcTarget(service.healthCheck?.target ?? '');
    setHcInterval(service.healthCheck?.intervalSeconds ?? 30);
    setHcTimeout(service.healthCheck?.timeoutSeconds ?? 5);
    setHcThreshold(service.healthCheck?.failureThreshold ?? 3);
    setNotes(service.notes ?? '');
  }, [service.id, service.updatedAt]);

  const serviceAlerts = useMemo(
    () => alerts.filter((a) => a.serviceId === service.id),
    [alerts, service.id],
  );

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
      onNotify(zh ? '服务名称不能为空' : 'Service name is required');
      return;
    }
    setSaving(true);
    try {
      const ports = portsText
        .split(',')
        .map((s) => Number(s.trim()))
        .filter((n) => Number.isInteger(n) && n >= 1 && n <= 65535);
      const secretRefs = secretRefsText
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);

      await api.updateService(service.id, {
        name: trimmedName,
        runner,
        command: command.trim(),
        cwd: cwd.trim(),
        unitName: unitName.trim(),
        composeFile: composeFile.trim(),
        ports,
        ingressUrl: ingressUrl.trim(),
        secretRefs,
        env: parseEnvText(envText),
        autoRecover,
        maxRestarts: Math.min(50, Math.max(0, Math.round(Number(maxRestarts) || 0))),
        alertOnDown,
        healthCheck: {
          type: hcType,
          ...(hcTarget.trim() ? { target: hcTarget.trim() } : {}),
          intervalSeconds: Math.min(3600, Math.max(5, Math.round(Number(hcInterval) || 30))),
          timeoutSeconds: Math.min(120, Math.max(1, Math.round(Number(hcTimeout) || 5))),
          failureThreshold: Math.min(20, Math.max(1, Math.round(Number(hcThreshold) || 3))),
        },
        notes: notes.trim(),
      });
      onNotify(zh ? '服务配置已保存' : 'Service configuration saved');
      await onRefresh();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : zh ? '保存失败' : 'Failed to save');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    const ok = confirm(
      zh ? `确定删除托管服务「${service.name}」吗？` : `Delete service ${service.name}?`,
    );
    if (!ok) return;
    try {
      await api.deleteService(service.id);
      onNotify(zh ? `已删除服务 ${service.name}` : `Deleted service ${service.name}`);
      onDeleted();
      await onRefresh();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : zh ? '删除失败' : 'Delete failed');
    }
  };

  const deviceLabel = device?.name ?? service.deviceId;
  const cliTarget = device?.name ?? service.deviceId;

  return (
    <div className="space-y-6">
      {/* Header & Breadcrumb */}
      <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-panel)] p-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={onBack}
                className="inline-flex items-center gap-1.5 rounded border border-[var(--border-hairline)] bg-[var(--bg-apron)] px-2.5 py-1 text-xs text-[var(--ink-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--ink-primary)]"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                {canBackLabel ?? (zh ? '返回' : 'Back')}
              </button>

              <button
                type="button"
                onClick={() => onSelectDevice(service.deviceId)}
                className="inline-flex items-center gap-1.5 rounded border border-[var(--accent)]/35 bg-[var(--accent-soft)]/60 px-2.5 py-1 font-mono text-xs text-[var(--accent-text)] hover:border-[var(--accent)]"
                title={zh ? '进入所属设备详情页' : 'Open host device details'}
              >
                <Server className="h-3.5 w-3.5" />
                <span>{deviceLabel}</span>
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-2.5 pt-1">
              <Box className="h-5 w-5 text-[var(--accent)]" />
              <h1 className="text-lg font-semibold tracking-tight text-[var(--ink-primary)]">{service.name}</h1>
              <StatusBadge status={service.healthStatus} />
              <span className="rounded bg-[var(--bg-panel-elevated)] px-2 py-0.5 font-mono text-[11px] text-[var(--ink-secondary)]">
                runner: {service.runner}
              </span>
              {service.pid != null ? (
                <span className="rounded bg-[var(--bg-panel-elevated)] px-2 py-0.5 font-mono text-[11px] text-[var(--ink-secondary)]">
                  PID: {service.pid}
                </span>
              ) : null}
              {service.ports.length > 0 ? (
                <span className="rounded bg-[var(--bg-panel-elevated)] px-2 py-0.5 font-mono text-[11px] text-[var(--accent-text)]">
                  :{service.ports.join(', :')}
                </span>
              ) : null}
            </div>

            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 font-mono text-[11px] text-[var(--ink-muted)]">
              <button
                type="button"
                onClick={() => void copyText('svc-id', service.id)}
                className="inline-flex items-center gap-1 hover:text-[var(--ink-primary)]"
              >
                <span>ID: {service.id}</span>
                {copiedKey === 'svc-id' ? <Check className="h-3 w-3 text-[var(--ok-text)]" /> : <Copy className="h-3 w-3" />}
              </button>
              <span>{zh ? '重启次数' : 'Restarts'}: {service.restartCount} / {service.maxRestarts}</span>
              <span>{zh ? '创建于' : 'Created'}: {new Date(service.createdAt).toLocaleString()}</span>
              <span>{zh ? '更新于' : 'Updated'}: {formatRelativeTime(service.updatedAt)}</span>
              {service.ingressUrl ? (
                <button
                  type="button"
                  onClick={() => void openExternalUrl(service.ingressUrl!)}
                  className="inline-flex items-center gap-1 text-[var(--accent)] hover:underline"
                >
                  <span>{service.ingressUrl}</span>
                  <ExternalLink className="h-3 w-3" />
                </button>
              ) : null}
            </div>
          </div>

          <div className="flex items-center gap-2">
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
              {zh ? '删除服务' : 'Delete'}
            </button>
          </div>
        </div>

        {service.lastError ? (
          <div className="mt-4 flex items-start gap-2 rounded border border-[#EF4444]/40 bg-[#EF4444]/10 p-3 font-mono text-xs text-[var(--danger-text)]">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <div className="break-all">
              <span className="font-semibold">{zh ? '最近报错：' : 'Last error: '}</span>
              {service.lastError}
            </div>
          </div>
        ) : null}
      </div>

      {/* Summary & CLI Snippets */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-panel)] p-4 space-y-3">
          <h2 className="text-sm font-semibold">{zh ? '运行状态摘要' : 'Runtime Summary'}</h2>
          <div className="grid grid-cols-2 gap-3 text-xs">
            <div className="rounded border border-[var(--border-hairline)] bg-[var(--bg-apron)] p-2.5">
              <div className="text-[var(--ink-muted)]">{zh ? '健康状态' : 'Health'}</div>
              <div className="mt-1"><StatusBadge status={service.healthStatus} /></div>
            </div>
            <div className="rounded border border-[var(--border-hairline)] bg-[var(--bg-apron)] p-2.5">
              <div className="text-[var(--ink-muted)]">{zh ? '所属设备' : 'Host Device'}</div>
              <button
                type="button"
                onClick={() => onSelectDevice(service.deviceId)}
                className="mt-1 inline-flex items-center gap-1 font-mono font-semibold text-[var(--accent)] hover:underline"
              >
                {deviceLabel}
                <ChevronRight className="h-3 w-3" />
              </button>
            </div>
            <div className="rounded border border-[var(--border-hairline)] bg-[var(--bg-apron)] p-2.5">
              <div className="text-[var(--ink-muted)]">{zh ? '自动拉起' : 'Auto Recover'}</div>
              <div className="mt-1 font-mono font-semibold text-[var(--ink-primary)]">
                {service.autoRecover ? (zh ? '已开启' : 'ENABLED') : (zh ? '已关闭' : 'OFF')}
              </div>
            </div>
            <div className="rounded border border-[var(--border-hairline)] bg-[var(--bg-apron)] p-2.5">
              <div className="text-[var(--ink-muted)]">{zh ? '掉线告警' : 'Down Alert'}</div>
              <div className="mt-1 font-mono font-semibold text-[var(--ink-primary)]">
                {service.alertOnDown ? (zh ? '已开启' : 'ENABLED') : (zh ? '已关闭' : 'OFF')}
              </div>
            </div>
          </div>
        </div>

        <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-panel)] p-4 space-y-2.5 lg:col-span-2">
          <h2 className="inline-flex items-center gap-2 text-sm font-semibold">
            <Terminal className="h-4 w-4 text-[var(--accent)]" />
            {zh ? '服务控制与日志 CLI 命令' : 'Service Control CLI Commands'}
          </h2>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {[
              { id: 'logs', label: zh ? '查看日志' : 'Logs', cmd: `tarmac services logs ${cliTarget} ${service.name}` },
              { id: 'restart', label: zh ? '重启服务' : 'Restart', cmd: `tarmac services restart ${cliTarget} ${service.name}` },
              { id: 'start', label: zh ? '启动服务' : 'Start', cmd: `tarmac services start ${cliTarget} ${service.name}` },
              { id: 'stop', label: zh ? '停止服务' : 'Stop', cmd: `tarmac services stop ${cliTarget} ${service.name}` },
            ].map((item) => (
              <div
                key={item.id}
                className="flex items-center justify-between gap-2 rounded border border-[var(--border-hairline)] bg-[var(--bg-apron)] px-2.5 py-2 text-xs"
              >
                <div className="min-w-0">
                  <div className="text-[10px] text-[var(--ink-muted)]">{item.label}</div>
                  <div className="truncate font-mono text-[11px] text-[var(--ink-primary)]">{item.cmd}</div>
                </div>
                <button
                  type="button"
                  onClick={() => void copyText(item.id, item.cmd)}
                  className="shrink-0 text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
                >
                  {copiedKey === item.id ? <Check className="h-3.5 w-3.5 text-[var(--ok-text)]" /> : <Copy className="h-3.5 w-3.5" />}
                </button>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Full Service Configuration Editor */}
      <form onSubmit={handleSave} className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-panel)] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold">{zh ? '服务全部配置' : 'Service Configuration'}</h2>
            <p className="text-xs text-[var(--ink-secondary)]">
              {zh ? '查看与修改运行器、启动命令、工作目录、端口、环境变量、注入密钥与健康检查。' : 'Inspect and update runner, command, cwd, ports, env, secret refs, and health check settings.'}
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
            <span className="text-[var(--ink-secondary)]">{zh ? '服务名称 (name)' : 'Name'}</span>
            <input
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="w-full rounded border border-[var(--border-strong)] bg-[var(--bg-apron)] px-2.5 py-1.5 font-mono text-[var(--ink-primary)]"
            />
          </label>
          <label className="space-y-1">
            <span className="text-[var(--ink-secondary)]">{zh ? '运行器 (runner)' : 'Runner'}</span>
            <select
              value={runner}
              onChange={(e) => setRunner(e.target.value as ServiceRunner)}
              className="w-full rounded border border-[var(--border-strong)] bg-[var(--bg-apron)] px-2.5 py-1.5 font-mono text-[var(--ink-primary)]"
            >
              <option value="process">process</option>
              <option value="docker">docker</option>
              <option value="compose">compose</option>
              <option value="systemd">systemd</option>
              <option value="winservice">winservice</option>
            </select>
          </label>
          <label className="space-y-1">
            <span className="text-[var(--ink-secondary)]">{zh ? '工作目录 (cwd)' : 'Working Directory (cwd)'}</span>
            <input
              value={cwd}
              placeholder="/opt/app"
              onChange={(e) => setCwd(e.target.value)}
              className="w-full rounded border border-[var(--border-strong)] bg-[var(--bg-apron)] px-2.5 py-1.5 font-mono text-[var(--ink-primary)]"
            />
          </label>

          <label className="space-y-1 md:col-span-3">
            <span className="text-[var(--ink-secondary)]">{zh ? '启动命令 / 容器名 (command)' : 'Command'}</span>
            <input
              value={command}
              placeholder="python main.py"
              onChange={(e) => setCommand(e.target.value)}
              className="w-full rounded border border-[var(--border-strong)] bg-[var(--bg-apron)] px-2.5 py-1.5 font-mono text-[var(--ink-primary)]"
            />
          </label>

          <label className="space-y-1">
            <span className="text-[var(--ink-secondary)]">{zh ? '系统服务名 (unitName)' : 'Unit Name'}</span>
            <input
              value={unitName}
              placeholder="my-app.service"
              onChange={(e) => setUnitName(e.target.value)}
              className="w-full rounded border border-[var(--border-strong)] bg-[var(--bg-apron)] px-2.5 py-1.5 font-mono text-[var(--ink-primary)]"
            />
          </label>
          <label className="space-y-1">
            <span className="text-[var(--ink-secondary)]">{zh ? 'Compose 文件 (composeFile)' : 'Compose File'}</span>
            <input
              value={composeFile}
              placeholder="docker-compose.yml"
              onChange={(e) => setComposeFile(e.target.value)}
              className="w-full rounded border border-[var(--border-strong)] bg-[var(--bg-apron)] px-2.5 py-1.5 font-mono text-[var(--ink-primary)]"
            />
          </label>
          <label className="space-y-1">
            <span className="text-[var(--ink-secondary)]">{zh ? '端口列表 (ports, 逗号分隔)' : 'Ports (comma-separated)'}</span>
            <input
              value={portsText}
              placeholder="8080, 9090"
              onChange={(e) => setPortsText(e.target.value)}
              className="w-full rounded border border-[var(--border-strong)] bg-[var(--bg-apron)] px-2.5 py-1.5 font-mono text-[var(--ink-primary)]"
            />
          </label>

          <label className="space-y-1 md:col-span-2">
            <span className="text-[var(--ink-secondary)]">{zh ? '公网/内网入口地址 (ingressUrl)' : 'Ingress URL'}</span>
            <input
              value={ingressUrl}
              placeholder="https://app.example.com"
              onChange={(e) => setIngressUrl(e.target.value)}
              className="w-full rounded border border-[var(--border-strong)] bg-[var(--bg-apron)] px-2.5 py-1.5 font-mono text-[var(--ink-primary)]"
            />
          </label>
          <label className="space-y-1">
            <span className="text-[var(--ink-secondary)]">{zh ? '最大自动重启次数 (0–50)' : 'Max Restarts'}</span>
            <input
              type="number"
              min={0}
              max={50}
              value={maxRestarts}
              onChange={(e) => setMaxRestarts(Number(e.target.value))}
              className="w-full rounded border border-[var(--border-strong)] bg-[var(--bg-apron)] px-2.5 py-1.5 font-mono text-[var(--ink-primary)]"
            />
          </label>

          <label className="space-y-1 md:col-span-3">
            <span className="text-[var(--ink-secondary)]">{zh ? '密码本注入键 (secretRefs, 逗号分隔)' : 'Secret Refs (comma-separated)'}</span>
            <input
              value={secretRefsText}
              placeholder="prod/db_password, openai/api_key"
              onChange={(e) => setSecretRefsText(e.target.value)}
              className="w-full rounded border border-[var(--border-strong)] bg-[var(--bg-apron)] px-2.5 py-1.5 font-mono text-[var(--ink-primary)]"
            />
          </label>

          <label className="space-y-1 md:col-span-3">
            <span className="text-[var(--ink-secondary)]">{zh ? '环境变量 (env, 每行 KEY=VALUE)' : 'Environment Variables (KEY=VALUE per line)'}</span>
            <textarea
              rows={3}
              value={envText}
              placeholder="PORT=8080&#10;NODE_ENV=production"
              onChange={(e) => setEnvText(e.target.value)}
              className="w-full rounded border border-[var(--border-strong)] bg-[var(--bg-apron)] px-2.5 py-1.5 font-mono text-[var(--ink-primary)]"
            />
          </label>

          <div className="flex flex-wrap items-center gap-6 md:col-span-3 py-1">
            <ToggleSwitch
              checked={autoRecover}
              onChange={setAutoRecover}
              label={zh ? '异常自动拉起 (autoRecover)' : 'Auto Recover'}
            />
            <ToggleSwitch
              checked={alertOnDown}
              onChange={setAlertOnDown}
              label={zh ? '服务故障告警 (alertOnDown)' : 'Alert on Down'}
            />
          </div>

          <div className="md:col-span-3 border-t border-[var(--border-hairline)] pt-3">
            <div className="mb-2 font-medium text-[var(--ink-secondary)]">{zh ? '健康检查 (healthCheck)' : 'Health Check'}</div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-5">
              <label className="space-y-1">
                <span className="text-[var(--ink-muted)]">type</span>
                <select
                  value={hcType}
                  onChange={(e) => setHcType(e.target.value as HealthCheckConfig['type'])}
                  className="w-full rounded border border-[var(--border-strong)] bg-[var(--bg-apron)] px-2 py-1.5 font-mono text-[var(--ink-primary)]"
                >
                  <option value="none">none</option>
                  <option value="process">process</option>
                  <option value="tcp">tcp</option>
                  <option value="http">http</option>
                  <option value="command">command</option>
                </select>
              </label>
              <label className="space-y-1 sm:col-span-2">
                <span className="text-[var(--ink-muted)]">target</span>
                <input
                  value={hcTarget}
                  placeholder="http://127.0.0.1:8080/health"
                  onChange={(e) => setHcTarget(e.target.value)}
                  className="w-full rounded border border-[var(--border-strong)] bg-[var(--bg-apron)] px-2 py-1.5 font-mono text-[var(--ink-primary)]"
                />
              </label>
              <label className="space-y-1">
                <span className="text-[var(--ink-muted)]">interval (s)</span>
                <input
                  type="number"
                  min={5}
                  max={3600}
                  value={hcInterval}
                  onChange={(e) => setHcInterval(Number(e.target.value))}
                  className="w-full rounded border border-[var(--border-strong)] bg-[var(--bg-apron)] px-2 py-1.5 font-mono text-[var(--ink-primary)]"
                />
              </label>
              <div className="grid grid-cols-2 gap-2">
                <label className="space-y-1">
                  <span className="text-[var(--ink-muted)]">timeout</span>
                  <input
                    type="number"
                    min={1}
                    max={120}
                    value={hcTimeout}
                    onChange={(e) => setHcTimeout(Number(e.target.value))}
                    className="w-full rounded border border-[var(--border-strong)] bg-[var(--bg-apron)] px-2 py-1.5 font-mono text-[var(--ink-primary)]"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-[var(--ink-muted)]">threshold</span>
                  <input
                    type="number"
                    min={1}
                    max={20}
                    value={hcThreshold}
                    onChange={(e) => setHcThreshold(Number(e.target.value))}
                    className="w-full rounded border border-[var(--border-strong)] bg-[var(--bg-apron)] px-2 py-1.5 font-mono text-[var(--ink-primary)]"
                  />
                </label>
              </div>
            </div>
          </div>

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

      {/* Related Alerts */}
      <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-panel)] p-4 space-y-3">
        <h2 className="inline-flex items-center gap-2 text-sm font-semibold">
          <Bell className="h-4 w-4 text-[var(--accent)]" />
          {zh ? `服务相关告警 (${serviceAlerts.length})` : `Service Alerts (${serviceAlerts.length})`}
        </h2>
        {serviceAlerts.length === 0 ? (
          <div className="rounded border border-dashed border-[var(--border-hairline)] p-4 text-center text-xs text-[var(--ink-muted)]">
            {zh ? '暂无此服务的告警记录' : 'No alerts recorded for this service'}
          </div>
        ) : (
          <div className="overflow-x-auto rounded border border-[var(--border-hairline)]">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-[var(--border-hairline)] bg-[var(--bg-sidebar)] font-mono text-[11px] text-[var(--ink-secondary)]">
                <tr>
                  <th className="px-3 py-2">Time</th>
                  <th className="px-3 py-2">Type</th>
                  <th className="px-3 py-2">Message</th>
                  <th className="px-3 py-2">Notified</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-hairline)]">
                {serviceAlerts.map((a) => (
                  <tr key={a.id} className="hover:bg-[var(--bg-panel-elevated)]/60">
                    <td className="px-3 py-2 font-mono text-[var(--ink-muted)]">{new Date(a.createdAt).toLocaleString()}</td>
                    <td className="px-3 py-2 font-mono text-[var(--accent-text)]">{a.type}</td>
                    <td className="px-3 py-2 text-[var(--ink-primary)]">{a.message}</td>
                    <td className="px-3 py-2 font-mono">
                      <span className={a.notified ? 'text-[var(--ok-text)]' : 'text-[var(--ink-secondary)]'}>
                        {a.notified ? 'SENT' : 'LOGGED'}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
