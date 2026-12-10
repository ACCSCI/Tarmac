import React, { useState } from 'react';
import { Bot, Check, Copy, Download, Laptop, Server, Terminal, X } from 'lucide-react';
import type { PerformanceProfile, SleepPolicy } from '@tarmac/shared';
import type { TarmacApi } from '../api.ts';
import type { Locale } from '../i18n.ts';
import { getHostInfo, installLocalAgent } from '../desktop.ts';

type NetworkKind = 'auto' | 'public' | 'lan_tailscale' | 'tunnel';
type ResultTab = 'ai' | 'oneliner' | 'dev';

export function AddDeviceModal({
  api,
  apiBaseUrl,
  locale = 'zh',
  isDesktop = false,
  onNotify,
  onClose,
  onCreated,
}: {
  api: TarmacApi;
  apiBaseUrl: string;
  locale?: Locale;
  isDesktop?: boolean;
  onNotify?: (msg: string) => void;
  onClose: () => void;
  onCreated: () => void;
}) {
  const isZh = locale === 'zh';
  const [name, setName] = useState('');
  const [os, setOs] = useState('linux');
  const [profile, setProfile] = useState<PerformanceProfile>('standard');
  const [sleepPolicy, setSleepPolicy] = useState<SleepPolicy>('always_on');
  const [offlineAlert, setOfflineAlert] = useState(true);
  const [networkKind, setNetworkKind] = useState<NetworkKind>('auto');
  const [directUrl, setDirectUrl] = useState('');
  const [tags, setTags] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [installingLocal, setInstallingLocal] = useState(false);
  const [localInstalledMsg, setLocalInstalledMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{
    deviceId: string;
    deviceName: string;
    targetOs: string;
    agentToken: string;
    signingSecret: string;
    directUrl: string;
  } | null>(null);
  const [resultTab, setResultTab] = useState<ResultTab>('ai');
  const [copiedTab, setCopiedTab] = useState<ResultTab | null>(null);

  const effectiveUrl = (apiBaseUrl || window.location.origin).replace(/\/+$/, '');

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    setLocalInstalledMsg(null);
    try {
      const cleanDirect = networkKind === 'auto' ? '' : directUrl.trim();
      const res = await api.registerDevice({
        name: name.trim(),
        os,
        arch: 'x64',
        profile,
        sleepPolicy,
        offlineAlert,
        offlineGraceSeconds: 180,
        diskAlertPercent: 85,
        directUrl: cleanDirect || undefined,
        tags: tags
          .split(',')
          .map((t) => t.trim())
          .filter(Boolean),
        accessEndpoints: [],
      });
      setResult({
        deviceId: res.device.id,
        deviceName: name.trim(),
        targetOs: os,
        agentToken: res.agentToken,
        signingSecret: res.signingSecret,
        directUrl: cleanDirect,
      });
      setResultTab('ai');
      onCreated();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  const handleOneClickConnectThisPc = async () => {
    setInstallingLocal(true);
    setError(null);
    setLocalInstalledMsg(null);
    try {
      const host = await getHostInfo();
      const deviceName = host.hostname.trim().toLowerCase().replace(/[^a-z0-9._-]+/g, '-') || 'my-pc';
      const sleep: SleepPolicy = host.os === 'linux' ? 'always_on' : 'allow_sleep';
      const reg = await api.registerDevice({
        name: deviceName,
        hostname: host.hostname,
        os: host.os,
        arch: 'x64',
        profile: 'standard',
        sleepPolicy: sleep,
        offlineAlert: false,
        offlineGraceSeconds: 180,
        diskAlertPercent: 85,
        tags: ['local-pc', host.os],
        accessEndpoints: [],
      });
      const installMsg = await installLocalAgent({
        coreUrl: effectiveUrl,
        deviceId: reg.device.id,
        agentToken: reg.agentToken,
        signingSecret: reg.signingSecret,
        profile: 'standard',
      });
      setResult({
        deviceId: reg.device.id,
        deviceName,
        targetOs: host.os,
        agentToken: reg.agentToken,
        signingSecret: reg.signingSecret,
        directUrl: '',
      });
      setLocalInstalledMsg(installMsg);
      onNotify?.(isZh ? `已一键接入当前电脑（${deviceName}）` : `Connected this PC (${deviceName})`);
      onCreated();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setInstallingLocal(false);
    }
  };

  const handleInstallResultLocally = async () => {
    if (!result) return;
    setInstallingLocal(true);
    setError(null);
    try {
      const installMsg = await installLocalAgent({
        coreUrl: effectiveUrl,
        deviceId: result.deviceId,
        agentToken: result.agentToken,
        signingSecret: result.signingSecret,
        profile,
        directUrl: result.directUrl || undefined,
      });
      setLocalInstalledMsg(installMsg);
      onNotify?.(isZh ? '已在本机安装并启动此设备 Agent' : 'Installed and started Agent on this PC');
      onCreated();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setInstallingLocal(false);
    }
  };

  const oneLinerCmd = result
    ? result.targetOs === 'windows'
      ? `& ([scriptblock]::Create((irm https://accsci.github.io/Tarmac/install-agent.ps1))) -CoreUrl "${effectiveUrl}" -DeviceId "${result.deviceId}" -AgentToken "${result.agentToken}" -SigningSecret "${result.signingSecret}" -Profile "${profile}"${result.directUrl ? ` -DirectUrl "${result.directUrl}"` : ''}`
      : `curl -fsSL https://accsci.github.io/Tarmac/install-agent.sh | bash -s -- --core-url "${effectiveUrl}" --device-id "${result.deviceId}" --agent-token "${result.agentToken}" --signing-secret "${result.signingSecret}" --profile "${profile}"${result.directUrl ? ` --direct-url "${result.directUrl}"` : ''}`
    : '';

  const aiPromptText = result
    ? isZh
      ? [
          `请帮我把「${result.deviceName}」（${result.targetOs}）接入我的 Tarmac 控制面（设备 ID: ${result.deviceId}）：`,
          `1. 如果你在我另一台电脑/本地操作，先帮我连上这台目标机器（或告诉我如何打开它的终端）；`,
          `2. 在目标机器上执行以下一键安装脚本（会自动下载预编译 tarmac-agent、设置开机自启并开放 8788 端口）：`,
          oneLinerCmd,
          `3. 安装后运行 \`tarmac devices inspect ${result.deviceId} --json\`，确认设备状态变成 online 且硬件/端口信息已正常上报。`,
        ].join('\n')
      : [
          `Please finish connecting "${result.deviceName}" (${result.targetOs}) to my Tarmac control plane (Device ID: ${result.deviceId}):`,
          `1. Connect to the target machine (via SSH or guide me to run on its terminal);`,
          `2. Run this one-line installer on the target machine (downloads tarmac-agent, enables auto-start, configures port 8788):`,
          oneLinerCmd,
          `3. Run \`tarmac devices inspect ${result.deviceId} --json\` to confirm it is online and streaming hardware/GPU/port metrics.`,
        ].join('\n')
    : '';

  const devSnippet = result
    ? result.targetOs === 'windows'
      ? `$env:TARMAC_CORE_URL="${effectiveUrl}"\n$env:TARMAC_DEVICE_ID="${result.deviceId}"\n$env:TARMAC_AGENT_TOKEN="${result.agentToken}"\n$env:TARMAC_SIGNING_SECRET="${result.signingSecret}"\n$env:TARMAC_PROFILE="${profile}"\nbun run packages/agent/src/index.ts`
      : `TARMAC_CORE_URL="${effectiveUrl}" \\\nTARMAC_DEVICE_ID="${result.deviceId}" \\\nTARMAC_AGENT_TOKEN="${result.agentToken}" \\\nTARMAC_SIGNING_SECRET="${result.signingSecret}" \\\nTARMAC_PROFILE="${profile}" \\\nbun run packages/agent/src/index.ts`
    : '';

  const activeSnippet =
    resultTab === 'ai' ? aiPromptText : resultTab === 'oneliner' ? oneLinerCmd : devSnippet;

  const copyActive = async () => {
    await navigator.clipboard.writeText(activeSnippet);
    setCopiedTab(resultTab);
    onNotify?.(isZh ? '已复制到剪贴板' : 'Copied to clipboard');
    setTimeout(() => setCopiedTab(null), 1800);
  };

  const networkHints: Record<NetworkKind, { titleZh: string; titleEn: string; placeholder: string; hintZh: string; hintEn: string }> = {
    auto: {
      titleZh: '自动探测（不确定怎么选就选这个）',
      titleEn: 'Auto-detect (Recommended if unsure)',
      placeholder: '',
      hintZh: 'Agent 首次连上来后会自动探测局域网/Tailscale IP 并上报，先不用填任何地址。',
      hintEn: 'The agent auto-detects and reports its LAN / Tailscale IP on first heartbeat.',
    },
    public: {
      titleZh: '有公网 IP 的云服务器（VPS）',
      titleEn: 'Cloud VPS with Public IP',
      placeholder: 'http://你的公网IP:8788',
      hintZh: '填写 http://<公网IP>:8788（记得在云厂商安全组放行 TCP 8788）。',
      hintEn: 'Enter http://<public-ip>:8788 and allow TCP 8788 in your cloud firewall.',
    },
    lan_tailscale: {
      titleZh: '同一 Wi-Fi 局域网，或已装 Tailscale',
      titleEn: 'Same Wi-Fi / LAN or Tailscale',
      placeholder: 'http://100.x.y.z:8788 或 http://192.168.1.50:8788',
      hintZh: '不知道什么是 Tailscale？它是一个免费小软件，能把你各地的电脑/显卡机连进同一个虚拟局域网（100.x.y.z）。',
      hintEn: 'Tailscale is a free app that puts your scattered PCs and servers onto one private virtual LAN (100.x.y.z).',
    },
    tunnel: {
      titleZh: '家里电脑无公网 IP（Cloudflare Tunnel）',
      titleEn: 'Home PC behind NAT (Cloudflare Tunnel)',
      placeholder: 'https://agent-home.example.com',
      hintZh: '用 cloudflared 把目标机 8788 端口映射为一个 HTTPS 域名即可无公网 IP 直连。',
      hintEn: 'Expose localhost:8788 with cloudflared as an HTTPS hostname.',
    },
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-[2px]">
      <div className="w-full max-w-xl rounded-lg border border-[var(--border-strong)] bg-[var(--bg-panel)] shadow-2xl">
        <div className="flex items-center justify-between border-b border-[var(--border-hairline)] px-5 py-3.5">
          <div className="flex items-center gap-2">
            <Server className="h-4 w-4 text-[var(--accent)]" />
            <h2 className="text-sm font-semibold tracking-tight">
              {result
                ? isZh
                  ? `设备已注册 · ${result.deviceName}`
                  : `Device Registered · ${result.deviceName}`
                : isZh
                  ? '接入电脑或服务器'
                  : 'Connect a PC or Server'}
            </h2>
          </div>
          <button onClick={onClose} className="text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]">
            <X className="h-4 w-4" />
          </button>
        </div>

        {result ? (
          <div className="space-y-4 p-5 text-xs">
            {localInstalledMsg ? (
              <div className="rounded border border-[#10B981]/40 bg-[#10B981]/15 p-3 text-[var(--ok-text)]">
                <div className="font-semibold">
                  {isZh ? '✓ 当前电脑已在本机自动安装并启动 Agent！' : '✓ Agent installed & started on this computer!'}
                </div>
                <div className="mt-1 font-mono text-[11px] opacity-90">{localInstalledMsg}</div>
                <div className="mt-1 text-[11px]">
                  {isZh
                    ? '等待 3~5 秒即可在设备列表看到绿色在线状态、CPU/内存以及 NVIDIA 显卡显存。'
                    : 'Give it 3–5 seconds for heartbeat telemetry (CPU/RAM/GPU VRAM) to appear online.'}
                </div>
              </div>
            ) : (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded border border-[#10B981]/30 bg-[#10B981]/10 p-3 text-[var(--ok-text)]">
                <div>
                  {isZh ? (
                    <>
                      已生成设备凭证（<span className="font-mono">{result.deviceId}</span>）。选择一种方式启动目标机 Agent：
                    </>
                  ) : (
                    <>
                      Credentials created (<span className="font-mono">{result.deviceId}</span>). Start the agent on the target machine:
                    </>
                  )}
                </div>
                {isDesktop ? (
                  <button
                    type="button"
                    disabled={installingLocal}
                    onClick={() => void handleInstallResultLocally()}
                    className="inline-flex items-center gap-1 rounded bg-[#10B981] px-2.5 py-1 text-[11px] font-semibold text-white hover:opacity-90 disabled:opacity-50"
                  >
                    <Download className="h-3 w-3" />
                    {installingLocal
                      ? isZh
                        ? '正在安装…'
                        : 'Installing…'
                      : isZh
                        ? '如果就是当前这台电脑，点此一键安装'
                        : 'Install Directly on This PC'}
                  </button>
                ) : null}
              </div>
            )}

            {error ? (
              <div className="rounded border border-[#EF4444]/40 bg-[#EF4444]/10 p-2.5 text-[var(--danger-text)]">
                {error}
              </div>
            ) : null}

            <div className="flex flex-wrap items-center gap-1.5 border-b border-[var(--border-hairline)] pb-2">
              <button
                type="button"
                onClick={() => setResultTab('ai')}
                className={`inline-flex items-center gap-1.5 rounded px-2.5 py-1.5 font-medium ${
                  resultTab === 'ai'
                    ? 'bg-[var(--accent)] text-[var(--accent-ink)]'
                    : 'bg-[var(--bg-apron)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
                }`}
              >
                <Bot className="h-3.5 w-3.5" />
                {isZh ? '发给 AI 帮我装（推荐）' : 'Prompt for AI (Recommended)'}
              </button>
              <button
                type="button"
                onClick={() => setResultTab('oneliner')}
                className={`inline-flex items-center gap-1.5 rounded px-2.5 py-1.5 font-medium ${
                  resultTab === 'oneliner'
                    ? 'bg-[var(--accent)] text-[var(--accent-ink)]'
                    : 'bg-[var(--bg-apron)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
                }`}
              >
                <Download className="h-3.5 w-3.5" />
                {isZh ? '一行命令（开机自启）' : 'One-Liner (Auto-Start)'}
              </button>
              <button
                type="button"
                onClick={() => setResultTab('dev')}
                className={`inline-flex items-center gap-1.5 rounded px-2.5 py-1.5 font-medium ${
                  resultTab === 'dev'
                    ? 'bg-[var(--accent)] text-[var(--accent-ink)]'
                    : 'bg-[var(--bg-apron)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
                }`}
              >
                <Terminal className="h-3.5 w-3.5" />
                {isZh ? '开发者源码运行' : 'Dev (From Source)'}
              </button>
            </div>

            <div className="space-y-1.5">
              <div className="text-[11px] text-[var(--ink-secondary)]">
                {resultTab === 'ai'
                  ? isZh
                    ? '复制发给你的本地 AI 编程助手（包含一次性接入密钥，请仅发给自己本地 AI）：'
                    : 'Send directly to your local AI coding agent (contains one-time setup token):'
                  : resultTab === 'oneliner'
                    ? isZh
                      ? '在目标机器终端运行一行即可下载并开启开机自启：'
                      : 'Run once on the target machine to install & enable auto-start:'
                    : isZh
                      ? '如果目标机器已克隆 Tarmac 仓库，可直接运行：'
                      : 'If the Tarmac repo is cloned on the target host:'}
              </div>
              <pre className="max-h-60 overflow-auto rounded border border-[var(--border-hairline)] bg-[var(--bg-apron)] p-3 font-mono text-[11px] leading-relaxed text-[var(--ink-primary)] whitespace-pre-wrap">
                {activeSnippet}
              </pre>
            </div>

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => void copyActive()}
                className="inline-flex items-center gap-1.5 rounded bg-[var(--accent)] px-3.5 py-1.5 font-semibold text-[var(--accent-ink)] hover:bg-[var(--accent-hover)]"
              >
                {copiedTab === resultTab ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                {copiedTab === resultTab ? (isZh ? '已复制' : 'Copied') : isZh ? '复制当前内容' : 'Copy'}
              </button>
              <button
                type="button"
                onClick={onClose}
                className="rounded border border-[var(--border-strong)] px-3.5 py-1.5 text-[var(--ink-primary)]"
              >
                {isZh ? '完成' : 'Done'}
              </button>
            </div>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-4 p-5 text-xs">
            {isDesktop ? (
              <div className="flex items-center justify-between gap-3 rounded-lg border border-emerald-500/35 bg-emerald-500/10 p-3 text-emerald-700 dark:text-emerald-300">
                <div className="space-y-0.5">
                  <div className="flex items-center gap-1.5 font-semibold">
                    <Laptop className="h-3.5 w-3.5" />
                    <span>{isZh ? '要接入的就是当前这台电脑？' : 'Adding THIS computer right here?'}</span>
                  </div>
                  <div className="text-[11px] opacity-90">
                    {isZh
                      ? '不用填任何表单、也不用敲命令，点右侧按钮一键注册并在后台安装开机自启。'
                      : 'Skip the form and terminal commands — register and auto-start the agent on this PC in one click.'}
                  </div>
                </div>
                <button
                  type="button"
                  disabled={installingLocal || submitting}
                  onClick={() => void handleOneClickConnectThisPc()}
                  className="shrink-0 rounded bg-[#10B981] px-3 py-1.5 text-[11px] font-semibold text-white hover:opacity-90 disabled:opacity-50"
                >
                  {installingLocal
                    ? isZh
                      ? '正在一键接入…'
                      : 'Connecting…'
                    : isZh
                      ? '一键接入本机'
                      : 'Connect This PC'}
                </button>
              </div>
            ) : null}

            {error ? (
              <div className="rounded border border-[#EF4444]/40 bg-[#EF4444]/10 p-2.5 text-[var(--danger-text)]">
                {error}
              </div>
            ) : null}

            <div className="grid grid-cols-2 gap-3">
              <label className="space-y-1">
                <span className="text-[var(--ink-secondary)]">
                  {isZh ? '设备名称（方便识别即可）' : 'Device Name'}
                </span>
                <input
                  required
                  placeholder={isZh ? '例如：4060ti-台式机 / hk-vps' : 'e.g. gpu-box / hk-vps'}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className="w-full rounded border border-[var(--border-strong)] bg-[var(--bg-apron)] px-2.5 py-1.5 text-[var(--ink-primary)] focus:border-[#F59E0B] focus:outline-none"
                />
              </label>
              <label className="space-y-1">
                <span className="text-[var(--ink-secondary)]">
                  {isZh ? '目标系统' : 'Operating System'}
                </span>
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
                  <option value="linux">Linux 服务器</option>
                  <option value="windows">Windows 电脑 / 显卡台式机</option>
                  <option value="macos">macOS (Mac)</option>
                </select>
              </label>
            </div>

            <div className="space-y-2 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-apron)]/60 p-3">
              <div className="font-medium text-[var(--ink-primary)]">
                {isZh ? '这台机器的网络情况（4 选 1）' : 'How is this machine reachable?'}
              </div>
              <select
                value={networkKind}
                onChange={(e) => setNetworkKind(e.target.value as NetworkKind)}
                className="w-full rounded border border-[var(--border-strong)] bg-[var(--bg-panel)] px-2.5 py-1.5 text-[var(--ink-primary)] focus:border-[#F59E0B] focus:outline-none"
              >
                <option value="auto">{isZh ? networkHints.auto.titleZh : networkHints.auto.titleEn}</option>
                <option value="public">{isZh ? networkHints.public.titleZh : networkHints.public.titleEn}</option>
                <option value="lan_tailscale">{isZh ? networkHints.lan_tailscale.titleZh : networkHints.lan_tailscale.titleEn}</option>
                <option value="tunnel">{isZh ? networkHints.tunnel.titleZh : networkHints.tunnel.titleEn}</option>
              </select>
              <div className="text-[11px] text-[var(--ink-secondary)]">
                {isZh ? networkHints[networkKind].hintZh : networkHints[networkKind].hintEn}
              </div>
              {networkKind !== 'auto' ? (
                <input
                  placeholder={networkHints[networkKind].placeholder}
                  value={directUrl}
                  onChange={(e) => setDirectUrl(e.target.value)}
                  className="w-full rounded border border-[var(--border-strong)] bg-[var(--bg-panel)] px-2.5 py-1.5 font-mono text-[var(--ink-primary)] focus:border-[#F59E0B] focus:outline-none"
                />
              ) : null}
            </div>

            <div className="grid grid-cols-2 gap-3">
              <label className="space-y-1">
                <span className="text-[var(--ink-secondary)]">
                  {isZh ? '汇报频率档位' : 'Performance Profile'}
                </span>
                <select
                  value={profile}
                  onChange={(e) => setProfile(e.target.value as PerformanceProfile)}
                  className="w-full rounded border border-[var(--border-strong)] bg-[var(--bg-apron)] px-2.5 py-1.5 text-[var(--ink-primary)] focus:border-[#F59E0B] focus:outline-none"
                >
                  <option value="eco">eco（低配省资源 · 60s）</option>
                  <option value="standard">standard（常规推荐 · 30s）</option>
                  <option value="full">full（高频实时 · 10s）</option>
                </select>
              </label>
              <label className="space-y-1">
                <span className="text-[var(--ink-secondary)]">
                  {isZh ? '开关机习惯' : 'Sleep Policy'}
                </span>
                <select
                  value={sleepPolicy}
                  onChange={(e) => setSleepPolicy(e.target.value as SleepPolicy)}
                  className="w-full rounded border border-[var(--border-strong)] bg-[var(--bg-apron)] px-2.5 py-1.5 text-[var(--ink-primary)] focus:border-[#F59E0B] focus:outline-none"
                >
                  <option value="always_on">always_on（24 小时在线服务器）</option>
                  <option value="allow_sleep">allow_sleep（会关机休眠的电脑）</option>
                </select>
              </label>
            </div>

            <div className="grid grid-cols-2 items-center gap-3">
              <label className="space-y-1">
                <span className="text-[var(--ink-secondary)]">
                  {isZh ? '标签（可选，逗号分隔）' : 'Tags (optional)'}
                </span>
                <input
                  placeholder="gpu, prod, home"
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
                <span className="text-[var(--ink-primary)]">
                  {isZh ? '掉线时发邮件告警' : 'Email alert when offline'}
                </span>
              </label>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={onClose}
                className="rounded border border-[var(--border-strong)] px-3.5 py-1.5 text-[var(--ink-secondary)]"
              >
                {isZh ? '取消' : 'Cancel'}
              </button>
              <button
                type="submit"
                disabled={submitting || installingLocal}
                className="rounded bg-[var(--accent)] px-4 py-1.5 font-semibold text-[var(--accent-ink)] hover:bg-[var(--accent-hover)] disabled:opacity-50"
              >
                {submitting
                  ? isZh
                    ? '注册中…'
                    : 'Registering…'
                  : isZh
                    ? '生成接入凭证与指引'
                    : 'Register Device'}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
