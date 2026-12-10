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
        titleZh: '1. 把你的电脑或服务器接进来',
        titleEn: '1. Connect Any PC or Server',
        descZh: isDesktop
          ? '想接入当前这台电脑，打开后点一下「一键接入本机」即可；要接入远程显卡机或 VPS，不用懂 Tailscale 也能按提示选，直接复制 AI 提示词让你的编程助手替你装好。'
          : '把家里的显卡机、云服务器（Linux / Windows / Mac）接进来。不懂内网穿透也能按引导选，注册后直接复制一条提示词发给你的 AI 助手就会帮你自动装好并上线。',
        descEn: isDesktop
          ? 'Click "Connect This PC" for 1-click setup on this computer, or pick a remote server / GPU box and copy the AI prompt to let your coding agent install it.'
          : 'Register your GPU PC or cloud servers here. Just copy the generated AI prompt into Cursor / Claude Code and let your agent finish the setup.',
        preferredSide: 'bottom',
      },
      {
        id: 'authorize-ai',
        selector: '[data-tour="authorize-ai"]',
        titleZh: '2. 让 AI 助手接管繁琐运维',
        titleEn: '2. Connect Your AI Coding Agent',
        descZh: isDesktop
          ? '想让 Claude Code / Cursor 帮你部署服务、看日志或调用另一台机器的显卡？点这里可以直接一键装好 CLI + 全局 Skill + 本机配置，也可以复制 MCP 配置或 AI 指引。'
          : '想让 Claude Code / Cursor 帮你看端口、部署服务或调度另一台电脑的显卡？点这里复制 MCP 配置或一键安装命令给 AI 即可。',
        descEn: isDesktop
          ? 'Set up CLI + global Agent Skill + local config in one click, or copy MCP JSON so Claude Code / Cursor can inspect ports, deploy apps, and use remote GPUs.'
          : 'Copy MCP JSON, one-line installer, or AGENTS.md instructions so Claude Code / Cursor can safely operate your machines.',
        preferredSide: 'bottom',
      },
      ...(isDesktop
        ? [
            {
              id: 'mode-switch',
              selector: '[data-tour="mode-switch"]',
              titleZh: '3. 本机 / 云端随时切（也可同时跑）',
              titleEn: '3. Local / Cloud Workspace Switch',
              descZh: isLocalMode
                ? '当前为本机模式（免登录、只管自己电脑，不依赖任何服务器）。点这里可随时切到云端控制面管多台机器；默认还会保持本机后端在后台并行运行，秒切不掉线。'
                : '当前为云端模式（统一管所有服务器和电脑）。点这里或系统托盘可随时切回本机模式；默认本机与云端双工作区同时保活。',
              descEn: isLocalMode
                ? 'Currently in Local Mode (zero login, single-PC data stays local). Switch to your Cloud control plane anytime — by default both stay alive in parallel.'
                : 'Currently in Cloud Mode (fleet-wide view). Switch back to Local Mode anytime via this toggle or the tray menu.',
              preferredSide: 'bottom' as const,
            },
          ]
        : []),
      {
        id: 'nav-services',
        selector: '[data-tour="nav-services"]',
        titleZh: isDesktop ? '4. 一键托管服务（挂了自动重启）' : '3. Managed Services & Self-Healing',
        titleEn: isDesktop ? '4. Managed Services & Self-Healing' : '3. Managed Services & Self-Healing',
        descZh:
          '不管是 Python / Node 脚本、Docker 还是 Windows 服务都能统一看护。打开「异常自愈」，服务崩了会在目标机器本地自动拉起，并通知你。',
        descEn:
          'Supervise Python/Node scripts, Docker, Compose, systemd, and Windows services with local auto-recovery when an app crashes.',
        preferredSide: 'right',
      },
      {
        id: 'nav-vault',
        selector: '[data-tour="nav-vault"]',
        titleZh: isDesktop ? '5. 加密密码本（告别明文 .env）' : '4. Encrypted Vault (No Plaintext .env)',
        titleEn: isDesktop ? '5. Encrypted Vault (No Plaintext .env)' : '4. Encrypted Vault (No Plaintext .env)',
        descZh:
          '把 API Key 和数据库密码存在这里（AES-256-GCM 加密）。跑服务时只按名字注入环境变量，AI 助手可以帮你跑起服务，但永远看不到密码明文。',
        descEn:
          'Store API keys and database passwords encrypted with AES-256-GCM. AI agents can inject secrets by reference without ever reading plaintext.',
        preferredSide: 'right',
      },
      {
        id: 'nav-settings',
        selector: '[data-tour="nav-settings"]',
        titleZh: isDesktop ? '6. 一键安装 CLI/Skill 与检查更新' : '5. One-Click Installers & Settings',
        titleEn: isDesktop ? '6. One-Click Setup & Updates' : '5. One-Click Setup & Updates',
        descZh: isDesktop
          ? '在这里可以点一键按钮安装本机 CLI + 全局 Agent Skill + 绑定配置，管理双工作区并行开关、主题语言与检查更新。'
          : '在这里可以一键复制 CLI & Skill 安装命令、切换主题语言，或随时重播本引导。',
        descEn: isDesktop
          ? 'Run one-click setup for CLI, global Agent Skill, and config, manage dual-workspace settings, theme, language, and updates.'
          : 'Copy one-line CLI & Agent Skill installers, switch theme/language, or replay this tour anytime.',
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
