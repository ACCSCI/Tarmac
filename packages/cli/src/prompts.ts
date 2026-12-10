export type GuideLang = 'zh' | 'en';

export type PromptTopicId = 'gpu' | 'cf' | 'vps' | 'local' | 'add-device' | 'project';

export interface PromptTopic {
  id: PromptTopicId;
  title: string;
  summary: string;
  prompt: string;
}

const TOPICS_ZH: Record<PromptTopicId, PromptTopic> = {
  gpu: {
    id: 'gpu',
    title: '远程调用另一台机器上的显卡（4060 Ti / 4090 等）',
    summary: '在主力轻薄本写代码，让 AI 把推理/生图/训练任务放到显卡机运行并看日志。',
    prompt: [
      '我想用现在这台电脑写代码，但需要远程调用我另一台带 NVIDIA 显卡的电脑/服务器。请帮我用 Tarmac（https://github.com/ACCSCI/Tarmac）接通它：',
      '1. 先问我这台显卡机是 Windows 还是 Linux，以及能不能通过 SSH 或直接在其桌面操作；',
      '2. 如果两台机器不在同一 Wi-Fi 且我没用过内网穿透，先教我 2 分钟装好免费的 Tailscale；',
      '3. 用 tarmac devices register 注册设备并通过 install-agent.sh / install-agent.ps1 装好开机自启与 8788 防火墙；',
      '4. 验证控制面已实时采集到它的显卡型号与剩余显存，并帮我测通一条远程 nvidia-smi 执行命令。',
    ].join('\n'),
  },
  cf: {
    id: 'cf',
    title: '我有好多台服务器需要管，0 元部署控制面到 Cloudflare',
    summary: 'Linux VPS、Windows 台式机、Mac 统一管理，大文件与日志直连机器不消耗 CF 流量。',
    prompt: [
      '我有好多台不同系统的服务器和电脑需要统一管理，请按仓库 https://github.com/ACCSCI/Tarmac 帮我把控制面免费部署到我自己的 Cloudflare 账号：',
      '1. 先检查当前环境的 wrangler 登录状态（未登录则引导我运行 npx wrangler login）；',
      '2. 运行 pnpm install && pnpm --filter @tarmac/web build；',
      '3. 创建 D1 数据库，把 packages/core/wrangler.jsonc 复制为 gitignored 的 packages/core/wrangler.local.jsonc 填入 database_id 和我提供的域名（绝不提交私人域名进 git），设置 MASTER_KEY 并执行 npx wrangler deploy -c wrangler.local.jsonc；',
      '4. 部署后带我打开网址完成首次 Super Admin 邮箱验证，并把当前电脑的 tarmac CLI 登录到云端（tarmac auth login --profile cloud）。',
    ].join('\n'),
  },
  vps: {
    id: 'vps',
    title: '部署控制面到我自己的 VPS（Docker / Bun）',
    summary: '最低 1C512M 小鸡即可运行，全部控制面数据留在自己服务器 SQLite 中。',
    prompt: [
      '我想把 Tarmac 控制面部署到我自己的 VPS 上。请根据仓库 https://github.com/ACCSCI/Tarmac：',
      '1. 先问我 VPS 的登录方式，以及要用 Docker Compose（deploy/docker-compose.yml）还是单进程 Bun（packages/core/src/server.ts）；',
      '2. 帮我生成随机 TARMAC_MASTER_KEY、构建前端并启动 8787 端口；',
      '3. 如需域名 HTTPS 访问，帮我配好 Caddy 或 Nginx 反向代理；',
      '4. 带我完成管理员邮箱首登，并把本地 tarmac CLI 连上这个控制面。',
    ].join('\n'),
  },
  local: {
    id: 'local',
    title: '只有一台电脑（本机模式免登录、告别明文 .env）',
    summary: '开箱即用：桌面端选本机模式免登录运行，或用 CLI 自动发现本地后端。',
    prompt: [
      '我想只在本机使用 Tarmac 作为「本地服务托管 + 加密密码本 + AI 运维助手」。请帮我：',
      '1. 启动或连接 Tarmac 本机模式（127.0.0.1:19787 免登录），确认 tarmac auth profiles --json 本机工作区已连通；',
      '2. 把我需要用到的 API Key 存进 Tarmac 加密密码本；',
      '3. 用 tarmac exec --secret-ref <scope> -- <cmd> 或 services deploy 注入环境变量运行，避免在项目目录留下明文 .env。',
    ].join('\n'),
  },
  'add-device': {
    id: 'add-device',
    title: '把任意一台新电脑或服务器接入 Tarmac',
    summary: '支持公网 IP、同一 Wi-Fi 局域网、免费 Tailscale 虚拟局域网和 Cloudflare Tunnel。',
    prompt: [
      '我想把一台新的电脑或服务器接入我的 Tarmac 控制面。请先问我 3 个简单问题：',
      '1. 这台机器是 Linux、Windows 还是 macOS？',
      '2. 我可以通过 SSH 还是直接在这台机器桌面上敲命令？',
      '3. 它属于哪种网络：有公网 IP 的云服务器 / 同一个 Wi-Fi 局域网 / 跨外网的家里电脑（如果是家里电脑且我没听过 Tailscale，先用大白话教我装好免费 Tailscale 或 Cloudflare Tunnel）。',
      '拿到答案后，用 tarmac devices register 帮我注册设备，执行 install-agent.sh / install-agent.ps1 安装开机自启并放行 8788，最后验证设备 online。',
    ].join('\n'),
  },
  project: {
    id: 'project',
    title: '让当前代码项目通过 Tarmac 托管与排错',
    summary: '让本机/云端项目的 AI 助手统一使用 Tarmac 部署、注入密钥和查看日志。',
    prompt: [
      '本项目已接入 Tarmac（可用 tarmac MCP 工具或 tarmac ... --json CLI，支持 --profile local 与 --profile cloud）。',
      '后续部署、查看端口占用（tarmac ports list）、注入密码本密钥（--secret-ref，禁止硬编码或写明文 .env）、设置崩溃自恢复（--auto-recover true）或拉日志排错（tarmac services logs），请优先通过 Tarmac 完成。',
    ].join('\n'),
  },
};

const TOPICS_EN: Record<PromptTopicId, PromptTopic> = {
  gpu: {
    id: 'gpu',
    title: 'Use a GPU on another PC or server (e.g. 4060 Ti / 4090)',
    summary: 'Code on your laptop while running LLMs, ComfyUI, or training jobs on your GPU machine.',
    prompt: [
      'I want to code on this computer while using an NVIDIA GPU on another PC or server via Tarmac (https://github.com/ACCSCI/Tarmac). Please:',
      '1. Ask whether the GPU machine is Windows or Linux and how I access it (SSH or local terminal);',
      '2. If they are on different networks and I have never used Tailscale, briefly guide me through installing free Tailscale first;',
      '3. Register the GPU box (`tarmac devices register`) and install the agent via `install-agent.sh` / `install-agent.ps1` with auto-start and TCP 8788 open;',
      '4. Verify GPU VRAM telemetry appears online and run a test `nvidia-smi` command over Tarmac.',
    ].join('\n'),
  },
  cf: {
    id: 'cf',
    title: 'Manage multiple servers on Cloudflare Workers ($0 free tier)',
    summary: 'Unify Linux VPS, Windows PCs, and Macs behind a free serverless control tower.',
    prompt: [
      'I have multiple servers and computers to manage and want to deploy Tarmac Control Plane to my own Cloudflare account for free using https://github.com/ACCSCI/Tarmac. Please:',
      '1. Check my local tools and wrangler login status (help me run `npx wrangler login` if needed);',
      '2. Run `pnpm install && pnpm --filter @tarmac/web build`;',
      '3. Create a D1 database, copy `packages/core/wrangler.jsonc` to gitignored `packages/core/wrangler.local.jsonc` with my database_id and domain (never commit personal domains), set `MASTER_KEY`, and deploy with `npx wrangler deploy -c wrangler.local.jsonc`;',
      '4. Walk me through opening the URL for first-time Super Admin verification and logging in `tarmac auth login --profile cloud`.',
    ].join('\n'),
  },
  vps: {
    id: 'vps',
    title: 'Self-host Control Plane on your own VPS (Docker / Bun)',
    summary: 'Keep the control plane and SQLite database on a 512MB+ VPS.',
    prompt: [
      'I want to deploy the Tarmac control plane onto my own VPS using https://github.com/ACCSCI/Tarmac. Please:',
      '1. Ask for my VPS SSH access and whether I prefer Docker Compose (`deploy/docker-compose.yml`) or single-process Bun (`packages/core/src/server.ts`);',
      '2. Generate a random `TARMAC_MASTER_KEY`, build the web UI, and start port 8787;',
      '3. Optionally configure HTTPS via Caddy or Nginx;',
      '4. Walk me through first-time admin verification and logging in my local `tarmac` CLI.',
    ].join('\n'),
  },
  local: {
    id: 'local',
    title: 'Single PC only (Local Mode, zero login, no plaintext .env)',
    summary: 'Supervise local apps and store API keys encrypted on your own machine.',
    prompt: [
      'I want to use Tarmac only on this computer for local service supervision and encrypted secrets. Please:',
      '1. Verify `tarmac auth profiles --json` connects to Local Mode (127.0.0.1:19787, zero auth);',
      '2. Store my API keys safely in Tarmac Vault;',
      '3. Run or deploy services with `--secret-ref <scope>` so this project keeps zero plaintext `.env` files.',
    ].join('\n'),
  },
  'add-device': {
    id: 'add-device',
    title: 'Connect any new PC or server (no network jargon)',
    summary: 'Works with Public IP, same Wi-Fi LAN, free Tailscale virtual LAN, or Cloudflare Tunnel.',
    prompt: [
      'I want to connect a new PC or server into my Tarmac control plane. Ask me 3 simple questions first:',
      '1. Is the machine Linux, Windows, or macOS?',
      '2. Can I access it via SSH or run commands directly on its desktop?',
      '3. Which network matches: Cloud VPS with public IP / same Wi-Fi LAN / home PC across the internet (if home PC and I have not used Tailscale, teach me 2-minute free Tailscale or Cloudflare Tunnel setup first).',
      'Then register with `tarmac devices register`, run `install-agent.sh` / `install-agent.ps1` for auto-start + port 8788 firewall, and verify it comes online.',
    ].join('\n'),
  },
  project: {
    id: 'project',
    title: 'Let your AI agent operate the current project via Tarmac',
    summary: 'Standard instructions for AGENTS.md / CLAUDE.md or chat.',
    prompt: [
      'This project uses Tarmac (`tarmac` MCP tools or `tarmac ... --json` CLI, supporting `--profile local` and `--profile cloud`).',
      'Prefer Tarmac to inspect ports (`tarmac ports list`), inject Vault secrets (`--secret-ref`, never commit plaintext keys or `.env`), deploy self-healing services (`--auto-recover true`), and read logs (`tarmac services logs`).',
    ].join('\n'),
  },
};

export function normalizeLang(raw?: string): GuideLang {
  if (raw && raw.toLowerCase().startsWith('en')) return 'en';
  return 'zh';
}

export function getPromptCatalog(lang: GuideLang = 'zh'): PromptTopic[] {
  const dict = lang === 'en' ? TOPICS_EN : TOPICS_ZH;
  return Object.values(dict);
}

export function getPromptTopic(id: string, lang: GuideLang = 'zh'): PromptTopic | undefined {
  const normalized = id.trim().toLowerCase() as PromptTopicId;
  const dict = lang === 'en' ? TOPICS_EN : TOPICS_ZH;
  return dict[normalized];
}

export function renderGuide(lang: GuideLang = 'zh'): string {
  if (lang === 'en') {
    return [
      'Tarmac = Universal Remote Control & Encrypted Secret Vault for your AI coding agents.',
      '',
      'Pick your setup:',
      '  1. Single PC only          -> Desktop GUI Local Mode (zero login, ~/.tarmac/local.db)',
      '  2. Multi-server ($0 CF)    -> Deploy Control Plane to Cloudflare Workers + D1',
      '  3. Own VPS                 -> Docker Compose or single-process Bun on port 8787',
      '  4. Remote GPU / New PC     -> Desktop GUI "Connect This PC" OR `tarmac prompt gpu`',
      '',
      'Network options when adding another machine (pick one):',
      '  • Cloud VPS with Public IP        -> http://<public-ip>:8788 (open TCP 8788)',
      '  • Same Wi-Fi / LAN                -> http://192.168.x.x:8788',
      '  • Home PC / GPU box elsewhere     -> Free Tailscale (http://100.x.y.z:8788) or Cloudflare Tunnel',
      '  • Unsure                          -> Leave Direct URL empty; Agent auto-reports on heartbeat',
      '',
      'Copy a ready-to-paste AI prompt for any scenario:',
      '  tarmac prompt list        List all scenario prompts',
      '  tarmac prompt gpu         Connect & use a remote GPU box (e.g. 4060 Ti / 4090)',
      '  tarmac prompt cf          Deploy Control Plane to Cloudflare Workers for $0',
      '  tarmac prompt vps         Deploy Control Plane to your own VPS',
      '  tarmac prompt local       Set up Local Mode & zero-plaintext .env workflow',
      '  tarmac prompt add-device  Add any Linux / Windows / macOS machine',
      '  tarmac prompt project     Instructions snippet for AGENTS.md / CLAUDE.md',
    ].join('\n');
  }

  return [
    'Tarmac = 给你的 AI 编程助手配一个「跨设备遥控器 + 加密密码本」。',
    '',
    '三种常见用法：',
    '  1. 只有一台电脑（免登录）     -> 打开桌面端选「本机模式」，零配置直接用',
    '  2. 多台机器（0 元上 CF）     -> Cloudflare Workers 做中控台，日志与文件点对点直连',
    '  3. 放自己 VPS                -> Docker Compose 或单进程 Bun 跑在 8787 端口',
    '',
    '接入别的电脑/服务器时，4 种网络情况怎么选：',
    '  • 有公网 IP 的云服务器        -> 填 http://<公网IP>:8788（放行 TCP 8788）',
    '  • 在同一 Wi-Fi / 局域网       -> 填 http://192.168.x.x:8788',
    '  • 家里电脑/显卡机且跨外网     -> 装免费 Tailscale (http://100.x.y.z:8788) 或 CF Tunnel',
    '  • 不确定怎么填                -> 留空即可，Agent 连上后会自动探测上报',
    '',
    '不会配置？直接打印一键发给 AI（Claude Code / Cursor / Antigravity）的提示词：',
    '  tarmac prompt list        查看全部场景提示词',
    '  tarmac prompt gpu         远程使用另一台机器上的显卡（4060 Ti / 4090）',
    '  tarmac prompt cf          免费部署控制面到自己的 Cloudflare 账号',
    '  tarmac prompt vps         部署控制面到自己的 VPS',
    '  tarmac prompt local       本机免登录 + 告别明文 .env 密钥',
    '  tarmac prompt add-device  接入任意一台新电脑或服务器',
    '  tarmac prompt project     写入项目 AGENTS.md / CLAUDE.md 的指引片段',
  ].join('\n');
}
