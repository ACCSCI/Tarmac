import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  Bell,
  Box,
  Clock,
  Download,
  Eye,
  EyeOff,
  FileText,
  Globe,
  KeyRound,
  Lock,
  LogOut,
  Mail,
  Moon,
  Plus,
  RefreshCw,
  Server,
  Shield,
  Sun,
  Terminal,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import type { PerformanceProfile, ServiceRunner } from '@tarmac/shared';
import {
  clearStoredAuth,
  formatBytes,
  formatRelativeTime,
  getStoredAuth,
  saveStoredAuth,
  TarmacApi,
  type AlertEventRecord,
  type AuditLogRecord,
  type DeviceRecord,
  type OverviewResponse,
  type SecretMeta,
  type ServiceRecord,
  type TaskRecord,
  type TokenMeta,
  type UserAccountRecord,
  type UserRole,
  type WhoamiResponse,
} from './api.ts';
import { MetricBar, StatusBadge, ToggleSwitch } from './components/Primitives.tsx';
import { IssueTokenModal } from './components/IssueTokenModal.tsx';
import { AddDeviceModal } from './components/AddDeviceModal.tsx';
import { AuthorizeDeviceView } from './components/AuthorizeDeviceView.tsx';
import { createTarmacAuthClient } from './authClient.ts';
import { getCopy, getInitialLocale, saveLocale, type Locale } from './i18n.ts';

type NavTab = 'overview' | 'devices' | 'services' | 'tasks' | 'vault' | 'tokens' | 'users' | 'alerts' | 'audit';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

export function App() {
  const stored = useMemo(() => getStoredAuth(), []);
  const [baseUrl, setBaseUrl] = useState(stored.baseUrl);
  const [token, setToken] = useState(stored.token);
  const [loginMode, setLoginMode] = useState<'email' | 'token'>('email');
  const [emailInput, setEmailInput] = useState('');
  const [otpInput, setOtpInput] = useState('');
  const [otpSentTo, setOtpSentTo] = useState<string | null>(null);
  const [setupInitialized, setSetupInitialized] = useState<boolean | null>(null);
  const [whoami, setWhoami] = useState<WhoamiResponse | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);
  const [connecting, setConnecting] = useState(false);

  const [tab, setTab] = useState<NavTab>('overview');
  const [overview, setOverview] = useState<OverviewResponse | null>(null);
  const [devices, setDevices] = useState<DeviceRecord[]>([]);
  const [services, setServices] = useState<ServiceRecord[]>([]);
  const [tasks, setTasks] = useState<TaskRecord[]>([]);
  const [secrets, setSecrets] = useState<SecretMeta[]>([]);
  const [tokens, setTokens] = useState<TokenMeta[]>([]);
  const [users, setUsers] = useState<UserAccountRecord[]>([]);
  const [alerts, setAlerts] = useState<AlertEventRecord[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLogRecord[]>([]);
  const [newUser, setNewUser] = useState<{ email: string; role: UserRole }>({ email: '', role: 'admin' });
  const [loading, setLoading] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [theme, setTheme] = useState<'dark' | 'light'>(() => {
    const attr = document.documentElement.getAttribute('data-theme');
    return attr === 'light' ? 'light' : 'dark';
  });
  const [locale, setLocale] = useState<Locale>(() => getInitialLocale());
  const t = useMemo(() => getCopy(locale), [locale]);
  const [installPrompt, setInstallPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [isStandalone, setIsStandalone] = useState<boolean>(() =>
    window.matchMedia('(display-mode: standalone)').matches ||
    (window.navigator as unknown as { standalone?: boolean }).standalone === true,
  );
  const [showInstallHelp, setShowInstallHelp] = useState(false);

  useEffect(() => {
    const onBeforeInstall = (e: Event) => {
      e.preventDefault();
      setInstallPrompt(e as BeforeInstallPromptEvent);
    };
    const onInstalled = () => {
      setInstallPrompt(null);
      setIsStandalone(true);
      setShowInstallHelp(false);
    };
    window.addEventListener('beforeinstallprompt', onBeforeInstall);
    window.addEventListener('appinstalled', onInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', onBeforeInstall);
      window.removeEventListener('appinstalled', onInstalled);
    };
  }, []);

  const handleInstallClick = async () => {
    if (installPrompt) {
      await installPrompt.prompt();
      const choice = await installPrompt.userChoice;
      if (choice.outcome === 'accepted') {
        setInstallPrompt(null);
        setIsStandalone(true);
      }
      return;
    }
    setShowInstallHelp(true);
  };

  const toggleLocale = () => {
    const next: Locale = locale === 'zh' ? 'en' : 'zh';
    setLocale(next);
    saveLocale(next);
  };

  const toggleTheme = () => {
    const next = theme === 'dark' ? 'light' : 'dark';
    setTheme(next);
    document.documentElement.setAttribute('data-theme', next);
    localStorage.setItem('tarmac_theme', next);
  };

  const [showIssueToken, setShowIssueToken] = useState(false);
  const [showAddDevice, setShowAddDevice] = useState(false);
  const [authorizeCode, setAuthorizeCode] = useState<string | null>(() => {
    if (window.location.pathname === '/authorize') {
      return new URLSearchParams(window.location.search).get('code');
    }
    return null;
  });
  const [revealedSecrets, setRevealedSecrets] = useState<Record<string, string>>({});

  // Quick inline forms
  const [newSecret, setNewSecret] = useState({ key: '', value: '', scope: 'global', description: '' });
  const [newService, setNewService] = useState({
    deviceId: '',
    name: '',
    runner: 'process' as ServiceRunner,
    command: '',
    autoRecover: true,
    alertOnDown: true,
  });
  const [newTask, setNewTask] = useState({
    deviceId: '',
    name: '',
    command: '',
    scheduleCron: '',
  });

  const api = useMemo(() => new TarmacApi(baseUrl, token), [baseUrl, token]);
  const authClient = useMemo(() => createTarmacAuthClient(baseUrl), [baseUrl]);

  const notify = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast((curr) => (curr === msg ? null : curr)), 2800);
  };

  const refreshAll = useCallback(async () => {
    if (!api) return;
    setLoading(true);
    try {
      const [ov, devRes, svcRes, taskRes, secRes, alertRes, audRes, userRes] = await Promise.all([
        api.overview(),
        api.listDevices(),
        api.listServices(),
        api.listTasks().catch(() => ({ tasks: [] })),
        api.listSecrets().catch(() => ({ secrets: [] })),
        api.listAlerts(50).catch(() => ({ alerts: [] })),
        api.listAudit(60).catch(() => ({ logs: [] })),
        api.listUsers().catch(() => ({ users: [] })),
      ]);
      setOverview(ov);
      setDevices(devRes.devices);
      setServices(svcRes.services);
      setTasks(taskRes.tasks);
      setSecrets(secRes.secrets);
      setAlerts(alertRes.alerts);
      setAuditLogs(audRes.logs);
      setUsers(userRes.users);
      if (whoami?.scope.isFullAdmin || whoami?.scope.actions.includes('admin')) {
        const tokRes = await api.listTokens().catch(() => ({ tokens: [] }));
        setTokens(tokRes.tokens);
      }
      if (!newService.deviceId && devRes.devices[0]) {
        setNewService((s) => ({ ...s, deviceId: devRes.devices[0]!.id }));
      }
      if (!newTask.deviceId && devRes.devices[0]) {
        setNewTask((t) => ({ ...t, deviceId: devRes.devices[0]!.id }));
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Refresh failed');
    } finally {
      setLoading(false);
    }
  }, [api, whoami, newService.deviceId]);

  const verifyConnection = useCallback(
    async (urlToUse: string, tokenToUse: string, silent = false) => {
      if (!silent) {
        setConnecting(true);
        setAuthError(null);
      }
      try {
        const cleanUrl = urlToUse.replace(/\/+$/, '');
        const client = new TarmacApi(cleanUrl, tokenToUse.trim());
        const me = await client.whoami();
        saveStoredAuth(cleanUrl, tokenToUse);
        setBaseUrl(cleanUrl);
        setToken(tokenToUse.trim());
        setWhoami(me);
      } catch (err) {
        setWhoami(null);
        if (!silent) {
          setAuthError(err instanceof Error ? err.message : 'Connection failed');
        }
      } finally {
        if (!silent) setConnecting(false);
      }
    },
    [],
  );

  useEffect(() => {
    void (async () => {
      try {
        const client = new TarmacApi(stored.baseUrl.replace(/\/+$/, ''), '');
        const status = await client.setupStatus();
        setSetupInitialized(status.initialized);
        if (status.initialized) {
          await verifyConnection(stored.baseUrl, stored.token, true);
        }
      } catch {
        setSetupInitialized(true);
        await verifyConnection(stored.baseUrl, stored.token, true);
      }
    })();
  }, [stored.baseUrl, stored.token, verifyConnection]);

  const handleSendOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    const targetEmail = emailInput.trim();
    if (!targetEmail) return;
    setConnecting(true);
    setAuthError(null);
    try {
      const client = createTarmacAuthClient(baseUrl);
      const res = await client.emailOtp.sendVerificationOtp({
        email: targetEmail,
        type: 'sign-in',
      });
      if (res.error) {
        throw new Error(res.error.message || 'Failed to send verification code');
      }
      setOtpSentTo(targetEmail);
      setOtpInput('');
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Failed to send verification code');
    } finally {
      setConnecting(false);
    }
  };

  const handleVerifyOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!otpSentTo || !otpInput.trim()) return;
    setConnecting(true);
    setAuthError(null);
    try {
      const client = createTarmacAuthClient(baseUrl);
      const res = await client.signIn.emailOtp({
        email: otpSentTo,
        otp: otpInput.trim(),
      });
      if (res.error) {
        throw new Error(res.error.message || 'Invalid verification code');
      }
      clearStoredAuth();
      setToken('');
      setSetupInitialized(true);
      await verifyConnection(baseUrl, '', false);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Verification failed');
    } finally {
      setConnecting(false);
    }
  };

  useEffect(() => {
    if (whoami) {
      void refreshAll();
    }
  }, [whoami, refreshAll]);

  const installHelpModal = showInstallHelp ? (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-[2px]">
      <div className="w-full max-w-md rounded-lg border border-[var(--border-strong)] bg-[var(--bg-panel)] p-5 shadow-2xl text-xs">
        <div className="mb-3 flex items-center justify-between">
          <div className="flex items-center gap-2 text-sm font-semibold">
            <Download className="h-4 w-4 text-[var(--accent)]" />
            {locale === 'zh' ? '安装 Tarmac 为独立应用（PWA）' : 'Install Tarmac as a Standalone App'}
          </div>
          <button onClick={() => setShowInstallHelp(false)} className="text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]">
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="space-y-2.5 text-[var(--ink-secondary)] leading-relaxed">
          {locale === 'zh' ? (
            <>
              <p>• <strong>Edge / Chrome 桌面端</strong>：点击浏览器地址栏最右侧的「安装 Tarmac」图标，或在菜单选择「应用 → 将此站点安装为应用」。</p>
              <p>• <strong>iOS Safari</strong>：点击底部「分享」按钮 → 选择「添加到主屏幕」。</p>
              <p>• <strong>Android Chrome</strong>：点击右上角菜单 → 选择「安装应用 / 添加到主屏幕」。</p>
            </>
          ) : (
            <>
              <p>• <strong>Edge / Chrome Desktop</strong>: Click the Install icon on the right side of the address bar, or open menu → Apps → Install this site as an app.</p>
              <p>• <strong>iOS Safari</strong>: Tap Share → Add to Home Screen.</p>
              <p>• <strong>Android Chrome</strong>: Tap menu → Install app / Add to Home screen.</p>
            </>
          )}
        </div>
        <div className="mt-4 flex justify-end">
          <button
            onClick={() => setShowInstallHelp(false)}
            className="rounded bg-[var(--accent)] px-4 py-1.5 font-semibold text-[var(--accent-ink)]"
          >
            {locale === 'zh' ? '知道了' : 'Got it'}
          </button>
        </div>
      </div>
    </div>
  ) : null;

  if (!whoami) {
    const needsSetup = setupInitialized === false;
    return (
      <div className="apron-grid relative flex min-h-screen items-center justify-center p-6">
        <div className="fixed top-4 right-4 flex items-center gap-2">
          {!isStandalone ? (
            <button
              type="button"
              onClick={() => void handleInstallClick()}
              className="inline-flex items-center gap-1.5 rounded border border-[#F59E0B]/40 bg-[var(--accent-soft)] px-2.5 py-1.5 text-xs font-medium text-[var(--accent-text)] shadow-sm hover:border-[#F59E0B]"
            >
              <Download className="h-3.5 w-3.5" />
              {locale === 'zh' ? '安装应用' : 'Install App'}
            </button>
          ) : null}
          <button
            type="button"
            onClick={toggleLocale}
            className="inline-flex items-center gap-1.5 rounded border border-[var(--border-hairline)] bg-[var(--bg-panel)] px-2.5 py-1.5 text-xs text-[var(--ink-secondary)] shadow-sm hover:border-[var(--border-strong)] hover:text-[var(--ink-primary)]"
          >
            <Globe className="h-3.5 w-3.5" />
            {locale === 'zh' ? 'EN' : '中文'}
          </button>
          <button
            type="button"
            onClick={toggleTheme}
            title={theme === 'dark' ? t.light : t.dark}
            className="inline-flex items-center gap-1.5 rounded border border-[var(--border-hairline)] bg-[var(--bg-panel)] px-2.5 py-1.5 text-xs text-[var(--ink-secondary)] shadow-sm hover:border-[var(--border-strong)] hover:text-[var(--ink-primary)]"
          >
            {theme === 'dark' ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
            {theme === 'dark' ? t.light : t.dark}
          </button>
        </div>
        <div className="w-full max-w-md rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-panel)] p-6 shadow-2xl">
          <div className="mb-5 flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded border border-[#F59E0B]/40 bg-[var(--accent-soft)] font-mono text-sm font-bold text-[var(--accent)]">
              TM
            </div>
            <div>
              <h1 className="text-base font-semibold tracking-tight">
                {needsSetup ? t.setupTitle : 'Tarmac Control Plane'}
              </h1>
              <p className="text-xs text-[var(--ink-secondary)]">
                {needsSetup ? t.setupSub : t.brandSub}
              </p>
            </div>
          </div>

          {needsSetup ? (
            <div className="mb-4 rounded border border-[#F59E0B]/35 bg-[var(--accent-soft)] p-3 text-xs text-[var(--accent-text)]">
              {t.setupBanner}
            </div>
          ) : (
            <div className="mb-4 grid grid-cols-2 rounded border border-[var(--border-hairline)] bg-[var(--bg-apron)] p-1 text-xs">
              <button
                type="button"
                onClick={() => {
                  setLoginMode('email');
                  setAuthError(null);
                }}
                className={`inline-flex items-center justify-center gap-1.5 rounded py-1.5 font-medium transition-colors ${
                  loginMode === 'email'
                    ? 'bg-[var(--bg-panel)] text-[var(--ink-primary)] shadow-sm'
                    : 'text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
                }`}
              >
                <Mail className="h-3.5 w-3.5" />
                {t.tabEmailCode}
              </button>
              <button
                type="button"
                onClick={() => {
                  setLoginMode('token');
                  setAuthError(null);
                }}
                className={`inline-flex items-center justify-center gap-1.5 rounded py-1.5 font-medium transition-colors ${
                  loginMode === 'token'
                    ? 'bg-[var(--bg-panel)] text-[var(--ink-primary)] shadow-sm'
                    : 'text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
                }`}
              >
                <KeyRound className="h-3.5 w-3.5" />
                {t.tabAccessToken}
              </button>
            </div>
          )}

          {authError ? (
            <div className="mb-4 rounded border border-[#EF4444]/40 bg-[#EF4444]/10 p-2.5 text-xs text-[var(--danger-text)]">
              {authError}
            </div>
          ) : null}

          {needsSetup || loginMode === 'email' ? (
            otpSentTo ? (
              <form onSubmit={handleVerifyOtp} className="space-y-4 text-xs">
                <div className="rounded border border-[var(--border-hairline)] bg-[var(--bg-apron)] p-3 text-[var(--ink-secondary)]">
                  {t.otpHintPrefix} <span className="font-mono text-[var(--ink-primary)]">{otpSentTo}</span> {t.otpHintSuffix}
                </div>
                <label className="block space-y-1">
                  <span className="text-[var(--ink-secondary)]">{t.otpLabel}</span>
                  <input
                    required
                    autoFocus
                    inputMode="numeric"
                    maxLength={6}
                    placeholder="123456"
                    value={otpInput}
                    onChange={(e) => setOtpInput(e.target.value)}
                    className="w-full rounded border border-[var(--border-strong)] bg-[var(--bg-apron)] px-3 py-2 text-center font-mono text-base tracking-[0.35em] text-[var(--ink-primary)] focus:border-[#F59E0B] focus:outline-none"
                  />
                </label>
                <button
                  type="submit"
                  disabled={connecting}
                  className="w-full rounded bg-[var(--accent)] py-2 font-semibold text-[var(--accent-ink)] hover:bg-[var(--accent-hover)] disabled:opacity-50"
                >
                  {connecting ? t.verifying : t.verifySignIn}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setOtpSentTo(null);
                    setOtpInput('');
                    setAuthError(null);
                  }}
                  className="w-full py-1 text-center text-[11px] text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
                >
                  {t.changeEmailOrResend}
                </button>
              </form>
            ) : (
              <form onSubmit={handleSendOtp} className="space-y-4 text-xs">
                <label className="block space-y-1">
                  <span className="text-[var(--ink-secondary)]">{t.emailAddress}</span>
                  <input
                    required
                    type="email"
                    autoFocus
                    placeholder="you@example.com"
                    value={emailInput}
                    onChange={(e) => setEmailInput(e.target.value)}
                    className="w-full rounded border border-[var(--border-strong)] bg-[var(--bg-apron)] px-3 py-2 text-[var(--ink-primary)] focus:border-[#F59E0B] focus:outline-none"
                  />
                </label>
                <button
                  type="submit"
                  disabled={connecting}
                  className="w-full rounded bg-[var(--accent)] py-2 font-semibold text-[var(--accent-ink)] hover:bg-[var(--accent-hover)] disabled:opacity-50"
                >
                  {connecting ? t.sendingCode : t.sendCode}
                </button>
              </form>
            )
          ) : (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void verifyConnection(baseUrl, token, false);
              }}
              className="space-y-4 text-xs"
            >
              <label className="block space-y-1">
                <span className="text-[var(--ink-secondary)]">{t.controlPlaneUrl}</span>
                <input
                  placeholder="http://127.0.0.1:8787"
                  value={baseUrl}
                  onChange={(e) => setBaseUrl(e.target.value)}
                  className="w-full rounded border border-[var(--border-strong)] bg-[var(--bg-apron)] px-3 py-2 font-mono text-[var(--ink-primary)] focus:border-[#F59E0B] focus:outline-none"
                />
              </label>

              <label className="block space-y-1">
                <span className="text-[var(--ink-secondary)]">{t.accessTokenLabel}</span>
                <input
                  required
                  type="password"
                  placeholder="tmc_..."
                  value={token}
                  onChange={(e) => setToken(e.target.value)}
                  className="w-full rounded border border-[var(--border-strong)] bg-[var(--bg-apron)] px-3 py-2 font-mono text-[var(--ink-primary)] focus:border-[#F59E0B] focus:outline-none"
                />
              </label>

              <button
                type="submit"
                disabled={connecting}
                className="w-full rounded bg-[var(--accent)] py-2 font-semibold text-[var(--accent-ink)] hover:bg-[var(--accent-hover)] disabled:opacity-50"
              >
                {connecting ? t.connecting : t.signInWithToken}
              </button>
            </form>
          )}
        </div>
        {installHelpModal}
      </div>
    );
  }

  if (authorizeCode) {
    return (
      <AuthorizeDeviceView
        api={api}
        code={authorizeCode}
        locale={locale}
        onDone={() => {
          setAuthorizeCode(null);
          window.history.replaceState({}, '', '/');
        }}
      />
    );
  }

  const navItems: { id: NavTab; label: string; icon: React.ReactNode; badge?: number }[] = [
    { id: 'overview', label: t.nav.overview, icon: <Activity className="h-4 w-4" /> },
    { id: 'devices', label: t.nav.devices, icon: <Server className="h-4 w-4" />, badge: devices.length },
    { id: 'services', label: t.nav.services, icon: <Box className="h-4 w-4" />, badge: services.length },
    { id: 'tasks', label: t.nav.tasks, icon: <Clock className="h-4 w-4" />, badge: tasks.length },
    { id: 'vault', label: t.nav.vault, icon: <Lock className="h-4 w-4" />, badge: secrets.length },
    { id: 'tokens', label: t.nav.tokens, icon: <KeyRound className="h-4 w-4" />, badge: tokens.filter((tk) => !tk.revokedAt).length },
    { id: 'users', label: t.nav.users, icon: <Users className="h-4 w-4" />, badge: users.length },
    { id: 'alerts', label: t.nav.alerts, icon: <Bell className="h-4 w-4" />, badge: alerts.length },
    { id: 'audit', label: t.nav.audit, icon: <FileText className="h-4 w-4" /> },
  ];

  const handleToggleDeviceAlert = async (d: DeviceRecord, next: boolean) => {
    try {
      await api.updateDevice(d.id, { offlineAlert: next });
      setDevices((prev) => prev.map((x) => (x.id === d.id ? { ...x, offlineAlert: next } : x)));
      notify(`${d.name}: offline alert ${next ? 'enabled' : 'disabled'}`);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Update failed');
    }
  };

  const handleChangeDeviceProfile = async (d: DeviceRecord, next: PerformanceProfile) => {
    try {
      await api.updateDevice(d.id, { profile: next });
      setDevices((prev) => prev.map((x) => (x.id === d.id ? { ...x, profile: next } : x)));
      notify(`${d.name}: profile set to ${next}`);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Update failed');
    }
  };

  const handleToggleServiceFlag = async (
    s: ServiceRecord,
    field: 'autoRecover' | 'alertOnDown',
    next: boolean,
  ) => {
    try {
      await api.updateService(s.id, { [field]: next });
      setServices((prev) => prev.map((x) => (x.id === s.id ? { ...x, [field]: next } : x)));
      notify(`${s.name}: ${field} ${next ? 'enabled' : 'disabled'}`);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Update failed');
    }
  };

  const handleUpsertSecret = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await api.upsertSecret({
        key: newSecret.key.trim(),
        value: newSecret.value,
        scope: newSecret.scope.trim() || 'global',
        description: newSecret.description.trim() || undefined,
      });
      setNewSecret({ key: '', value: '', scope: 'global', description: '' });
      notify('Secret encrypted and saved');
      void refreshAll();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to save secret');
    }
  };

  const handleRevealSecret = async (key: string) => {
    if (revealedSecrets[key] !== undefined) {
      setRevealedSecrets((prev) => {
        const copy = { ...prev };
        delete copy[key];
        return copy;
      });
      return;
    }
    try {
      const res = await api.revealSecret(key);
      setRevealedSecrets((prev) => ({ ...prev, [key]: res.value }));
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Reveal denied');
    }
  };

  const handleCreateService = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newService.deviceId) return;
    try {
      await api.createService({
        deviceId: newService.deviceId,
        name: newService.name.trim(),
        runner: newService.runner,
        command: newService.command.trim() || undefined,
        ports: [],
        secretRefs: [],
        env: {},
        autoRecover: newService.autoRecover,
        maxRestarts: 5,
        alertOnDown: newService.alertOnDown,
        healthCheck: { type: 'process', intervalSeconds: 30, timeoutSeconds: 5, failureThreshold: 3 },
      });
      setNewService((s) => ({ ...s, name: '', command: '' }));
      notify('Service registered');
      void refreshAll();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to register service');
    }
  };

  return (
    <div className="flex min-h-screen bg-[var(--bg-apron)] text-[var(--ink-primary)]">
      {/* Left Sidebar */}
      <aside className="flex w-56 shrink-0 flex-col border-r border-[var(--border-hairline)] bg-[var(--bg-sidebar)]">
        <div className="flex items-center gap-2.5 border-b border-[var(--border-hairline)] px-4 py-3.5">
          <div className="flex h-7 w-7 items-center justify-center rounded border border-[#F59E0B]/40 bg-[var(--accent-soft)] font-mono text-xs font-bold text-[var(--accent)]">
            TM
          </div>
          <div className="leading-tight">
            <div className="text-sm font-semibold tracking-tight">TARMAC</div>
            <div className="font-mono text-[10px] text-[var(--ink-muted)]">APRON v0.1</div>
          </div>
        </div>

        <nav className="flex-1 space-y-0.5 p-2.5">
          {navItems.map((item) => {
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                onClick={() => setTab(item.id)}
                className={`flex w-full items-center justify-between rounded px-2.5 py-2 text-xs font-medium transition-colors ${
                  active
                    ? 'bg-[var(--accent-soft)] text-[var(--accent-text)]'
                    : 'text-[var(--ink-secondary)] hover:bg-[var(--bg-panel-elevated)] hover:text-[var(--ink-primary)]'
                }`}
              >
                <span className="flex items-center gap-2.5">
                  <span className={active ? 'text-[var(--accent)]' : 'text-[var(--ink-muted)]'}>{item.icon}</span>
                  {item.label}
                </span>
                {item.badge !== undefined ? (
                  <span className="rounded bg-[var(--bg-panel-elevated)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--ink-secondary)]">
                    {item.badge}
                  </span>
                ) : null}
              </button>
            );
          })}
        </nav>

        <div className="border-t border-[var(--border-hairline)] p-3 text-xs">
          <div className="mb-2 flex items-center justify-between gap-2">
            <span className="truncate font-mono text-[11px] text-[var(--ink-secondary)]">{whoami.name}</span>
            <span className="shrink-0 rounded border border-[#F59E0B]/30 bg-[var(--accent-soft)] px-1.5 py-0.5 font-mono text-[9px] text-[var(--accent-text)]">
              {whoami.role === 'super_admin' ? 'SUPER' : whoami.role === 'viewer' ? 'VIEWER' : 'ADMIN'}
            </span>
          </div>
          <button
            onClick={async () => {
              await authClient.signOut().catch(() => {});
              clearStoredAuth();
              setWhoami(null);
              setToken('');
              setOtpSentTo(null);
            }}
            className="flex w-full items-center justify-center gap-1.5 rounded border border-[var(--border-hairline)] py-1.5 text-[11px] text-[var(--ink-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--ink-primary)]"
          >
            <LogOut className="h-3.5 w-3.5" />
            {t.signOut}
          </button>
        </div>
      </aside>

      {/* Main Content */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Signature Fleet Telemetry Strip */}
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-hairline)] bg-[var(--bg-sidebar)]/95 px-6 py-3">
          <div className="flex flex-wrap items-center gap-5 font-mono text-xs">
            <div className="flex items-center gap-2">
              <span className="h-2 w-2 rounded-full bg-[#10B981]" />
              <span className="text-[var(--ink-secondary)]">{t.strip.online}</span>
              <span className="font-semibold text-[var(--ink-primary)]">{overview?.counts.devicesOnline ?? 0}</span>
            </div>
            <div className="flex items-center gap-2">
              <span className="h-2 w-2 rounded-full bg-[#64748B]" />
              <span className="text-[var(--ink-secondary)]">{t.strip.sleep}</span>
              <span className="font-semibold text-[var(--ink-primary)]">{overview?.counts.devicesSleeping ?? 0}</span>
            </div>
            <div className="flex items-center gap-2">
              <span className="h-2 w-2 rounded-full bg-[#EF4444]" />
              <span className="text-[var(--ink-secondary)]">{t.strip.offline}</span>
              <span className="font-semibold text-[var(--ink-primary)]">{overview?.counts.devicesOffline ?? 0}</span>
            </div>
            <span className="hidden h-3.5 w-px bg-[var(--border-hairline)] sm:inline-block" />
            <div className="hidden items-center gap-2 sm:flex">
              <span className="text-[var(--ink-secondary)]">{t.strip.services}</span>
              <span className="font-semibold text-[var(--ok-text)]">{overview?.counts.servicesHealthy ?? 0}</span>
              <span className="text-[var(--ink-muted)]">/ {overview?.counts.servicesTotal ?? 0}</span>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {!isStandalone ? (
              <button
                type="button"
                onClick={() => void handleInstallClick()}
                className="inline-flex items-center gap-1.5 rounded border border-[#F59E0B]/40 bg-[var(--accent-soft)] px-2.5 py-1.5 text-xs font-medium text-[var(--accent-text)] hover:border-[#F59E0B]"
              >
                <Download className="h-3.5 w-3.5" />
                {locale === 'zh' ? '安装应用' : 'Install App'}
              </button>
            ) : null}
            <button
              type="button"
              onClick={toggleLocale}
              className="inline-flex items-center gap-1 rounded border border-[var(--border-hairline)] bg-[var(--bg-panel)] px-2.5 py-1.5 text-xs text-[var(--ink-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--ink-primary)]"
            >
              <Globe className="h-3.5 w-3.5" />
              {locale === 'zh' ? 'EN' : '中文'}
            </button>
            <button
              type="button"
              onClick={toggleTheme}
              title={theme === 'dark' ? t.light : t.dark}
              className="inline-flex items-center gap-1.5 rounded border border-[var(--border-hairline)] bg-[var(--bg-panel)] px-2.5 py-1.5 text-xs text-[var(--ink-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--ink-primary)]"
            >
              {theme === 'dark' ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
            </button>
            <button
              onClick={() => void refreshAll()}
              className="inline-flex items-center gap-1.5 rounded border border-[var(--border-hairline)] bg-[var(--bg-panel)] px-2.5 py-1.5 text-xs text-[var(--ink-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--ink-primary)]"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              {t.strip.refresh}
            </button>
            <button
              onClick={() => setShowAddDevice(true)}
              className="inline-flex items-center gap-1.5 rounded border border-[var(--border-strong)] bg-[var(--bg-panel-elevated)] px-3 py-1.5 text-xs font-medium text-[var(--ink-primary)] hover:border-[#4B5563]"
            >
              <Plus className="h-3.5 w-3.5" />
              {t.strip.addDevice}
            </button>
            <button
              onClick={() => setShowIssueToken(true)}
              className="inline-flex items-center gap-1.5 rounded bg-[var(--accent)] px-3 py-1.5 text-xs font-semibold text-[var(--accent-ink)] hover:bg-[var(--accent-hover)]"
            >
              <Terminal className="h-3.5 w-3.5" />
              {t.strip.authorizeAi}
            </button>
          </div>
        </header>

        <main className="flex-1 overflow-y-auto p-6">
          {tab === 'overview' ? (
            <div className="space-y-6">
              <div className="grid grid-cols-1 gap-4 md:grid-cols-4">
                {[
                  { label: t.cards.devices, value: overview?.counts.devicesTotal ?? 0, sub: `${overview?.counts.devicesOnline ?? 0} ${t.cards.onlineNow}` },
                  { label: t.cards.services, value: overview?.counts.servicesTotal ?? 0, sub: `${overview?.counts.servicesUnhealthy ?? 0} ${t.cards.unhealthy}` },
                  { label: t.cards.secrets, value: overview?.counts.secretsTotal ?? 0, sub: t.cards.encrypted },
                  { label: t.cards.tokens, value: overview?.counts.tokensActive ?? 0, sub: t.cards.directAuth },
                ].map((card) => (
                  <div key={card.label} className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-panel)] p-4">
                    <div className="text-xs text-[var(--ink-secondary)]">{card.label}</div>
                    <div className="mt-1.5 font-mono text-2xl font-semibold text-[var(--ink-primary)] tabular-nums">
                      {card.value}
                    </div>
                    <div className="mt-1 text-[11px] text-[var(--ink-muted)]">{card.sub}</div>
                  </div>
                ))}
              </div>

              <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
                <section className="space-y-3 lg:col-span-2">
                  <div className="flex items-center justify-between">
                    <h2 className="text-sm font-semibold">{t.overview.fleetStatus}</h2>
                    <button onClick={() => setTab('devices')} className="text-xs text-[var(--accent)] hover:underline">
                      {t.overview.manageAll}
                    </button>
                  </div>
                  {devices.length === 0 ? (
                    <div className="rounded-lg border border-dashed border-[var(--border-strong)] bg-[var(--bg-panel)]/70 p-8 text-center text-xs text-[var(--ink-secondary)]">
                      {t.overview.emptyDevices}
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      {devices.map((d) => {
                        const primaryDisk = d.metrics?.disks[0];
                        return (
                          <div key={d.id} className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-panel)] p-4 space-y-3">
                            <div className="flex items-start justify-between gap-2">
                              <div>
                                <div className="flex items-center gap-2">
                                  <span className="font-semibold text-sm">{d.name}</span>
                                  <span className="rounded bg-[var(--bg-panel-elevated)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--ink-secondary)]">
                                    {d.os}/{d.arch}
                                  </span>
                                </div>
                                <div className="mt-0.5 font-mono text-[11px] text-[var(--ink-muted)]">
                                  {d.directUrl || d.hostname || d.id}
                                </div>
                                {d.metrics?.hardware ? (
                                  <div className="mt-1 flex flex-wrap gap-x-2 gap-y-0.5 font-mono text-[10px] text-[var(--ink-secondary)]">
                                    {d.metrics.hardware.machineModel ? <span>{d.metrics.hardware.machineModel}</span> : null}
                                    {d.metrics.hardware.cpuModel ? (
                                      <span>
                                        {d.metrics.hardware.cpuModel}
                                        {d.metrics.hardware.cpuCores ? ` (${d.metrics.hardware.cpuCores}C)` : ''}
                                      </span>
                                    ) : null}
                                    {d.metrics.hardware.osPretty ? <span>· {d.metrics.hardware.osPretty}</span> : null}
                                  </div>
                                ) : null}
                              </div>
                              <StatusBadge status={d.status} />
                            </div>
                            <div className="space-y-2">
                              <MetricBar label="CPU" percent={d.metrics?.cpuPercent} />
                              <MetricBar
                                label="RAM"
                                percent={d.metrics?.memoryPercent}
                                detail={d.metrics ? `${formatBytes(d.metrics.memoryUsedBytes)} / ${formatBytes(d.metrics.memoryTotalBytes)}` : undefined}
                              />
                              <MetricBar
                                label={`Disk ${primaryDisk?.mount ?? ''}`}
                                percent={primaryDisk?.usedPercent}
                                warnAt={d.diskAlertPercent}
                                detail={primaryDisk ? `${formatBytes(primaryDisk.freeBytes)} free` : undefined}
                              />
                              {(d.metrics?.gpus ?? []).map((g) => {
                                const vramPct = g.memoryTotalMb > 0 ? (g.memoryUsedMb / g.memoryTotalMb) * 100 : 0;
                                return (
                                  <MetricBar
                                    key={g.index}
                                    label={`GPU ${g.index} · ${g.name}`}
                                    percent={vramPct}
                                    detail={`${g.memoryUsedMb}/${g.memoryTotalMb}MB${g.utilizationPercent != null ? ` · ${g.utilizationPercent}%` : ''}${g.temperatureC != null ? ` · ${g.temperatureC}°C` : ''}`}
                                  />
                                );
                              })}
                            </div>
                            <div className="flex items-center justify-between border-t border-[var(--border-hairline)] pt-2.5 font-mono text-[11px] text-[var(--ink-muted)]">
                              <span>profile: {d.profile}</span>
                              <span>seen {formatRelativeTime(d.lastSeenAt)}</span>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </section>

                <section className="space-y-3">
                  <div className="flex items-center justify-between">
                    <h2 className="text-sm font-semibold">{t.overview.recentAudit}</h2>
                    <button onClick={() => setTab('audit')} className="text-xs text-[var(--accent)] hover:underline">
                      {t.overview.fullLog}
                    </button>
                  </div>
                  <div className="divide-y divide-[var(--border-hairline)] rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-panel)]">
                    {(overview?.recentAudit ?? []).slice(0, 8).map((log) => (
                      <div key={log.id} className="px-3.5 py-2.5 text-xs">
                        <div className="flex items-center justify-between">
                          <span className="font-mono font-medium text-[var(--ink-primary)]">{log.action}</span>
                          <span className="font-mono text-[10px] text-[var(--ink-muted)]">
                            {formatRelativeTime(log.createdAt)}
                          </span>
                        </div>
                        <div className="mt-0.5 flex items-center justify-between text-[11px] text-[var(--ink-secondary)]">
                          <span>{log.tokenName || 'system'} · {log.resourceType}</span>
                          <span className={log.status === 'ok' || log.status === 'success' ? 'text-[var(--ok-text)]' : 'text-[var(--danger-text)]'}>
                            {log.status}
                          </span>
                        </div>
                      </div>
                    ))}
                    {(overview?.recentAudit ?? []).length === 0 ? (
                      <div className="p-4 text-center text-xs text-[var(--ink-muted)]">No audit records yet.</div>
                    ) : null}
                  </div>
                </section>
              </div>
            </div>
          ) : null}

          {tab === 'devices' ? (
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="text-base font-semibold">{t.devices.title}</h2>
                  <p className="text-xs text-[var(--ink-secondary)]">{t.devices.subtitle}</p>
                </div>
                <button
                  onClick={() => setShowAddDevice(true)}
                  className="inline-flex items-center gap-1.5 rounded bg-[var(--accent)] px-3 py-1.5 text-xs font-semibold text-[var(--accent-ink)]"
                >
                  <Plus className="h-3.5 w-3.5" /> {t.devices.registerBtn}
                </button>
              </div>

              <div className="space-y-3">
                {devices.map((d) => (
                  <div key={d.id} className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-panel)] p-4">
                    <div className="flex flex-wrap items-start justify-between gap-4">
                      <div className="space-y-1">
                        <div className="flex items-center gap-2.5">
                          <span className="text-sm font-semibold">{d.name}</span>
                          <StatusBadge status={d.status} />
                          <span className="rounded bg-[var(--bg-panel-elevated)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--ink-secondary)]">
                            {d.os} · {d.arch}
                          </span>
                          <span className="rounded bg-[var(--bg-panel-elevated)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--ink-secondary)]">
                            {d.sleepPolicy}
                          </span>
                        </div>
                        <div className="font-mono text-xs text-[var(--ink-muted)]">
                          ID: {d.id} · Direct: {d.directUrl || 'Not reported'} · Last seen: {formatRelativeTime(d.lastSeenAt)}
                        </div>
                        {d.metrics?.hardware ? (
                          <div className="flex flex-wrap items-center gap-1.5 pt-0.5 font-mono text-[11px] text-[var(--ink-secondary)]">
                            {d.metrics.hardware.machineModel ? (
                              <span className="rounded border border-[var(--border-hairline)] bg-[var(--bg-apron)] px-1.5 py-0.5">
                                {d.metrics.hardware.machineModel}
                              </span>
                            ) : null}
                            {d.metrics.hardware.cpuModel ? (
                              <span className="rounded border border-[var(--border-hairline)] bg-[var(--bg-apron)] px-1.5 py-0.5">
                                {d.metrics.hardware.cpuModel}
                                {d.metrics.hardware.cpuCores ? ` · ${d.metrics.hardware.cpuCores}C` : ''}
                              </span>
                            ) : null}
                            {d.metrics.hardware.osPretty ? (
                              <span className="rounded border border-[var(--border-hairline)] bg-[var(--bg-apron)] px-1.5 py-0.5">
                                {d.metrics.hardware.osPretty}
                              </span>
                            ) : null}
                          </div>
                        ) : null}
                      </div>

                      <div className="flex flex-wrap items-center gap-4">
                        <select
                          value={d.profile}
                          onChange={(e) => void handleChangeDeviceProfile(d, e.target.value as PerformanceProfile)}
                          className="rounded border border-[var(--border-strong)] bg-[var(--bg-apron)] px-2 py-1 font-mono text-xs text-[var(--ink-primary)]"
                        >
                          <option value="eco">profile: eco</option>
                          <option value="standard">profile: standard</option>
                          <option value="full">profile: full</option>
                        </select>
                        <ToggleSwitch
                          checked={d.offlineAlert}
                          onChange={(next) => void handleToggleDeviceAlert(d, next)}
                          label="Offline Alert"
                        />
                        <button
                          onClick={async () => {
                            if (!confirm(`Delete device ${d.name}?`)) return;
                            await api.deleteDevice(d.id);
                            notify(`Deleted ${d.name}`);
                            void refreshAll();
                          }}
                          className="text-[var(--ink-muted)] hover:text-[#EF4444]"
                          title="Delete device"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>
                    </div>

                    <div className="mt-4 grid grid-cols-1 gap-4 border-t border-[var(--border-hairline)] pt-3 md:grid-cols-3">
                      <div className="space-y-2">
                        <MetricBar label="CPU" percent={d.metrics?.cpuPercent} />
                        <MetricBar
                          label="Memory"
                          percent={d.metrics?.memoryPercent}
                          detail={d.metrics ? `${formatBytes(d.metrics.memoryUsedBytes)} / ${formatBytes(d.metrics.memoryTotalBytes)}` : undefined}
                        />
                        {(d.metrics?.gpus ?? []).map((g) => {
                          const vramPct = g.memoryTotalMb > 0 ? (g.memoryUsedMb / g.memoryTotalMb) * 100 : 0;
                          return (
                            <MetricBar
                              key={g.index}
                              label={`GPU ${g.index} (${g.name})`}
                              percent={vramPct}
                              detail={`${g.memoryFreeMb}MB free${g.utilizationPercent != null ? ` · ${g.utilizationPercent}%` : ''}`}
                            />
                          );
                        })}
                      </div>
                      <div className="space-y-1.5 text-xs">
                        <div className="text-[var(--ink-secondary)]">Capabilities & Runtimes</div>
                        <div className="flex flex-wrap gap-1.5">
                          {d.capabilities.filter((c) => c.available).map((c) => (
                            <span
                              key={c.name}
                              className="rounded border border-[var(--border-hairline)] bg-[var(--bg-apron)] px-2 py-0.5 font-mono text-[11px] text-[var(--ink-secondary)]"
                            >
                              {c.name} {c.version ?? ''}
                            </span>
                          ))}
                          {d.capabilities.length === 0 ? <span className="text-[var(--ink-muted)]">Waiting for heartbeat…</span> : null}
                        </div>
                      </div>
                      <div className="space-y-1.5 text-xs">
                        <div className="text-[var(--ink-secondary)]">Listening Ports ({d.ports.length})</div>
                        <div className="flex flex-wrap gap-1.5">
                          {d.ports.slice(0, 12).map((p, idx) => (
                            <span
                              key={`${p.port}-${idx}`}
                              className="rounded border border-[var(--border-hairline)] bg-[var(--bg-apron)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--accent-text)]"
                            >
                              :{p.port}{p.processName ? ` (${p.processName})` : ''}
                            </span>
                          ))}
                          {d.ports.length === 0 ? <span className="text-[var(--ink-muted)]">None scanned</span> : null}
                        </div>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ) : null}

          {tab === 'services' ? (
            <div className="space-y-5">
              <div>
                <h2 className="text-base font-semibold">{t.services.title}</h2>
                <p className="text-xs text-[var(--ink-secondary)]">{t.services.subtitle}</p>
              </div>

              <form
                onSubmit={handleCreateService}
                className="grid grid-cols-1 gap-3 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-panel)] p-4 text-xs md:grid-cols-6"
              >
                <select
                  required
                  value={newService.deviceId}
                  onChange={(e) => setNewService((s) => ({ ...s, deviceId: e.target.value }))}
                  className="rounded border border-[var(--border-strong)] bg-[var(--bg-apron)] px-2.5 py-1.5 text-[var(--ink-primary)]"
                >
                  <option value="">Select Device…</option>
                  {devices.map((d) => (
                    <option key={d.id} value={d.id}>{d.name}</option>
                  ))}
                </select>
                <input
                  required
                  placeholder="Service name"
                  value={newService.name}
                  onChange={(e) => setNewService((s) => ({ ...s, name: e.target.value }))}
                  className="rounded border border-[var(--border-strong)] bg-[var(--bg-apron)] px-2.5 py-1.5 text-[var(--ink-primary)]"
                />
                <select
                  value={newService.runner}
                  onChange={(e) => setNewService((s) => ({ ...s, runner: e.target.value as ServiceRunner }))}
                  className="rounded border border-[var(--border-strong)] bg-[var(--bg-apron)] px-2.5 py-1.5 font-mono text-[var(--ink-primary)]"
                >
                  <option value="process">process</option>
                  <option value="docker">docker</option>
                  <option value="compose">compose</option>
                  <option value="systemd">systemd</option>
                  <option value="winservice">winservice</option>
                </select>
                <input
                  placeholder="Command (e.g. python main.py)"
                  value={newService.command}
                  onChange={(e) => setNewService((s) => ({ ...s, command: e.target.value }))}
                  className="rounded border border-[var(--border-strong)] bg-[var(--bg-apron)] px-2.5 py-1.5 font-mono text-[var(--ink-primary)] md:col-span-2"
                />
                <button
                  type="submit"
                  className="rounded bg-[var(--accent)] px-3 py-1.5 font-semibold text-[var(--accent-ink)] hover:bg-[var(--accent-hover)]"
                >
                  + Add Service
                </button>
              </form>

              <div className="overflow-x-auto rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-panel)]">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-[var(--border-hairline)] bg-[var(--bg-sidebar)] font-mono text-[11px] text-[var(--ink-secondary)]">
                    <tr>
                      <th className="px-4 py-2.5">Service</th>
                      <th className="px-4 py-2.5">Device</th>
                      <th className="px-4 py-2.5">Runner</th>
                      <th className="px-4 py-2.5">Health</th>
                      <th className="px-4 py-2.5">Auto Recover</th>
                      <th className="px-4 py-2.5">Down Alert</th>
                      <th className="px-4 py-2.5 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border-hairline)]">
                    {services.map((s) => {
                      const dev = devices.find((d) => d.id === s.deviceId);
                      return (
                        <tr key={s.id} className="hover:bg-[var(--bg-panel-elevated)]/70">
                          <td className="px-4 py-3">
                            <div className="flex items-center gap-2">
                              <span className="font-medium text-[var(--ink-primary)]">{s.name}</span>
                              {s.ports.length > 0 ? (
                                <span className="font-mono text-[10px] text-[var(--accent-text)]">
                                  :{s.ports.join(',')}
                                </span>
                              ) : null}
                            </div>
                            {s.command ? <div className="font-mono text-[11px] text-[var(--ink-muted)]">{s.command}</div> : null}
                            {s.lastError ? <div className="mt-0.5 font-mono text-[10px] text-[var(--danger-text)]">{s.lastError}</div> : null}
                          </td>
                          <td className="px-4 py-3 font-mono text-[var(--ink-secondary)]">{dev?.name ?? s.deviceId}</td>
                          <td className="px-4 py-3 font-mono text-[var(--ink-secondary)]">
                            {s.runner}
                            {s.pid ? <span className="ml-1.5 text-[10px] text-[var(--ink-muted)]">pid:{s.pid}</span> : null}
                          </td>
                          <td className="px-4 py-3">
                            <div className="flex items-center gap-2">
                              <StatusBadge status={s.healthStatus} />
                              {s.restartCount > 0 ? (
                                <span className="font-mono text-[10px] text-[var(--accent)]">↻{s.restartCount}</span>
                              ) : null}
                            </div>
                          </td>
                          <td className="px-4 py-3">
                            <ToggleSwitch
                              checked={s.autoRecover}
                              onChange={(next) => void handleToggleServiceFlag(s, 'autoRecover', next)}
                            />
                          </td>
                          <td className="px-4 py-3">
                            <ToggleSwitch
                              checked={s.alertOnDown}
                              onChange={(next) => void handleToggleServiceFlag(s, 'alertOnDown', next)}
                            />
                          </td>
                          <td className="px-4 py-3 text-right">
                            <button
                              onClick={async () => {
                                await api.deleteService(s.id);
                                notify(`Deleted service ${s.name}`);
                                void refreshAll();
                              }}
                              className="text-[var(--ink-muted)] hover:text-[#EF4444]"
                            >
                              <Trash2 className="h-4 w-4" />
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                    {services.length === 0 ? (
                      <tr>
                        <td colSpan={7} className="p-6 text-center text-[var(--ink-muted)]">
                          No services registered yet.
                        </td>
                      </tr>
                    ) : null}
                  </tbody>
                </table>
              </div>
            </div>
          ) : null}

          {tab === 'tasks' ? (
            <div className="space-y-5">
              <div>
                <h2 className="text-base font-semibold">{t.tasks.title}</h2>
                <p className="text-xs text-[var(--ink-secondary)]">{t.tasks.subtitle}</p>
              </div>

              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (!newTask.deviceId) return;
                  try {
                    await api.createTask({
                      deviceId: newTask.deviceId,
                      name: newTask.name.trim(),
                      command: newTask.command.trim(),
                      scheduleCron: newTask.scheduleCron.trim() || null,
                      enabled: true,
                      alertOnFailure: true,
                    });
                    setNewTask((t) => ({ ...t, name: '', command: '', scheduleCron: '' }));
                    notify('Task created');
                    void refreshAll();
                  } catch (err) {
                    notify(err instanceof Error ? err.message : 'Failed to create task');
                  }
                }}
                className="grid grid-cols-1 gap-3 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-panel)] p-4 text-xs md:grid-cols-6"
              >
                <select
                  required
                  value={newTask.deviceId}
                  onChange={(e) => setNewTask((t) => ({ ...t, deviceId: e.target.value }))}
                  className="rounded border border-[var(--border-strong)] bg-[var(--bg-apron)] px-2.5 py-1.5 text-[var(--ink-primary)]"
                >
                  <option value="">Select Device…</option>
                  {devices.map((d) => (
                    <option key={d.id} value={d.id}>{d.name}</option>
                  ))}
                </select>
                <input
                  required
                  placeholder="Task name (e.g. nightly-backup)"
                  value={newTask.name}
                  onChange={(e) => setNewTask((t) => ({ ...t, name: e.target.value }))}
                  className="rounded border border-[var(--border-strong)] bg-[var(--bg-apron)] px-2.5 py-1.5 text-[var(--ink-primary)]"
                />
                <input
                  required
                  placeholder="Command (e.g. ./backup.sh)"
                  value={newTask.command}
                  onChange={(e) => setNewTask((t) => ({ ...t, command: e.target.value }))}
                  className="rounded border border-[var(--border-strong)] bg-[var(--bg-apron)] px-2.5 py-1.5 font-mono text-[var(--ink-primary)] md:col-span-2"
                />
                <input
                  placeholder="Cron (optional, e.g. 0 3 * * *)"
                  value={newTask.scheduleCron}
                  onChange={(e) => setNewTask((t) => ({ ...t, scheduleCron: e.target.value }))}
                  className="rounded border border-[var(--border-strong)] bg-[var(--bg-apron)] px-2.5 py-1.5 font-mono text-[var(--ink-primary)]"
                />
                <button
                  type="submit"
                  className="rounded bg-[var(--accent)] px-3 py-1.5 font-semibold text-[var(--accent-ink)] hover:bg-[var(--accent-hover)]"
                >
                  + Add Task
                </button>
              </form>

              <div className="overflow-x-auto rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-panel)]">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-[var(--border-hairline)] bg-[var(--bg-sidebar)] font-mono text-[11px] text-[var(--ink-secondary)]">
                    <tr>
                      <th className="px-4 py-2.5">Task</th>
                      <th className="px-4 py-2.5">Device</th>
                      <th className="px-4 py-2.5">Schedule</th>
                      <th className="px-4 py-2.5">Last Run</th>
                      <th className="px-4 py-2.5">Enabled</th>
                      <th className="px-4 py-2.5">Fail Alert</th>
                      <th className="px-4 py-2.5 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border-hairline)]">
                    {tasks.map((t) => {
                      const dev = devices.find((d) => d.id === t.deviceId);
                      return (
                        <tr key={t.id} className="hover:bg-[var(--bg-panel-elevated)]/70">
                          <td className="px-4 py-3">
                            <div className="font-medium text-[var(--ink-primary)]">{t.name}</div>
                            <div className="font-mono text-[11px] text-[var(--ink-muted)]">{t.command}</div>
                          </td>
                          <td className="px-4 py-3 font-mono text-[var(--ink-secondary)]">{dev?.name ?? t.deviceId}</td>
                          <td className="px-4 py-3 font-mono text-[var(--accent-text)]">{t.scheduleCron || 'manual'}</td>
                          <td className="px-4 py-3 font-mono text-[var(--ink-secondary)]">
                            {t.lastStatus ? (
                              <span className={t.lastStatus === 'success' ? 'text-[var(--ok-text)]' : 'text-[var(--danger-text)]'}>
                                {t.lastStatus}
                              </span>
                            ) : '—'}
                            {t.lastRunAt ? <span className="ml-1.5 text-[10px] text-[var(--ink-muted)]">{formatRelativeTime(t.lastRunAt)}</span> : null}
                          </td>
                          <td className="px-4 py-3">
                            <ToggleSwitch
                              checked={t.enabled}
                              onChange={async (next) => {
                                await api.updateTask(t.id, { enabled: next });
                                setTasks((prev) => prev.map((x) => (x.id === t.id ? { ...x, enabled: next } : x)));
                              }}
                            />
                          </td>
                          <td className="px-4 py-3">
                            <ToggleSwitch
                              checked={t.alertOnFailure}
                              onChange={async (next) => {
                                await api.updateTask(t.id, { alertOnFailure: next });
                                setTasks((prev) => prev.map((x) => (x.id === t.id ? { ...x, alertOnFailure: next } : x)));
                              }}
                            />
                          </td>
                          <td className="px-4 py-3 text-right">
                            <button
                              onClick={async () => {
                                await api.deleteTask(t.id);
                                notify(`Deleted task ${t.name}`);
                                void refreshAll();
                              }}
                              className="text-[var(--ink-muted)] hover:text-[#EF4444]"
                            >
                              <Trash2 className="h-4 w-4" />
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                    {tasks.length === 0 ? (
                      <tr>
                        <td colSpan={7} className="p-6 text-center text-[var(--ink-muted)]">
                          No automation tasks yet.
                        </td>
                      </tr>
                    ) : null}
                  </tbody>
                </table>
              </div>
            </div>
          ) : null}

          {tab === 'vault' ? (
            <div className="space-y-5">
              <div>
                <h2 className="text-base font-semibold">{t.vault.title}</h2>
                <p className="text-xs text-[var(--ink-secondary)]">{t.vault.subtitle}</p>
              </div>

              <form
                onSubmit={handleUpsertSecret}
                className="grid grid-cols-1 gap-3 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-panel)] p-4 text-xs md:grid-cols-5"
              >
                <input
                  required
                  placeholder="Key (e.g. prod/db_password)"
                  value={newSecret.key}
                  onChange={(e) => setNewSecret((s) => ({ ...s, key: e.target.value }))}
                  className="rounded border border-[var(--border-strong)] bg-[var(--bg-apron)] px-2.5 py-1.5 font-mono text-[var(--ink-primary)]"
                />
                <input
                  required
                  type="password"
                  placeholder="Secret value"
                  value={newSecret.value}
                  onChange={(e) => setNewSecret((s) => ({ ...s, value: e.target.value }))}
                  className="rounded border border-[var(--border-strong)] bg-[var(--bg-apron)] px-2.5 py-1.5 font-mono text-[var(--ink-primary)]"
                />
                <input
                  placeholder="Scope (e.g. app/api)"
                  value={newSecret.scope}
                  onChange={(e) => setNewSecret((s) => ({ ...s, scope: e.target.value }))}
                  className="rounded border border-[var(--border-strong)] bg-[var(--bg-apron)] px-2.5 py-1.5 font-mono text-[var(--ink-primary)]"
                />
                <input
                  placeholder="Description (optional)"
                  value={newSecret.description}
                  onChange={(e) => setNewSecret((s) => ({ ...s, description: e.target.value }))}
                  className="rounded border border-[var(--border-strong)] bg-[var(--bg-apron)] px-2.5 py-1.5 text-[var(--ink-primary)]"
                />
                <button
                  type="submit"
                  className="rounded bg-[var(--accent)] px-3 py-1.5 font-semibold text-[var(--accent-ink)] hover:bg-[var(--accent-hover)]"
                >
                  Save Secret
                </button>
              </form>

              <div className="overflow-x-auto rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-panel)]">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-[var(--border-hairline)] bg-[var(--bg-sidebar)] font-mono text-[11px] text-[var(--ink-secondary)]">
                    <tr>
                      <th className="px-4 py-2.5">Key</th>
                      <th className="px-4 py-2.5">Scope</th>
                      <th className="px-4 py-2.5">Value</th>
                      <th className="px-4 py-2.5">Updated</th>
                      <th className="px-4 py-2.5 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border-hairline)]">
                    {secrets.map((s) => (
                      <tr key={s.id} className="hover:bg-[var(--bg-panel-elevated)]/70">
                        <td className="px-4 py-3 font-mono font-medium text-[var(--ink-primary)]">{s.key}</td>
                        <td className="px-4 py-3 font-mono text-[var(--accent-text)]">{s.scope}</td>
                        <td className="px-4 py-3 font-mono text-[var(--ink-secondary)]">
                          {revealedSecrets[s.key] !== undefined ? revealedSecrets[s.key] : '••••••••••••'}
                        </td>
                        <td className="px-4 py-3 font-mono text-[var(--ink-muted)]">{formatRelativeTime(s.updatedAt)}</td>
                        <td className="px-4 py-3 text-right">
                          <div className="inline-flex items-center gap-3">
                            <button
                              onClick={() => void handleRevealSecret(s.key)}
                              className="text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                              title="Reveal / Hide"
                            >
                              {revealedSecrets[s.key] !== undefined ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                            </button>
                            <button
                              onClick={async () => {
                                await api.deleteSecret(s.key);
                                notify(`Deleted secret ${s.key}`);
                                void refreshAll();
                              }}
                              className="text-[var(--ink-muted)] hover:text-[#EF4444]"
                            >
                              <Trash2 className="h-4 w-4" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                    {secrets.length === 0 ? (
                      <tr>
                        <td colSpan={5} className="p-6 text-center text-[var(--ink-muted)]">Vault is empty.</td>
                      </tr>
                    ) : null}
                  </tbody>
                </table>
              </div>
            </div>
          ) : null}

          {tab === 'tokens' ? (
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="text-base font-semibold">{t.tokens.title}</h2>
                  <p className="text-xs text-[var(--ink-secondary)]">{t.tokens.subtitle}</p>
                </div>
                <button
                  onClick={() => setShowIssueToken(true)}
                  className="inline-flex items-center gap-1.5 rounded bg-[var(--accent)] px-3 py-1.5 text-xs font-semibold text-[var(--accent-ink)]"
                >
                  <Plus className="h-3.5 w-3.5" /> {t.tokens.issueBtn}
                </button>
              </div>

              <div className="overflow-x-auto rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-panel)]">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-[var(--border-hairline)] bg-[var(--bg-sidebar)] font-mono text-[11px] text-[var(--ink-secondary)]">
                    <tr>
                      <th className="px-4 py-2.5">Name</th>
                      <th className="px-4 py-2.5">Privilege</th>
                      <th className="px-4 py-2.5">Secret Mode</th>
                      <th className="px-4 py-2.5">Last Used</th>
                      <th className="px-4 py-2.5 text-right">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border-hairline)]">
                    {tokens.map((t) => (
                      <tr key={t.id} className="hover:bg-[var(--bg-panel-elevated)]/70">
                        <td className="px-4 py-3">
                          <div className="font-medium text-[var(--ink-primary)]">{t.name}</div>
                          <div className="font-mono text-[11px] text-[var(--ink-muted)]">{t.id}</div>
                        </td>
                        <td className="px-4 py-3 font-mono">
                          {t.scope.isFullAdmin ? (
                            <span className="inline-flex items-center gap-1 rounded border border-[#F59E0B]/40 bg-[var(--accent-soft)] px-2 py-0.5 text-[11px] text-[var(--accent-text)]">
                              <Shield className="h-3 w-3" /> FULL ADMIN
                            </span>
                          ) : (
                            <span className="text-[var(--ink-secondary)]">
                              {t.scope.actions.join(', ')} @ {t.scope.devices.join(', ')}
                            </span>
                          )}
                        </td>
                        <td className="px-4 py-3 font-mono text-[var(--ink-secondary)]">{t.scope.secretMode}</td>
                        <td className="px-4 py-3 font-mono text-[var(--ink-muted)]">{formatRelativeTime(t.lastUsedAt)}</td>
                        <td className="px-4 py-3 text-right">
                          {t.revokedAt ? (
                            <span className="font-mono text-[11px] text-[var(--ink-muted)]">REVOKED</span>
                          ) : (
                            <button
                              onClick={async () => {
                                await api.revokeToken(t.id);
                                notify(`Revoked ${t.name}`);
                                void refreshAll();
                              }}
                              className="rounded border border-[#EF4444]/40 px-2.5 py-1 text-[11px] text-[var(--danger-text)] hover:bg-[#EF4444]/15"
                            >
                              Revoke
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ) : null}

          {tab === 'users' ? (
            <div className="space-y-5">
              <div>
                <h2 className="text-base font-semibold">{t.users.title}</h2>
                <p className="text-xs text-[var(--ink-secondary)]">
                  {t.users.subtitle}
                </p>
              </div>

              {whoami.role === 'super_admin' ? (
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    try {
                      await api.createUser({ email: newUser.email.trim(), role: newUser.role });
                      setNewUser({ email: '', role: 'admin' });
                      notify('User added — they can now sign in via Email Code');
                      void refreshAll();
                    } catch (err) {
                      notify(err instanceof Error ? err.message : 'Failed to add user');
                    }
                  }}
                  className="grid grid-cols-1 gap-3 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-panel)] p-4 text-xs md:grid-cols-4"
                >
                  <input
                    required
                    type="email"
                    placeholder="member@example.com"
                    value={newUser.email}
                    onChange={(e) => setNewUser((u) => ({ ...u, email: e.target.value }))}
                    className="rounded border border-[var(--border-strong)] bg-[var(--bg-apron)] px-2.5 py-1.5 font-mono text-[var(--ink-primary)] md:col-span-2"
                  />
                  <select
                    value={newUser.role}
                    onChange={(e) => setNewUser((u) => ({ ...u, role: e.target.value as UserRole }))}
                    className="rounded border border-[var(--border-strong)] bg-[var(--bg-apron)] px-2.5 py-1.5 font-mono text-[var(--ink-primary)]"
                  >
                    <option value="admin">admin（全权运维）</option>
                    <option value="viewer">viewer（只读查看）</option>
                    <option value="super_admin">super_admin（超级管理员）</option>
                  </select>
                  <button
                    type="submit"
                    className="rounded bg-[var(--accent)] px-3 py-1.5 font-semibold text-[var(--accent-ink)] hover:bg-[var(--accent-hover)]"
                  >
                    + Add User
                  </button>
                </form>
              ) : null}

              <div className="overflow-x-auto rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-panel)]">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-[var(--border-hairline)] bg-[var(--bg-sidebar)] font-mono text-[11px] text-[var(--ink-secondary)]">
                    <tr>
                      <th className="px-4 py-2.5">Email</th>
                      <th className="px-4 py-2.5">Role</th>
                      <th className="px-4 py-2.5">Enabled</th>
                      <th className="px-4 py-2.5">Added</th>
                      <th className="px-4 py-2.5 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border-hairline)]">
                    {users.map((u) => (
                      <tr key={u.email} className="hover:bg-[var(--bg-panel-elevated)]/70">
                        <td className="px-4 py-3 font-mono font-medium text-[var(--ink-primary)]">{u.email}</td>
                        <td className="px-4 py-3 font-mono">
                          {whoami.role === 'super_admin' ? (
                            <select
                              value={u.role}
                              onChange={async (e) => {
                                try {
                                  const nextRole = e.target.value as UserRole;
                                  await api.updateUser(u.email, { role: nextRole });
                                  notify(`Updated ${u.email} to ${nextRole}`);
                                  void refreshAll();
                                } catch (err) {
                                  notify(err instanceof Error ? err.message : 'Update failed');
                                }
                              }}
                              className="rounded border border-[var(--border-strong)] bg-[var(--bg-apron)] px-2 py-1 text-xs text-[var(--ink-primary)]"
                            >
                              <option value="super_admin">super_admin</option>
                              <option value="admin">admin</option>
                              <option value="viewer">viewer</option>
                            </select>
                          ) : (
                            <span className="text-[var(--ink-secondary)]">{u.role}</span>
                          )}
                        </td>
                        <td className="px-4 py-3">
                          <ToggleSwitch
                            checked={u.enabled}
                            disabled={whoami.role !== 'super_admin'}
                            onChange={async (next) => {
                              try {
                                await api.updateUser(u.email, { enabled: next });
                                notify(`${u.email} ${next ? 'enabled' : 'disabled'}`);
                                void refreshAll();
                              } catch (err) {
                                notify(err instanceof Error ? err.message : 'Update failed');
                              }
                            }}
                          />
                        </td>
                        <td className="px-4 py-3 font-mono text-[var(--ink-muted)]">
                          {formatRelativeTime(u.createdAt)}
                        </td>
                        <td className="px-4 py-3 text-right">
                          {whoami.role === 'super_admin' && u.email !== whoami.name ? (
                            <button
                              onClick={async () => {
                                try {
                                  await api.deleteUser(u.email);
                                  notify(`Removed ${u.email}`);
                                  void refreshAll();
                                } catch (err) {
                                  notify(err instanceof Error ? err.message : 'Delete failed');
                                }
                              }}
                              className="text-[var(--ink-muted)] hover:text-[#EF4444]"
                            >
                              <Trash2 className="h-4 w-4" />
                            </button>
                          ) : null}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ) : null}

          {tab === 'alerts' ? (
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="text-base font-semibold">{t.alerts.title}</h2>
                  <p className="text-xs text-[var(--ink-secondary)]">{t.alerts.subtitle}</p>
                </div>
                <button
                  onClick={async () => {
                    try {
                      const res = await api.sendTestAlert();
                      notify(
                        res.channels.length > 0
                          ? `Test alert sent via: ${res.channels.join(', ')}`
                          : 'Test alert logged (configure email/webhook env to deliver)',
                      );
                      void refreshAll();
                    } catch (err) {
                      notify(err instanceof Error ? err.message : 'Test alert failed');
                    }
                  }}
                  className="inline-flex items-center gap-1.5 rounded bg-[var(--accent)] px-3 py-1.5 text-xs font-semibold text-[var(--accent-ink)] hover:bg-[var(--accent-hover)]"
                >
                  <Bell className="h-3.5 w-3.5" /> {t.alerts.testBtn}
                </button>
              </div>
              <div className="overflow-x-auto rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-panel)]">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-[var(--border-hairline)] bg-[var(--bg-sidebar)] font-mono text-[11px] text-[var(--ink-secondary)]">
                    <tr>
                      <th className="px-4 py-2.5">Time</th>
                      <th className="px-4 py-2.5">Type</th>
                      <th className="px-4 py-2.5">Message</th>
                      <th className="px-4 py-2.5">Notified</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border-hairline)]">
                    {alerts.map((a) => (
                      <tr key={a.id} className="hover:bg-[var(--bg-panel-elevated)]/70">
                        <td className="px-4 py-2.5 font-mono text-[var(--ink-muted)]">{new Date(a.createdAt).toLocaleString()}</td>
                        <td className="px-4 py-2.5 font-mono text-[var(--accent-text)]">{a.type}</td>
                        <td className="px-4 py-2.5 text-[var(--ink-primary)]">{a.message}</td>
                        <td className="px-4 py-2.5 font-mono">
                          <span className={a.notified ? 'text-[var(--ok-text)]' : 'text-[var(--ink-secondary)]'}>
                            {a.notified ? 'SENT' : 'LOGGED'}
                          </span>
                        </td>
                      </tr>
                    ))}
                    {alerts.length === 0 ? (
                      <tr>
                        <td colSpan={4} className="p-6 text-center text-[var(--ink-muted)]">No alert events recorded.</td>
                      </tr>
                    ) : null}
                  </tbody>
                </table>
              </div>
            </div>
          ) : null}

          {tab === 'audit' ? (
            <div className="space-y-4">
              <div>
                <h2 className="text-base font-semibold">{t.audit.title}</h2>
                <p className="text-xs text-[var(--ink-secondary)]">{t.audit.subtitle}</p>
              </div>
              <div className="overflow-x-auto rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-panel)]">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-[var(--border-hairline)] bg-[var(--bg-sidebar)] font-mono text-[11px] text-[var(--ink-secondary)]">
                    <tr>
                      <th className="px-4 py-2.5">Time</th>
                      <th className="px-4 py-2.5">Actor</th>
                      <th className="px-4 py-2.5">Action</th>
                      <th className="px-4 py-2.5">Resource</th>
                      <th className="px-4 py-2.5">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border-hairline)] font-mono">
                    {auditLogs.map((log) => (
                      <tr key={log.id} className="hover:bg-[var(--bg-panel-elevated)]/70">
                        <td className="px-4 py-2.5 text-[var(--ink-muted)]">{new Date(log.createdAt).toLocaleString()}</td>
                        <td className="px-4 py-2.5 text-[var(--ink-primary)]">{log.tokenName || 'system'}</td>
                        <td className="px-4 py-2.5 text-[var(--accent-text)]">{log.action}</td>
                        <td className="px-4 py-2.5 text-[var(--ink-secondary)]">
                          {log.resourceType}{log.resourceId ? `:${log.resourceId}` : ''}
                        </td>
                        <td className="px-4 py-2.5">
                          <span className={log.status === 'ok' || log.status === 'success' ? 'text-[var(--ok-text)]' : 'text-[var(--danger-text)]'}>
                            {log.status}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ) : null}
        </main>
      </div>

      {showIssueToken ? (
        <IssueTokenModal
          api={api}
          apiBaseUrl={baseUrl}
          onClose={() => setShowIssueToken(false)}
          onCreated={() => void refreshAll()}
        />
      ) : null}

      {showAddDevice ? (
        <AddDeviceModal
          api={api}
          apiBaseUrl={baseUrl}
          onClose={() => setShowAddDevice(false)}
          onCreated={() => void refreshAll()}
        />
      ) : null}

      {installHelpModal}

      {toast ? (
        <div className="fixed right-5 bottom-5 z-50 rounded border border-[var(--border-strong)] bg-[var(--bg-panel-elevated)] px-4 py-2 text-xs text-[var(--ink-primary)] shadow-xl">
          {toast}
        </div>
      ) : null}
    </div>
  );
}
