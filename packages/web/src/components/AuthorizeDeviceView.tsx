import React, { useEffect, useState } from 'react';
import { Check, Shield, Terminal, X } from 'lucide-react';
import type { TarmacApi } from '../api.ts';
import type { Locale } from '../i18n.ts';

export function AuthorizeDeviceView({
  api,
  code,
  locale,
  onDone,
}: {
  api: TarmacApi;
  code: string;
  locale: Locale;
  onDone: () => void;
}) {
  const [info, setInfo] = useState<{
    userCode: string;
    clientName: string;
    status: string;
    expiresAt: string;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState<'full' | 'scoped' | 'readonly'>('full');
  const [submitting, setSubmitting] = useState(false);
  const [resultStatus, setResultStatus] = useState<string | null>(null);

  useEffect(() => {
    void (async () => {
      try {
        const res = await api.getDeviceAuthInfo(code);
        setInfo(res);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to load authorization request');
      }
    })();
  }, [api, code]);

  const handleDecision = async (decision: 'approve' | 'deny') => {
    if (!info) return;
    setSubmitting(true);
    setError(null);
    try {
      const scope =
        mode === 'full'
          ? {
              isFullAdmin: true,
              devices: ['*'],
              actions: ['admin' as const],
              secretMode: 'write' as const,
              secretScopes: ['*'],
            }
          : mode === 'scoped'
            ? {
                isFullAdmin: false,
                devices: ['*'],
                actions: ['read' as const, 'deploy' as const, 'exec' as const, 'restart' as const, 'task' as const, 'fs' as const],
                secretMode: 'inject_only' as const,
                secretScopes: ['*'],
              }
            : {
                isFullAdmin: false,
                devices: ['*'],
                actions: ['read' as const],
                secretMode: 'none' as const,
                secretScopes: [],
              };
      const res = await api.approveDeviceAuth({
        userCode: info.userCode,
        decision,
        scope: decision === 'approve' ? scope : undefined,
        expiresInDays: 90,
      });
      setResultStatus(res.status);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Operation failed');
    } finally {
      setSubmitting(false);
    }
  };

  const isZh = locale === 'zh';

  return (
    <div className="apron-grid flex min-h-screen items-center justify-center p-6">
      <div className="w-full max-w-md rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-panel)] p-6 shadow-2xl">
        <div className="mb-5 flex items-center gap-3">
          <div className="flex h-9 w-9 items-center justify-center rounded border border-[#F59E0B]/40 bg-[var(--accent-soft)] text-[var(--accent)]">
            <Terminal className="h-4 w-4" />
          </div>
          <div>
            <h1 className="text-base font-semibold tracking-tight">
              {isZh ? '授权 CLI / AI 访问' : 'Authorize CLI / AI Access'}
            </h1>
            <p className="text-xs text-[var(--ink-secondary)]">
              {isZh ? '确认终端上的核对码后再点击批准' : 'Verify the code shown in your terminal before approving'}
            </p>
          </div>
        </div>

        {error ? (
          <div className="mb-4 rounded border border-[#EF4444]/40 bg-[#EF4444]/10 p-3 text-xs text-[var(--danger-text)]">
            {error}
          </div>
        ) : null}

        {resultStatus ? (
          <div className="space-y-4 text-xs">
            <div
              className={`rounded border p-3.5 ${
                resultStatus === 'approved'
                  ? 'border-[#10B981]/35 bg-[#10B981]/10 text-[var(--ok-text)]'
                  : 'border-[#EF4444]/35 bg-[#EF4444]/10 text-[var(--danger-text)]'
              }`}
            >
              {resultStatus === 'approved'
                ? isZh
                  ? '✓ 授权已批准！CLI 将自动完成登录，你可以关闭此页面或进入控制台。'
                  : '✓ Authorization approved! The CLI will complete sign-in automatically.'
                : isZh
                  ? '已拒绝该授权请求。'
                  : 'Authorization request denied.'}
            </div>
            <button
              onClick={onDone}
              className="w-full rounded bg-[var(--accent)] py-2 font-semibold text-[var(--accent-ink)] hover:bg-[var(--accent-hover)]"
            >
              {isZh ? '进入控制台' : 'Open Dashboard'}
            </button>
          </div>
        ) : info ? (
          <div className="space-y-4 text-xs">
            <div className="rounded border border-[var(--border-hairline)] bg-[var(--bg-apron)] p-4 text-center">
              <div className="text-[11px] text-[var(--ink-muted)]">
                {isZh ? '核对码 / Verification Code' : 'Verification Code'}
              </div>
              <div className="mt-1 font-mono text-2xl font-bold tracking-[0.22em] text-[var(--accent)]">
                {info.userCode}
              </div>
              <div className="mt-2 font-mono text-[11px] text-[var(--ink-secondary)]">
                {isZh ? '请求客户端：' : 'Client: '}{info.clientName}
              </div>
            </div>

            {info.status !== 'pending' ? (
              <div className="rounded border border-[var(--border-hairline)] bg-[var(--bg-apron)] p-3 text-center text-[var(--ink-secondary)]">
                {isZh ? `该授权码当前状态：${info.status}` : `Request status: ${info.status}`}
              </div>
            ) : (
              <>
                <div className="space-y-2">
                  <label className="flex cursor-pointer items-start gap-2.5 rounded border border-[var(--border-hairline)] bg-[var(--bg-apron)] p-3">
                    <input
                      type="radio"
                      name="auth-mode"
                      checked={mode === 'full'}
                      onChange={() => setMode('full')}
                      className="mt-0.5 accent-[#F59E0B]"
                    />
                    <div>
                      <div className="flex items-center gap-1.5 font-medium text-[var(--ink-primary)]">
                        <Shield className="h-3.5 w-3.5 text-[var(--accent)]" />
                        {isZh ? '完全权限（Full Admin）' : 'Full Admin Access'}
                      </div>
                      <div className="mt-0.5 text-[11px] text-[var(--ink-muted)]">
                        {isZh ? '允许部署、运维、管理设备与读写全部密码本（保留完整审计）。' : 'Full access to devices, services, and vault with audit trail.'}
                      </div>
                    </div>
                  </label>
                  <label className="flex cursor-pointer items-start gap-2.5 rounded border border-[var(--border-hairline)] bg-[var(--bg-apron)] p-3">
                    <input
                      type="radio"
                      name="auth-mode"
                      checked={mode === 'scoped'}
                      onChange={() => setMode('scoped')}
                      className="mt-0.5 accent-[#F59E0B]"
                    />
                    <div>
                      <div className="font-medium text-[var(--ink-primary)]">
                        {isZh ? '运维受限权限（密钥仅注入）' : 'Ops Scoped (Inject-Only Secrets)'}
                      </div>
                      <div className="mt-0.5 text-[11px] text-[var(--ink-muted)]">
                        {isZh ? '允许部署/执行/重启，但禁止直读密码本明文。' : 'Can deploy/exec/restart, cannot read plaintext secrets.'}
                      </div>
                    </div>
                  </label>
                  <label className="flex cursor-pointer items-start gap-2.5 rounded border border-[var(--border-hairline)] bg-[var(--bg-apron)] p-3">
                    <input
                      type="radio"
                      name="auth-mode"
                      checked={mode === 'readonly'}
                      onChange={() => setMode('readonly')}
                      className="mt-0.5 accent-[#F59E0B]"
                    />
                    <div>
                      <div className="font-medium text-[var(--ink-primary)]">
                        {isZh ? '只读观测（Read-Only）' : 'Read-Only Observer'}
                      </div>
                      <div className="mt-0.5 text-[11px] text-[var(--ink-muted)]">
                        {isZh ? '仅可查看设备、端口与日志，不能执行命令或访问密码本。' : 'View devices, ports, and logs only. No exec or secrets access.'}
                      </div>
                    </div>
                  </label>
                </div>

                <div className="grid grid-cols-2 gap-2.5 pt-1">
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => void handleDecision('deny')}
                    className="inline-flex items-center justify-center gap-1.5 rounded border border-[var(--border-strong)] py-2 font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                  >
                    <X className="h-3.5 w-3.5" />
                    {isZh ? '拒绝' : 'Deny'}
                  </button>
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => void handleDecision('approve')}
                    className="inline-flex items-center justify-center gap-1.5 rounded bg-[var(--accent)] py-2 font-semibold text-[var(--accent-ink)] hover:bg-[var(--accent-hover)] disabled:opacity-50"
                  >
                    <Check className="h-3.5 w-3.5" />
                    {submitting ? (isZh ? '处理中…' : 'Approving…') : isZh ? '批准授权' : 'Approve'}
                  </button>
                </div>
              </>
            )}
          </div>
        ) : (
          <div className="py-6 text-center text-xs text-[var(--ink-muted)]">
            {isZh ? '正在加载授权请求…' : 'Loading authorization request…'}
          </div>
        )}
      </div>
    </div>
  );
}
