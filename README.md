# Tarmac

> **一句话看懂 Tarmac：给你的 AI 编程助手（Claude Code / Cursor / Antigravity / Codex）配一个「跨设备遥控器 + 加密密码本」。**  
> **人类看仪表盘、点按钮或说「批准」；复杂的部署、排错、挑显卡、密钥注入全交给 GUI 一键按钮或 AI 自动完成。**

---

## 界面预览（桌面端 GUI & 网页控制台）

> 完整 5 屏交互式实景预览（机队总览 / 设备盘符与 GPU 详情 / 服务托管自愈 / AES-256 密码本 / 一键配置 CLI & Skill）请访问官网：**[https://accsci.github.io/Tarmac/#gui](https://accsci.github.io/Tarmac/#gui)**

| 机队总览 · 多机算力与审计动态 | 设备详情 · RTX 4060 Ti 显存与全部磁盘盘符 |
| :---: | :---: |
| ![Tarmac 机队总览](./docs-site/screenshots/overview-zh.png) | ![Tarmac 设备详情与多盘符监控](./docs-site/screenshots/device-detail-zh.png) |

---

## 一、你是哪种情况？（对号入座，不用背命令）

1. **「我需要远程调用另一台机器上的显卡」**  
   *例如：平时用轻薄本写代码，想让 AI 直接调度家里或办公室的 RTX 4060 Ti / 4090 跑大模型、ComfyUI 或训练脚本。*
   - **有桌面 GUI**：在显卡机打开桌面端 → 点「+ 添加设备」→ 点顶部「一键把当前电脑接入 Tarmac」；
   - **没有 GUI**：复制下方「远程显卡机提示词」发给你的 AI，它会自动装好 Agent、配好免费内网直连并把显卡显存实时报回控制面。

2. **「我有好多台不同系统的服务器需要统一管理」**  
   *例如：手上有几台公网 Linux VPS、家里一台 Windows 台式机、还有笔记本，全混在一起想用同一个面板和 AI 调度，还不想额外租一台主控服务器。*
   - **最推荐：0 元部署到 Cloudflare Workers**（免费额度够用，大文件与日志直连机器、不占 CF 流量）→ 复制下方「Cloudflare 部署提示词」发给 AI，5 分钟建好中控台，再把每台机器加进来。

3. **「我只有一台电脑，只想要安全管理本机服务与 API Key」**  
   *例如：做 Vibe Coding 时不想把数据库密码和 API Key 明文写进 `.env`，还希望服务挂了自动重启。*
   - **有桌面 GUI（零命令行）**：打开桌面端直接选「本机模式（免登录）」→ 设置页点「一键全部配置 (CLI + Skill + 自动绑定本机)」，全自动搞定；
   - **无桌面 GUI**：复制下方「仅用本机提示词」发给 AI 助手配置。

4. **「我想把控制面完全自建在自己的 VPS 上」**  
   - 最低 1核512M 机器即可（Docker Compose 或单进程 Bun + SQLite），复制下方「VPS 部署提示词」发给 AI 助手即可。

> ⚡ **下载桌面端 GUI 安装包 / CLI & Agent**：前往 [GitHub Releases](https://github.com/ACCSCI/Tarmac/releases/latest) 直接下载 Windows (`.exe`) / macOS (`.dmg`) / Linux (`.AppImage` / `.deb`) 桌面安装包（内置本机模式服务端，零依赖开箱即用）。  
> 如需仅装命令行 CLI 与全局 AI Agent Skill（装完后电脑上任何项目里的 AI 都会自动用 Tarmac）：  
> - **macOS / Linux**：`curl -fsSL https://accsci.github.io/Tarmac/install.sh | bash`  
> - **Windows PowerShell**：`irm https://accsci.github.io/Tarmac/install.ps1 | iex`

---

## 二、最省心用法：没有 GUI 就直接把对应提示词复制给 AI

### 场景 1：我想用另一台机器上的显卡（4060 Ti / 4090 等）
```text
我想用现在这台电脑写代码，但需要远程调用我另一台带 NVIDIA 显卡的电脑/服务器。请帮我用 Tarmac（https://github.com/ACCSCI/Tarmac）接通它：
1. 先问我这台显卡机是 Windows 还是 Linux，以及能不能通过 SSH 或直接在其桌面上执行命令；
2. 如果两台机器不在同一 Wi-Fi 且我没用过内网穿透，先教我 2 分钟装好免费的 Tailscale；
3. 帮我把显卡机注册进 Tarmac 并通过 install-agent.sh / install-agent.ps1 装好开机自启与 8788 防火墙；
4. 验证控制面已实时采集到它的显卡型号和剩余显存，并帮我测通一条远程 nvidia-smi 执行命令。
```

### 场景 2：我有好多台服务器要管，想 0 元部署控制面到 Cloudflare
```text
我有好多台不同系统的服务器和电脑需要统一管理，请按仓库 https://github.com/ACCSCI/Tarmac 帮我把控制面免费部署到我自己的 Cloudflare 账号：
1. 先检查当前环境的 wrangler 登录状态（未登录则引导我 npx wrangler login）；
2. 运行 pnpm install && pnpm --filter @tarmac/web build；
3. 创建 D1 数据库，把 packages/core/wrangler.jsonc 复制为 gitignored 的 packages/core/wrangler.local.jsonc 填入 database_id 和我提供的域名（绝不提交私人域名进 git），设置 MASTER_KEY 并执行 npx wrangler deploy -c wrangler.local.jsonc；
4. 部署后带我打开网址完成首次 Super Admin 邮箱验证，并在桌面端或 CLI 完成云端授权。
```

### 场景 3：把一台新电脑或服务器接入 Tarmac（不懂 Tailscale 也能接）

Tarmac 支持 4 种网络情况，**无论目标机有没有公网 IP 都能接入**：
- **有公网 IP 的云服务器（VPS）**：填 `http://你的公网IP:8788`（云厂商防火墙放行 8788）；
- **同一 Wi-Fi / 局域网的多台电脑**：填 `http://192.168.x.x:8788`；
- **跨外网的家里电脑 / 显卡机（就算没听过 Tailscale）**：装一个免费的 **Tailscale**（把分散各处的电脑安全连成一个虚拟局域网，填 `http://100.x.y.z:8788`），或用免费的 **Cloudflare Tunnel**；
- **不确定怎么填**：直接留空，Agent 心跳时会自动探测上报！

直接发给 AI：
```text
我想把一台新的电脑或服务器接入我的 Tarmac 控制面。请先问我 3 个简单问题：
1. 这台机器是 Linux、Windows 还是 macOS？
2. 我能通过 SSH 还是直接在它的桌面上敲命令？
3. 它属于：有公网 IP 的云服务器 / 同一个 Wi-Fi 局域网 / 跨外网的家里电脑（如果是家里电脑且我没听过 Tailscale，先用大白话教我装好免费 Tailscale 或 Cloudflare Tunnel）。
拿到答案后，用 tarmac devices register 帮我注册设备，执行 install-agent.sh / install-agent.ps1 安装开机自启并放行 8788，最后跑一条命令验证设备在线与端口/显卡采集正常。
```

### 场景 4：自建控制面到自己的 VPS（Docker / Bun）
```text
我想把 Tarmac 控制面部署到我自己的 VPS 上。请根据仓库 https://github.com/ACCSCI/Tarmac：
1. 先问我 VPS 的登录方式，以及要用 Docker Compose（deploy/docker-compose.yml）还是单进程 Bun（packages/core/src/server.ts）；
2. 帮我生成随机 TARMAC_MASTER_KEY、构建前端并启动 8787 端口；
3. 如需域名 HTTPS 访问，帮我配好 Caddy 或 Nginx 反向代理；
4. 带我完成管理员邮箱首登，并把本地 CLI / 桌面端连上这个控制面。
```

---

## 三、给工程用户的 CLI 与 MCP 快速参考

```bash
# 查看小白速览与直接输出可发给 AI 的提示词
tarmac guide
tarmac prompt gpu     # 支持 gpu / cf / vps / local / add-device / project

# 切换本机（免登录）与云端工作区
tarmac auth profiles --json
tarmac auth login --profile cloud --url https://ops.example.com
tarmac auth use local

# 常用 AI 运维命令（全部支持 --json）
tarmac devices list --json
tarmac ports list --device <id> --json
tarmac services deploy --device <id> --name my-api --runner process \
  --cmd "python3 /srv/app/app.py" --port auto --secret-ref app/prod --auto-recover true --json
tarmac services logs <id>/my-api --tail 200 --json
tarmac exec --device <id> --secret-ref app/prod -- "env"
tarmac ssh <idOrName>
```

**接入 MCP Server（Claude Code / Cursor / Antigravity 通用）**：
```json
{
  "mcpServers": {
    "tarmac-local": { "command": "tarmac", "args": ["mcp", "serve", "--profile", "local"] },
    "tarmac-cloud": { "command": "tarmac", "args": ["mcp", "serve", "--profile", "cloud"] }
  }
}
```
