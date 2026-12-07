import React, { useState } from 'react';
import { Check, Copy, Server, X } from 'lucide-react';
import type { PerformanceProfile, SleepPolicy } from '@tarmac/shared';
import type { TarmacApi } from '../api.ts';

export function AddDeviceModal({
  api,
  apiBaseUrl,
  onClose,
  onCreated,
}: {
  api: TarmacApi;
  apiBaseUrl: string;
  onClose: () => void;
  onCreated: () => void;
}) {
  const [name, setName] = useState('');
  const [os, setOs] = useState('linux');
  const [profile, setProfile] = useState<PerformanceProfile>('standard');
  const [sleepPolicy, setSleepPolicy] = useState<SleepPolicy>('always_on');
  const [offlineAlert, setOfflineAlert] = useState(true);
  const [directUrl, setDirectUrl] = useState('');
  const [tags, setTags] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{
    deviceId: string;
    agentToken: string;
    signingSecret: string;
  } | null>(null);
  const [copied, setCopied] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      const res = await api.registerDevice({
        name: name.trim(),
        os,
        arch: 'x64',
        profile,
        sleepPolicy,
        offlineAlert,
        offlineGraceSeconds: 180,
        diskAlertPercent: 85,
        directUrl: directUrl.trim() || undefined,
        tags: tags
          .split(',')
          .map((t) => t.trim())
          .filter(Boolean),
        accessEndpoints: [],
      });
      setResult({
        deviceId: res.device.id,
        agentToken: res.agentToken,
        signingSecret: res.signingSecret,
      });
      onCreated();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  const effectiveUrl = apiBaseUrl || window.location.origin;
  const bootstrapSnippet = result
    ? os === 'windows'
      ? `$env:TARMAC_CORE_URL="${effectiveUrl}"\n$env:TARMAC_DEVICE_ID="${result.deviceId}"\n$env:TARMAC_AGENT_TOKEN="${result.agentToken}"\n$env:TARMAC_SIGNING_SECRET="${result.signingSecret}"\n$env:TARMAC_PROFILE="${profile}"\nbun run packages/agent/src/index.ts`
      : `TARMAC_CORE_URL="${effectiveUrl}" \\\nTARMAC_DEVICE_ID="${result.deviceId}" \\\nTARMAC_AGENT_TOKEN="${result.agentToken}" \\\nTARMAC_SIGNING_SECRET="${result.signingSecret}" \\\nTARMAC_PROFILE="${profile}" \\\nbun run packages/agent/src/index.ts`
    : '';

  const copySnippet = async () => {
    await navigator.clipboard.writeText(bootstrapSnippet);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-[2px]">
      <div className="w-full max-w-lg rounded-lg border border-[var(--border-strong)] bg-[var(--bg-panel)] shadow-2xl">
        <div className="flex items-center justify-between border-b border-[var(--border-hairline)] px-5 py-3.5">
          <div className="flex items-center gap-2">
            <Server className="h-4 w-4 text-[var(--accent)]" />
            <h2 className="text-sm font-semibold tracking-tight">Register Device</h2>
          </div>
          <button onClick={onClose} className="text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]">
            <X className="h-4 w-4" />
          </button>
        </div>

        {result ? (
          <div className="space-y-4 p-5 text-xs">
            <div className="rounded border border-[#10B981]/30 bg-[#10B981]/10 p-3 text-[var(--ok-text)]">
              设备已注册（<span className="font-mono">{result.deviceId}</span>）。在目标设备上运行下方命令启动 Agent：
            </div>
            <pre className="overflow-x-auto rounded border border-[var(--border-hairline)] bg-[var(--bg-apron)] p-3 font-mono text-[11px] leading-relaxed text-[var(--ink-primary)]">
              {bootstrapSnippet}
            </pre>
            <div className="flex justify-end gap-2">
              <button
                onClick={copySnippet}
                className="inline-flex items-center gap-1.5 rounded bg-[var(--accent)] px-3.5 py-1.5 font-semibold text-[var(--accent-ink)] hover:bg-[var(--accent-hover)]"
              >
                {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                {copied ? 'Copied' : 'Copy Start Command'}
              </button>
              <button
                onClick={onClose}
                className="rounded border border-[var(--border-strong)] px-3.5 py-1.5 text-[var(--ink-primary)]"
              >
                Done
              </button>
            </div>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-4 p-5 text-xs">
            {error ? (
              <div className="rounded border border-[#EF4444]/40 bg-[#EF4444]/10 p-2.5 text-[var(--danger-text)]">
                {error}
              </div>
            ) : null}

            <div className="grid grid-cols-2 gap-3">
              <label className="space-y-1">
                <span className="text-[var(--ink-secondary)]">Device Name</span>
                <input
                  required
                  placeholder="vps-hk-01 / win-desktop"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className="w-full rounded border border-[var(--border-strong)] bg-[var(--bg-apron)] px-2.5 py-1.5 text-[var(--ink-primary)] focus:border-[#F59E0B] focus:outline-none"
                />
              </label>
              <label className="space-y-1">
                <span className="text-[var(--ink-secondary)]">Operating System</span>
                <select
                  value={os}
                  onChange={(e) => {
                    const nextOs = e.target.value;
                    setOs(nextOs);
                    if (nextOs === 'windows' || nextOs === 'macos') {
                      setSleepPolicy('allow_sleep');
                      setOfflineAlert(false);
                    } else {
                      setSleepPolicy('always_on');
                      setOfflineAlert(true);
                    }
                  }}
                  className="w-full rounded border border-[var(--border-strong)] bg-[var(--bg-apron)] px-2.5 py-1.5 text-[var(--ink-primary)] focus:border-[#F59E0B] focus:outline-none"
                >
                  <option value="linux">Linux Server</option>
                  <option value="windows">Windows Desktop</option>
                  <option value="macos">macOS</option>
                </select>
              </label>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <label className="space-y-1">
                <span className="text-[var(--ink-secondary)]">Performance Profile</span>
                <select
                  value={profile}
                  onChange={(e) => setProfile(e.target.value as PerformanceProfile)}
                  className="w-full rounded border border-[var(--border-strong)] bg-[var(--bg-apron)] px-2.5 py-1.5 text-[var(--ink-primary)] focus:border-[#F59E0B] focus:outline-none"
                >
                  <option value="eco">eco（60s 心跳，极低开销）</option>
                  <option value="standard">standard（30s 心跳，均衡）</option>
                  <option value="full">full（10s 心跳，全量扫描）</option>
                </select>
              </label>
              <label className="space-y-1">
                <span className="text-[var(--ink-secondary)]">Sleep Policy</span>
                <select
                  value={sleepPolicy}
                  onChange={(e) => setSleepPolicy(e.target.value as SleepPolicy)}
                  className="w-full rounded border border-[var(--border-strong)] bg-[var(--bg-apron)] px-2.5 py-1.5 text-[var(--ink-primary)] focus:border-[#F59E0B] focus:outline-none"
                >
                  <option value="always_on">always_on（7x24 服务器）</option>
                  <option value="allow_sleep">allow_sleep（可休眠台式机/笔记本）</option>
                </select>
              </label>
            </div>

            <label className="block space-y-1">
              <span className="text-[var(--ink-secondary)]">Direct Agent URL（公网 IP 或 Tailscale 地址，可选，Agent 心跳时也会自动上报）</span>
              <input
                placeholder="http://100.x.y.z:8788"
                value={directUrl}
                onChange={(e) => setDirectUrl(e.target.value)}
                className="w-full rounded border border-[var(--border-strong)] bg-[var(--bg-apron)] px-2.5 py-1.5 font-mono text-[var(--ink-primary)] focus:border-[#F59E0B] focus:outline-none"
              />
            </label>

            <div className="grid grid-cols-2 items-center gap-3">
              <label className="space-y-1">
                <span className="text-[var(--ink-secondary)]">Tags（逗号分隔）</span>
                <input
                  placeholder="prod, gpu, hk"
                  value={tags}
                  onChange={(e) => setTags(e.target.value)}
                  className="w-full rounded border border-[var(--border-strong)] bg-[var(--bg-apron)] px-2.5 py-1.5 font-mono text-[var(--ink-primary)] focus:border-[#F59E0B] focus:outline-none"
                />
              </label>
              <label className="mt-4 flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={offlineAlert}
                  onChange={(e) => setOfflineAlert(e.target.checked)}
                  className="accent-[#F59E0B]"
                />
                <span className="text-[var(--ink-primary)]">离线时发送邮件告警</span>
              </label>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={onClose}
                className="rounded border border-[var(--border-strong)] px-3.5 py-1.5 text-[var(--ink-secondary)]"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="rounded bg-[var(--accent)] px-4 py-1.5 font-semibold text-[var(--accent-ink)] hover:bg-[var(--accent-hover)] disabled:opacity-50"
              >
                {submitting ? 'Registering…' : 'Register Device'}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
