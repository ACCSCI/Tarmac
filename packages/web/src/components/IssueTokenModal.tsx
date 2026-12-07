import React, { useState } from 'react';
import { Check, Copy, KeyRound, X } from 'lucide-react';
import type { SecretAccessMode, TokenAction } from '@tarmac/shared';
import type { TarmacApi } from '../api.ts';

const ALL_ACTIONS: TokenAction[] = ['read', 'deploy', 'exec', 'restart', 'task', 'fs'];

export function IssueTokenModal({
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
  const [name, setName] = useState('claude-agent');
  const [isFullAdmin, setIsFullAdmin] = useState(false);
  const [devices, setDevices] = useState('*');
  const [actions, setActions] = useState<TokenAction[]>(['read', 'deploy', 'exec', 'restart']);
  const [secretMode, setSecretMode] = useState<SecretAccessMode>('inject_only');
  const [secretScopes, setSecretScopes] = useState('*');
  const [expiresInDays, setExpiresInDays] = useState('90');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [issuedToken, setIssuedToken] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const toggleAction = (a: TokenAction) => {
    setActions((prev) => (prev.includes(a) ? prev.filter((x) => x !== a) : [...prev, a]));
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      const res = await api.createToken({
        name: name.trim(),
        scope: {
          isFullAdmin,
          devices: devices
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean),
          actions: isFullAdmin ? ['admin'] : actions,
          secretMode: isFullAdmin ? 'write' : secretMode,
          secretScopes: secretScopes
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean),
        },
        expiresInDays: expiresInDays ? Number(expiresInDays) : null,
      });
      setIssuedToken(res.plainToken);
      onCreated();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  const effectiveUrl = apiBaseUrl || window.location.origin;
  const cliCmd = issuedToken ? `tarmac auth login --url ${effectiveUrl} --token ${issuedToken}` : '';

  const copyCommand = async () => {
    await navigator.clipboard.writeText(cliCmd);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-[2px]">
      <div className="w-full max-w-lg rounded-lg border border-[var(--border-strong)] bg-[var(--bg-panel)] shadow-2xl">
        <div className="flex items-center justify-between border-b border-[var(--border-hairline)] px-5 py-3.5">
          <div className="flex items-center gap-2">
            <KeyRound className="h-4 w-4 text-[var(--accent)]" />
            <h2 className="text-sm font-semibold tracking-tight">Issue Agent Token</h2>
          </div>
          <button onClick={onClose} className="text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]">
            <X className="h-4 w-4" />
          </button>
        </div>

        {issuedToken ? (
          <div className="space-y-4 p-5">
            <div className="rounded border border-[#F59E0B]/30 bg-[var(--accent-soft)] p-3 text-xs text-[var(--accent-text)]">
              Token 明文仅展示这一次。直接复制下方命令给你的 AI Agent 执行即可完成授权：
            </div>
            <div className="space-y-1.5">
              <div className="text-xs text-[var(--ink-secondary)]">CLI Authorization Command</div>
              <pre className="overflow-x-auto rounded border border-[var(--border-hairline)] bg-[var(--bg-apron)] p-3 font-mono text-xs text-[var(--ink-primary)]">
                {cliCmd}
              </pre>
            </div>
            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                onClick={copyCommand}
                className="inline-flex items-center gap-1.5 rounded bg-[var(--accent)] px-3.5 py-1.5 text-xs font-semibold text-[var(--accent-ink)] hover:bg-[var(--accent-hover)]"
              >
                {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                {copied ? 'Copied' : 'Copy CLI Command'}
              </button>
              <button
                onClick={onClose}
                className="rounded border border-[var(--border-strong)] px-3.5 py-1.5 text-xs text-[var(--ink-primary)] hover:bg-[var(--bg-track)]"
              >
                Done
              </button>
            </div>
          </div>
        ) : (
          <form onSubmit={handleCreate} className="space-y-4 p-5 text-xs">
            {error ? (
              <div className="rounded border border-[#EF4444]/40 bg-[#EF4444]/10 p-2.5 text-[var(--danger-text)]">
                {error}
              </div>
            ) : null}

            <div className="grid grid-cols-2 gap-3">
              <label className="space-y-1">
                <span className="text-[var(--ink-secondary)]">Agent / Token Name</span>
                <input
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className="w-full rounded border border-[var(--border-strong)] bg-[var(--bg-apron)] px-2.5 py-1.5 text-[var(--ink-primary)] focus:border-[#F59E0B] focus:outline-none"
                />
              </label>
              <label className="space-y-1">
                <span className="text-[var(--ink-secondary)]">Expires (Days, empty = never)</span>
                <input
                  type="number"
                  min={1}
                  value={expiresInDays}
                  onChange={(e) => setExpiresInDays(e.target.value)}
                  className="w-full rounded border border-[var(--border-strong)] bg-[var(--bg-apron)] px-2.5 py-1.5 font-mono text-[var(--ink-primary)] focus:border-[#F59E0B] focus:outline-none"
                />
              </label>
            </div>

            <label className="flex items-center gap-2 rounded border border-[var(--border-hairline)] bg-[var(--bg-apron)] p-3">
              <input
                type="checkbox"
                checked={isFullAdmin}
                onChange={(e) => setIsFullAdmin(e.target.checked)}
                className="accent-[#F59E0B]"
              />
              <div>
                <div className="font-medium text-[var(--ink-primary)]">Full Admin Access（完全权限）</div>
                <div className="text-[11px] text-[var(--ink-muted)]">
                  跳过范围限制，允许该 AI 操控所有设备、读写全部密钥与签发子 Token（仍保留全量审计日志）。
                </div>
              </div>
            </label>

            {!isFullAdmin ? (
              <div className="space-y-3 rounded border border-[var(--border-hairline)] bg-[var(--bg-apron)]/60 p-3">
                <label className="block space-y-1">
                  <span className="text-[var(--ink-secondary)]">Allowed Devices（逗号分隔，`*` 或 `dev_xxx` 或 `tag:prod`）</span>
                  <input
                    value={devices}
                    onChange={(e) => setDevices(e.target.value)}
                    className="w-full rounded border border-[var(--border-strong)] bg-[var(--bg-apron)] px-2.5 py-1.5 font-mono text-[var(--ink-primary)] focus:border-[#F59E0B] focus:outline-none"
                  />
                </label>

                <div className="space-y-1.5">
                  <div className="text-[var(--ink-secondary)]">Allowed Actions</div>
                  <div className="flex flex-wrap gap-1.5">
                    {ALL_ACTIONS.map((a) => (
                      <button
                        type="button"
                        key={a}
                        onClick={() => toggleAction(a)}
                        className={`rounded border px-2 py-1 font-mono text-[11px] ${
                          actions.includes(a)
                            ? 'border-[#F59E0B]/60 bg-[var(--accent-soft)] text-[var(--accent-text)]'
                            : 'border-[var(--border-strong)] bg-[var(--bg-panel)] text-[var(--ink-secondary)]'
                        }`}
                      >
                        {a}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <label className="space-y-1">
                    <span className="text-[var(--ink-secondary)]">Vault Secret Mode</span>
                    <select
                      value={secretMode}
                      onChange={(e) => setSecretMode(e.target.value as SecretAccessMode)}
                      className="w-full rounded border border-[var(--border-strong)] bg-[var(--bg-apron)] px-2.5 py-1.5 text-[var(--ink-primary)] focus:border-[#F59E0B] focus:outline-none"
                    >
                      <option value="none">none（禁止访问）</option>
                      <option value="inject_only">inject_only（仅注入执行）</option>
                      <option value="read">read（允许直读明文）</option>
                      <option value="write">write（允许读写）</option>
                    </select>
                  </label>
                  <label className="space-y-1">
                    <span className="text-[var(--ink-secondary)]">Secret Scopes</span>
                    <input
                      value={secretScopes}
                      onChange={(e) => setSecretScopes(e.target.value)}
                      placeholder="* or app/*"
                      className="w-full rounded border border-[var(--border-strong)] bg-[var(--bg-apron)] px-2.5 py-1.5 font-mono text-[var(--ink-primary)] focus:border-[#F59E0B] focus:outline-none"
                    />
                  </label>
                </div>
              </div>
            ) : null}

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={onClose}
                className="rounded border border-[var(--border-strong)] px-3.5 py-1.5 text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="rounded bg-[var(--accent)] px-4 py-1.5 font-semibold text-[var(--accent-ink)] hover:bg-[var(--accent-hover)] disabled:opacity-50"
              >
                {submitting ? 'Issuing…' : 'Issue Token'}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
