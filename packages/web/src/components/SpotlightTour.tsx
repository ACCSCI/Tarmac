import React, { useCallback, useEffect, useLayoutEffect, useMemo, useState } from 'react';
import { ArrowLeft, ArrowRight, Check, X } from 'lucide-react';
import type { Locale } from '../i18n.ts';

export interface TourStep {
  id: string;
  selector: string;
  titleZh: string;
  titleEn: string;
  descZh: string;
  descEn: string;
  preferredSide?: 'bottom' | 'right' | 'left' | 'top';
}

interface SpotlightTourProps {
  locale: Locale;
  isDesktop: boolean;
  isLocalMode: boolean;
  onClose: (dismissForever: boolean) => void;
}

interface Rect {
  top: number;
  left: number;
  width: number;
  height: number;
}

const PAD = 6;
const POPOVER_W = 320;
const POPOVER_GAP = 14;

export function SpotlightTour({ locale, isDesktop, isLocalMode, onClose }: SpotlightTourProps) {
  const isZh = locale === 'zh';

  const allSteps: TourStep[] = useMemo(
    () => [
      {
        id: 'add-device',
        selector: '[data-tour="add-device"]',
        titleZh: '1. 接入你的第一台设备',
        titleEn: '1. Connect Your First Device',
        descZh:
          '点击这里注册 Linux 服务器、Windows 电脑或 Mac，获取专属 Agent Token 与一键启动命令。接入后会自动上报硬件型号、CPU/内存/磁盘/GPU 显存与端口，并支持按机器配置切换性能档位。',
        descEn:
          'Register any Linux server, Windows PC, or Mac here to get an agent token and ready-to-run command. Streams hardware model, CPU/RAM/disk/GPU VRAM, and ports with adaptive performance profiles.',
        preferredSide: 'bottom',
      },
      {
        id: 'authorize-ai',
        selector: '[data-tour="authorize-ai"]',
        titleZh: '2. 让 AI Agent 安全接管运维',
        titleEn: '2. Authorize Your AI Agent (CLI & MCP)',
        descZh:
          '签发最小权限 Token（支持 inject_only 零明文注入），让 Claude Code / Cursor / OpenCode 等本地 Agent 通过 tarmac CLI（--json）或内置 14 工具 MCP Server 自动化巡检与部署。',
        descEn:
          'Issue least-privilege tokens (including zero-plaintext inject_only) so Claude Code, Cursor, or OpenCode can automate ops via tarmac CLI (--json) or the native 14-tool MCP server.',
        preferredSide: 'bottom',
      },
      ...(isDesktop
        ? [
            {
              id: 'mode-switch',
              selector: '[data-tour="mode-switch"]',
              titleZh: '3. 本机 / 云端一键切换',
              titleEn: '3. One-Click Local / Cloud Switch',
              descZh: isLocalMode
                ? '当前为本机模式（免登录、数据存在本机 SQLite）。随时点击这里或右键右下角系统托盘，即可一键切换至自托管云端控制面并自动停止本机后端。'
                : '当前为云端模式（纯客户端，不占本地后端资源）。随时点击这里或右键系统托盘，即可一键切回免登录本机模式。',
              descEn: isLocalMode
                ? 'Currently in Local Mode (zero sign-in, local SQLite). Click here or right-click the system tray anytime to switch to a cloud control plane.'
                : 'Currently in Cloud Mode (pure client). Click here or right-click the system tray anytime to switch back to Local Mode.',
              preferredSide: 'bottom' as const,
            },
          ]
        : []),
      {
        id: 'nav-services',
        selector: '[data-tour="nav-services"]',
        titleZh: isDesktop ? '4. 统一服务托管与自愈' : '3. 统一服务托管与自愈',
        titleEn: isDesktop ? '4. Services & Auto-Recovery' : '3. Services & Auto-Recovery',
        descZh:
          '统一管理 Docker、Compose、systemd、Windows 服务及普通进程。每项服务可独立开关「异常自愈」与「宕机告警」，健康检查在目标机本地执行。',
        descEn:
          'Supervise Docker, Compose, systemd, Windows services, and plain processes in one place with per-service auto-recovery and down-alert toggles.',
        preferredSide: 'right',
      },
      {
        id: 'nav-vault',
        selector: '[data-tour="nav-vault"]',
        titleZh: isDesktop ? '5. AES-256-GCM 加密密码本' : '4. AES-256-GCM 加密密码本',
        titleEn: isDesktop ? '5. Encrypted Secret Vault' : '4. Encrypted Secret Vault',
        descZh:
          '把数据库密码、API Key、SSH 凭证加密存进密码本。配合作用域令牌，AI Agent 可以在不接触明文密码的前提下完成远程执行与部署。',
        descEn:
          'Store passwords, API keys, and SSH credentials encrypted with AES-256-GCM. Scoped tokens let AI agents execute jobs without ever seeing plaintext secrets.',
        preferredSide: 'right',
      },
      {
        id: 'nav-settings',
        selector: '[data-tour="nav-settings"]',
        titleZh: isDesktop ? '6. 设置与检查更新' : '5. 设置与检查更新',
        titleEn: isDesktop ? '6. Settings & Updates' : '5. Settings & Updates',
        descZh:
          '在这里可以切换深浅色主题、语言、配置默认云端控制面地址、一键检查 GitHub 最新版本更新，也可以随时重新打开本指引。',
        descEn:
          'Configure theme, language, default cloud control plane URL, check for new GitHub releases, or replay this interactive walkthrough anytime.',
        preferredSide: 'right',
      },
    ],
    [isDesktop, isLocalMode],
  );

  // Filter to steps whose target element currently exists in the DOM
  const steps = useMemo(() => {
    if (typeof document === 'undefined') return allSteps;
    const found = allSteps.filter((s) => document.querySelector(s.selector) !== null);
    return found.length > 0 ? found : allSteps;
  }, [allSteps]);

  const [index, setIndex] = useState(0);
  const [rect, setRect] = useState<Rect | null>(null);
  const [vp, setVp] = useState({ w: window.innerWidth, h: window.innerHeight });

  const current = steps[Math.min(index, steps.length - 1)]!;

  const measure = useCallback(() => {
    const el = document.querySelector(current.selector) as HTMLElement | null;
    setVp({ w: window.innerWidth, h: window.innerHeight });
    if (!el) {
      setRect(null);
      return;
    }
    const r = el.getBoundingClientRect();
    setRect({
      top: Math.max(4, r.top - PAD),
      left: Math.max(4, r.left - PAD),
      width: r.width + PAD * 2,
      height: r.height + PAD * 2,
    });
  }, [current.selector]);

  useLayoutEffect(() => {
    const el = document.querySelector(current.selector) as HTMLElement | null;
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'nearest' });
    }
    measure();
    const t1 = window.setTimeout(measure, 120);
    window.addEventListener('resize', measure);
    window.addEventListener('scroll', measure, true);
    return () => {
      window.clearTimeout(t1);
      window.removeEventListener('resize', measure);
      window.removeEventListener('scroll', measure, true);
    };
  }, [current.selector, measure]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose(true);
      } else if (e.key === 'ArrowRight' || e.key === 'Enter') {
        if (index < steps.length - 1) setIndex((i) => i + 1);
        else onClose(true);
      } else if (e.key === 'ArrowLeft') {
        setIndex((i) => Math.max(0, i - 1));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [index, steps.length, onClose]);

  // Compute smart popover coordinates so it never clips outside viewport
  const popoverStyle = useMemo<React.CSSProperties>(() => {
    if (!rect) {
      return {
        top: '50%',
        left: '50%',
        transform: 'translate(-50%, -50%)',
        width: POPOVER_W,
      };
    }

    const estHeight = 200;
    const side = current.preferredSide ?? 'bottom';

    let top = rect.top + rect.height + POPOVER_GAP;
    let left = rect.left;

    if (side === 'right' && rect.left + rect.width + POPOVER_GAP + POPOVER_W <= vp.w - 12) {
      left = rect.left + rect.width + POPOVER_GAP;
      top = Math.min(Math.max(16, rect.top - 8), vp.h - estHeight - 16);
    } else if (side === 'left' && rect.left - POPOVER_GAP - POPOVER_W >= 12) {
      left = rect.left - POPOVER_GAP - POPOVER_W;
      top = Math.min(Math.max(16, rect.top - 8), vp.h - estHeight - 16);
    } else if (side === 'top' && rect.top - POPOVER_GAP - estHeight >= 12) {
      top = rect.top - POPOVER_GAP - estHeight;
      left = Math.min(Math.max(12, rect.left + rect.width / 2 - POPOVER_W / 2), vp.w - POPOVER_W - 12);
    } else {
      // bottom (or fallback)
      if (rect.top + rect.height + POPOVER_GAP + estHeight > vp.h - 12 && rect.top - POPOVER_GAP - estHeight >= 12) {
        top = rect.top - POPOVER_GAP - estHeight;
      } else {
        top = Math.min(rect.top + rect.height + POPOVER_GAP, vp.h - estHeight - 12);
      }
      left = Math.min(Math.max(12, rect.left + rect.width / 2 - POPOVER_W / 2), vp.w - POPOVER_W - 12);
    }

    return {
      top,
      left,
      width: POPOVER_W,
    };
  }, [rect, current.preferredSide, vp.w, vp.h]);

  return (
    <div className="fixed inset-0 z-[100]" aria-modal="true" role="dialog">
      {/* Clickable transparent shield to catch outside clicks */}
      <div className="fixed inset-0" onClick={() => onClose(true)} />

      {/* Spotlight cutout ring */}
      {rect ? (
        <div
          className="pointer-events-none fixed rounded-lg border-2 border-[#F59E0B] transition-all duration-300 ease-out"
          style={{
            top: rect.top,
            left: rect.left,
            width: rect.width,
            height: rect.height,
            boxShadow: '0 0 0 9999px rgba(2, 6, 23, 0.66), 0 0 0 4px rgba(245, 158, 11, 0.25)',
          }}
        />
      ) : (
        <div className="pointer-events-none fixed inset-0 bg-slate-950/65" />
      )}

      {/* Floating Driver-style Popover */}
      <div
        className="fixed z-[101] rounded-xl border border-[var(--border-strong)] bg-[var(--bg-panel)] p-4 shadow-2xl transition-all duration-300 ease-out"
        style={popoverStyle}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-2 flex items-start justify-between gap-2">
          <div className="space-y-0.5">
            <div className="font-mono text-[10px] font-semibold uppercase tracking-wider text-[var(--accent)]">
              {isZh ? `新手指引 · ${index + 1} / ${steps.length}` : `Tour · ${index + 1} / ${steps.length}`}
            </div>
            <h3 className="text-sm font-semibold text-[var(--ink-primary)]">
              {isZh ? current.titleZh : current.titleEn}
            </h3>
          </div>
          <button
            type="button"
            onClick={() => onClose(true)}
            title={isZh ? '跳过指引' : 'Skip tour'}
            className="rounded p-1 text-[var(--ink-muted)] hover:bg-[var(--bg-panel-elevated)] hover:text-[var(--ink-primary)]"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>

        <p className="text-xs leading-relaxed text-[var(--ink-secondary)]">
          {isZh ? current.descZh : current.descEn}
        </p>

        {/* Progress dots + controls */}
        <div className="mt-4 flex items-center justify-between gap-2 border-t border-[var(--border-hairline)] pt-3">
          <div className="flex items-center gap-1.5">
            {steps.map((s, i) => (
              <button
                key={s.id}
                type="button"
                aria-label={`Step ${i + 1}`}
                onClick={() => setIndex(i)}
                className={`h-1.5 rounded-full transition-all ${
                  i === index
                    ? 'w-4 bg-[var(--accent)]'
                    : i < index
                      ? 'w-1.5 bg-[#10B981]'
                      : 'w-1.5 bg-[var(--border-strong)]'
                }`}
              />
            ))}
          </div>

          <div className="flex items-center gap-1.5 text-xs">
            {index > 0 ? (
              <button
                type="button"
                onClick={() => setIndex((i) => Math.max(0, i - 1))}
                className="inline-flex items-center gap-1 rounded border border-[var(--border-strong)] bg-[var(--bg-panel-elevated)] px-2.5 py-1 text-[11px] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
              >
                <ArrowLeft className="h-3 w-3" />
                {isZh ? '上一步' : 'Back'}
              </button>
            ) : (
              <button
                type="button"
                onClick={() => onClose(true)}
                className="px-2 py-1 text-[11px] text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
              >
                {isZh ? '跳过' : 'Skip'}
              </button>
            )}

            {index < steps.length - 1 ? (
              <button
                type="button"
                onClick={() => setIndex((i) => Math.min(steps.length - 1, i + 1))}
                className="inline-flex items-center gap-1 rounded bg-[var(--accent)] px-3 py-1 text-[11px] font-semibold text-[var(--accent-ink)] hover:bg-[var(--accent-hover)]"
              >
                {isZh ? '下一步' : 'Next'}
                <ArrowRight className="h-3 w-3" />
              </button>
            ) : (
              <button
                type="button"
                onClick={() => onClose(true)}
                className="inline-flex items-center gap-1 rounded bg-[var(--accent)] px-3 py-1 text-[11px] font-semibold text-[var(--accent-ink)] hover:bg-[var(--accent-hover)]"
              >
                <Check className="h-3 w-3" />
                {isZh ? '完成' : 'Done'}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
