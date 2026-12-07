# Tarmac 架构设计与实施蓝图

> **定位**：面向 AI Agent 时代的多设备入口管理器与统一控制面板。  
> **原则**：Agent-First（人类看可视化与授权，AI 用 CLI 低摩擦干活）、优先集成成熟底层能力 + 最小胶水、跨平台无差别纳管、性能与功能按需分级（可跑 Cloudflare，也可跑 1C512M 低配 VPS）。

---

## 1. 架构总览

Tarmac 由 **3 个极轻组件** 构成，通过标准化适配器复用各平台成熟能力（`gopsutil`、Docker、systemd、Windows Service、Tailscale、Cloudflare Email 等）：

```text
                       ┌───────────────────────────────────────────────┐
  人类 (Web Dashboard) ─▶│        Tarmac Core (极轻无状态控制面)         │
  AI  (tarmac CLI/MCP) ─▶│  Hono + TypeScript + Drizzle ORM            │
                       │  • Cloudflare: Workers + D1 + Cron + CF Email │
                       │  • 自托管 VPS: Node/Bun + SQLite + SMTP        │
                       │  (仅做鉴权/资产/密码本/签发短期 Ticket，不中转)  │
                       └──────────▲─────────────────────────┬──────────┘
                                  │ 低频 HTTP 心跳/状态上报    │ 签发短期直连 Ticket
                    ┌─────────────┴─────────────┐           ▼
                    │                           │    tarmac CLI (直连数据面)
           [Linux 云服务器]             [Windows 台式机]  ◀── 经公网 IP 或 Tailscale 直连
           tarmac-agent (Go)           tarmac-agent (Go)     部署 / 实时日志 / 传文件 / Exec
           • 轻量签名 API Server        • 轻量签名 API Server
           • systemd / Docker          • WinService / .exe
           • process / shell           • process / PowerShell
           • 本地健康检查 & 自愈重启     • 本地健康检查 & 自愈重启
```

### 控制面 / 数据面分离（极致省 Cloudflare CPU 时间）
- **控制面零中转、无状态**：不维持常驻 WebSocket 隧道，不中转日志流/文件流/长耗时构建。Cloudflare Workers 纯无状态运行（无需 Durable Objects），单次鉴权/心跳消耗控制在 **1~2ms CPU** 级别，免费额度即可轻松支撑。
- **数据面直连（Direct-First）**：聚焦设备具备**公网 IP** 或位于 **Tailscale** 内网两种网络形态：
  1. AI 执行 `tarmac deploy / logs / exec / fs` 时，CLI 先向控制面鉴权并记录审计日志；
  2. 控制面签发一个极短有效期（如 60s）的 **Ed25519 / HMAC Scoped Ticket**，并返回目标设备直连地址（公网或 Tailscale IP）；
  3. CLI **直接连接目标设备的 `tarmac-agent`** 完成流式日志、文件推送、命令执行与部署；
  4. 任务完成后 Agent 异步回报结果，补全状态与审计记录。
- **Web 面板触发轻量指令**：控制面可通过直连公网 Agent 或极轻的 `pending_commands` 队列（Agent 下次心跳拉取）下发启停/重启/定时任务指令。

---

## 2. 核心设计：覆盖真实部署的每一个高频痛点

除基础监控与部署外，架构原生内建个人/多机部署最常遇到的实战场景：

1. **跨平台 & 非 Docker 一视同仁（Unified Service Runners）**
   - `process`：直接守护任意 Python / Node / Go / `.exe` / Shell 进程，支持工作目录、环境变量、日志落盘、心跳健康检查与退避重启（防崩溃死循环）。
   - `docker` / `compose`：检测到 Docker 时自动启用，管理容器与 Compose Stack。
   - `systemd` / `winservice`：纳管已有的 Linux systemd unit 或 Windows 服务（查状态、启停、重启、看日志）。
2. **设备能力自发现（Capabilities & Preflight）**
   - Agent 启动及定期上报本机环境：OS/架构、已安装的 Runtime（`docker`, `python`, `node`, `uv`, `go`, `git`, `caddy`, `nginx` 及版本）、磁盘挂载点与剩余空间、Tailscale/局域网/公网 IP。
   - AI 在部署前调用 `tarmac devices inspect <id>` 即可判断是否满足部署条件，避免盲试报错。
3. **端口台账与防冲突（Port Registry）**
   - Agent 扫描本机监听端口 + 平台登记每个服务的声明端口。
   - 支持 `tarmac ports --device <id>` 查询占用，部署时支持 `--port auto` 自动分配空闲端口。
4. **入口与反向代理登记（Access & Ingress）**
   - 每台设备登记访问方式（SSH / Tailscale SSH / RDP / 面板 URL）；每个服务登记访问入口（域名、反向代理配置或隧道地址），Health Check 可直接探测该 HTTP/TCP 端点。
5. **密码本与密钥双模式（Encrypted Vault）**
   - 默认内置基于 D1/SQLite 的 **AES-256-GCM 信封加密存储**（零额外中间件，保留 Provider 接口以便未来插拔 Infisical / OpenBao）。
   - **直读模式**：高权限或显式授权的 Token 可直接 `tarmac secrets get` 读取明文，用于 AI 连库、调试、写配置。
   - **引用注入模式**：部署或执行命令时传入 `--secret-ref db/main`，由控制面下发到 Agent 直接注入子进程环境变量或受保护的 `.env`，明文不进入 LLM 上下文。
6. **细粒度告警与自愈开关（按设备 & 按服务独立控制）**
   - **设备级**：每台设备可独立配置 `offline_alert`（是否开启离线告警，默认 `always_on` 开启、`allow_sleep` 关闭）与 `offline_grace_seconds`（离线宽限秒数），以及磁盘/内存/CPU 告警阈值，避免台式机休眠误报。
   - **服务级**：每个服务可独立配置 `auto_recover`（是否开启异常自动重启）、`max_restarts` / 退避窗口（防崩溃死循环）、以及 `alert_on_down`（服务挂掉或自愈失败时是否发邮件告警）。
7. **本地自愈闭环与排错支持（Self-Healing & Diagnostics）**
   - 健康检查（HTTP / TCP / Process）与自动重启由 **设备本地 Agent 自主执行**，即使控制面短暂不可达也不影响服务自愈，同时零消耗控制面 CPU。
   - 失败时 AI 可直连拉取结构化状态（`exitCode`, `restartCount`, `lastHealthError`）与 `logs --tail 200`，完成“部署 → 查错 → 修复 → 重启 → 验证”闭环。
8. **自动化脚本与定时任务（Tasks & Cron）**
   - 支持在指定设备（或按标签批量）运行一次性脚本或 Cron 定时任务（如数据库定时备份、日志清理防爆盘、拉取更新重启），记录每次执行的退出码与输出摘要。

---

## 3. 性能与功能自适应（游戏画质式 Profile + Feature Flags）

每台设备和控制面均可按硬件资源灵活配置，避免低配机过载或 Cloudflare 额度浪费：

| Profile | 适用场景 | 指标上报 | 日志流 | 端口/进程扫描 | 适用控制面模式 |
|---|---|---|---|---|---|
| **`eco`** | 1C512M 小鸡 / CF 免费档 | 60s | 按需拉取 | 关闭/手动触发 | Cloudflare Workers / 极轻 VPS |
| **`standard`** | 常规 VPS / 台式机（默认） | 15s | 按需拉取 | 5min 一次 | 两者皆可 |
| **`full`** | 主力服务器 / 高配台式机 | 5s | 实时流 | 60s 一次 | 两者皆可 |

控制面功能同样支持开关（环境变量/配置项）：
- `FEATURE_WEB_TERMINAL`（是否开启 Web/远程交互终端）
- `FEATURE_METRICS_HISTORY`（是否持久化历史时序指标，关闭则只保留最新快照，极省 D1 写入）
- `FEATURE_FILE_SYNC`（是否开启 `tarmac fs` 文件上传/下发）

---

## 4. 权限模型与审计（尽量少打断）

- **Full Admin Token**：完全权限，适合信任的主力 AI Agent 零摩擦全权接管。
- **Scoped Token**：按需收敛权限，支持组合：
  - `devices`: `*` 或指定设备列表 / 标签（如 `tag:dev`）
  - `actions`: `read`, `deploy`, `exec`, `restart`, `task`, `fs`
  - `secrets`: `none` | `inject_only`（只能引用注入）| `read`（可直读指定 namespace）| `write`
  - `expires_at`: 可选过期时间，随时一键吊销
- **完整审计日志（Audit Log）**：每一次 CLI/API 调用、密钥读取/注入、命令执行、部署变更、告警触发全部记录（操作者 Token、目标设备、动作、参数脱敏摘要、结果、耗时），方便人类事后回溯。

---

## 5. 双形态部署架构（同一套 Core 代码）

| 能力抽象 | Cloudflare Workers 形态（极致省 CPU） | 自托管 VPS 形态（Node / Bun） |
|---|---|---|
| HTTP / API / Web UI | Hono on Workers + Static Assets（纯无状态） | Hono on Node/Bun |
| 数据库 | Cloudflare D1 (SQLite) | 本地 SQLite (`better-sqlite3` / `bun:sqlite`) |
| 设备通信 | 低频 HTTP 心跳 + CLI 直连 Agent（免 DO / 免中转） | 低频 HTTP 心跳 + CLI 直连 Agent |
| 定时调度 | Cloudflare Cron Triggers（低频离线巡检与定时触发） | 内置轻量 Cron Scheduler |
| 邮件告警 | **Cloudflare Email Sending**（原生直发） | SMTP / Cloudflare Email API / Webhook |
| 文件传输 | **CLI 经公网/Tailscale 直传 Agent**（零中转） | CLI 直传 Agent |

---

## 6. `tarmac` CLI 命令规范（AI 统一入口）

所有命令均原生支持 `--json`（便于 Agent 稳定解析）、非交互模式、清晰退出码：

```bash
# 认证与上下文
tarmac auth login --url https://tarmac.example.com --token <token>
tarmac auth whoami --json

# 设备与环境感知
tarmac devices list --json
tarmac devices inspect <device> --json          # 资源、磁盘、Runtime 能力、访问方式
tarmac ports list --device <device> --json      # 端口占用台账

# 多服务管理与部署（Docker / 裸机统一）
tarmac services list [--device <device>] --json
tarmac services deploy --device <device> --file tarmac.service.yaml
tarmac services deploy --device <device> --name api --runner process \
  --cmd "python main.py" --cwd /srv/api --port auto --secret-ref app/api --health-http http://127.0.0.1:8000/health
tarmac services restart|stop|start <device>/<service>
tarmac services logs <device>/<service> --tail 200

# 密码本（直读 + 注入双模式）
tarmac secrets list [--scope <prefix>] --json
tarmac secrets set <key> <value> [--device <device>]
tarmac secrets get <key> --json                 # 直读模式
tarmac exec --device <device> --secret-ref <scope> -- "<command>"  # 注入执行模式

# 自动化任务与文件传输
tarmac tasks list --json
tarmac tasks run <task-id>
tarmac fs push <local-path> <device>:<remote-path>

# 可选：为仅支持 MCP 的 Agent 暴露薄 MCP 服务
tarmac mcp serve
```

---

## 7. 仓库结构与分阶段实施路线

### Monorepo 结构
```text
D:\Projects\Tarmac\
├── docs/                  # 架构设计、协议规范、部署指南
├── packages/
│   ├── core/              # Hono 无状态控制面（Cloudflare Workers + Node/Bun 双入口）
│   ├── web/               # 极简可视化面板（React + Vite + Tailwind，给人看与授权）
│   └── shared/            # 共享 TypeScript 类型、API/Ticket 协议定义、Schema
├── agent/                 # Go 单二进制：tarmac-agent（Linux/Windows/macOS）
├── cli/                   # Go 单二进制：tarmac CLI（与 agent 共享协议包）
└── deploy/                # wrangler.jsonc、Docker Compose、一键安装脚本（Linux/Win）
```

### 分阶段 MVP 路线

- **Phase 1：最小闭环（设备接入 + 实时状态 + 密码本 + 认证审计 + 直连 Ticket）**
  - 完成 `core`（Drizzle Schema + 无状态 Hono API + 短期直连 Ticket 签发 + 双端启动）与 `agent`（低频 HTTP 心跳、`gopsutil` 指标、`eco/standard/full` 分级、能力/端口/访问方式探测、本地签名 API Server）。
  - 完成内置加密密码本（AES-256-GCM）、Full/Scoped Token 签发、Audit Log、设备级离线告警开关。
  - 完成 `web` 基础面板（设备总览、健康与磁盘空间、密码本管理、Token 签发、审计日志）和 `tarmac` CLI 基础命令。
  - **验收**：Linux VPS + Windows 台式机同时接入，面板和 `tarmac devices list --json` 可见，AI 可按权限存取密码本并通过直连 Ticket 调通目标设备 Agent。

- **Phase 2：多服务管理 + 跨平台部署 + 本地自愈 + 邮件告警**
  - Agent 实现 `process` / `docker` / `compose` / `systemd` / `winservice` Runner，支持服务级 `auto_recover` / `alert_on_down` 独立开关。
  - 实现本地自主 Health Check（HTTP/TCP/Process）+ 退避自动重启 + CLI 直连拉取日志与文件推送。
  - 集成 **Cloudflare Email** + **SMTP** + **Webhook** 告警（支持设备级 `offline_alert` + 宽限时间、磁盘阈值、服务挂掉通知）。
  - CLI 实现 `services deploy/restart/logs`、`exec --secret-ref`、`fs push`（全部直连设备，控制面零中转）。
  - **验收**：AI 通过 `tarmac` CLI 在 Linux 和 Windows 上部署非 Docker / Docker 服务、注入密钥、直连看日志排错；开启 `auto_recover` 的服务被杀后本地自动重启，关闭该开关或重启失败后收到 Cloudflare Email 告警。

- **Phase 3：自动化脚本任务 + Cloudflare 生产化打包 + MCP**
  - 定时任务（Cron）与手动脚本任务编排（含备份/清理模板）。
  - 完善 Cloudflare Workers + D1 + Cron + CF Email 一键部署配置，以及 Linux/Windows 一键安装 Agent 脚本。
  - 补充 `tarmac mcp serve` 薄包装层。

- **Phase 4：按需扩展插件（可选）**
  - 可选外接密钥 Provider（Infisical / OpenBao）、可选 Web 终端、服务反向代理自动配置助手（Caddy/Nginx/Cloudflare Tunnel）。
