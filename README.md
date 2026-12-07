# Tarmac

> 面向 AI Agent 时代的跨平台多设备入口管理器与控制面板。  
> **人类看面板与授权，AI 用 `tarmac` CLI / MCP 低摩擦跨机部署、排错、管密钥与跑任务。**

## 核心特性

- **跨平台无差别纳管**：Linux 服务器、Windows 台式机、macOS 笔记本统一接入；支持 `process`（Python/Node/Bun/Go/`.exe`/Shell）、`docker`、`compose`、`systemd`、`winservice` 五种服务形态。
- **控制面 / 数据面分离（Cloudflare 极致省 CPU）**：控制面纯无状态（Cloudflare Workers + D1 + Cron + CF Email，或单进程 Bun + SQLite）；AI 执行部署、拉日志、传文件、跑命令时，由控制面签发 60s 短期 HMAC Ticket，CLI **经公网 IP 或 Tailscale 直连目标设备 Agent**，零中转、不消耗 Workers CPU。
- **自适应性能档位 & 细粒度开关**：每台设备可按硬件配置独立切换 `eco / standard / full` 档位（低配小鸡也能轻松跑起来）与 `offline_alert`（区分 7x24 VPS 与可休眠台式机）；每个服务独立开关 `auto_recover`（本地自主健康检查 + 指数退避自动重启）与 `alert_on_down`。
- **内置加密密码本（AES-256-GCM）**：支持 `secrets get` 直读与 `--secret-ref` 无明文注入执行双模式；支持 Full Admin Token 与细粒度 Scoped Token + 全量审计日志。
- **AI-First 入口**：全量 `--json` 输出的 `tarmac` CLI + 原生 `tarmac mcp serve`（stdio JSON-RPC 2.0 MCP Server）。

---

## 快速开始

### 1. 安装依赖与构建前端
```bash
pnpm install
pnpm --filter @tarmac/web build
```

### 2. 启动控制面（VPS / 本地单进程，自带 Web 面板）
```bash
# Linux / macOS
TARMAC_MASTER_KEY="change-me-to-a-long-random-secret" pnpm dev:core

# Windows PowerShell
$env:TARMAC_MASTER_KEY="change-me-to-a-long-random-secret"; pnpm dev:core
```
首次启动会自动创建并打印初始 **Full Admin Token**。打开 `http://127.0.0.1:8787` 即可进入 Web Dashboard。

> 如需 Docker Compose 部署到 VPS，直接使用 [deploy/docker-compose.yml](deploy/docker-compose.yml)。

### 3. 部署到 Cloudflare Workers（零服务器成本）
```bash
cd packages/core
npx wrangler d1 create tarmac-db
# 将生成的 database_id 填入 packages/core/wrangler.jsonc
npx wrangler secret put MASTER_KEY
npx wrangler secret put ADMIN_TOKEN
npx wrangler deploy
```
配置 `EMAIL` binding（Cloudflare Email Sending）或 `RESEND_API_KEY` / `ALERT_WEBHOOK_URL` 即可接收离线、磁盘与服务异常邮件告警。

### 4. 接入设备（Linux / Windows）
在 Web 面板点击 **Add Device**（或执行 `tarmac devices register`）获取 `deviceId`、`agentToken`、`signingSecret`：
- **Linux systemd 一键安装**：使用 [deploy/install-agent.sh](deploy/install-agent.sh)
- **Windows 一键常驻安装**：使用 [deploy/install-agent.ps1](deploy/install-agent.ps1)
- **编译跨平台单二进制**：`pnpm --filter @tarmac/agent build` / `pnpm --filter @tarmac/cli build`

### 5. 授权 AI 使用 CLI 或 MCP
在 Web 面板点击右上角 **Authorize AI CLI** 签发 Full Admin 或 Scoped Token，将生成的一行命令交给 AI：
```bash
tarmac auth login --url https://tarmac.example.com --token <token>

# 常用 AI 运维命令（全部支持 --json）
tarmac devices list --json
tarmac ports list --device <id> --json
tarmac fs push ./app.py <id>:/srv/app/app.py --json
tarmac services deploy --device <id> --name my-api --runner process \
  --cmd "python3 /srv/app/app.py" --port auto --secret-ref app/prod --auto-recover true --json
tarmac services logs <id>/my-api --tail 200 --json
tarmac exec --device <id> --secret-ref app/prod -- "env"
tarmac tasks create --device <id> --name nightly-backup --cmd "./backup.sh" --cron "0 3 * * *" --json
tarmac tasks run <task-id> --json
```

**作为 MCP Server 接入（Claude Code / Cursor / Antigravity 等）**：
```json
{
  "mcpServers": {
    "tarmac": {
      "command": "bun",
      "args": ["/path/to/tarmac/packages/cli/src/index.ts", "mcp", "serve"]
    }
  }
}
```
