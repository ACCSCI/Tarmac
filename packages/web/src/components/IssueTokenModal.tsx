import React, { useMemo, useState } from 'react';
import { Bot, Check, Copy, Cpu, Download, KeyRound, Sparkles, Terminal, X } from 'lucide-react';
import type { SecretAccessMode, TokenAction } from '@tarmac/shared';
import type { TarmacApi } from '../api.ts';
import { configureCliProfile, type DesktopPlatform } from '../desktop.ts';
import { CliSkillInstaller } from './CliSkillInstaller.tsx';
import { AiConnectPromptCard } from './AiConnectPromptCard.tsx';

const ALL_ACTIONS: TokenAction[] = ['read', 'deploy', 'exec', 'restart', 'task', 'fs'];

type SnippetTab = 'prompt' | 'install' | 'cli' | 'mcp' | 'agent';

export function IssueTokenModal({
  api,
  apiBaseUrl,
  savedCloudUrl,
  locale = 'zh',
  isLocalMode = false,
  isDesktop = false,
  platform = 'web',
  onNotify,
  onClose,
  onCreated,
}: {
  api: TarmacApi;
  apiBaseUrl: string;
  savedCloudUrl?: string;
  locale?: 'zh' | 'en';
  isLocalMode?: boolean;
  isDesktop?: boolean;
  platform?: DesktopPlatform;
  onNotify?: (msg: string) => void;
  onClose: () => void;
  onCreated: () => void;
}) {
  const isZh = locale === 'zh';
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
  const [localGuideMode, setLocalGuideMode] = useState(false);
  const [activeTab, setActiveTab] = useState<SnippetTab>('prompt');
  const [copiedTab, setCopiedTab] = useState<SnippetTab | null>(null);
  const [writingConfig, setWritingConfig] = useState(false);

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
      setLocalGuideMode(false);
      setActiveTab('prompt');
      onCreated();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  const effectiveUrl = (apiBaseUrl || window.location.origin).replace(/\/+$/, '');
  const profileName = isLocalMode ? 'local' : 'cloud';
  const serverKey = isLocalMode ? 'tarmac-local' : 'tarmac-cloud';

  const snippets = useMemo(() => {
    const cli = issuedToken
      ? [
          `tarmac auth login --profile ${profileName} --url ${effectiveUrl} --token ${issuedToken}`,
          `tarmac auth whoami --json`,
          `tarmac devices list --profile ${profileName} --json`,
        ].join('\n')
      : [
          `# ${isZh ? '本机模式已免密自动发现（默认端口 19787），可直接执行：' : 'Local Mode auto-connects with zero auth:'}`,
          `tarmac auth use local`,
          `tarmac auth whoami --json`,
          `tarmac devices list --profile local --json`,
        ].join('\n');

    const mcpObj = issuedToken
      ? {
          mcpServers: {
            [serverKey]: {
              command: 'tarmac',
              args: ['mcp', 'serve'],
              env: {
                TARMAC_URL: effectiveUrl,
                TARMAC_TOKEN: issuedToken,
              },
            },
          },
        }
      : {
          mcpServers: {
            'tarmac-local': {
              command: 'tarmac',
              args: ['mcp', 'serve', '--profile', 'local'],
            },
          },
        };
    const mcp = JSON.stringify(mcpObj, null, 2);

    const agent = isZh
      ? [
          '## 部署与运维（Tarmac）',
          '',
          '- 本项目支持通过 Tarmac 管理纳管设备、服务、加密密码本与定时任务。',
          '- 工具优先级：若当前环境已挂载 `tarmac` MCP Server，优先调用 `devices_list`、`ports_list`、`services_deploy`、`exec_command`、`services_logs`；否则在终端执行 `tarmac ... --json`。',
          '- 工作区选择：本机工作区用 `--profile local`（或 `--workspace local`），云端控制面用 `--profile cloud`（或 `--workspace cloud`）；执行 `tarmac auth profiles` 可查看当前所有工作区状态。',
          '- 标准流程：',
          '  1. 先查 `tarmac devices list --json` 与 `tarmac ports list --device <deviceId> --json` 确认主机与可用端口。',
          '  2. 部署与调试优先用 `--secret-ref <scope>` 无明文注入密钥（`services deploy` / `exec`），禁止把密钥硬编码进仓库或 `.env`。',
          '  3. 排查异常优先拉取 `tarmac services logs <deviceId>/<serviceName> --tail 200 --json`。',
        ].join('\n')
      : [
          '## Deployment & Operations (Tarmac)',
          '',
          '- Use Tarmac to manage registered devices, supervised services, encrypted Vault secrets, and scheduled tasks.',
          '- Tool preference: if the `tarmac` MCP server is connected, prefer MCP tools (`devices_list`, `ports_list`, `services_deploy`, `exec_command`, `services_logs`); otherwise run `tarmac ... --json` CLI commands.',
          '- Workspaces: target the local workspace with `--profile local` (or `--workspace local`) and a self-hosted cloud control plane with `--profile cloud` (or `--workspace cloud`). Inspect configured profiles via `tarmac auth profiles`.',
          '- Standard workflow:',
          '  1. Inspect hosts and ports first (`tarmac devices list --json`, `tarmac ports list --device <deviceId> --json`).',
          '  2. Inject secrets via `--secret-ref <scope>` (`services deploy` / `exec`) instead of writing plaintext secrets or `.env` files into the repo.',
          '  3. Check runtime output with `tarmac services logs <deviceId>/<serviceName> --tail 200 --json`.',
        ].join('\n');

    return { prompt: '', install: '', cli, mcp, agent };
  }, [effectiveUrl, isZh, issuedToken, profileName, serverKey]);

  const activeSnippet = snippets[activeTab];

  const copyActiveSnippet = async () => {
    if (!activeSnippet) return;
    await navigator.clipboard.writeText(activeSnippet);
    setCopiedTab(activeTab);
    setTimeout(() => setCopiedTab(null), 1800);
  };

  const showGuideView = Boolean(issuedToken) || localGuideMode;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-[2px]">
      <div className="w-full max-w-2xl rounded-lg border border-[var(--border-strong)] bg-[var(--bg-panel)] shadow-2xl">
        <div className="flex items-center justify-between border-b border-[var(--border-hairline)] px-5 py-3.5">
          <div className="flex items-center gap-2">
            <KeyRound className="h-4 w-4 text-[var(--accent)]" />
            <h2 className="text-sm font-semibold tracking-tight">
              {showGuideView
                ? isZh
                  ? '接入 AI Agent / CLI'
                  : 'Connect AI Agent / CLI'
                : isZh
                  ? '签发 AI Agent 令牌'
                  : 'Issue Agent Token'}
            </h2>
          </div>
          <button onClick={onClose} className="text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]">
            <X className="h-4 w-4" />
          </button>
        </div>

        {showGuideView ? (
          <div className="space-y-4 p-5">
            {issuedToken ? (
              <div className="rounded border border-[#F59E0B]/30 bg-[var(--accent-soft)] p-3 text-xs text-[var(--accent-text)]">
                {isZh
                  ? 'Token 明文仅展示这一次。按下方标签页选择 CLI 授权、MCP JSON 配置或直接粘贴给 Agent 的 AGENTS.md 指引：'
                  : 'This token is shown once. Choose CLI login, MCP JSON config, or the AGENTS.md snippet below:'}
              </div>
            ) : (
              <div className="rounded border border-emerald-500/30 bg-emerald-500/10 p-3 text-xs text-emerald-700 dark:text-emerald-300">
                {isZh
                  ? '当前处于本机模式：本机运行的 tarmac CLI 与 MCP 默认免登录自动发现本地控制面（127.0.0.1:19787），无需额外 Token。'
                  : 'Local Mode is active: CLI and MCP on this machine auto-discover your local Tarmac backend without requiring a token.'}
              </div>
            )}

            <div className="flex flex-wrap items-center gap-1.5 border-b border-[var(--border-hairline)] pb-2">
              <button
                type="button"
                onClick={() => setActiveTab('prompt')}
                className={`inline-flex items-center gap-1.5 rounded px-3 py-1.5 text-xs font-medium transition-colors ${
                  activeTab === 'prompt'
                    ? 'bg-[var(--accent)] text-[var(--accent-ink)]'
                    : 'bg-[var(--bg-apron)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
                }`}
              >
                <Sparkles className="h-3.5 w-3.5" />
                {isZh ? 'AI 一键接入提示词' : 'AI Connect Prompt'}
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('install')}
                className={`inline-flex items-center gap-1.5 rounded px-3 py-1.5 text-xs font-medium transition-colors ${
                  activeTab === 'install'
                    ? 'bg-[var(--accent)] text-[var(--accent-ink)]'
                    : 'bg-[var(--bg-apron)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
                }`}
              >
                <Download className="h-3.5 w-3.5" />
                {isZh ? '安装 CLI & Skill' : 'Install CLI & Skill'}
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('cli')}
                className={`inline-flex items-center gap-1.5 rounded px-3 py-1.5 text-xs font-medium transition-colors ${
                  activeTab === 'cli'
                    ? 'bg-[var(--accent)] text-[var(--accent-ink)]'
                    : 'bg-[var(--bg-apron)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
                }`}
              >
                <Terminal className="h-3.5 w-3.5" />
                {isZh ? 'CLI 登录' : 'CLI Auth'}
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('mcp')}
                className={`inline-flex items-center gap-1.5 rounded px-3 py-1.5 text-xs font-medium transition-colors ${
                  activeTab === 'mcp'
                    ? 'bg-[var(--accent)] text-[var(--accent-ink)]'
                    : 'bg-[var(--bg-apron)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
                }`}
              >
                <Cpu className="h-3.5 w-3.5" />
                MCP JSON
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('agent')}
                className={`inline-flex items-center gap-1.5 rounded px-3 py-1.5 text-xs font-medium transition-colors ${
                  activeTab === 'agent'
                    ? 'bg-[var(--accent)] text-[var(--accent-ink)]'
                    : 'bg-[var(--bg-apron)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
                }`}
              >
                <Bot className="h-3.5 w-3.5" />
                {isZh ? '给 Agent 的指引 (AGENTS.md)' : 'AGENTS.md'}
              </button>
            </div>

            {activeTab === 'prompt' ? (
              <div className="max-h-[58vh] overflow-y-auto pr-1">
                <AiConnectPromptCard
                  api={api}
                  apiBaseUrl={effectiveUrl}
                  savedCloudUrl={savedCloudUrl}
                  isLocalMode={isLocalMode}
                  isDesktop={isDesktop}
                  issuedToken={issuedToken}
                  locale={locale}
                  onNotify={onNotify}
                  onDeviceCreated={onCreated}
                />
              </div>
            ) : activeTab === 'install' ? (
              <CliSkillInstaller
                compact
                locale={locale}
                isDesktop={isDesktop}
                platform={platform}
                activeProfile={profileName}
                activeUrl={effectiveUrl}
                activeToken={issuedToken ?? undefined}
                onNotify={onNotify}
              />
            ) : (
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-xs text-[var(--ink-secondary)]">
                  <span>
                    {activeTab === 'cli'
                      ? isZh
                        ? '在终端或让 Agent 执行以下命令：'
                        : 'Run in terminal or send to your agent:'
                      : activeTab === 'mcp'
                        ? isZh
                          ? '添加到 Claude Code / Cursor / Antigravity MCP 配置（可同时配置 tarmac-local 与 tarmac-cloud）：'
                          : 'Add to your MCP config (you can register tarmac-local and tarmac-cloud side by side):'
                        : isZh
                          ? '写入项目 AGENTS.md / CLAUDE.md 或直接发给 Agent（不含明文 Token，可安全提交 Git）：'
                          : 'Paste into AGENTS.md / CLAUDE.md or send directly to an agent (contains no secret tokens):'}
                  </span>
                </div>
                <pre className="max-h-72 overflow-auto rounded border border-[var(--border-hairline)] bg-[var(--bg-apron)] p-3 font-mono text-xs leading-relaxed text-[var(--ink-primary)] whitespace-pre-wrap">
                  {activeSnippet}
                </pre>
              </div>
            )}

            <div className="flex items-center justify-between gap-2 pt-2">
              <div>
                {!issuedToken ? (
                  <button
                    type="button"
                    onClick={() => setLocalGuideMode(false)}
                    className="rounded border border-[var(--border-strong)] px-3 py-1.5 text-xs text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                  >
                    {isZh ? '← 返回签发限定权限 Token' : '← Issue Scoped Token Instead'}
                  </button>
                ) : null}
              </div>
              <div className="flex items-center gap-2">
                {isDesktop && activeTab === 'cli' ? (
                  <button
                    type="button"
                    disabled={writingConfig}
                    onClick={async () => {
                      setWritingConfig(true);
                      try {
                        const msg = await configureCliProfile({
                          profile: profileName,
                          url: effectiveUrl,
                          token: issuedToken ?? undefined,
                          setDefault: true,
                        });
                        onNotify?.(
                          isZh
                            ? `已写入本机 CLI 配置（${profileName}）`
                            : `Saved CLI profile "${profileName}"`,
                        );
                        setError(null);
                        if (!msg) return;
                      } catch (err) {
                        setError(err instanceof Error ? err.message : String(err));
                      } finally {
                        setWritingConfig(false);
                      }
                    }}
                    className="inline-flex items-center gap-1.5 rounded bg-[#10B981] px-3.5 py-1.5 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-50"
                  >
                    <Check className="h-3.5 w-3.5" />
                    {writingConfig
                      ? isZh
                        ? '写入中…'
                        : 'Saving…'
                      : isZh
                        ? '一键写入本机配置（免敲命令）'
                        : 'Save to Local CLI Config (1-Click)'}
                  </button>
                ) : null}
                {activeTab !== 'install' && activeTab !== 'prompt' ? (
                  <button
                    type="button"
                    onClick={copyActiveSnippet}
                    className="inline-flex items-center gap-1.5 rounded bg-[var(--accent)] px-3.5 py-1.5 text-xs font-semibold text-[var(--accent-ink)] hover:bg-[var(--accent-hover)]"
                  >
                    {copiedTab === activeTab ? (
                      <Check className="h-3.5 w-3.5" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                    {copiedTab === activeTab
                      ? isZh
                        ? '已复制'
                        : 'Copied'
                      : isZh
                        ? '复制当前内容'
                        : 'Copy Snippet'}
                  </button>
                ) : null}
                <button
                  type="button"
                  onClick={onClose}
                  className="rounded border border-[var(--border-strong)] px-3.5 py-1.5 text-xs text-[var(--ink-primary)] hover:bg-[var(--bg-track)]"
                >
                  {isZh ? '完成' : 'Done'}
                </button>
              </div>
            </div>
          </div>
        ) : (
          <form onSubmit={handleCreate} className="space-y-4 p-5 text-xs">
            {isLocalMode ? (
              <div className="flex items-center justify-between gap-3 rounded border border-emerald-500/30 bg-emerald-500/10 p-3 text-emerald-700 dark:text-emerald-300">
                <div>
                  <div className="font-medium">
                    {isZh ? '本机模式支持免 Token 直连' : 'Zero-Auth Local Access Available'}
                  </div>
                  <div className="mt-0.5 text-[11px] opacity-90">
                    {isZh
                      ? '可直接一键安装本机 CLI & Skill 并用 --profile local 免密使用；如需限制权限，也可在下方签发限定 Token。'
                      : 'Install CLI & Skill in one click and use --profile local with zero auth, or issue a scoped token below.'}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setLocalGuideMode(true);
                    setActiveTab('prompt');
                  }}
                  className="shrink-0 rounded border border-emerald-500/40 bg-[var(--bg-panel)] px-2.5 py-1.5 font-medium text-emerald-700 hover:bg-emerald-500/15 dark:text-emerald-300"
                >
                  {isZh ? '安装 CLI/Skill & 接入配置 →' : 'Install & Local Guide →'}
                </button>
              </div>
            ) : (
              <div className="flex items-center justify-between gap-3 rounded border border-[var(--border-hairline)] bg-[var(--bg-apron)] p-3 text-[var(--ink-secondary)]">
                <div>
                  <div className="font-medium text-[var(--ink-primary)]">
                    {isZh ? '还没在当前电脑装 CLI 或 Agent Skill？' : 'Need Tarmac CLI or Agent Skill first?'}
                  </div>
                  <div className="mt-0.5 text-[11px]">
                    {isZh
                      ? '可以先一键安装（或复制安装命令），再回来签发 Agent Token 并登录。'
                      : 'Install CLI & global Agent Skill first, or copy the one-line installer.'}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setLocalGuideMode(true);
                    setActiveTab('prompt');
                  }}
                  className="shrink-0 rounded border border-[var(--border-strong)] bg-[var(--bg-panel)] px-2.5 py-1.5 font-medium text-[var(--ink-primary)] hover:border-[#F59E0B]"
                >
                  {isZh ? '安装 CLI & Skill →' : 'Install CLI & Skill →'}
                </button>
              </div>
            )}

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
                {isZh ? '取消' : 'Cancel'}
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="rounded bg-[var(--accent)] px-4 py-1.5 font-semibold text-[var(--accent-ink)] hover:bg-[var(--accent-hover)] disabled:opacity-50"
              >
                {submitting ? (isZh ? '签发中…' : 'Issuing…') : isZh ? '签发令牌' : 'Issue Token'}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
