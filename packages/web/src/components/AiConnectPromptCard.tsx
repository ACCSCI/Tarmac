import React, { useMemo, useState } from 'react';
import {
  Check,
  Cloud,
  Copy,
  Laptop,
  RefreshCw,
  Server,
  Shield,
  Sparkles,
  Terminal,
} from 'lucide-react';
import type { PerformanceProfile } from '@tarmac/shared';
import type { TarmacApi } from '../api.ts';
import type { Locale } from '../i18n.ts';

export type ConnectRole = 'controller' | 'agent' | 'both';
type TargetOs = 'linux' | 'windows' | 'darwin';

interface RegisteredCredentials {
  deviceId: string;
  deviceName: string;
  targetOs: TargetOs;
  profile: PerformanceProfile;
  directUrl: string;
  agentToken: string;
  signingSecret: string;
}

const INSTALL_PS1 = 'https://accsci.github.io/Tarmac/install.ps1';
const INSTALL_SH = 'https://accsci.github.io/Tarmac/install.sh';
const INSTALL_AGENT_PS1 = 'https://accsci.github.io/Tarmac/install-agent.ps1';
const INSTALL_AGENT_SH = 'https://accsci.github.io/Tarmac/install-agent.sh';

function cleanUrl(value?: string | null): string {
  return (value ?? '').trim().replace(/\/+$/, '');
}

export function AiConnectPromptCard({
  api,
  apiBaseUrl,
  savedCloudUrl,
  isLocalMode = false,
  issuedToken = null,
  locale = 'zh',
  defaultRole = 'controller',
  onNotify,
  onDeviceCreated,
}: {
  api: TarmacApi;
  apiBaseUrl: string;
  savedCloudUrl?: string;
  isLocalMode?: boolean;
  isDesktop?: boolean;
  issuedToken?: string | null;
  locale?: Locale;
  defaultRole?: ConnectRole;
  onNotify?: (msg: string) => void;
  onDeviceCreated?: () => void;
}) {
  const isZh = locale === 'zh';
  const [role, setRole] = useState<ConnectRole>(defaultRole);

  const normalizedCloudUrl = cleanUrl(savedCloudUrl);
  const canSwitchTarget = Boolean(isLocalMode && normalizedCloudUrl && normalizedCloudUrl !== cleanUrl(apiBaseUrl));
  const [targetMode, setTargetMode] = useState<'local' | 'cloud'>(isLocalMode ? 'local' : 'cloud');
  const [embedToken, setEmbedToken] = useState<boolean>(Boolean(issuedToken));

  const effectiveTargetMode: 'local' | 'cloud' = canSwitchTarget
    ? targetMode
    : isLocalMode
      ? 'local'
      : 'cloud';

  const effectiveControlUrl =
    effectiveTargetMode === 'cloud'
      ? cleanUrl(isLocalMode ? normalizedCloudUrl : apiBaseUrl) || window.location.origin
      : cleanUrl(apiBaseUrl) || 'http://127.0.0.1:19787';

  const [devName, setDevName] = useState('');
  const [devOs, setDevOs] = useState<TargetOs>('linux');
  const [devProfile, setDevProfile] = useState<PerformanceProfile>('standard');
  const [devDirectUrl, setDevDirectUrl] = useState('');
  const [registering, setRegistering] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [registered, setRegistered] = useState<RegisteredCredentials | null>(null);
  const [copied, setCopied] = useState(false);

  const buildAgentInstallCmd = (creds: RegisteredCredentials): string => {
    if (creds.targetOs === 'windows') {
      return `& ([scriptblock]::Create((irm ${INSTALL_AGENT_PS1}))) -CoreUrl "${effectiveControlUrl}" -DeviceId "${creds.deviceId}" -AgentToken "${creds.agentToken}" -SigningSecret "${creds.signingSecret}" -Profile "${creds.profile}"${creds.directUrl ? ` -DirectUrl "${creds.directUrl}"` : ''}`;
    }
    return `curl -fsSL ${INSTALL_AGENT_SH} | bash -s -- --core-url "${effectiveControlUrl}" --device-id "${creds.deviceId}" --agent-token "${creds.agentToken}" --signing-secret "${creds.signingSecret}" --profile "${creds.profile}"${creds.directUrl ? ` --direct-url "${creds.directUrl}"` : ''}`;
  };

  const controllerLoginCmd = useMemo(() => {
    if (effectiveTargetMode === 'local') {
      return `tarmac auth use local`;
    }
    if (embedToken && issuedToken && !canSwitchTarget) {
      return `tarmac auth login --profile cloud --url ${effectiveControlUrl} --token ${issuedToken}`;
    }
    return `tarmac auth login --profile cloud --url ${effectiveControlUrl}`;
  }, [canSwitchTarget, effectiveControlUrl, effectiveTargetMode, embedToken, issuedToken]);

  const promptText = useMemo(() => {
    if (role === 'controller') {
      const useToken = effectiveTargetMode === 'cloud' && embedToken && Boolean(issuedToken) && !canSwitchTarget;
      if (isZh) {
        return [
          `请帮我在当前电脑上配置 Tarmac【仅控制端】（只安装 CLI 与全局 AI Skill，用于遥控我的设备与访问密码本）：`,
          `重要安全边界：不要在这台电脑安装或启动 tarmac-agent，除非我另外要求。`,
          ``,
          `1. 自动识别当前操作系统并安装 tarmac CLI 与全局 Skill（~/.agents/skills/tarmac 和 ~/.claude/skills/tarmac）：`,
          `   - Windows (PowerShell): irm ${INSTALL_PS1} | iex`,
          `   - macOS / Linux: curl -fsSL ${INSTALL_SH} | bash`,
          `   （如果脚本同时带出了 tarmac-agent，请仅保留并验证 tarmac CLI 和 Skill，不要启动被控服务。）`,
          `2. 连接到我的 Tarmac 控制面（${effectiveControlUrl}）：`,
          `   ${controllerLoginCmd}`,
          effectiveTargetMode === 'cloud' && !useToken
            ? `   （命令会输出浏览器授权链接与核对码，请把链接展示给我并等待我在浏览器点击「批准授权」。）`
            : effectiveTargetMode === 'local'
              ? `   （本机模式默认免登录自动探测 127.0.0.1:19787。）`
              : `   （已包含本次签发的授权 Token，执行后请勿将其写入仓库或提交 Git。）`,
          `3. 验证连接并向我汇报结果：`,
          `   tarmac auth whoami --json`,
          `   tarmac devices list --json`,
        ].join('\n');
      }
      return [
        `Please set up this machine as a Tarmac [Controller Only] (CLI + global AI Skill to manage my fleet and Vault):`,
        `Security boundary: Do NOT install or start tarmac-agent on this machine unless I ask separately.`,
        ``,
        `1. Detect the current OS and install tarmac CLI + global Skill (~/.agents/skills/tarmac & ~/.claude/skills/tarmac):`,
        `   - Windows (PowerShell): irm ${INSTALL_PS1} | iex`,
        `   - macOS / Linux: curl -fsSL ${INSTALL_SH} | bash`,
        `2. Connect to my Tarmac control plane (${effectiveControlUrl}):`,
        `   ${controllerLoginCmd}`,
        effectiveTargetMode === 'cloud' && !useToken
          ? `   (Show me the browser approval URL and verification code, and wait for me to approve it.)`
          : effectiveTargetMode === 'local'
            ? `   (Local Mode auto-detects 127.0.0.1:19787 with zero login.)`
            : `   (Uses the issued token; never commit it to git or write it into repo files.)`,
        `3. Verify connectivity and summarize the result:`,
        `   tarmac auth whoami --json`,
        `   tarmac devices list --json`,
      ].join('\n');
    }

    if (!registered) return '';
    const agentCmd = buildAgentInstallCmd(registered);

    if (role === 'agent') {
      if (isZh) {
        return [
          `请帮我把「${registered.deviceName}」（${registered.targetOs}）接入我的 Tarmac 控制面【仅被控端】（Device ID: ${registered.deviceId}）：`,
          `重要安全边界：这台机器只作为被控端，只安装 tarmac-agent；不要在这台机器登录或保存任何控制端 Token（tmc_xxx）。部署/执行时所需密钥由控制端通过 Ticket 按需注入。`,
          ``,
          `1. 确认你在目标机器「${registered.deviceName}」的终端执行（如果不在，请先帮我 SSH 连上或指导我执行）；`,
          `2. 在目标机器运行以下命令安装并启动 tarmac-agent（开机自启，默认端口 8788）：`,
          `   ${agentCmd}`,
          `3. 验证状态：确认本机 tarmac-agent 服务正在运行，并可在控制面看到「${registered.deviceName}」状态变为 online（若本机已是控制端也可执行 tarmac devices inspect ${registered.deviceId} --json）。`,
        ].join('\n');
      }
      return [
        `Please onboard "${registered.deviceName}" (${registered.targetOs}) to my Tarmac control plane as [Managed Host Only] (Device ID: ${registered.deviceId}):`,
        `Security boundary: Install ONLY tarmac-agent on this host. Do NOT configure or store any controller token (tmc_xxx) here — secrets are injected on demand by the controller during deploy/exec.`,
        ``,
        `1. Run on the target machine "${registered.deviceName}" (connect via SSH first if needed);`,
        `2. Execute this installer to download, configure auto-start, and start tarmac-agent (port 8788):`,
        `   ${agentCmd}`,
        `3. Verify that tarmac-agent is running and "${registered.deviceName}" appears online in the control plane.`,
      ].join('\n');
    }

    // role === 'both'
    const useToken = effectiveTargetMode === 'cloud' && embedToken && Boolean(issuedToken) && !canSwitchTarget;
    if (isZh) {
      return [
        `请帮我把「${registered.deviceName}」（${registered.targetOs}）配置为 Tarmac【双向节点（控制端 + 被控端）】（Device ID: ${registered.deviceId}）：`,
        ``,
        `1. 安装 tarmac CLI 与全局 AI Skill（控制端能力）：`,
        `   - Windows (PowerShell): irm ${INSTALL_PS1} | iex`,
        `   - macOS / Linux: curl -fsSL ${INSTALL_SH} | bash`,
        `2. 连接控制端到 ${effectiveControlUrl}：`,
        `   ${controllerLoginCmd}`,
        effectiveTargetMode === 'cloud' && !useToken
          ? `   （命令会给出浏览器授权链接与核对码，请发给我并等我点击批准。）`
          : effectiveTargetMode === 'local'
            ? `   （本机模式免登录自动发现 127.0.0.1:19787。）`
            : `   （已包含本次签发的 Token，请勿写入任何仓库文件。）`,
        `3. 安装并启动 tarmac-agent（被控端能力，开机自启，默认端口 8788）：`,
        `   ${agentCmd}`,
        `4. 双向验证并汇报结果：`,
        `   tarmac auth whoami --json`,
        `   tarmac devices inspect ${registered.deviceId} --json`,
        `   （确认控制端身份正常，且「${registered.deviceName}」状态为 online。）`,
      ].join('\n');
    }
    return [
      `Please configure "${registered.deviceName}" (${registered.targetOs}) as a Tarmac [Controller + Managed Host] node (Device ID: ${registered.deviceId}):`,
      ``,
      `1. Install tarmac CLI + global AI Skill (controller):`,
      `   - Windows (PowerShell): irm ${INSTALL_PS1} | iex`,
      `   - macOS / Linux: curl -fsSL ${INSTALL_SH} | bash`,
      `2. Connect the controller to ${effectiveControlUrl}:`,
      `   ${controllerLoginCmd}`,
      effectiveTargetMode === 'cloud' && !useToken
        ? `   (Show me the browser approval URL and verification code, and wait for me to approve it.)`
        : effectiveTargetMode === 'local'
          ? `   (Local Mode auto-detects 127.0.0.1:19787 with zero login.)`
          : `   (Uses the issued token; never commit it to git or write it into repo files.)`,
      `3. Install & start tarmac-agent (managed host, auto-start, port 8788):`,
      `   ${agentCmd}`,
      `4. Verify both roles and report back:`,
      `   tarmac auth whoami --json`,
      `   tarmac devices inspect ${registered.deviceId} --json`,
    ].join('\n');
  }, [
    canSwitchTarget,
    controllerLoginCmd,
    effectiveControlUrl,
    effectiveTargetMode,
    embedToken,
    isZh,
    issuedToken,
    registered,
    role,
  ]);

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = devName.trim();
    if (!trimmed) {
      setError(isZh ? '请输入设备名称' : 'Please enter a device name');
      return;
    }
    setRegistering(true);
    setError(null);
    try {
      const cleanDirect = devDirectUrl.trim();
      const targetApiUrl = cleanUrl(apiBaseUrl);
      const isCrossCloudWarning = effectiveTargetMode === 'cloud' && isLocalMode && targetApiUrl !== effectiveControlUrl;
      if (isCrossCloudWarning) {
        throw new Error(
          isZh
            ? '当前处于本机模式，注册云端被控端请先切换到云端模式'
            : 'Switch to Cloud Mode before registering a device on your cloud control plane',
        );
      }
      const res = await api.registerDevice({
        name: trimmed,
        os: devOs,
        arch: 'x64',
        profile: devProfile,
        sleepPolicy: devOs === 'linux' ? 'always_on' : 'allow_sleep',
        offlineAlert: true,
        offlineGraceSeconds: 180,
        diskAlertPercent: 85,
        ...(cleanDirect ? { directUrl: cleanDirect } : {}),
        tags: [],
        accessEndpoints: [],
      });
      setRegistered({
        deviceId: res.device.id,
        deviceName: trimmed,
        targetOs: devOs,
        profile: devProfile,
        directUrl: cleanDirect,
        agentToken: res.agentToken,
        signingSecret: res.signingSecret,
      });
      onDeviceCreated?.();
      onNotify?.(isZh ? `已注册设备「${trimmed}」，可一键复制提示词` : `Registered "${trimmed}" — prompt ready`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setRegistering(false);
    }
  };

  const handleCopy = async () => {
    if (!promptText) return;
    await navigator.clipboard.writeText(promptText);
    setCopied(true);
    onNotify?.(isZh ? '已复制 AI 一键接入提示词' : 'Copied AI quick-connect prompt');
    setTimeout(() => setCopied(false), 1800);
  };

  const tabs: Array<{ id: ConnectRole; label: string; icon: React.ReactNode }> = [
    {
      id: 'controller',
      label: isZh ? '仅控制端' : 'Controller Only',
      icon: <Terminal className="h-3.5 w-3.5" />,
    },
    {
      id: 'agent',
      label: isZh ? '仅被控端' : 'Managed Host',
      icon: <Server className="h-3.5 w-3.5" />,
    },
    {
      id: 'both',
      label: isZh ? '双向节点' : 'Both (Ctrl + Host)',
      icon: <Laptop className="h-3.5 w-3.5" />,
    },
  ];

  const needsForm = (role === 'agent' || role === 'both') && !registered;

  return (
    <div className="space-y-3.5 text-xs">
      {/* Role Selector Tabs */}
      <div className="grid grid-cols-3 gap-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-apron)] p-1">
        {tabs.map((item) => {
          const active = role === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                setRole(item.id);
                setError(null);
                setCopied(false);
              }}
              className={`inline-flex items-center justify-center gap-1.5 rounded-md px-2.5 py-2 font-medium transition-colors ${
                active
                  ? 'bg-[var(--accent)] font-semibold text-[var(--accent-ink)]'
                  : 'text-[var(--ink-secondary)] hover:bg-[var(--bg-panel)] hover:text-[var(--ink-primary)]'
              }`}
            >
              {item.icon}
              <span className="truncate">{item.label}</span>
            </button>
          );
        })}
      </div>

      {/* Role Security Boundary Note */}
      <div className="flex items-start gap-2 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-apron)] px-3 py-2 text-[11px] leading-relaxed text-[var(--ink-secondary)]">
        <Shield className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
        <div>
          {role === 'controller' ? (
            isZh
              ? '适合换新电脑 / 办公机：只安装 tarmac CLI 与全局 Skill（不装 Agent），让 AI 遥控机队和访问密码本；本机不会被远程控制。'
              : 'For laptops or workstations: installs only tarmac CLI & global Skill (no Agent) to control your fleet and Vault.'
          ) : role === 'agent' ? (
            isZh
              ? '适合公网 VPS / 显卡机 / 树莓派：只安装 tarmac-agent（专属 agt_ 凭证），零控制面与密码本读取权限，密钥由控制端按需注入。'
              : 'For VPS, GPU boxes, or headless servers: installs only tarmac-agent (agt_ credential) with zero control-plane or Vault access.'
          ) : isZh
            ? '适合你信任的主力电脑 / 开发机：同时装好控制端（CLI + Skill）与被控端（tarmac-agent），一条提示词双向打通。'
            : 'For trusted primary workstations: installs both controller (CLI + Skill) and managed host (tarmac-agent) in one prompt.'}
        </div>
      </div>

      {/* Target Control Plane & Token Options */}
      {(canSwitchTarget || (role !== 'agent' && effectiveTargetMode === 'cloud' && issuedToken && !canSwitchTarget)) ? (
        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
          {canSwitchTarget ? (
            <div className="inline-flex rounded border border-[var(--border-strong)] bg-[var(--bg-panel)] p-0.5">
              <button
                type="button"
                onClick={() => setTargetMode('local')}
                className={`inline-flex items-center gap-1 rounded px-2 py-0.5 ${
                  effectiveTargetMode === 'local'
                    ? 'bg-[var(--accent)] font-medium text-[var(--accent-ink)]'
                    : 'text-[var(--ink-secondary)]'
                }`}
              >
                <Laptop className="h-3 w-3" />
                {isZh ? '本机模式' : 'Local'}
              </button>
              <button
                type="button"
                onClick={() => setTargetMode('cloud')}
                className={`inline-flex items-center gap-1 rounded px-2 py-0.5 ${
                  effectiveTargetMode === 'cloud'
                    ? 'bg-[var(--accent)] font-medium text-[var(--accent-ink)]'
                    : 'text-[var(--ink-secondary)]'
                }`}
              >
                <Cloud className="h-3 w-3" />
                {isZh ? '云端地址' : 'Cloud'}
              </button>
            </div>
          ) : <div />}

          {role !== 'agent' && effectiveTargetMode === 'cloud' && issuedToken && !canSwitchTarget ? (
            <label className="inline-flex cursor-pointer items-center gap-1.5 text-[var(--ink-secondary)]">
              <input
                type="checkbox"
                checked={embedToken}
                onChange={(e) => setEmbedToken(e.target.checked)}
                className="accent-[#F59E0B]"
              />
              {isZh ? '内嵌刚签发的 Token（免开浏览器，用完即焚）' : 'Embed issued token (no browser prompt)'}
            </label>
          ) : null}
        </div>
      ) : null}

      {error ? (
        <div className="rounded border border-[#EF4444]/40 bg-[#EF4444]/10 px-3 py-2 text-[11px] text-[var(--danger-text)]">
          {error}
        </div>
      ) : null}

      {needsForm ? (
        <form onSubmit={(e) => void handleRegister(e)} className="space-y-3 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-apron)] p-3.5">
          {canSwitchTarget && effectiveTargetMode === 'cloud' ? (
            <div className="rounded border border-[#F59E0B]/35 bg-[var(--accent-soft)] px-2.5 py-1.5 text-[11px] text-[var(--accent-text)]">
              {isZh
                ? '提示：注册云端被控端需要先切换到云端模式（或在上方选择「仅控制端」直接复制云端接入提示词）。'
                : 'Switch to Cloud Mode to register a device on your cloud control plane.'}
            </div>
          ) : null}
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
            <div>
              <label className="mb-1 block text-[11px] text-[var(--ink-secondary)]">
                {isZh ? '设备名称 *' : 'Device Name *'}
              </label>
              <input
                required
                value={devName}
                onChange={(e) => setDevName(e.target.value)}
                placeholder={isZh ? '例如 gpu-box / vps-1' : 'e.g. gpu-box'}
                className="w-full rounded border border-[var(--border-strong)] bg-[var(--bg-panel)] px-2.5 py-1.5 font-mono text-xs text-[var(--ink-primary)] focus:border-[#F59E0B] focus:outline-none"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] text-[var(--ink-secondary)]">
                {isZh ? '操作系统' : 'OS'}
              </label>
              <select
                value={devOs}
                onChange={(e) => setDevOs(e.target.value as TargetOs)}
                className="w-full rounded border border-[var(--border-strong)] bg-[var(--bg-panel)] px-2.5 py-1.5 font-mono text-xs text-[var(--ink-primary)] focus:border-[#F59E0B] focus:outline-none"
              >
                <option value="linux">Linux</option>
                <option value="windows">Windows</option>
                <option value="darwin">macOS</option>
              </select>
            </div>
            <div>
              <label className="mb-1 block text-[11px] text-[var(--ink-secondary)]">
                {isZh ? '心跳档位' : 'Profile'}
              </label>
              <select
                value={devProfile}
                onChange={(e) => setDevProfile(e.target.value as PerformanceProfile)}
                className="w-full rounded border border-[var(--border-strong)] bg-[var(--bg-panel)] px-2.5 py-1.5 font-mono text-xs text-[var(--ink-primary)] focus:border-[#F59E0B] focus:outline-none"
              >
                <option value="eco">eco (60s)</option>
                <option value="standard">standard (30s)</option>
                <option value="full">full (10s)</option>
              </select>
            </div>
          </div>

          <div>
            <label className="mb-1 block text-[11px] text-[var(--ink-secondary)]">
              {isZh ? '直连地址（可选，留空自动探测局域网/Tailscale）' : 'Direct URL (optional, auto-detected if blank)'}
            </label>
            <input
              value={devDirectUrl}
              onChange={(e) => setDevDirectUrl(e.target.value)}
              placeholder="http://100.x.y.z:8788"
              className="w-full rounded border border-[var(--border-strong)] bg-[var(--bg-panel)] px-2.5 py-1.5 font-mono text-xs text-[var(--ink-primary)] focus:border-[#F59E0B] focus:outline-none"
            />
          </div>

          <div className="flex justify-end">
            <button
              type="submit"
              disabled={registering || (canSwitchTarget && effectiveTargetMode === 'cloud')}
              className="inline-flex items-center gap-1.5 rounded bg-[var(--accent)] px-3.5 py-1.5 text-xs font-semibold text-[var(--accent-ink)] hover:bg-[var(--accent-hover)] disabled:opacity-50"
            >
              <Sparkles className="h-3.5 w-3.5" />
              {registering
                ? isZh
                  ? '正在生成…'
                  : 'Generating…'
                : isZh
                  ? '注册并生成 AI 接入提示词'
                  : 'Register & Generate AI Prompt'}
            </button>
          </div>
        </form>
      ) : (
        <div className="space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--ink-secondary)]">
            <span>
              {role === 'controller'
                ? isZh
                  ? `直接复制发给目标电脑上的 AI（控制面：${effectiveControlUrl}）：`
                  : `Paste to the AI on your target PC (Control Plane: ${effectiveControlUrl}):`
                : isZh
                  ? `已注册「${registered?.deviceName}」（${registered?.deviceId}），复制下方提示词发给 AI：`
                  : `Registered "${registered?.deviceName}" (${registered?.deviceId}). Paste this prompt to your AI:`}
            </span>
            {registered ? (
              <button
                type="button"
                onClick={() => {
                  setRegistered(null);
                  setDevName('');
                  setDevDirectUrl('');
                  setCopied(false);
                }}
                className="inline-flex items-center gap-1 text-[var(--accent-text)] hover:underline"
              >
                <RefreshCw className="h-3 w-3" />
                {isZh ? '注册另一台设备' : 'Register another'}
              </button>
            ) : null}
          </div>

          <pre className="max-h-60 overflow-auto whitespace-pre-wrap break-words rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-apron)] p-3 font-mono text-[11.5px] leading-relaxed text-[var(--ink-primary)]">
            {promptText}
          </pre>

          <div className="flex justify-end">
            <button
              type="button"
              onClick={() => void handleCopy()}
              className="inline-flex items-center gap-1.5 rounded bg-[var(--accent)] px-4 py-1.5 text-xs font-semibold text-[var(--accent-ink)] hover:bg-[var(--accent-hover)]"
            >
              {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
              {copied
                ? isZh
                  ? '已复制提示词'
                  : 'Prompt Copied'
                : isZh
                  ? '一键复制给 AI 的提示词'
                  : 'Copy AI Quick-Connect Prompt'}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
