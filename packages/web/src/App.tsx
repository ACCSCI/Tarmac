import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  ArrowUpCircle,
  Bell,
  BookOpen,
  Box,
  ChevronRight,
  Clock,
  Cloud,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  FileText,
  Globe,
  KeyRound,
  Laptop,
  Lock,
  LogOut,
  Mail,
  Menu,
  Minus,
  Moon,
  MoreHorizontal,
  Plus,
  RefreshCw,
  Server,
  Settings,
  Shield,
  Sparkles,
  Square,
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
  type AlertSettingsResponse,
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
import { AiConnectPromptCard } from './components/AiConnectPromptCard.tsx';
import { AuthorizeDeviceView } from './components/AuthorizeDeviceView.tsx';
import { SpotlightTour } from './components/SpotlightTour.tsx';
import { SettingsView, APP_VERSION } from './components/SettingsView.tsx';
import { DeviceDetailView } from './components/DeviceDetailView.tsx';
import { ServiceDetailView } from './components/ServiceDetailView.tsx';
import {
  detectPwaPlatform,
  PwaInstallBanner,
  PwaInstallModal,
} from './components/PwaInstallBanner.tsx';
import { createTarmacAuthClient } from './authClient.ts';
import { getCopy, getInitialLocale, saveLocale, type Locale } from './i18n.ts';
import {
  clearCloudToken,
  closeWindow,
  getCliSkillStatus,
  getDesktopPlatform,
  getKeepLocalAlive,
  getLocalBackendStatus,
  getSavedAppMode,
  getSavedCloudToken,
  getSavedCloudUrl,
  guessDesktopPlatform,
  installAgentSkill,
  installTarmacCli,
  isDesktopApp,
  listenTrayModeSwitch,
  minimizeWindow,
  normalizeCloudUrl,
  openExternalUrl,
  saveAppMode,
  saveCloudToken,
  saveCloudUrl,
  saveKeepLocalAlive,
  startLocalBackend,
  startWindowDragging,
  stopLocalBackend,
  toggleMaximizeWindow,
  type AppMode,
  type CliSkillStatus,
  type DesktopPlatform,
} from './desktop.ts';

type NavTab = 'overview' | 'devices' | 'services' | 'tasks' | 'vault' | 'tokens' | 'users' | 'alerts' | 'audit' | 'settings';
type DetailTarget = { kind: 'device'; id: string } | { kind: 'service'; id: string };

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

export function App() {
  const stored = useMemo(() => getStoredAuth(), []);
  const desktop = useMemo(() => isDesktopApp(), []);
  const [platform, setPlatform] = useState<DesktopPlatform>(() => guessDesktopPlatform());
  const [isMaximized, setIsMaximized] = useState(false);
  const showWinTitlebar = desktop && platform === 'windows';
  const [appMode, setAppMode] = useState<AppMode | null>(() => (desktop ? getSavedAppMode() : 'cloud'));
  const [keepLocalAlive, setKeepLocalAlive] = useState<boolean>(() => getKeepLocalAlive());
  const [localBackendStatus, setLocalBackendStatus] = useState<{ running: boolean; url: string }>({
    running: false,
    url: 'http://127.0.0.1:19787',
  });
  const [switchingMode, setSwitchingMode] = useState(false);
  const [cloudUrlInput, setCloudUrlInput] = useState(() => getSavedCloudUrl() || normalizeCloudUrl(stored.baseUrl));
  const [baseUrl, setBaseUrl] = useState(() => (desktop ? getSavedCloudUrl() : stored.baseUrl));
  const [token, setToken] = useState(() => (desktop ? getSavedCloudToken() || stored.token : stored.token));
  const [loginMode, setLoginMode] = useState<'browser' | 'email' | 'token'>(() => (desktop ? 'browser' : 'email'));
  const [deviceAuthPending, setDeviceAuthPending] = useState<{
    cloudUrl: string;
    deviceCode: string;
    userCode: string;
    verificationUrl: string;
    interval: number;
  } | null>(null);
  const initialBootDoneRef = useRef(false);
  const [rememberMe, setRememberMe] = useState<boolean>(() => localStorage.getItem('tarmac_remember_me') !== '0');
  const [authChecking, setAuthChecking] = useState<boolean>(() => !(desktop && !appMode));
  const [emailInput, setEmailInput] = useState<string>(() =>
    localStorage.getItem('tarmac_remember_me') !== '0' ? localStorage.getItem('tarmac_last_email') || '' : '',
  );
  const [otpInput, setOtpInput] = useState('');
  const [otpSentTo, setOtpSentTo] = useState<string | null>(null);
  const [setupInitialized, setSetupInitialized] = useState<boolean | null>(null);
  const [whoami, setWhoami] = useState<WhoamiResponse | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);
  const [connecting, setConnecting] = useState(false);

  const handleToggleRemember = useCallback((next: boolean) => {
    setRememberMe(next);
    localStorage.setItem('tarmac_remember_me', next ? '1' : '0');
  }, []);

  const [tab, setTab] = useState<NavTab>('overview');
  const [detailStack, setDetailStack] = useState<DetailTarget[]>([]);
  const activeDetail = detailStack.length > 0 ? detailStack[detailStack.length - 1] ?? null : null;
  const [overview, setOverview] = useState<OverviewResponse | null>(null);
  const [devices, setDevices] = useState<DeviceRecord[]>([]);
  const [services, setServices] = useState<ServiceRecord[]>([]);
  const [tasks, setTasks] = useState<TaskRecord[]>([]);
  const [secrets, setSecrets] = useState<SecretMeta[]>([]);
  const [tokens, setTokens] = useState<TokenMeta[]>([]);
  const [users, setUsers] = useState<UserAccountRecord[]>([]);
  const [alerts, setAlerts] = useState<AlertEventRecord[]>([]);
  const [localCliSkillStatus, setLocalCliSkillStatus] = useState<CliSkillStatus | null>(null);
  const [dismissLocalUpdateBanner, setDismissLocalUpdateBanner] = useState(false);
  const [upgradingLocalTools, setUpgradingLocalTools] = useState(false);
  const [upgradingDeviceIds, setUpgradingDeviceIds] = useState<Record<string, boolean>>({});
  const [upgradingAllDevices, setUpgradingAllDevices] = useState(false);

  useEffect(() => {
    if (!desktop) return;
    void getCliSkillStatus()
      .then((s) => setLocalCliSkillStatus(s))
      .catch(() => {});
  }, [desktop]);
  const [alertSettings, setAlertSettings] = useState<AlertSettingsResponse | null>(null);
  const [alertEmailInput, setAlertEmailInput] = useState('');
  const [alertWebhookInput, setAlertWebhookInput] = useState('');
  const [savingAlertSettings, setSavingAlertSettings] = useState(false);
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
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const pwaPlatform = useMemo(() => detectPwaPlatform(), []);
  const [pwaBannerDismissed, setPwaBannerDismissed] = useState<boolean>(() => {
    const raw = localStorage.getItem('tarmac_pwa_banner_dismissed_at');
    const ts = raw ? Number(raw) : 0;
    return Number.isFinite(ts) && ts > 0 && Date.now() - ts < 7 * 86_400_000;
  });

  const dismissPwaBanner = useCallback(() => {
    localStorage.setItem('tarmac_pwa_banner_dismissed_at', String(Date.now()));
    setPwaBannerDismissed(true);
  }, []);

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
  const [showAiConnect, setShowAiConnect] = useState(false);
  const [showOnboarding, setShowOnboarding] = useState(false);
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

  const handleSignOut = useCallback(async () => {
    setMobileNavOpen(false);
    localStorage.removeItem('tarmac_ephemeral_session');
    sessionStorage.removeItem('tarmac_tab_alive');
    await authClient.signOut().catch(() => {});
    clearStoredAuth();
    clearCloudToken();
    setWhoami(null);
    setToken('');
    setOtpSentTo(null);
  }, [authClient]);

  const notify = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast((curr) => (curr === msg ? null : curr)), 2800);
  };

  const mainScrollRef = useRef<HTMLElement | null>(null);
  const activeDetailKey = activeDetail ? `${activeDetail.kind}:${activeDetail.id}` : '';

  useEffect(() => {
    mainScrollRef.current?.scrollTo({ top: 0 });
  }, [tab, activeDetailKey]);

  const navigateTab = useCallback((nextTab: NavTab) => {
    setMobileNavOpen(false);
    setDetailStack([]);
    setTab(nextTab);
  }, []);

  const openDeviceDetail = useCallback((deviceId: string) => {
    setMobileNavOpen(false);
    setDetailStack((prev) => {
      const top = prev[prev.length - 1];
      if (top?.kind === 'device' && top.id === deviceId) return prev;
      return [...prev, { kind: 'device', id: deviceId }];
    });
  }, []);

  const openServiceDetail = useCallback((serviceId: string) => {
    setMobileNavOpen(false);
    setDetailStack((prev) => {
      const top = prev[prev.length - 1];
      if (top?.kind === 'service' && top.id === serviceId) return prev;
      return [...prev, { kind: 'service', id: serviceId }];
    });
  }, []);

  const popDetail = useCallback(() => {
    setDetailStack((prev) => prev.slice(0, -1));
  }, []);

  const refreshAll = useCallback(async () => {
    if (!api) return;
    setLoading(true);
    try {
      const [ov, devRes, svcRes, taskRes, secRes, alertRes, alertCfgRes, audRes, userRes] = await Promise.all([
        api.overview(),
        api.listDevices(),
        api.listServices(),
        api.listTasks().catch(() => ({ tasks: [] })),
        api.listSecrets().catch(() => ({ secrets: [] })),
        api.listAlerts(50).catch(() => ({ alerts: [] })),
        api.getAlertSettings().catch(() => null),
        api.listAudit(60).catch(() => ({ logs: [] })),
        api.listUsers().catch(() => ({ users: [] })),
      ]);
      setOverview(ov);
      setDevices(devRes.devices);
      setServices(svcRes.services);
      setTasks(taskRes.tasks);
      setSecrets(secRes.secrets);
      setAlerts(alertRes.alerts);
      if (alertCfgRes) {
        setAlertSettings(alertCfgRes);
        setAlertEmailInput(alertCfgRes.overrideEmailTo ?? alertCfgRes.envEmailTo ?? '');
        setAlertWebhookInput(alertCfgRes.overrideWebhookUrl ?? alertCfgRes.envWebhookUrl ?? '');
      }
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
    async (
      urlToUse: string,
      tokenToUse: string,
      silent = false,
      targetMode?: AppMode,
      rememberOverride?: boolean,
    ) => {
      if (!silent) {
        setConnecting(true);
        setAuthError(null);
      }
      try {
        const cleanUrl = urlToUse.replace(/\/+$/, '');
        const cleanToken = tokenToUse.trim();
        const shouldRemember = rememberOverride ?? rememberMe;
        const client = new TarmacApi(cleanUrl, cleanToken);
        const me = await client.whoami();
        const effectiveMode = targetMode ?? appMode;
        if (desktop) {
          if (effectiveMode !== 'local' && cleanToken) {
            if (shouldRemember) {
              saveCloudToken(cleanToken);
            } else {
              clearCloudToken();
            }
          }
        } else {
          saveStoredAuth(cleanUrl, cleanToken, shouldRemember);
        }
        setBaseUrl(cleanUrl);
        setToken(cleanToken);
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
    [appMode, desktop, rememberMe],
  );

  const activateMode = useCallback(
    async (mode: AppMode, explicitCloudUrl?: string) => {
      setSwitchingMode(true);
      setAuthError(null);
      setDeviceAuthPending(null);
      try {
        saveAppMode(mode);
        setAppMode(mode);
        if (mode === 'local') {
          const res = await startLocalBackend();
          setLocalBackendStatus(res);
          setBaseUrl(res.url);
          setToken('');
          setSetupInitialized(true);
          setTab((curr) => (curr === 'users' ? 'overview' : curr));
          await verifyConnection(res.url, '', false, 'local');
          notify(locale === 'zh' ? `已切换到本机工作区（${res.url}）` : `Switched to Local Workspace (${res.url})`);
        } else {
          if (!keepLocalAlive) {
            const stopped = await stopLocalBackend().catch(() => ({ running: false, url: 'http://127.0.0.1:19787' }));
            setLocalBackendStatus(stopped);
          } else {
            void getLocalBackendStatus().then(setLocalBackendStatus).catch(() => {});
          }
          const targetCloud = normalizeCloudUrl(explicitCloudUrl ?? getSavedCloudUrl());
          const savedCloudToken = getSavedCloudToken() || stored.token;
          if (targetCloud) {
            saveCloudUrl(targetCloud);
            setCloudUrlInput(targetCloud);
          }
          setBaseUrl(targetCloud);
          setToken(savedCloudToken);
          setWhoami(null);
          setOtpSentTo(null);
          setLoginMode(desktop ? 'browser' : 'email');
          if (targetCloud) {
            try {
              const status = await new TarmacApi(targetCloud, '').setupStatus();
              setSetupInitialized(status.initialized);
              if (status.initialized && savedCloudToken) {
                await verifyConnection(targetCloud, savedCloudToken, true, 'cloud');
              }
            } catch {
              setSetupInitialized(true);
            }
          } else {
            setSetupInitialized(true);
          }
          notify(
            locale === 'zh'
              ? keepLocalAlive
                ? '已切换到云端工作区（本机后端仍在后台并行运行）'
                : '已切换到云端模式（已停止本机后端）'
              : keepLocalAlive
                ? 'Switched to Cloud Workspace (local backend kept alive)'
                : 'Switched to Cloud Mode (local backend stopped)',
          );
        }
      } catch (err) {
        setAuthError(err instanceof Error ? err.message : 'Mode switch failed');
      } finally {
        setSwitchingMode(false);
      }
    },
    [desktop, keepLocalAlive, locale, stored.token, verifyConnection],
  );

  const handleToggleKeepLocalAlive = useCallback(
    async (next: boolean) => {
      setKeepLocalAlive(next);
      saveKeepLocalAlive(next);
      if (!desktop) return;
      if (next) {
        try {
          const st = await startLocalBackend();
          setLocalBackendStatus(st);
          notify(locale === 'zh' ? `本机后端已在后台启动（${st.url}）` : `Local backend running (${st.url})`);
        } catch (err) {
          notify(err instanceof Error ? err.message : 'Failed to start local backend');
        }
      } else if (appMode === 'cloud') {
        const st = await stopLocalBackend().catch(() => ({ running: false, url: 'http://127.0.0.1:19787' }));
        setLocalBackendStatus(st);
        notify(locale === 'zh' ? '已停止本机后台后端' : 'Stopped local backend');
      }
    },
    [appMode, desktop, locale],
  );

  useEffect(() => {
    if (!desktop) return;
    void getDesktopPlatform().then(setPlatform);
    void getLocalBackendStatus().then(setLocalBackendStatus).catch(() => {});
  }, [desktop]);

  useEffect(() => {
    if (!desktop) return;
    let unlisten: (() => void) | null = null;
    void listenTrayModeSwitch((mode) => {
      void activateMode(mode);
    }).then((fn) => {
      unlisten = fn;
    });
    return () => {
      unlisten?.();
    };
  }, [desktop, activateMode]);

  useEffect(() => {
    if (initialBootDoneRef.current) return;
    initialBootDoneRef.current = true;

    if (desktop) {
      if (appMode === 'local') {
        void activateMode('local').finally(() => setAuthChecking(false));
      } else if (appMode === 'cloud') {
        if (keepLocalAlive) {
          void startLocalBackend().then(setLocalBackendStatus).catch(() => {});
        }
        const savedCloud = getSavedCloudUrl();
        const savedCloudTok = getSavedCloudToken() || stored.token;
        if (savedCloud) {
          void (async () => {
            try {
              const statusPromise = new TarmacApi(savedCloud, '').setupStatus();
              const verifyPromise = savedCloudTok
                ? verifyConnection(savedCloud, savedCloudTok, true, 'cloud')
                : Promise.resolve();
              const [statusRes] = await Promise.allSettled([statusPromise, verifyPromise]);
              setSetupInitialized(statusRes.status === 'fulfilled' ? statusRes.value.initialized : true);
            } finally {
              setAuthChecking(false);
            }
          })();
        } else {
          setSetupInitialized(true);
          setAuthChecking(false);
        }
      } else {
        setAuthChecking(false);
      }
      return;
    }

    void (async () => {
      try {
        const cleanStoredUrl = stored.baseUrl.replace(/\/+$/, '');
        const isEphemeral = localStorage.getItem('tarmac_ephemeral_session') === '1';
        const hasTabAlive = sessionStorage.getItem('tarmac_tab_alive') === '1';

        if (isEphemeral && !hasTabAlive) {
          localStorage.removeItem('tarmac_ephemeral_session');
          clearStoredAuth();
          await createTarmacAuthClient(cleanStoredUrl).signOut().catch(() => {});
          const status = await new TarmacApi(cleanStoredUrl, '').setupStatus().catch(() => ({ initialized: true }));
          setSetupInitialized(status.initialized);
          return;
        }
        if (isEphemeral) {
          sessionStorage.setItem('tarmac_tab_alive', '1');
        }

        const [statusRes] = await Promise.allSettled([
          new TarmacApi(cleanStoredUrl, '').setupStatus(),
          verifyConnection(stored.baseUrl, stored.token, true),
        ]);
        setSetupInitialized(statusRes.status === 'fulfilled' ? statusRes.value.initialized : true);
      } finally {
        setAuthChecking(false);
      }
    })();
  }, [desktop, appMode, activateMode, stored.baseUrl, stored.token, verifyConnection]);

  const handleStartBrowserLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanUrl = normalizeCloudUrl(cloudUrlInput || baseUrl);
    if (!cleanUrl) {
      setAuthError(
        locale === 'zh'
          ? '请先输入你的云端控制面地址（例如 https://ops.example.com）'
          : 'Please enter your cloud control plane URL (e.g. https://ops.example.com)',
      );
      return;
    }
    setConnecting(true);
    setAuthError(null);
    try {
      saveCloudUrl(cleanUrl);
      setCloudUrlInput(cleanUrl);
      setBaseUrl(cleanUrl);

      const client = new TarmacApi(cleanUrl, '');
      const status = await client.setupStatus();
      setSetupInitialized(status.initialized);
      if (!status.initialized) {
        await openExternalUrl(cleanUrl);
        setAuthError(
          locale === 'zh'
            ? '该云端控制面尚未完成首次管理员初始化，已为你打开浏览器，请先在网页端完成初始化后再点击授权登录。'
            : 'This control plane has not completed First-Time Setup yet. Opened in your browser — finish setup there, then sign in again.',
        );
        return;
      }

      const started = await client.startDeviceAuth('Tarmac Desktop');
      setDeviceAuthPending({
        cloudUrl: cleanUrl,
        deviceCode: started.deviceCode,
        userCode: started.userCode,
        verificationUrl: started.verificationUrl,
        interval: Math.max(2, started.interval || 2),
      });
      await openExternalUrl(started.verificationUrl);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Failed to start browser authorization');
    } finally {
      setConnecting(false);
    }
  };

  useEffect(() => {
    if (!deviceAuthPending) return;
    let cancelled = false;
    const timer = setInterval(() => {
      void (async () => {
        try {
          const res = await new TarmacApi(deviceAuthPending.cloudUrl, '').pollDeviceAuth(
            deviceAuthPending.deviceCode,
          );
          if (cancelled) return;
          if (res.status === 'approved' && res.token) {
            setDeviceAuthPending(null);
            await verifyConnection(deviceAuthPending.cloudUrl, res.token, false);
          } else if (res.status === 'denied') {
            setDeviceAuthPending(null);
            setAuthError(locale === 'zh' ? '浏览器授权请求已被拒绝' : 'Browser authorization request was denied');
          } else if (res.status === 'expired') {
            setDeviceAuthPending(null);
            setAuthError(locale === 'zh' ? '授权码已过期，请重新发起登录' : 'Authorization code expired, please try again');
          }
        } catch {
          // transient network error while polling; keep retrying
        }
      })();
    }, deviceAuthPending.interval * 1000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [deviceAuthPending, locale, verifyConnection]);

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
      if (rememberMe) {
        localStorage.removeItem('tarmac_ephemeral_session');
        sessionStorage.removeItem('tarmac_tab_alive');
        localStorage.setItem('tarmac_last_email', otpSentTo);
      } else {
        localStorage.setItem('tarmac_ephemeral_session', '1');
        sessionStorage.setItem('tarmac_tab_alive', '1');
        localStorage.removeItem('tarmac_last_email');
      }
      setSetupInitialized(true);
      await verifyConnection(baseUrl, '', false, undefined, rememberMe);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Verification failed');
    } finally {
      setConnecting(false);
    }
  };

  useEffect(() => {
    if (whoami) {
      void refreshAll();
      if (!localStorage.getItem('tarmac_onboarding_seen')) {
        setShowOnboarding(true);
      }
    }
  }, [whoami, refreshAll]);

  const installHelpModal = showInstallHelp ? (
    <PwaInstallModal
      locale={locale}
      platformInfo={pwaPlatform}
      hasNativePrompt={Boolean(installPrompt)}
      onNativeInstall={() => void handleInstallClick()}
      onClose={() => setShowInstallHelp(false)}
    />
  ) : null;

  const wrapWinFrame = (content: React.ReactNode, lockScroll = false) => {
    if (!showWinTitlebar) return content;
    const isZh = locale === 'zh';
    const modeTag =
      appMode === 'local'
        ? isZh
          ? '本机模式'
          : 'Local'
        : appMode === 'cloud'
          ? isZh
            ? '云端模式'
            : 'Cloud'
          : null;
    return (
      <div className="flex h-screen flex-col overflow-hidden bg-[var(--bg-apron)] text-[var(--ink-primary)]">
        <div
          className="flex h-9 shrink-0 select-none items-center justify-between border-b border-[var(--border-hairline)] bg-[var(--bg-sidebar)] pl-3 text-xs"
          onMouseDown={(e) => {
            if (e.button === 0 && !(e.target as HTMLElement).closest('button')) {
              void startWindowDragging();
            }
          }}
          onDoubleClick={(e) => {
            if (!(e.target as HTMLElement).closest('button')) {
              void toggleMaximizeWindow().then(setIsMaximized);
            }
          }}
        >
          <div className="flex items-center gap-2 pointer-events-none">
            <span className="flex h-5 w-5 items-center justify-center rounded border border-[#F59E0B]/40 bg-[var(--accent-soft)] font-mono text-[10px] font-bold text-[var(--accent)]">
              TM
            </span>
            <span className="font-semibold tracking-tight text-[var(--ink-primary)]">Tarmac</span>
            {modeTag ? (
              <span
                className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
                  appMode === 'local'
                    ? 'bg-[#10B981]/15 text-[var(--ok-text)]'
                    : 'bg-[var(--accent-soft)] text-[var(--accent-text)]'
                }`}
              >
                {modeTag}
              </span>
            ) : null}
          </div>
          <div className="flex h-full items-stretch">
            <button
              type="button"
              title={isZh ? '最小化' : 'Minimize'}
              onClick={() => void minimizeWindow()}
              className="flex w-11 items-center justify-center text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-panel-elevated)] hover:text-[var(--ink-primary)]"
            >
              <Minus className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              title={isMaximized ? (isZh ? '还原' : 'Restore') : isZh ? '最大化' : 'Maximize'}
              onClick={() => void toggleMaximizeWindow().then(setIsMaximized)}
              className="flex w-11 items-center justify-center text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-panel-elevated)] hover:text-[var(--ink-primary)]"
            >
              <Square className="h-3 w-3" />
            </button>
            <button
              type="button"
              title={isZh ? '隐藏到托盘' : 'Hide to Tray'}
              onClick={() => void closeWindow()}
              className="flex w-11 items-center justify-center text-[var(--ink-secondary)] transition-colors hover:bg-[#EF4444] hover:text-white"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
        <div className={lockScroll ? 'min-h-0 flex-1 overflow-hidden' : 'min-h-0 flex-1 overflow-auto'}>{content}</div>
      </div>
    );
  };

  if (desktop && !appMode) {
    const isZh = locale === 'zh';
    return wrapWinFrame(
      <div className="apron-grid relative flex min-h-full items-center justify-center p-6">
        <div className={`fixed ${showWinTitlebar ? 'top-12' : 'top-4'} right-4 flex items-center gap-2`}>
          <button
            type="button"
            onClick={toggleLocale}
            className="inline-flex items-center gap-1.5 rounded border border-[var(--border-hairline)] bg-[var(--bg-panel)] px-2.5 py-1.5 text-xs text-[var(--ink-secondary)] shadow-sm"
          >
            <Globe className="h-3.5 w-3.5" />
            {isZh ? 'EN' : '中文'}
          </button>
          <button
            type="button"
            onClick={toggleTheme}
            className="inline-flex items-center gap-1.5 rounded border border-[var(--border-hairline)] bg-[var(--bg-panel)] px-2.5 py-1.5 text-xs text-[var(--ink-secondary)] shadow-sm"
          >
            {theme === 'dark' ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
            {theme === 'dark' ? t.light : t.dark}
          </button>
        </div>

        <div className="w-full max-w-2xl space-y-6">
          <div className="text-center">
            <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-xl border border-[#F59E0B]/40 bg-[var(--accent-soft)] font-mono text-base font-bold text-[var(--accent)]">
              TM
            </div>
            <h1 className="text-xl font-semibold tracking-tight">
              {isZh ? '选择 Tarmac 运行模式' : 'Choose Tarmac Mode'}
            </h1>
            <p className="mt-1 text-xs text-[var(--ink-secondary)]">
              {isZh
                ? '随时可在顶部栏或系统托盘右键一键切换，像 Magpie 一样顺手。'
                : 'Switch anytime from the top bar or system tray menu.'}
            </p>
          </div>

          {authError ? (
            <div className="rounded border border-[#EF4444]/40 bg-[#EF4444]/10 p-3 text-xs text-[var(--danger-text)]">
              {authError}
            </div>
          ) : null}

          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <div className="flex flex-col justify-between rounded-xl border border-[var(--border-strong)] bg-[var(--bg-panel)] p-5 shadow-lg">
              <div className="space-y-2.5">
                <div className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-[#10B981]/30 bg-[#10B981]/10 text-[var(--ok-text)]">
                  <Laptop className="h-5 w-5" />
                </div>
                <h2 className="text-base font-semibold">
                  {isZh ? '本机模式（Local Mode）' : 'Local Mode'}
                </h2>
                <p className="text-xs leading-relaxed text-[var(--ink-secondary)]">
                  {isZh
                    ? '在本机后台自动运行轻量 Tarmac 后端与 SQLite（自动避让冲突端口），免登录直接进入，所有数据与密码本仅保存在本机。'
                    : 'Runs a lightweight local backend & SQLite automatically (auto-selects a free local port). Zero sign-in required; all data stays on this machine.'}
                </p>
              </div>
              <button
                type="button"
                disabled={switchingMode}
                onClick={() => void activateMode('local')}
                className="mt-5 w-full rounded bg-[var(--accent)] py-2 text-xs font-semibold text-[var(--accent-ink)] hover:bg-[var(--accent-hover)] disabled:opacity-50"
              >
                {switchingMode ? (isZh ? '正在启动本机后端…' : 'Starting local backend…') : isZh ? '进入本机模式（免登录）' : 'Start Local Mode (No Login)'}
              </button>
            </div>

            <div className="flex flex-col justify-between rounded-xl border border-[var(--border-strong)] bg-[var(--bg-panel)] p-5 shadow-lg">
              <div className="space-y-2.5">
                <div className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-[#F59E0B]/35 bg-[var(--accent-soft)] text-[var(--accent)]">
                  <Cloud className="h-5 w-5" />
                </div>
                <h2 className="text-base font-semibold">
                  {isZh ? '云端模式（Cloud Mode）' : 'Cloud Mode'}
                </h2>
                <p className="text-xs leading-relaxed text-[var(--ink-secondary)]">
                  {isZh
                    ? '本机不启动后端，纯桌面客户端直连你的云端控制面（Cloudflare Workers / VPS）。连接后需通过邮箱 OTP 或 API Token 认证登录。'
                    : 'Pure desktop client with zero local backend overhead. Connects to your Cloudflare Workers / VPS control plane and requires Email OTP or API Token sign-in.'}
                </p>
                <input
                  value={cloudUrlInput}
                  onChange={(e) => setCloudUrlInput(e.target.value)}
                  placeholder="https://ops.example.com"
                  className="mt-2 w-full rounded border border-[var(--border-strong)] bg-[var(--bg-apron)] px-2.5 py-1.5 font-mono text-xs text-[var(--ink-primary)] focus:border-[#F59E0B] focus:outline-none"
                />
              </div>
              <button
                type="button"
                disabled={switchingMode}
                onClick={() => void activateMode('cloud', cloudUrlInput)}
                className="mt-4 w-full rounded border border-[var(--border-strong)] bg-[var(--bg-panel-elevated)] py-2 text-xs font-semibold text-[var(--ink-primary)] hover:border-[#F59E0B] disabled:opacity-50"
              >
                {isZh ? '下一步：登录云端控制面' : 'Next: Sign In to Cloud'}
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (desktop && appMode === 'local' && !whoami) {
    const isZh = locale === 'zh';
    return wrapWinFrame(
      <div className="apron-grid relative flex min-h-full items-center justify-center p-6">
        <div className="w-full max-w-md rounded-xl border border-[var(--border-strong)] bg-[var(--bg-panel)] p-6 shadow-2xl space-y-4">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-lg border border-[#10B981]/35 bg-[#10B981]/10 text-[var(--ok-text)]">
              <Laptop className="h-5 w-5" />
            </div>
            <div>
              <h1 className="text-base font-semibold">
                {isZh ? '本机模式启动中' : 'Starting Local Mode'}
              </h1>
              <p className="text-xs text-[var(--ink-secondary)]">
                {isZh ? '本机模式免登录，正在连接本地 Tarmac 后端…' : 'No sign-in needed. Connecting to local Tarmac backend…'}
              </p>
            </div>
          </div>
          {authError ? (
            <div className="rounded border border-[#EF4444]/40 bg-[#EF4444]/10 p-3 text-xs text-[var(--danger-text)]">
              {authError}
            </div>
          ) : null}
          <div className="flex items-center gap-2 pt-1">
            <button
              type="button"
              disabled={switchingMode}
              onClick={() => void activateMode('local')}
              className="flex-1 rounded bg-[var(--accent)] py-2 text-xs font-semibold text-[var(--accent-ink)] hover:bg-[var(--accent-hover)] disabled:opacity-50"
            >
              {switchingMode ? (isZh ? '启动中…' : 'Starting…') : isZh ? '重试启动本机后端' : 'Retry Local Backend'}
            </button>
            <button
              type="button"
              onClick={() => void activateMode('cloud')}
              className="rounded border border-[var(--border-strong)] bg-[var(--bg-panel-elevated)] px-3 py-2 text-xs text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
            >
              {isZh ? '改用云端模式' : 'Switch to Cloud'}
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (authChecking) {
    const isZh = locale === 'zh';
    return wrapWinFrame(
      <div
        data-testid="auth-boot-splash"
        className="apron-grid flex min-h-full items-center justify-center p-6 text-xs text-[var(--ink-secondary)]"
      >
        <div className="flex items-center gap-3 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-panel)] px-5 py-4 shadow-xl">
          <div className="flex h-8 w-8 items-center justify-center rounded border border-[#F59E0B]/40 bg-[var(--accent-soft)] font-mono text-xs font-bold text-[var(--accent)]">
            TM
          </div>
          <div className="flex items-center gap-2">
            <RefreshCw className="h-3.5 w-3.5 animate-spin text-[var(--accent)]" />
            <span>{isZh ? '正在恢复登录状态…' : 'Restoring session…'}</span>
          </div>
        </div>
      </div>,
    );
  }

  if (!whoami) {
    const needsSetup = setupInitialized === false;
    const rememberMeControl = (
      <label className="flex cursor-pointer select-none items-center gap-2 text-[11px] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]">
        <input
          type="checkbox"
          data-testid="remember-me-checkbox"
          checked={rememberMe}
          onChange={(e) => handleToggleRemember(e.target.checked)}
          className="h-3.5 w-3.5 accent-[#F59E0B] rounded border-[var(--border-strong)]"
        />
        <span>
          {locale === 'zh'
            ? '记住我（30 天内免重新登录）'
            : 'Remember me (stay signed in for 30 days)'}
        </span>
      </label>
    );
    return wrapWinFrame(
      <div className="apron-grid relative flex min-h-full flex-col items-center justify-center px-4 pt-16 pb-8 sm:p-6">
        <div className={`fixed ${showWinTitlebar ? 'top-12' : 'top-3 sm:top-4'} right-3 sm:right-4 z-20 flex items-center gap-2`}>
          {desktop ? (
            <div className="inline-flex items-center rounded border border-[var(--border-hairline)] bg-[var(--bg-panel)] p-0.5 text-[11px] shadow-sm">
              <button
                type="button"
                disabled={switchingMode}
                onClick={() => void activateMode('local')}
                className={`inline-flex items-center gap-1 rounded px-2 py-1 font-medium transition-colors ${
                  appMode === 'local'
                    ? 'bg-[var(--accent)] text-[var(--accent-ink)]'
                    : 'text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
                }`}
              >
                <Laptop className="h-3 w-3" />
                {locale === 'zh' ? '本机' : 'Local'}
              </button>
              <button
                type="button"
                disabled={switchingMode}
                onClick={() => void activateMode('cloud')}
                className={`inline-flex items-center gap-1 rounded px-2 py-1 font-medium transition-colors ${
                  appMode === 'cloud'
                    ? 'bg-[var(--accent)] text-[var(--accent-ink)]'
                    : 'text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
                }`}
              >
                <Cloud className="h-3 w-3" />
                {locale === 'zh' ? '云端' : 'Cloud'}
              </button>
            </div>
          ) : null}
          {!desktop && !isStandalone ? (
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

          {needsSetup && !desktop ? (
            <div className="mb-4 rounded border border-[#F59E0B]/35 bg-[var(--accent-soft)] p-3 text-xs text-[var(--accent-text)]">
              {t.setupBanner}
            </div>
          ) : (
            <div className="mb-4 grid grid-cols-2 rounded border border-[var(--border-hairline)] bg-[var(--bg-apron)] p-1 text-xs">
              <button
                type="button"
                onClick={() => {
                  setLoginMode(desktop ? 'browser' : 'email');
                  setAuthError(null);
                }}
                className={`inline-flex items-center justify-center gap-1.5 rounded py-1.5 font-medium transition-colors ${
                  (desktop ? loginMode === 'browser' : loginMode === 'email')
                    ? 'bg-[var(--bg-panel)] text-[var(--ink-primary)] shadow-sm'
                    : 'text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
                }`}
              >
                {desktop ? <ExternalLink className="h-3.5 w-3.5" /> : <Mail className="h-3.5 w-3.5" />}
                {desktop ? (locale === 'zh' ? '浏览器授权登录' : 'Browser Sign-In') : t.tabEmailCode}
              </button>
              <button
                type="button"
                onClick={() => {
                  setLoginMode('token');
                  setDeviceAuthPending(null);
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

          {desktop && loginMode === 'browser' ? (
            deviceAuthPending ? (
              <div className="space-y-4 text-xs">
                <div className="rounded border border-[#F59E0B]/35 bg-[var(--accent-soft)] p-3 text-[var(--accent-text)]">
                  {locale === 'zh'
                    ? '已为你打开系统浏览器，请在网页中确认下方授权码并点击「批准」：'
                    : 'Opened your browser. Confirm the code below and click Approve:'}
                </div>
                <div className="rounded border border-[var(--border-strong)] bg-[var(--bg-apron)] py-4 text-center font-mono text-2xl font-bold tracking-[0.28em] text-[var(--ink-primary)]">
                  {deviceAuthPending.userCode}
                </div>
                <div className="flex items-center justify-between text-[11px] text-[var(--ink-secondary)]">
                  <span>{locale === 'zh' ? '等待浏览器确认授权…' : 'Waiting for browser approval…'}</span>
                  <span className="font-mono text-[var(--ink-muted)]">{deviceAuthPending.cloudUrl}</span>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void openExternalUrl(deviceAuthPending.verificationUrl)}
                    className="flex-1 inline-flex items-center justify-center gap-1.5 rounded bg-[var(--accent)] py-2 font-semibold text-[var(--accent-ink)] hover:bg-[var(--accent-hover)]"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                    {locale === 'zh' ? '重新打开浏览器' : 'Re-open Browser'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setDeviceAuthPending(null)}
                    className="rounded border border-[var(--border-strong)] bg-[var(--bg-panel-elevated)] px-3 py-2 text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                  >
                    {locale === 'zh' ? '取消' : 'Cancel'}
                  </button>
                </div>
              </div>
            ) : (
              <form onSubmit={handleStartBrowserLogin} className="space-y-4 text-xs">
                <label className="block space-y-1">
                  <span className="text-[var(--ink-secondary)]">
                    {locale === 'zh' ? '云端控制面地址' : 'Cloud Control Plane URL'}
                  </span>
                  <input
                    required
                    autoFocus
                    placeholder="https://ops.example.com"
                    value={cloudUrlInput}
                    onChange={(e) => setCloudUrlInput(e.target.value)}
                    className="w-full rounded border border-[var(--border-strong)] bg-[var(--bg-apron)] px-3 py-2 font-mono text-[var(--ink-primary)] focus:border-[#F59E0B] focus:outline-none"
                  />
                </label>
                <p className="text-[11px] leading-relaxed text-[var(--ink-secondary)]">
                  {locale === 'zh'
                    ? '点击下方按钮将唤起系统浏览器完成邮箱验证码登录并授权桌面客户端，适用于任意自托管 Tarmac 云端实例。'
                    : 'Opens your default browser to sign in with Email OTP and authorize this desktop client. Works with any self-hosted Tarmac server.'}
                </p>
                {rememberMeControl}
                <button
                  type="submit"
                  disabled={connecting}
                  className="w-full inline-flex items-center justify-center gap-1.5 rounded bg-[var(--accent)] py-2 font-semibold text-[var(--accent-ink)] hover:bg-[var(--accent-hover)] disabled:opacity-50"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                  {connecting
                    ? locale === 'zh'
                      ? '正在连接云端…'
                      : 'Connecting…'
                    : locale === 'zh'
                      ? '在浏览器中授权登录'
                      : 'Sign In via Browser'}
                </button>
              </form>
            )
          ) : needsSetup || loginMode === 'email' ? (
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
                {rememberMeControl}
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
                {rememberMeControl}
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
                const clean = desktop ? normalizeCloudUrl(cloudUrlInput || baseUrl) : baseUrl.trim().replace(/\/+$/, '');
                if (desktop && clean) {
                  saveCloudUrl(clean);
                  setCloudUrlInput(clean);
                }
                void verifyConnection(clean, token, false);
              }}
              className="space-y-4 text-xs"
            >
              <label className="block space-y-1">
                <span className="text-[var(--ink-secondary)]">{t.controlPlaneUrl}</span>
                <input
                  required={desktop}
                  placeholder="https://ops.example.com"
                  value={desktop ? cloudUrlInput : baseUrl}
                  onChange={(e) => {
                    if (desktop) setCloudUrlInput(e.target.value);
                    else setBaseUrl(e.target.value);
                  }}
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

              {rememberMeControl}

              <button
                type="submit"
                disabled={connecting}
                className="w-full rounded bg-[var(--accent)] py-2 font-semibold text-[var(--accent-ink)] hover:bg-[var(--accent-hover)] disabled:opacity-50"
              >
                {connecting ? t.connecting : t.signInWithToken}
              </button>
            </form>
          )}
          {!desktop && !isStandalone && !pwaBannerDismissed && (pwaPlatform.isMobile || Boolean(installPrompt)) ? (
            <PwaInstallBanner
              locale={locale}
              platformInfo={pwaPlatform}
              hasNativePrompt={Boolean(installPrompt)}
              onInstallClick={() => void handleInstallClick()}
              onDismiss={dismissPwaBanner}
              className="mt-4 rounded-lg"
            />
          ) : null}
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

  const isLocalMode = desktop && appMode === 'local';

  const navItems: { id: NavTab; label: string; icon: React.ReactNode; badge?: number }[] = [
    { id: 'overview', label: t.nav.overview, icon: <Activity className="h-4 w-4" /> },
    { id: 'devices', label: t.nav.devices, icon: <Server className="h-4 w-4" />, badge: devices.length },
    { id: 'services', label: t.nav.services, icon: <Box className="h-4 w-4" />, badge: services.length },
    { id: 'tasks', label: t.nav.tasks, icon: <Clock className="h-4 w-4" />, badge: tasks.length },
    { id: 'vault', label: t.nav.vault, icon: <Lock className="h-4 w-4" />, badge: secrets.length },
    { id: 'tokens', label: t.nav.tokens, icon: <KeyRound className="h-4 w-4" />, badge: tokens.filter((tk) => !tk.revokedAt).length },
    ...(!isLocalMode
      ? [{ id: 'users' as NavTab, label: t.nav.users, icon: <Users className="h-4 w-4" />, badge: users.length }]
      : []),
    { id: 'alerts', label: t.nav.alerts, icon: <Bell className="h-4 w-4" />, badge: alerts.length },
    { id: 'audit', label: t.nav.audit, icon: <FileText className="h-4 w-4" /> },
    { id: 'settings', label: locale === 'zh' ? '设置' : 'Settings', icon: <Settings className="h-4 w-4" /> },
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

  const handleUpgradeLocalTools = async () => {
    if (!desktop) return;
    setUpgradingLocalTools(true);
    try {
      await installTarmacCli();
      const skillRes = await installAgentSkill();
      setLocalCliSkillStatus(skillRes.status);
      notify(
        locale === 'zh'
          ? '已一键升级本机 CLI 与全局 Agent Skill'
          : 'Upgraded local CLI and global Agent Skill',
      );
    } catch (err) {
      notify(err instanceof Error ? err.message : locale === 'zh' ? '本机工具升级失败' : 'Local upgrade failed');
    } finally {
      setUpgradingLocalTools(false);
    }
  };

  const handleQuickUpgradeDevice = async (d: DeviceRecord) => {
    if (!d.supportsSelfUpdate) {
      openDeviceDetail(d.id);
      return;
    }
    setUpgradingDeviceIds((prev) => ({ ...prev, [d.id]: true }));
    try {
      const res = await api.upgradeDevice(d.id);
      notify(
        res.mode === 'heartbeat_queued'
          ? locale === 'zh'
            ? `已下发升级任务至 ${d.name}（将在下次心跳自动升级）`
            : `Queued upgrade for ${d.name} on next heartbeat`
          : locale === 'zh'
            ? `${d.name} 需在详情页执行一次旧版升级命令`
            : `${d.name} requires legacy upgrade command`,
      );
      await refreshAll();
    } catch (err) {
      notify(err instanceof Error ? err.message : locale === 'zh' ? '触发升级失败' : 'Upgrade failed');
    } finally {
      setUpgradingDeviceIds((prev) => {
        const next = { ...prev };
        delete next[d.id];
        return next;
      });
    }
  };

  const handleUpgradeAllOutdated = async () => {
    const targets = devices.filter(
      (d) =>
        d.updateAvailable &&
        d.supportsSelfUpdate &&
        d.pendingUpgrade?.status !== 'queued' &&
        d.pendingUpgrade?.status !== 'in_progress',
    );
    if (targets.length === 0) return;
    setUpgradingAllDevices(true);
    let queued = 0;
    try {
      for (const dev of targets) {
        const res = await api.upgradeDevice(dev.id);
        if (res.mode === 'heartbeat_queued') queued += 1;
      }
      notify(
        locale === 'zh'
          ? `已向 ${queued} 台受控端下发一键升级任务`
          : `Queued remote upgrade for ${queued} agent(s)`,
      );
      await refreshAll();
    } catch (err) {
      notify(err instanceof Error ? err.message : locale === 'zh' ? '批量升级失败' : 'Batch upgrade failed');
    } finally {
      setUpgradingAllDevices(false);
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

  const showMobilePwaBanner =
    !desktop && !isStandalone && !pwaBannerDismissed && (pwaPlatform.isMobile || Boolean(installPrompt));
  const activeNavItem = navItems.find((item) => item.id === tab);
  const mobileTitle =
    activeDetail?.kind === 'device'
      ? devices.find((d) => d.id === activeDetail.id || d.name === activeDetail.id)?.name ?? activeDetail.id
      : activeDetail?.kind === 'service'
        ? services.find((s) => s.id === activeDetail.id || s.name === activeDetail.id)?.name ?? activeDetail.id
        : activeNavItem?.label ?? 'Tarmac';

  return wrapWinFrame(
    <div className="flex h-full overflow-hidden bg-[var(--bg-apron)] text-[var(--ink-primary)]">
      {/* Desktop Left Sidebar */}
      <aside className="hidden h-full w-56 shrink-0 flex-col overflow-hidden border-r border-[var(--border-hairline)] bg-[var(--bg-sidebar)] md:flex">
        {!showWinTitlebar ? (
          <div className="flex shrink-0 items-center gap-2.5 border-b border-[var(--border-hairline)] px-4 py-3.5">
            <div className="flex h-7 w-7 items-center justify-center rounded border border-[#F59E0B]/40 bg-[var(--accent-soft)] font-mono text-xs font-bold text-[var(--accent)]">
              TM
            </div>
            <div className="leading-tight">
              <div className="text-sm font-semibold tracking-tight">TARMAC</div>
              <div className="font-mono text-[10px] text-[var(--ink-muted)]">APRON v0.2</div>
            </div>
          </div>
        ) : null}

        <nav className="min-h-0 flex-1 space-y-0.5 overflow-y-auto p-2.5">
          {navItems.map((item) => {
            const active = !activeDetail && tab === item.id;
            return (
              <button
                key={item.id}
                data-tour={`nav-${item.id}`}
                onClick={() => navigateTab(item.id)}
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

        <div className="shrink-0 border-t border-[var(--border-hairline)] p-3 text-xs">
          {isLocalMode ? (
            <>
              <div className="mb-2 flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 font-medium text-[var(--ink-primary)]">
                  <span className="h-2 w-2 rounded-full bg-[#10B981]" />
                  {locale === 'zh' ? '本机模式' : 'Local Mode'}
                </span>
                <span className="shrink-0 rounded border border-[#10B981]/30 bg-[#10B981]/10 px-1.5 py-0.5 font-mono text-[9px] text-[var(--ok-text)]">
                  LOCAL
                </span>
              </div>
              <div className="mb-2 truncate font-mono text-[10px] text-[var(--ink-muted)]" title={baseUrl}>
                {baseUrl.replace(/^https?:\/\//, '')}
              </div>
              <button
                type="button"
                disabled={switchingMode}
                onClick={() => void activateMode('cloud')}
                className="flex w-full items-center justify-center gap-1.5 rounded border border-[var(--border-hairline)] py-1.5 text-[11px] text-[var(--ink-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--ink-primary)] disabled:opacity-50"
              >
                <Cloud className="h-3.5 w-3.5" />
                {locale === 'zh' ? '切换到云端模式' : 'Switch to Cloud'}
              </button>
            </>
          ) : (
            <>
              <div className="mb-2 flex items-center justify-between gap-2">
                <span className="truncate font-mono text-[11px] text-[var(--ink-secondary)]">{whoami.name}</span>
                <span className="shrink-0 rounded border border-[#F59E0B]/30 bg-[var(--accent-soft)] px-1.5 py-0.5 font-mono text-[9px] text-[var(--accent-text)]">
                  {whoami.role === 'super_admin' ? 'SUPER' : whoami.role === 'viewer' ? 'VIEWER' : 'ADMIN'}
                </span>
              </div>
              <button
                onClick={() => void handleSignOut()}
                className="flex w-full items-center justify-center gap-1.5 rounded border border-[var(--border-hairline)] py-1.5 text-[11px] text-[var(--ink-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--ink-primary)]"
              >
                <LogOut className="h-3.5 w-3.5" />
                {t.signOut}
              </button>
            </>
          )}
        </div>
      </aside>

      {/* Mobile Slide-Over Navigation Drawer */}
      {mobileNavOpen ? (
        <div
          className="fixed inset-0 z-50 flex bg-black/60 backdrop-blur-[1px] md:hidden"
          onClick={(e) => {
            if (e.target === e.currentTarget) setMobileNavOpen(false);
          }}
        >
          <aside
            data-testid="mobile-nav-drawer"
            className="safe-top safe-bottom flex h-full w-72 max-w-[85vw] flex-col overflow-hidden border-r border-[var(--border-hairline)] bg-[var(--bg-sidebar)] shadow-2xl"
          >
            <div className="flex shrink-0 items-center justify-between border-b border-[var(--border-hairline)] px-4 py-3.5">
              <div className="flex items-center gap-2.5">
                <div className="flex h-7 w-7 items-center justify-center rounded border border-[#F59E0B]/40 bg-[var(--accent-soft)] font-mono text-xs font-bold text-[var(--accent)]">
                  TM
                </div>
                <div className="leading-tight">
                  <div className="text-sm font-semibold tracking-tight">TARMAC</div>
                  <div className="font-mono text-[10px] text-[var(--ink-muted)]">APRON v0.2</div>
                </div>
              </div>
              <button
                type="button"
                aria-label={locale === 'zh' ? '关闭菜单' : 'Close menu'}
                onClick={() => setMobileNavOpen(false)}
                className="rounded p-1.5 text-[var(--ink-secondary)] hover:bg-[var(--bg-panel-elevated)] hover:text-[var(--ink-primary)]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <nav className="min-h-0 flex-1 space-y-0.5 overflow-y-auto p-2.5">
              {navItems.map((item) => {
                const active = !activeDetail && tab === item.id;
                return (
                  <button
                    key={item.id}
                    onClick={() => navigateTab(item.id)}
                    className={`flex w-full items-center justify-between rounded px-3 py-2.5 text-xs font-medium transition-colors ${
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

              <div className="mt-3 space-y-1.5 border-t border-[var(--border-hairline)] pt-3">
                {!desktop && !isStandalone ? (
                  <button
                    type="button"
                    onClick={() => {
                      setMobileNavOpen(false);
                      void handleInstallClick();
                    }}
                    className="flex w-full items-center gap-2 rounded border border-[#F59E0B]/40 bg-[var(--accent-soft)] px-3 py-2 text-xs font-medium text-[var(--accent-text)]"
                  >
                    <Download className="h-3.5 w-3.5" />
                    {locale === 'zh' ? '安装为手机 / 桌面应用 (PWA)' : 'Install App (PWA)'}
                  </button>
                ) : null}
                <button
                  type="button"
                  onClick={() => {
                    setMobileNavOpen(false);
                    setShowIssueToken(true);
                  }}
                  className="flex w-full items-center gap-2 rounded bg-[var(--accent)] px-3 py-2 text-xs font-semibold text-[var(--accent-ink)]"
                >
                  <Terminal className="h-3.5 w-3.5" />
                  {t.strip.authorizeAi}
                </button>
                <div className="grid grid-cols-3 gap-1.5 pt-1 text-[11px]">
                  <button
                    type="button"
                    onClick={() => {
                      setMobileNavOpen(false);
                      setShowOnboarding(true);
                    }}
                    className="flex items-center justify-center gap-1 rounded border border-[var(--border-hairline)] bg-[var(--bg-panel)] py-2 text-[var(--ink-secondary)]"
                  >
                    <BookOpen className="h-3.5 w-3.5 text-[var(--accent)]" />
                    {locale === 'zh' ? '指引' : 'Guide'}
                  </button>
                  <button
                    type="button"
                    onClick={toggleLocale}
                    className="flex items-center justify-center gap-1 rounded border border-[var(--border-hairline)] bg-[var(--bg-panel)] py-2 text-[var(--ink-secondary)]"
                  >
                    <Globe className="h-3.5 w-3.5" />
                    {locale === 'zh' ? 'EN' : '中文'}
                  </button>
                  <button
                    type="button"
                    onClick={toggleTheme}
                    className="flex items-center justify-center gap-1 rounded border border-[var(--border-hairline)] bg-[var(--bg-panel)] py-2 text-[var(--ink-secondary)]"
                  >
                    {theme === 'dark' ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
                    {theme === 'dark' ? t.light : t.dark}
                  </button>
                </div>
              </div>
            </nav>

            <div className="shrink-0 border-t border-[var(--border-hairline)] p-3 text-xs">
              <div className="mb-2 flex items-center justify-between gap-2">
                <span className="truncate font-mono text-[11px] text-[var(--ink-secondary)]">{whoami.name}</span>
                <span className="shrink-0 rounded border border-[#F59E0B]/30 bg-[var(--accent-soft)] px-1.5 py-0.5 font-mono text-[9px] text-[var(--accent-text)]">
                  {whoami.role === 'super_admin' ? 'SUPER' : whoami.role === 'viewer' ? 'VIEWER' : 'ADMIN'}
                </span>
              </div>
              <button
                onClick={() => void handleSignOut()}
                className="flex w-full items-center justify-center gap-1.5 rounded border border-[var(--border-hairline)] py-1.5 text-[11px] text-[var(--ink-secondary)]"
              >
                <LogOut className="h-3.5 w-3.5" />
                {t.signOut}
              </button>
            </div>
          </aside>
        </div>
      ) : null}

      {/* Main Content */}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        {/* Mobile Top Bar */}
        <header className="safe-top flex shrink-0 items-center justify-between gap-2 border-b border-[var(--border-hairline)] bg-[var(--bg-sidebar)]/95 px-3 py-2.5 md:hidden">
          <div className="flex min-w-0 items-center gap-2">
            <button
              type="button"
              data-testid="mobile-menu-btn"
              aria-label={locale === 'zh' ? '打开导航菜单' : 'Open navigation'}
              onClick={() => setMobileNavOpen(true)}
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded border border-[var(--border-hairline)] bg-[var(--bg-panel)] text-[var(--ink-primary)]"
            >
              <Menu className="h-4 w-4" />
            </button>
            <div className="flex min-w-0 items-center gap-1.5">
              <span className="truncate text-sm font-semibold text-[var(--ink-primary)]">{mobileTitle}</span>
              <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-[var(--border-hairline)] bg-[var(--bg-panel)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--ink-secondary)]">
                <span className="h-1.5 w-1.5 rounded-full bg-[#10B981]" />
                {overview?.counts.devicesOnline ?? 0}
              </span>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {!desktop && !isStandalone ? (
              <button
                type="button"
                onClick={() => void handleInstallClick()}
                className="inline-flex items-center gap-1 rounded border border-[#F59E0B]/40 bg-[var(--accent-soft)] px-2 py-1.5 text-[11px] font-semibold text-[var(--accent-text)]"
              >
                <Download className="h-3.5 w-3.5" />
                <span>{locale === 'zh' ? '安装' : 'App'}</span>
              </button>
            ) : null}
            <button
              type="button"
              aria-label={t.strip.refresh}
              onClick={() => void refreshAll()}
              className="flex h-8 w-8 items-center justify-center rounded border border-[var(--border-hairline)] bg-[var(--bg-panel)] text-[var(--ink-secondary)]"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            </button>
            <button
              type="button"
              aria-label={t.strip.addDevice}
              onClick={() => setShowAddDevice(true)}
              className="flex h-8 w-8 items-center justify-center rounded bg-[var(--accent)] text-[var(--accent-ink)]"
            >
              <Plus className="h-4 w-4" />
            </button>
          </div>
        </header>

        {/* Desktop Signature Fleet Telemetry Strip */}
        <header className="hidden shrink-0 flex-wrap items-center justify-between gap-3 border-b border-[var(--border-hairline)] bg-[var(--bg-sidebar)]/95 px-6 py-3 md:flex">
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
            {desktop ? (
              <div data-tour="mode-switch" className="inline-flex items-center rounded border border-[var(--border-hairline)] bg-[var(--bg-apron)] p-0.5 text-[11px]">
                <button
                  type="button"
                  disabled={switchingMode}
                  onClick={() => void activateMode('local')}
                  className={`inline-flex items-center gap-1 rounded px-2 py-1 font-medium transition-colors ${
                    appMode === 'local'
                      ? 'bg-[var(--accent)] text-[var(--accent-ink)]'
                      : 'text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
                  }`}
                >
                  <Laptop className="h-3 w-3" />
                  {locale === 'zh' ? '本机' : 'Local'}
                </button>
                <button
                  type="button"
                  disabled={switchingMode}
                  onClick={() => void activateMode('cloud')}
                  className={`inline-flex items-center gap-1 rounded px-2 py-1 font-medium transition-colors ${
                    appMode === 'cloud'
                      ? 'bg-[var(--accent)] text-[var(--accent-ink)]'
                      : 'text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
                  }`}
                >
                  <Cloud className="h-3 w-3" />
                  {locale === 'zh' ? '云端' : 'Cloud'}
                </button>
              </div>
            ) : null}
            {!desktop && !isStandalone ? (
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
              onClick={() => setShowOnboarding(true)}
              className="inline-flex items-center gap-1.5 rounded border border-[var(--border-hairline)] bg-[var(--bg-panel)] px-2.5 py-1.5 text-xs text-[var(--ink-secondary)] hover:border-[#F59E0B]/50 hover:text-[var(--ink-primary)]"
            >
              <BookOpen className="h-3.5 w-3.5 text-[var(--accent)]" />
              {locale === 'zh' ? '新手指引' : 'Guide'}
            </button>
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
              type="button"
              onClick={() => setShowAiConnect(true)}
              className="inline-flex items-center gap-1.5 rounded border border-[#F59E0B]/40 bg-[var(--accent-soft)] px-2.5 py-1.5 text-xs font-medium text-[var(--accent-text)] hover:border-[#F59E0B]"
            >
              <Sparkles className="h-3.5 w-3.5" />
              {locale === 'zh' ? 'AI 一键接入' : 'AI Quick-Connect'}
            </button>
            <button
              data-tour="add-device"
              onClick={() => setShowAddDevice(true)}
              className="inline-flex items-center gap-1.5 rounded border border-[var(--border-strong)] bg-[var(--bg-panel-elevated)] px-3 py-1.5 text-xs font-medium text-[var(--ink-primary)] hover:border-[#4B5563]"
            >
              <Plus className="h-3.5 w-3.5" />
              {t.strip.addDevice}
            </button>
            <button
              data-tour="authorize-ai"
              onClick={() => setShowIssueToken(true)}
              className="inline-flex items-center gap-1.5 rounded bg-[var(--accent)] px-3 py-1.5 text-xs font-semibold text-[var(--accent-ink)] hover:bg-[var(--accent-hover)]"
            >
              <Terminal className="h-3.5 w-3.5" />
              {t.strip.authorizeAi}
            </button>
          </div>
        </header>

        {showMobilePwaBanner ? (
          <PwaInstallBanner
            locale={locale}
            platformInfo={pwaPlatform}
            hasNativePrompt={Boolean(installPrompt)}
            onInstallClick={() => void handleInstallClick()}
            onDismiss={dismissPwaBanner}
            className="mx-3 mt-2.5 shrink-0 rounded-lg md:hidden"
          />
        ) : null}

        <main ref={mainScrollRef} className="min-h-0 flex-1 overflow-y-auto p-3.5 sm:p-5 md:p-6">
          {desktop &&
          !dismissLocalUpdateBanner &&
          localCliSkillStatus &&
          (localCliSkillStatus.cliOutdated || localCliSkillStatus.skillOutdated) ? (
            <div className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#F59E0B]/40 bg-[var(--accent-soft)] px-3.5 py-2.5 text-xs">
              <div className="text-[var(--accent-text)]">
                {locale === 'zh'
                  ? `检测到本机工具落后于桌面端 v${localCliSkillStatus.guiVersion ?? APP_VERSION}（${
                      [
                        localCliSkillStatus.cliOutdated
                          ? `CLI ${localCliSkillStatus.cliVersion ? `v${localCliSkillStatus.cliVersion}` : '旧版'}`
                          : null,
                        localCliSkillStatus.skillOutdated ? 'Agent Skill 待同步' : null,
                      ]
                        .filter(Boolean)
                        .join(' / ')
                    }）。`
                  : `Local AI tools are behind Desktop v${localCliSkillStatus.guiVersion ?? APP_VERSION}.`}
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={upgradingLocalTools}
                  onClick={() => void handleUpgradeLocalTools()}
                  className="inline-flex items-center gap-1 rounded bg-[var(--accent)] px-2.5 py-1 text-[11px] font-semibold text-[var(--accent-ink)] hover:bg-[var(--accent-hover)] disabled:opacity-50"
                >
                  <ArrowUpCircle className="h-3 w-3" />
                  {upgradingLocalTools
                    ? locale === 'zh'
                      ? '升级中…'
                      : 'Upgrading…'
                    : locale === 'zh'
                      ? '一键升级本机 CLI & Skill'
                      : 'Upgrade Local CLI & Skill'}
                </button>
                <button
                  type="button"
                  onClick={() => setDismissLocalUpdateBanner(true)}
                  className="rounded border border-[var(--border-strong)] bg-[var(--bg-panel)] px-2 py-1 text-[11px] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                >
                  {locale === 'zh' ? '稍后' : 'Dismiss'}
                </button>
              </div>
            </div>
          ) : null}

          {activeDetail?.kind === 'device' ? (() => {
            const targetDevice = devices.find((d) => d.id === activeDetail.id || d.name === activeDetail.id);
            if (!targetDevice) {
              return (
                <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-panel)] p-6 space-y-3 text-xs">
                  <div className="text-sm font-semibold text-[var(--ink-primary)]">
                    {locale === 'zh' ? '未找到该设备' : 'Device not found'} ({activeDetail.id})
                  </div>
                  <button
                    type="button"
                    onClick={popDetail}
                    className="rounded border border-[var(--border-strong)] bg-[var(--bg-apron)] px-3 py-1.5 text-[var(--ink-primary)]"
                  >
                    {locale === 'zh' ? '← 返回' : '← Back'}
                  </button>
                </div>
              );
            }
            const prevTarget = detailStack.length > 1 ? detailStack[detailStack.length - 2] : null;
            const backLabel = prevTarget
              ? (locale === 'zh' ? '← 返回上一页' : '← Back')
              : (locale === 'zh' ? `返回${navItems.find((n) => n.id === tab)?.label ?? ''}` : `Back to ${navItems.find((n) => n.id === tab)?.label ?? tab}`);
            return (
              <DeviceDetailView
                device={targetDevice}
                services={services}
                tasks={tasks}
                alerts={alerts}
                api={api}
                locale={locale}
                canBackLabel={backLabel}
                onBack={popDetail}
                onSelectService={openServiceDetail}
                onRefresh={refreshAll}
                onDeleted={popDetail}
                onNotify={notify}
              />
            );
          })() : null}

          {activeDetail?.kind === 'service' ? (() => {
            const targetService = services.find((s) => s.id === activeDetail.id || s.name === activeDetail.id);
            if (!targetService) {
              return (
                <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-panel)] p-6 space-y-3 text-xs">
                  <div className="text-sm font-semibold text-[var(--ink-primary)]">
                    {locale === 'zh' ? '未找到该服务' : 'Service not found'} ({activeDetail.id})
                  </div>
                  <button
                    type="button"
                    onClick={popDetail}
                    className="rounded border border-[var(--border-strong)] bg-[var(--bg-apron)] px-3 py-1.5 text-[var(--ink-primary)]"
                  >
                    {locale === 'zh' ? '← 返回' : '← Back'}
                  </button>
                </div>
              );
            }
            const hostDevice = devices.find((d) => d.id === targetService.deviceId);
            const prevTarget = detailStack.length > 1 ? detailStack[detailStack.length - 2] : null;
            const backLabel = prevTarget
              ? (locale === 'zh' ? '← 返回上一页' : '← Back')
              : (locale === 'zh' ? `返回${navItems.find((n) => n.id === tab)?.label ?? ''}` : `Back to ${navItems.find((n) => n.id === tab)?.label ?? tab}`);
            return (
              <ServiceDetailView
                service={targetService}
                device={hostDevice}
                alerts={alerts}
                api={api}
                locale={locale}
                canBackLabel={backLabel}
                onBack={popDetail}
                onSelectDevice={openDeviceDetail}
                onRefresh={refreshAll}
                onDeleted={popDetail}
                onNotify={notify}
              />
            );
          })() : null}

          {!activeDetail && tab === 'overview' ? (
            <div className="space-y-6">
              {devices.length === 0 ? (
                <div className="rounded-xl border border-[#F59E0B]/35 bg-[var(--bg-panel)] p-5 shadow-sm">
                  <div className="flex flex-wrap items-start justify-between gap-4">
                    <div className="space-y-1.5">
                      <div className="inline-flex items-center gap-2 text-sm font-semibold text-[var(--ink-primary)]">
                        <BookOpen className="h-4 w-4 text-[var(--accent)]" />
                        {locale === 'zh' ? '欢迎使用 Tarmac — AI 跨设备遥控器 & 密码本' : 'Welcome to Tarmac — AI Remote Control & Vault'}
                      </div>
                      <p className="max-w-2xl text-xs leading-relaxed text-[var(--ink-secondary)]">
                        {locale === 'zh'
                          ? desktop
                            ? '当前还没有设备接入。点右侧「+ 添加设备」可以一键接入本机，或按公网/局域网/Tailscale 向导接进你的服务器与显卡机；再点「授权 AI CLI」一键配好本机 CLI 与全局 Skill，以后部署、查端口、用显卡和管密码全交给 AI。'
                            : '当前还没有设备接入。点右侧「+ 添加设备」接进你的服务器或显卡机（支持一键复制提示词让 AI 替你装好）；把 API Key 放进加密密码本，再点右上角「授权 AI CLI」即可让 Claude Code / Cursor 安全调度全部机器。'
                          : desktop
                            ? 'No devices connected yet. Click "+ Add Device" to connect this PC in one click or onboard a remote server/GPU box, then use "Authorize AI CLI" for one-click CLI & global Skill setup.'
                            : 'No devices connected yet. Click "+ Add Device" to generate a one-click command or AI prompt for your server/GPU box, store keys in Vault, and connect your AI agent via MCP or CLI.'}
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <button
                        type="button"
                        onClick={() => setShowAiConnect(true)}
                        className="inline-flex items-center gap-1.5 rounded border border-[#F59E0B]/45 bg-[var(--accent-soft)] px-3 py-1.5 font-medium text-[var(--accent-text)] hover:border-[#F59E0B]"
                      >
                        <Sparkles className="h-3.5 w-3.5" />
                        {locale === 'zh' ? '复制 AI 一键接入提示词' : 'Copy AI Connect Prompt'}
                      </button>
                      <button
                        type="button"
                        onClick={() => setShowAddDevice(true)}
                        className="inline-flex items-center gap-1.5 rounded bg-[var(--accent)] px-3 py-1.5 font-semibold text-[var(--accent-ink)] hover:bg-[var(--accent-hover)]"
                      >
                        <Plus className="h-3.5 w-3.5" />
                        {locale === 'zh' ? '添加第一台设备' : 'Add First Device'}
                      </button>
                      <button
                        type="button"
                        onClick={() => setShowOnboarding(true)}
                        className="inline-flex items-center gap-1.5 rounded border border-[var(--border-strong)] bg-[var(--bg-panel-elevated)] px-3 py-1.5 font-medium text-[var(--ink-primary)] hover:border-[#F59E0B]"
                      >
                        <BookOpen className="h-3.5 w-3.5 text-[var(--accent)]" />
                        {locale === 'zh' ? '查看完整新手指引' : 'Open Quick-Start Guide'}
                      </button>
                    </div>
                  </div>
                </div>
              ) : null}
              <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
                {[
                  { label: t.cards.devices, value: overview?.counts.devicesTotal ?? 0, sub: `${overview?.counts.devicesOnline ?? 0} ${t.cards.onlineNow}`, nav: 'devices' as NavTab },
                  { label: t.cards.services, value: overview?.counts.servicesTotal ?? 0, sub: `${overview?.counts.servicesUnhealthy ?? 0} ${t.cards.unhealthy}`, nav: 'services' as NavTab },
                  { label: t.cards.secrets, value: overview?.counts.secretsTotal ?? 0, sub: t.cards.encrypted, nav: 'vault' as NavTab },
                  { label: t.cards.tokens, value: overview?.counts.tokensActive ?? 0, sub: t.cards.directAuth, nav: 'tokens' as NavTab },
                ].map((card) => (
                  <button
                    key={card.label}
                    type="button"
                    onClick={() => navigateTab(card.nav)}
                    className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-panel)] p-4 text-left transition-colors hover:border-[var(--accent)]/50"
                  >
                    <div className="text-xs text-[var(--ink-secondary)]">{card.label}</div>
                    <div className="mt-1.5 font-mono text-2xl font-semibold text-[var(--ink-primary)] tabular-nums">
                      {card.value}
                    </div>
                    <div className="mt-1 text-[11px] text-[var(--ink-muted)]">{card.sub}</div>
                  </button>
                ))}
              </div>

              <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
                <section className="space-y-4 lg:col-span-2">
                  <div className="space-y-3">
                    <div className="flex items-center justify-between">
                      <h2 className="text-sm font-semibold">{t.overview.fleetStatus}</h2>
                      <button onClick={() => navigateTab('devices')} className="text-xs text-[var(--accent)] hover:underline">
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
                          const disks = d.metrics?.disks ?? [];
                          const primaryDisk = disks[0];
                          const extraDiskCount = Math.max(0, disks.length - 1);
                          return (
                            <div
                              key={d.id}
                              role="button"
                              tabIndex={0}
                              onClick={() => openDeviceDetail(d.id)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter' || e.key === ' ') {
                                  e.preventDefault();
                                  openDeviceDetail(d.id);
                                }
                              }}
                              className="cursor-pointer rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-panel)] p-4 space-y-3 transition-colors hover:border-[var(--accent)]/60 hover:bg-[var(--bg-panel-elevated)]/40"
                            >
                              <div className="flex items-start justify-between gap-2">
                                <div className="min-w-0">
                                  <div className="flex items-center gap-2">
                                    <span className="font-semibold text-sm text-[var(--ink-primary)] hover:text-[var(--accent)]">{d.name}</span>
                                    <span className="rounded bg-[var(--bg-panel-elevated)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--ink-secondary)]">
                                      {d.os}/{d.arch}
                                    </span>
                                  </div>
                                  <div className="mt-0.5 truncate font-mono text-[11px] text-[var(--ink-muted)]">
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
                                  label={`Disk ${primaryDisk?.mount ?? ''}${extraDiskCount > 0 ? ` (+${extraDiskCount})` : ''}`}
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
                                <span>profile: {d.profile} · {formatRelativeTime(d.lastSeenAt)}</span>
                                <span className="inline-flex items-center gap-0.5 text-[var(--accent)]">
                                  {locale === 'zh' ? '详情' : 'Details'}
                                  <ChevronRight className="h-3 w-3" />
                                </span>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  {services.length > 0 ? (
                    <div className="space-y-2.5">
                      <div className="flex items-center justify-between">
                        <h2 className="text-sm font-semibold">{locale === 'zh' ? '托管服务' : 'Hosted Services'}</h2>
                        <button onClick={() => navigateTab('services')} className="text-xs text-[var(--accent)] hover:underline">
                          {t.overview.manageAll}
                        </button>
                      </div>
                      <div className="divide-y divide-[var(--border-hairline)] rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-panel)]">
                        {services.slice(0, 6).map((s) => {
                          const dev = devices.find((d) => d.id === s.deviceId);
                          return (
                            <div
                              key={s.id}
                              role="button"
                              tabIndex={0}
                              onClick={() => openServiceDetail(s.id)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter' || e.key === ' ') {
                                  e.preventDefault();
                                  openServiceDetail(s.id);
                                }
                              }}
                              className="flex cursor-pointer items-center justify-between gap-3 px-4 py-2.5 text-xs hover:bg-[var(--bg-panel-elevated)]/60"
                            >
                              <div className="min-w-0 flex items-center gap-2.5">
                                <Box className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                                <span className="font-medium text-[var(--ink-primary)]">{s.name}</span>
                                <span className="rounded bg-[var(--bg-apron)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--ink-secondary)]">
                                  {s.runner}
                                </span>
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    openDeviceDetail(s.deviceId);
                                  }}
                                  className="font-mono text-[11px] text-[var(--accent)] hover:underline"
                                >
                                  @{dev?.name ?? s.deviceId}
                                </button>
                              </div>
                              <div className="flex shrink-0 items-center gap-2">
                                <StatusBadge status={s.healthStatus} />
                                <ChevronRight className="h-3.5 w-3.5 text-[var(--ink-muted)]" />
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  ) : null}
                </section>

                <section className="space-y-3">
                  <div className="flex items-center justify-between">
                    <h2 className="text-sm font-semibold">{t.overview.recentAudit}</h2>
                    <button onClick={() => navigateTab('audit')} className="text-xs text-[var(--accent)] hover:underline">
                      {t.overview.fullLog}
                    </button>
                  </div>
                  <div className="divide-y divide-[var(--border-hairline)] rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-panel)]">
                    {(overview?.recentAudit ?? []).slice(0, 8).map((log) => {
                      const canOpenDev = log.resourceType === 'device' && log.resourceId && devices.some((d) => d.id === log.resourceId);
                      const canOpenSvc = log.resourceType === 'service' && log.resourceId && services.some((s) => s.id === log.resourceId);
                      const fallbackDev = !canOpenDev && log.deviceId ? devices.find((d) => d.id === log.deviceId) : undefined;
                      return (
                        <div key={log.id} className="px-3.5 py-2.5 text-xs">
                          <div className="flex items-center justify-between">
                            <span className="font-mono font-medium text-[var(--ink-primary)]">{log.action}</span>
                            <span className="font-mono text-[10px] text-[var(--ink-muted)]">
                              {formatRelativeTime(log.createdAt)}
                            </span>
                          </div>
                          <div className="mt-0.5 flex items-center justify-between gap-2 text-[11px] text-[var(--ink-secondary)]">
                            <span className="truncate">
                              {log.tokenName || 'system'} ·{' '}
                              {canOpenDev ? (
                                <button
                                  type="button"
                                  onClick={() => openDeviceDetail(log.resourceId!)}
                                  className="font-mono text-[var(--accent)] hover:underline"
                                >
                                  {devices.find((d) => d.id === log.resourceId)?.name ?? log.resourceId}
                                </button>
                              ) : canOpenSvc ? (
                                <button
                                  type="button"
                                  onClick={() => openServiceDetail(log.resourceId!)}
                                  className="font-mono text-[var(--accent)] hover:underline"
                                >
                                  {services.find((s) => s.id === log.resourceId)?.name ?? log.resourceId}
                                </button>
                              ) : fallbackDev ? (
                                <button
                                  type="button"
                                  onClick={() => openDeviceDetail(fallbackDev.id)}
                                  className="font-mono text-[var(--accent)] hover:underline"
                                >
                                  {log.resourceType}@{fallbackDev.name}
                                </button>
                              ) : (
                                log.resourceType
                              )}
                            </span>
                            <span className={log.status === 'ok' || log.status === 'success' ? 'text-[var(--ok-text)]' : 'text-[var(--danger-text)]'}>
                              {log.status}
                            </span>
                          </div>
                        </div>
                      );
                    })}
                    {(overview?.recentAudit ?? []).length === 0 ? (
                      <div className="p-4 text-center text-xs text-[var(--ink-muted)]">No audit records yet.</div>
                    ) : null}
                  </div>
                </section>
              </div>
            </div>
          ) : null}

          {!activeDetail && tab === 'devices' ? (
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

              {devices.some((d) => d.updateAvailable) ? (() => {
                const outdatedCount = devices.filter((d) => d.updateAvailable).length;
                const batchEligibleCount = devices.filter(
                  (d) =>
                    d.updateAvailable &&
                    d.supportsSelfUpdate &&
                    d.pendingUpgrade?.status !== 'queued' &&
                    d.pendingUpgrade?.status !== 'in_progress',
                ).length;
                return (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#F59E0B]/40 bg-[var(--accent-soft)] px-3.5 py-2.5 text-xs">
                    <div className="text-[var(--accent-text)]">
                      {locale === 'zh'
                        ? `有 ${outdatedCount} 台受控端版本低于当前控制面（v${APP_VERSION}），可点右侧按钮远程一键升级，或执行 `
                        : `${outdatedCount} managed agent(s) are behind control plane v${APP_VERSION}. Upgrade from cards or run `}
                      <code className="rounded bg-[var(--bg-panel)] px-1.5 py-0.5 font-mono text-[11px]">
                        tarmac devices upgrade &lt;name&gt;
                      </code>
                    </div>
                    {batchEligibleCount > 0 ? (
                      <button
                        type="button"
                        disabled={upgradingAllDevices}
                        onClick={() => void handleUpgradeAllOutdated()}
                        className="inline-flex items-center gap-1.5 rounded bg-[var(--accent)] px-3 py-1 text-xs font-semibold text-[var(--accent-ink)] hover:bg-[var(--accent-hover)] disabled:opacity-50"
                      >
                        <ArrowUpCircle className="h-3.5 w-3.5" />
                        {upgradingAllDevices
                          ? locale === 'zh'
                            ? '正在下发…'
                            : 'Queueing…'
                          : locale === 'zh'
                            ? `一键升级全部受控端 (${batchEligibleCount})`
                            : `Upgrade All (${batchEligibleCount})`}
                      </button>
                    ) : null}
                  </div>
                );
              })() : null}

              <div className="space-y-3">
                {devices.map((d) => {
                  const devServices = services.filter((s) => s.deviceId === d.id);
                  const devDisks = d.metrics?.disks ?? [];
                  return (
                    <div key={d.id} className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-panel)] p-4">
                      <div className="flex flex-wrap items-start justify-between gap-4">
                        <div className="space-y-1">
                          <div className="flex flex-wrap items-center gap-2.5">
                            <button
                              type="button"
                              onClick={() => openDeviceDetail(d.id)}
                              className="text-sm font-semibold text-[var(--ink-primary)] hover:text-[var(--accent)] hover:underline"
                            >
                              {d.name}
                            </button>
                            <StatusBadge status={d.status} />
                            <span className="rounded bg-[var(--bg-panel-elevated)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--ink-secondary)]">
                              {d.os} · {d.arch}
                            </span>
                            <span className="rounded bg-[var(--bg-panel-elevated)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--ink-secondary)]">
                              {d.sleepPolicy}
                            </span>
                            {d.agentVersion ? (
                              <span className="rounded bg-[var(--bg-panel-elevated)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--ink-secondary)]">
                                Agent v{d.agentVersion}
                              </span>
                            ) : null}
                            {d.pendingUpgrade &&
                            (d.pendingUpgrade.status === 'queued' ||
                              d.pendingUpgrade.status === 'in_progress') ? (
                              <span className="rounded border border-[#3B82F6]/40 bg-[#3B82F6]/15 px-1.5 py-0.5 font-mono text-[10px] text-[#60A5FA]">
                                {locale === 'zh' ? '升级中…' : 'Upgrading…'}
                              </span>
                            ) : d.pendingUpgrade?.status === 'failed' ? (
                              <span
                                className="rounded border border-[#EF4444]/40 bg-[#EF4444]/15 px-1.5 py-0.5 font-mono text-[10px] text-[var(--danger-text)]"
                                title={d.pendingUpgrade.error ?? undefined}
                              >
                                {locale === 'zh' ? '升级失败' : 'Upgrade failed'}
                              </span>
                            ) : d.updateAvailable ? (
                              <span className="rounded border border-[#F59E0B]/45 bg-[var(--accent-soft)] px-1.5 py-0.5 font-mono text-[10px] font-medium text-[var(--accent-text)]">
                                {locale === 'zh'
                                  ? `可升级 → v${d.coreVersion ?? APP_VERSION}`
                                  : `Update → v${d.coreVersion ?? APP_VERSION}`}
                              </span>
                            ) : null}
                            {devServices.length > 0 ? (
                              <span className="rounded bg-[var(--bg-panel-elevated)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--accent-text)]">
                                {devServices.length} {locale === 'zh' ? '服务' : 'svc'}
                              </span>
                            ) : null}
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

                        <div className="flex flex-wrap items-center gap-3">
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
                          {(d.updateAvailable || d.pendingUpgrade?.status === 'failed') &&
                          d.pendingUpgrade?.status !== 'queued' &&
                          d.pendingUpgrade?.status !== 'in_progress' ? (
                            <button
                              type="button"
                              disabled={Boolean(upgradingDeviceIds[d.id])}
                              onClick={() => void handleQuickUpgradeDevice(d)}
                              className="inline-flex items-center gap-1 rounded bg-[var(--accent)] px-2.5 py-1 text-xs font-semibold text-[var(--accent-ink)] hover:bg-[var(--accent-hover)] disabled:opacity-50"
                            >
                              <ArrowUpCircle className="h-3.5 w-3.5" />
                              {upgradingDeviceIds[d.id]
                                ? locale === 'zh'
                                  ? '下发中…'
                                  : 'Sending…'
                                : locale === 'zh'
                                  ? '升级 Agent'
                                  : 'Upgrade Agent'}
                            </button>
                          ) : null}
                          <button
                            type="button"
                            onClick={() => openDeviceDetail(d.id)}
                            className="inline-flex items-center gap-1 rounded border border-[var(--accent)]/40 bg-[var(--accent-soft)] px-2.5 py-1 text-xs font-medium text-[var(--accent-text)] hover:border-[var(--accent)]"
                          >
                            {locale === 'zh' ? '详情' : 'Details'}
                            <ChevronRight className="h-3.5 w-3.5" />
                          </button>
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
                          {devDisks.slice(0, 2).map((disk) => (
                            <MetricBar
                              key={disk.mount}
                              label={`Disk ${disk.mount}`}
                              percent={disk.usedPercent}
                              warnAt={d.diskAlertPercent}
                              detail={`${formatBytes(disk.freeBytes)} free`}
                            />
                          ))}
                          {devDisks.length > 2 ? (
                            <button
                              type="button"
                              onClick={() => openDeviceDetail(d.id)}
                              className="font-mono text-[11px] text-[var(--accent)] hover:underline"
                            >
                              {locale === 'zh'
                                ? `查看全部 ${devDisks.length} 个盘符占用 →`
                                : `View all ${devDisks.length} drives →`}
                            </button>
                          ) : null}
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
                            {d.ports.length > 12 ? (
                              <button
                                type="button"
                                onClick={() => openDeviceDetail(d.id)}
                                className="rounded border border-[var(--border-hairline)] bg-[var(--bg-apron)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--accent)] hover:underline"
                              >
                                +{d.ports.length - 12} more
                              </button>
                            ) : null}
                            {d.ports.length === 0 ? <span className="text-[var(--ink-muted)]">None scanned</span> : null}
                          </div>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          ) : null}

          {!activeDetail && tab === 'services' ? (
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
                            <button
                              type="button"
                              onClick={() => openServiceDetail(s.id)}
                              className="text-left group"
                            >
                              <div className="flex items-center gap-2">
                                <span className="font-medium text-[var(--ink-primary)] group-hover:text-[var(--accent)] group-hover:underline">
                                  {s.name}
                                </span>
                                {s.ports.length > 0 ? (
                                  <span className="font-mono text-[10px] text-[var(--accent-text)]">
                                    :{s.ports.join(',')}
                                  </span>
                                ) : null}
                              </div>
                              {s.command ? <div className="font-mono text-[11px] text-[var(--ink-muted)]">{s.command}</div> : null}
                              {s.lastError ? <div className="mt-0.5 font-mono text-[10px] text-[var(--danger-text)]">{s.lastError}</div> : null}
                            </button>
                          </td>
                          <td className="px-4 py-3 font-mono">
                            <button
                              type="button"
                              onClick={() => openDeviceDetail(s.deviceId)}
                              className="text-[var(--accent)] hover:underline"
                            >
                              {dev?.name ?? s.deviceId}
                            </button>
                          </td>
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
                            <div className="inline-flex items-center gap-2.5">
                              <button
                                type="button"
                                onClick={() => openServiceDetail(s.id)}
                                className="inline-flex items-center gap-0.5 font-mono text-[11px] text-[var(--accent)] hover:underline"
                              >
                                {locale === 'zh' ? '详情' : 'Details'}
                                <ChevronRight className="h-3 w-3" />
                              </button>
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
                            </div>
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

          {!activeDetail && tab === 'tasks' ? (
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
                          <td className="px-4 py-3 font-mono">
                            <button
                              type="button"
                              onClick={() => openDeviceDetail(t.deviceId)}
                              className="text-[var(--accent)] hover:underline"
                            >
                              {dev?.name ?? t.deviceId}
                            </button>
                          </td>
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

          {!activeDetail && tab === 'vault' ? (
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
                        <td className="px-4 py-3 font-mono text-[var(--accent-text)]">
                          <span>{s.scope}</span>
                          {s.deviceId ? (
                            <button
                              type="button"
                              onClick={() => openDeviceDetail(s.deviceId!)}
                              className="ml-2 rounded border border-[var(--border-hairline)] bg-[var(--bg-apron)] px-1.5 py-0.5 text-[10px] text-[var(--accent)] hover:underline"
                            >
                              @{devices.find((d) => d.id === s.deviceId)?.name ?? s.deviceId}
                            </button>
                          ) : null}
                        </td>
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

          {!activeDetail && tab === 'tokens' ? (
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
                              {t.scope.actions.join(', ')} @{' '}
                              {t.scope.devices.map((dRef, idx) => {
                                const devMatch = devices.find((d) => d.id === dRef || d.name === dRef);
                                return (
                                  <React.Fragment key={`${dRef}-${idx}`}>
                                    {idx > 0 ? ', ' : ''}
                                    {devMatch ? (
                                      <button
                                        type="button"
                                        onClick={() => openDeviceDetail(devMatch.id)}
                                        className="text-[var(--accent)] hover:underline"
                                      >
                                        {devMatch.name}
                                      </button>
                                    ) : (
                                      dRef
                                    )}
                                  </React.Fragment>
                                );
                              })}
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

          {!activeDetail && tab === 'users' ? (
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

          {!activeDetail && tab === 'alerts' ? (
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
                          : 'Test alert logged (configure email/webhook below to deliver)',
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

              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  setSavingAlertSettings(true);
                  try {
                    const updated = await api.updateAlertSettings({
                      emailTo: alertEmailInput.trim() || null,
                      webhookUrl: alertWebhookInput.trim() || null,
                    });
                    setAlertSettings(updated);
                    setAlertEmailInput(updated.overrideEmailTo ?? updated.envEmailTo ?? '');
                    setAlertWebhookInput(updated.overrideWebhookUrl ?? updated.envWebhookUrl ?? '');
                    notify(locale === 'zh' ? '告警通知配置已保存' : 'Alert notification settings saved');
                  } catch (err) {
                    notify(err instanceof Error ? err.message : 'Failed to save alert settings');
                  } finally {
                    setSavingAlertSettings(false);
                  }
                }}
                className="space-y-3 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-panel)] p-4 text-xs"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-2 font-semibold text-[var(--ink-primary)]">
                      <Mail className="h-3.5 w-3.5 text-[var(--accent)]" />
                      {locale === 'zh' ? '告警通知通道配置' : 'Alert Notification Channels'}
                    </div>
                    <p className="mt-0.5 text-[11px] text-[var(--ink-secondary)]">
                      {locale === 'zh'
                        ? '在线修改接收告警的邮箱（支持多个，英文逗号分隔）和 Webhook 地址，保存后立即对离线告警、任务失败与测试告警生效。'
                        : 'Configure alert recipient emails (comma-separated for multiple) and optional Webhook URL directly here — takes effect immediately for offline/down/task alerts.'}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 font-mono text-[10px]">
                    <span
                      className={`rounded border px-2 py-0.5 ${
                        alertSettings?.emailSenderConfigured
                          ? 'border-[#10B981]/30 bg-[#10B981]/10 text-[var(--ok-text)]'
                          : 'border-[var(--border-hairline)] bg-[var(--bg-apron)] text-[var(--ink-muted)]'
                      }`}
                    >
                      {locale === 'zh'
                        ? alertSettings?.emailSenderConfigured
                          ? '发信服务已就绪'
                          : '未配置发信通道'
                        : alertSettings?.emailSenderConfigured
                          ? 'Email Sender Ready'
                          : 'No Email Sender'}
                    </span>
                    {alertSettings?.channels.map((ch) => (
                      <span
                        key={ch}
                        className="rounded border border-[#F59E0B]/30 bg-[var(--accent-soft)] px-2 py-0.5 text-[var(--accent-text)]"
                      >
                        {ch}
                      </span>
                    ))}
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                  <label className="space-y-1">
                    <span className="block text-[11px] font-medium text-[var(--ink-secondary)]">
                      {locale === 'zh' ? '接收告警邮箱（多个可用逗号分隔）' : 'Alert Recipient Email(s)'}
                    </span>
                    <input
                      type="text"
                      disabled={whoami.role === 'viewer'}
                      value={alertEmailInput}
                      onChange={(e) => setAlertEmailInput(e.target.value)}
                      placeholder={alertSettings?.envEmailTo || 'ops@example.com, team@example.com'}
                      className="w-full rounded border border-[var(--border-strong)] bg-[var(--bg-apron)] px-2.5 py-1.5 font-mono text-xs text-[var(--ink-primary)] disabled:opacity-60"
                    />
                    <span className="block text-[10px] text-[var(--ink-muted)]">
                      {alertSettings?.envEmailTo
                        ? locale === 'zh'
                          ? `环境变量默认值：${alertSettings.envEmailTo}（清空后保存将回退默认值）`
                          : `Env default: ${alertSettings.envEmailTo} (clear to revert)`
                        : locale === 'zh'
                          ? '例如：you@example.com'
                          : 'Example: you@example.com'}
                    </span>
                  </label>

                  <label className="space-y-1">
                    <span className="block text-[11px] font-medium text-[var(--ink-secondary)]">
                      {locale === 'zh' ? 'Webhook 通知地址（可选，POST JSON）' : 'Webhook URL (Optional, POST JSON)'}
                    </span>
                    <input
                      type="url"
                      disabled={whoami.role === 'viewer'}
                      value={alertWebhookInput}
                      onChange={(e) => setAlertWebhookInput(e.target.value)}
                      placeholder={alertSettings?.envWebhookUrl || 'https://hooks.example.com/services/...'}
                      className="w-full rounded border border-[var(--border-strong)] bg-[var(--bg-apron)] px-2.5 py-1.5 font-mono text-xs text-[var(--ink-primary)] disabled:opacity-60"
                    />
                    <span className="block text-[10px] text-[var(--ink-muted)]">
                      {locale === 'zh'
                        ? '支持飞书 / 钉钉 / Discord / Slack / 自定义 HTTP 接口'
                        : 'Compatible with Slack, Discord, Feishu, or custom JSON webhook'}
                    </span>
                  </label>
                </div>

                {whoami.role !== 'viewer' ? (
                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-hairline)] pt-2.5">
                    <span className="font-mono text-[10px] text-[var(--ink-muted)]">
                      {locale === 'zh'
                        ? `当前生效收件人：${alertSettings?.emailTo || '未设置'}${alertSettings?.webhookUrl ? ' · Webhook 已启用' : ''}`
                        : `Active recipient(s): ${alertSettings?.emailTo || 'None'}${alertSettings?.webhookUrl ? ' · Webhook active' : ''}`}
                    </span>
                    <button
                      type="submit"
                      disabled={savingAlertSettings}
                      className="inline-flex items-center gap-1.5 rounded border border-[var(--border-strong)] bg-[var(--bg-panel-elevated)] px-3 py-1.5 text-xs font-medium text-[var(--ink-primary)] hover:border-[var(--accent)] disabled:opacity-50"
                    >
                      {savingAlertSettings
                        ? locale === 'zh'
                          ? '正在保存…'
                          : 'Saving…'
                        : locale === 'zh'
                          ? '保存告警配置'
                          : 'Save Alert Settings'}
                    </button>
                  </div>
                ) : null}
              </form>
              <div className="overflow-x-auto rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-panel)]">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-[var(--border-hairline)] bg-[var(--bg-sidebar)] font-mono text-[11px] text-[var(--ink-secondary)]">
                    <tr>
                      <th className="px-4 py-2.5">Time</th>
                      <th className="px-4 py-2.5">Type</th>
                      <th className="px-4 py-2.5">Target</th>
                      <th className="px-4 py-2.5">Message</th>
                      <th className="px-4 py-2.5">Notified</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border-hairline)]">
                    {alerts.map((a) => {
                      const dev = a.deviceId ? devices.find((d) => d.id === a.deviceId) : undefined;
                      const svc = a.serviceId ? services.find((s) => s.id === a.serviceId) : undefined;
                      return (
                        <tr key={a.id} className="hover:bg-[var(--bg-panel-elevated)]/70">
                          <td className="px-4 py-2.5 font-mono text-[var(--ink-muted)]">{new Date(a.createdAt).toLocaleString()}</td>
                          <td className="px-4 py-2.5 font-mono text-[var(--accent-text)]">{a.type}</td>
                          <td className="px-4 py-2.5 font-mono">
                            <div className="flex flex-wrap items-center gap-1.5">
                              {a.deviceId ? (
                                <button
                                  type="button"
                                  onClick={() => openDeviceDetail(a.deviceId!)}
                                  className="rounded border border-[var(--border-hairline)] bg-[var(--bg-apron)] px-1.5 py-0.5 text-[11px] text-[var(--accent)] hover:underline"
                                >
                                  {dev?.name ?? a.deviceId}
                                </button>
                              ) : null}
                              {a.serviceId ? (
                                <button
                                  type="button"
                                  onClick={() => openServiceDetail(a.serviceId!)}
                                  className="rounded border border-[var(--border-hairline)] bg-[var(--bg-apron)] px-1.5 py-0.5 text-[11px] text-[var(--accent)] hover:underline"
                                >
                                  {svc?.name ?? a.serviceId}
                                </button>
                              ) : null}
                              {!a.deviceId && !a.serviceId ? <span className="text-[var(--ink-muted)]">—</span> : null}
                            </div>
                          </td>
                          <td className="px-4 py-2.5 text-[var(--ink-primary)]">{a.message}</td>
                          <td className="px-4 py-2.5 font-mono">
                            <span className={a.notified ? 'text-[var(--ok-text)]' : 'text-[var(--ink-secondary)]'}>
                              {a.notified ? 'SENT' : 'LOGGED'}
                            </span>
                          </td>
                        </tr>
                      );
                    })}
                    {alerts.length === 0 ? (
                      <tr>
                        <td colSpan={5} className="p-6 text-center text-[var(--ink-muted)]">No alert events recorded.</td>
                      </tr>
                    ) : null}
                  </tbody>
                </table>
              </div>
            </div>
          ) : null}

          {!activeDetail && tab === 'audit' ? (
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
                    {auditLogs.map((log) => {
                      const canOpenDev = log.resourceType === 'device' && log.resourceId && devices.some((d) => d.id === log.resourceId);
                      const canOpenSvc = log.resourceType === 'service' && log.resourceId && services.some((s) => s.id === log.resourceId);
                      const linkedDev = log.deviceId ? devices.find((d) => d.id === log.deviceId) : undefined;
                      return (
                        <tr key={log.id} className="hover:bg-[var(--bg-panel-elevated)]/70">
                          <td className="px-4 py-2.5 text-[var(--ink-muted)]">{new Date(log.createdAt).toLocaleString()}</td>
                          <td className="px-4 py-2.5 text-[var(--ink-primary)]">{log.tokenName || 'system'}</td>
                          <td className="px-4 py-2.5 text-[var(--accent-text)]">{log.action}</td>
                          <td className="px-4 py-2.5 text-[var(--ink-secondary)]">
                            {canOpenDev ? (
                              <button
                                type="button"
                                onClick={() => openDeviceDetail(log.resourceId!)}
                                className="text-[var(--accent)] hover:underline"
                              >
                                device:{devices.find((d) => d.id === log.resourceId)?.name ?? log.resourceId}
                              </button>
                            ) : canOpenSvc ? (
                              <button
                                type="button"
                                onClick={() => openServiceDetail(log.resourceId!)}
                                className="text-[var(--accent)] hover:underline"
                              >
                                service:{services.find((s) => s.id === log.resourceId)?.name ?? log.resourceId}
                              </button>
                            ) : (
                              <span>{log.resourceType}{log.resourceId ? `:${log.resourceId}` : ''}</span>
                            )}
                            {!canOpenDev && linkedDev ? (
                              <button
                                type="button"
                                onClick={() => openDeviceDetail(linkedDev.id)}
                                className="ml-2 rounded border border-[var(--border-hairline)] bg-[var(--bg-apron)] px-1.5 py-0.5 text-[10px] text-[var(--accent)] hover:underline"
                              >
                                @{linkedDev.name}
                              </button>
                            ) : null}
                          </td>
                          <td className="px-4 py-2.5">
                            <span className={log.status === 'ok' || log.status === 'success' ? 'text-[var(--ok-text)]' : 'text-[var(--danger-text)]'}>
                              {log.status}
                            </span>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          ) : null}

          {!activeDetail && tab === 'settings' ? (
            <SettingsView
              api={api}
              locale={locale}
              theme={theme}
              isDesktop={desktop}
              platform={platform}
              appMode={appMode}
              baseUrl={baseUrl}
              activeToken={token}
              cloudUrlInput={cloudUrlInput}
              switchingMode={switchingMode}
              keepLocalAlive={keepLocalAlive}
              localBackendStatus={localBackendStatus}
              onToggleKeepLocalAlive={(next) => void handleToggleKeepLocalAlive(next)}
              onToggleTheme={toggleTheme}
              onToggleLocale={toggleLocale}
              onOpenOnboarding={() => setShowOnboarding(true)}
              onChangeCloudUrl={setCloudUrlInput}
              onSwitchMode={(mode, url) => void activateMode(mode, url)}
              canInstallPwa={!desktop && !isStandalone}
              onInstallPwa={() => void handleInstallClick()}
              onDeviceCreated={() => void refreshAll()}
              onNotify={notify}
            />
          ) : null}
        </main>

        {/* Mobile Fixed Bottom Navigation Bar */}
        <nav
          data-testid="mobile-bottom-nav"
          className="safe-bottom grid shrink-0 grid-cols-5 border-t border-[var(--border-hairline)] bg-[var(--bg-sidebar)]/95 px-1 pt-1 pb-1 md:hidden"
        >
          {(
            [
              { id: 'overview', label: t.nav.overview, icon: Activity },
              { id: 'devices', label: t.nav.devices, icon: Server },
              { id: 'services', label: t.nav.services, icon: Box },
              { id: 'vault', label: t.nav.vault, icon: Lock },
            ] as const
          ).map((item) => {
            const Icon = item.icon;
            const active = !activeDetail && tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => navigateTab(item.id)}
                className={`flex flex-col items-center justify-center gap-0.5 rounded py-1.5 text-[10px] font-medium transition-colors ${
                  active ? 'text-[var(--accent)]' : 'text-[var(--ink-secondary)]'
                }`}
              >
                <Icon className="h-4 w-4" />
                <span className="truncate">{item.label}</span>
              </button>
            );
          })}
          <button
            type="button"
            onClick={() => setMobileNavOpen(true)}
            className={`flex flex-col items-center justify-center gap-0.5 rounded py-1.5 text-[10px] font-medium transition-colors ${
              mobileNavOpen || !['overview', 'devices', 'services', 'vault'].includes(tab)
                ? 'text-[var(--accent)]'
                : 'text-[var(--ink-secondary)]'
            }`}
          >
            <MoreHorizontal className="h-4 w-4" />
            <span>{locale === 'zh' ? '更多' : 'More'}</span>
          </button>
        </nav>
      </div>

      {showIssueToken ? (
        <IssueTokenModal
          api={api}
          apiBaseUrl={baseUrl}
          savedCloudUrl={cloudUrlInput}
          locale={locale}
          isLocalMode={isLocalMode}
          isDesktop={desktop}
          platform={platform}
          onNotify={notify}
          onClose={() => setShowIssueToken(false)}
          onCreated={() => void refreshAll()}
        />
      ) : null}

      {showAiConnect ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-[2px]">
          <div className="w-full max-w-2xl rounded-lg border border-[var(--border-strong)] bg-[var(--bg-panel)] shadow-2xl">
            <div className="flex items-center justify-between border-b border-[var(--border-hairline)] px-5 py-3.5">
              <div className="flex items-center gap-2">
                <Sparkles className="h-4 w-4 text-[var(--accent)]" />
                <h2 className="text-sm font-semibold tracking-tight">
                  {locale === 'zh' ? 'AI 一键接入提示词' : 'AI Quick-Connect Prompts'}
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setShowAiConnect(false)}
                className="text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="max-h-[80vh] overflow-y-auto p-5">
              <AiConnectPromptCard
                api={api}
                apiBaseUrl={baseUrl}
                savedCloudUrl={cloudUrlInput}
                isLocalMode={isLocalMode}
                isDesktop={desktop}
                locale={locale}
                onNotify={notify}
                onDeviceCreated={() => void refreshAll()}
              />
            </div>
          </div>
        </div>
      ) : null}

      {showAddDevice ? (
        <AddDeviceModal
          api={api}
          apiBaseUrl={baseUrl}
          locale={locale}
          isDesktop={desktop}
          onNotify={notify}
          onClose={() => setShowAddDevice(false)}
          onCreated={() => void refreshAll()}
        />
      ) : null}

      {showOnboarding ? (
        <SpotlightTour
          locale={locale}
          isDesktop={desktop}
          isLocalMode={isLocalMode}
          onClose={(dismissForever) => {
            if (dismissForever) {
              localStorage.setItem('tarmac_onboarding_seen', '1');
            }
            setShowOnboarding(false);
          }}
        />
      ) : null}

      {installHelpModal}

      {toast ? (
        <div className="fixed right-5 bottom-5 z-50 rounded border border-[var(--border-strong)] bg-[var(--bg-panel-elevated)] px-4 py-2 text-xs text-[var(--ink-primary)] shadow-xl">
          {toast}
        </div>
      ) : null}
    </div>,
    true,
  );
}
