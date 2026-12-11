import React from 'react';
import { Download, ExternalLink, MoreVertical, PlusSquare, Share, Smartphone, X } from 'lucide-react';
import type { Locale } from '../i18n.ts';

export interface PwaPlatformInfo {
  isIos: boolean;
  isAndroid: boolean;
  isInAppBrowser: boolean;
  isIosSafari: boolean;
  isMobile: boolean;
}

/** Detect mobile/iOS/Android/in-app browser environment for tailored PWA install guidance. */
export function detectPwaPlatform(): PwaPlatformInfo {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  const platform = typeof navigator !== 'undefined' ? navigator.platform : '';
  const maxTouch = typeof navigator !== 'undefined' ? navigator.maxTouchPoints : 0;

  const isIos =
    /iPhone|iPad|iPod/i.test(ua) ||
    (platform === 'MacIntel' && maxTouch > 1);
  const isAndroid = /Android/i.test(ua);
  const isInAppBrowser = /MicroMessenger|QQ\/|Weibo|DingTalk|Lark|Feishu/i.test(ua);
  const isIosSafari =
    isIos &&
    /Safari/i.test(ua) &&
    !/CriOS|FxiOS|EdgiOS|OPiOS|DuckDuckGo/i.test(ua) &&
    !isInAppBrowser;
  const isNarrow =
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(max-width: 767px)').matches
      : false;

  return {
    isIos,
    isAndroid,
    isInAppBrowser,
    isIosSafari,
    isMobile: isIos || isAndroid || isNarrow,
  };
}

interface PwaInstallBannerProps {
  locale: Locale;
  platformInfo: PwaPlatformInfo;
  hasNativePrompt: boolean;
  onInstallClick: () => void;
  onDismiss: () => void;
  className?: string;
}

export function PwaInstallBanner({
  locale,
  platformInfo,
  hasNativePrompt,
  onInstallClick,
  onDismiss,
  className = '',
}: PwaInstallBannerProps) {
  const isZh = locale === 'zh';

  let title = isZh ? '安装 Tarmac 到手机桌面' : 'Install Tarmac App';
  let subtitle = '';
  let ctaLabel = isZh ? '安装应用' : 'Install';

  if (platformInfo.isInAppBrowser) {
    title = isZh ? '在系统浏览器中安装 Tarmac 应用' : 'Open in System Browser to Install';
    subtitle = isZh
      ? '请点右上角 ⋯ →「在浏览器中打开」，即可一键添加到主屏幕。'
      : 'Tap ⋯ and choose "Open in Safari / Browser" to install Tarmac to your home screen.';
    ctaLabel = isZh ? '查看步骤' : 'Guide';
  } else if (hasNativePrompt) {
    title = isZh ? '将 Tarmac 安装为独立应用' : 'Install Tarmac Control Plane';
    subtitle = isZh
      ? '全屏固定导航体验，直接从手机桌面秒开管理多台设备与告警。'
      : 'Launch full-screen from your home screen with offline shell caching.';
    ctaLabel = isZh ? '立即安装' : 'Install Now';
  } else if (platformInfo.isIos) {
    title = isZh ? '添加到 iPhone / iPad 主屏幕' : 'Add Tarmac to Home Screen';
    subtitle = platformInfo.isIosSafari
      ? isZh
        ? '点底部分享按钮，再选「添加到主屏幕」，获得全屏 App 体验。'
        : 'Tap Share below, then "Add to Home Screen" for a native app experience.'
      : isZh
        ? '请使用 Safari 打开后添加到主屏幕，体验最佳全屏界面。'
        : 'Open in Safari and choose "Add to Home Screen".';
    ctaLabel = isZh ? '如何添加' : 'How To';
  } else {
    title = isZh ? '添加到主屏幕 · 独立 App 体验' : 'Install Tarmac as an App';
    subtitle = isZh
      ? '支持手机与桌面浏览器一键安装，全屏使用无地址栏遮挡。'
      : 'Install from your browser menu for standalone app launch and fixed navigation.';
    ctaLabel = isZh ? '安装指引' : 'Install Guide';
  }

  return (
    <div
      data-testid="pwa-install-banner"
      className={`flex items-center justify-between gap-2.5 border border-[#F59E0B]/35 bg-[var(--accent-soft)] px-3 py-2 text-xs ${className}`}
    >
      <div className="flex min-w-0 items-center gap-2.5">
        <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded border border-[#F59E0B]/40 bg-[var(--bg-panel)] text-[var(--accent)]">
          <Smartphone className="h-3.5 w-3.5" />
        </div>
        <div className="min-w-0">
          <div className="truncate font-semibold text-[var(--ink-primary)]">{title}</div>
          <div className="truncate text-[11px] text-[var(--ink-secondary)]">{subtitle}</div>
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        <button
          type="button"
          onClick={onInstallClick}
          className="inline-flex items-center gap-1 rounded bg-[var(--accent)] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--accent-ink)] hover:bg-[var(--accent-hover)]"
        >
          <Download className="h-3 w-3" />
          {ctaLabel}
        </button>
        <button
          type="button"
          aria-label={isZh ? '关闭安装提示' : 'Dismiss install prompt'}
          onClick={onDismiss}
          className="rounded p-1 text-[var(--ink-muted)] hover:bg-[var(--bg-panel)] hover:text-[var(--ink-primary)]"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  );
}

interface PwaInstallModalProps {
  locale: Locale;
  platformInfo: PwaPlatformInfo;
  hasNativePrompt: boolean;
  onNativeInstall: () => void;
  onClose: () => void;
}

export function PwaInstallModal({
  locale,
  platformInfo,
  hasNativePrompt,
  onNativeInstall,
  onClose,
}: PwaInstallModalProps) {
  const isZh = locale === 'zh';

  return (
    <div
      data-testid="pwa-install-modal"
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/70 p-0 backdrop-blur-[2px] sm:items-center sm:p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="safe-bottom w-full max-w-md rounded-t-2xl border border-[var(--border-strong)] bg-[var(--bg-panel)] p-5 text-xs shadow-2xl sm:rounded-lg">
        <div className="mb-3 flex items-center justify-between">
          <div className="flex items-center gap-2 text-sm font-semibold text-[var(--ink-primary)]">
            <Smartphone className="h-4 w-4 text-[var(--accent)]" />
            {isZh ? '安装 Tarmac 到手机 / 桌面 (PWA)' : 'Install Tarmac App (PWA)'}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 text-[var(--ink-secondary)] hover:bg-[var(--bg-panel-elevated)] hover:text-[var(--ink-primary)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-3 leading-relaxed text-[var(--ink-secondary)]">
          {platformInfo.isInAppBrowser ? (
            <div className="rounded-lg border border-[#F59E0B]/40 bg-[var(--accent-soft)] p-3 text-[var(--accent-text)]">
              <div className="mb-1 flex items-center gap-1.5 font-semibold">
                <ExternalLink className="h-3.5 w-3.5" />
                {isZh ? '当前处于微信/内置浏览器' : 'In-App Browser Detected'}
              </div>
              <p>
                {isZh
                  ? '内置浏览器不支持直接安装 PWA。请点击右上角 ⋯ 菜单，选择「在默认浏览器 / Safari 中打开」，再按下面步骤添加到主屏幕。'
                  : 'Built-in browsers block PWA installation. Tap ⋯ and choose "Open in Safari / Chrome" first.'}
              </p>
            </div>
          ) : null}

          {hasNativePrompt ? (
            <div className="rounded-lg border border-[#10B981]/40 bg-[#10B981]/10 p-3">
              <div className="mb-2 font-semibold text-[var(--ink-primary)]">
                {isZh ? '当前浏览器支持一键直接安装' : 'Direct One-Tap Install Ready'}
              </div>
              <button
                type="button"
                onClick={onNativeInstall}
                className="inline-flex w-full items-center justify-center gap-1.5 rounded bg-[var(--accent)] py-2 text-xs font-semibold text-[var(--accent-ink)] hover:bg-[var(--accent-hover)]"
              >
                <Download className="h-3.5 w-3.5" />
                {isZh ? '立即弹出系统安装确认' : 'Install Tarmac Now'}
              </button>
            </div>
          ) : null}

          <div
            className={`rounded-lg border p-3 ${
              platformInfo.isIos
                ? 'border-[#F59E0B]/50 bg-[var(--accent-soft)]/50'
                : 'border-[var(--border-hairline)] bg-[var(--bg-apron)]'
            }`}
          >
            <div className="mb-1.5 flex items-center justify-between font-semibold text-[var(--ink-primary)]">
              <span>iPhone / iPad (Safari)</span>
              {platformInfo.isIos ? (
                <span className="rounded bg-[var(--accent)] px-1.5 py-0.5 font-mono text-[9px] text-[var(--accent-ink)]">
                  {isZh ? '当前设备' : 'YOUR DEVICE'}
                </span>
              ) : null}
            </div>
            <ol className="space-y-1.5 text-[11px]">
              <li className="flex items-center gap-1.5">
                <Share className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                {isZh ? '1. 点击 Safari 底部工具栏的「分享」图标' : '1. Tap the Share icon at the bottom of Safari'}
              </li>
              <li className="flex items-center gap-1.5">
                <PlusSquare className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                {isZh ? '2. 向下滑动并选择「添加到主屏幕」' : '2. Scroll down and tap "Add to Home Screen"'}
              </li>
              <li>{isZh ? '3. 点击右上角「添加」，之后从桌面图标全屏启动' : '3. Tap "Add" and launch Tarmac full-screen'}</li>
            </ol>
          </div>

          <div
            className={`rounded-lg border p-3 ${
              platformInfo.isAndroid
                ? 'border-[#F59E0B]/50 bg-[var(--accent-soft)]/50'
                : 'border-[var(--border-hairline)] bg-[var(--bg-apron)]'
            }`}
          >
            <div className="mb-1.5 flex items-center justify-between font-semibold text-[var(--ink-primary)]">
              <span>Android (Chrome / Edge)</span>
              {platformInfo.isAndroid ? (
                <span className="rounded bg-[var(--accent)] px-1.5 py-0.5 font-mono text-[9px] text-[var(--accent-ink)]">
                  {isZh ? '当前设备' : 'YOUR DEVICE'}
                </span>
              ) : null}
            </div>
            <p className="flex items-center gap-1.5 text-[11px]">
              <MoreVertical className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
              {isZh
                ? '点击浏览器右上角 ⋮ 菜单 → 选择「安装应用」或「添加到主屏幕」。'
                : 'Tap browser menu (⋮) → select "Install app" or "Add to Home screen".'}
            </p>
          </div>

          <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-apron)] p-3">
            <div className="mb-1 font-semibold text-[var(--ink-primary)]">
              {isZh ? '桌面端 Edge / Chrome' : 'Desktop Edge / Chrome'}
            </div>
            <p className="text-[11px]">
              {isZh
                ? '点击浏览器地址栏右侧的「安装 Tarmac」图标，或菜单 → 应用 → 将此站点安装为应用。'
                : 'Click the Install icon in the address bar, or open menu → Apps → Install this site as an app.'}
            </p>
          </div>
        </div>

        <div className="mt-4 flex justify-end">
          <button
            type="button"
            onClick={onClose}
            className="w-full rounded bg-[var(--accent)] px-4 py-2 font-semibold text-[var(--accent-ink)] sm:w-auto"
          >
            {isZh ? '知道了' : 'Got it'}
          </button>
        </div>
      </div>
    </div>
  );
}
