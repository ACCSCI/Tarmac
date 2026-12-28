---
name: tarmac
description: "Operate Tarmac (CLI or MCP) to inspect registered Linux/Windows/macOS devices, check listening ports, deploy or restart services (process/docker/compose/systemd/winservice), inject encrypted Vault secrets (--secret-ref) without plaintext .env files, push files, run remote commands, open SSH sessions, and manage cron tasks across local and cloud workspaces. Trigger whenever the user asks to deploy, inspect ports/logs, run a service on another host or locally via Tarmac, manage secrets in Tarmac Vault, onboard a server/GPU PC, or deploy/configure Tarmac for a project."
---

# Tarmac Agent Operations Guide

**Mental Model**: Tarmac = a universal remote control & encrypted secret vault for AI coding agents across every PC and server (`https://github.com/ACCSCI/Tarmac`). Humans view the dashboard and approve access; AI agents inspect ports/GPUs, deploy & auto-recover services, inject encrypted secrets without `.env` files, and run scheduled tasks.

## 0. Helping Vibe Coding Beginners (Scenario-First, Zero Jargon)

When a beginner asks how to set up or use Tarmac, **do not dump DevOps jargon**. Match their concrete goal and handle the complex setup steps for them:

1. **"I only have one PC and want to keep API keys out of `.env`"** (`Local Mode`):
   - If they have Tarmac Desktop: tell them to pick **Local Mode** (zero login) and click **One-Click Setup (CLI + Skill + Config)** in Settings.
   - Without GUI / via terminal: verify `tarmac auth profiles --json` auto-detects `127.0.0.1:19787`, help them save secrets into Vault (`tarmac secrets set ...`), and run/deploy commands with `--secret-ref`.
2. **"I have multiple servers/PCs and want a $0 control plane"** (`Cloudflare Workers`):
   - Deploy `packages/core` to their own Cloudflare account: ensure `wrangler login`, `pnpm install && pnpm --filter @tarmac/web build`, `npx wrangler d1 create tarmac`, copy `packages/core/wrangler.jsonc` to gitignored `packages/core/wrangler.local.jsonc` (never commit personal domains/IDs), set `MASTER_KEY`, deploy with `npx wrangler deploy -c wrangler.local.jsonc`, and guide them through first-time Super Admin email setup + `tarmac auth login --profile cloud --url <url>`.
3. **"I want to use an NVIDIA GPU on another PC/server (e.g. 4060 Ti / 4090)"** or **"Connect any new PC/server"**:
   - Ask 3 simple questions first:
     1. Target OS (`Linux`, `Windows`, or `macOS`)?
     2. Access method (SSH or direct desktop/terminal)?
     3. Network situation — explain in plain language:
        - **Cloud VPS with Public IP** → `http://<public-ip>:8788` (open TCP 8788).
        - **Same Wi-Fi / LAN** → `http://192.168.x.x:8788`.
        - **Home PC / GPU box across the internet** (even if they never heard of Tailscale) → explain that **Tailscale** is a free 2-minute app creating a private LAN (`http://100.x.y.z:8788`), or use Cloudflare Tunnel; if unsure, leave `directUrl` empty and the Agent auto-reports on heartbeat.
   - Register device (`tarmac devices register`), run `https://accsci.github.io/Tarmac/install-agent.sh` (Linux `systemd` / macOS `launchd`) or `https://accsci.github.io/Tarmac/install-agent.ps1` (Windows Scheduled Task + Firewall), and verify `online` + GPU VRAM / ports via `tarmac devices inspect <id> --json`.
4. **"I want to self-host on my own VPS"**:
   - Use `deploy/docker-compose.yml` or single-process `bun packages/core/src/server.ts` on port `8787` with a random `TARMAC_MASTER_KEY`, plus optional Caddy/Nginx HTTPS.

## 1. Tool Selection & Progressive Disclosure

1. **MCP tools first (if configured)**: Call native `tarmac` MCP tools (`overview`, `devices_list`, `devices_inspect`, `devices_register`, `devices_update`, `devices_delete`, `devices_upgrade`, `ports_list`, `services_list`, `services_deploy`, `services_delete`, `services_action`, `services_logs`, `secrets_list`, `secrets_set`, `secrets_get`, `tasks_list`, `tasks_create`, `tasks_runs`, `tasks_run`, `fs_push`, `exec_command`, `alerts_list`, `alerts_test`, `alerts_settings_get`, `alerts_settings_set`) when available.
2. **CLI fallback (`tarmac ... --json`, or `TARMAC_OUTPUT=json`)**:
   - **Self-discovery in layers** (do not dump all flags at once): `tarmac --help` → `tarmac <group> --help` → `tarmac <group> <sub> --help` → `tarmac schema <group>.<sub> --json`.
   - **Device names work everywhere**: Pass either `gpu-workstation` or `dev_xxx` to `--device`, `devices inspect`, `services deploy|start|stop|logs`, `exec`, `fs push`, and `ssh`. Both `--flag value` and `--flag=value` are supported.
   - **Low-token reads**: `devices list` returns compact summaries (`agentVersion`, `updateAvailable`, CPU/RAM/disk/GPU/counts) by default; drill down with `devices inspect <idOrName> --include gpus,disks --json` (or `--full`). `services logs` and `exec` bound output to 16 KB unless `--max-bytes` or `--full` is passed.
   - **Safe writes & errors**: Mutations support `--dry-run`. Store secrets via `--value-stdin` or `--from-env <VAR>` instead of plaintext CLI args. Errors return `{ ok: false, code, status?, error, hint? }` with semantic exit codes (`2`=usage/validation/auth, `3`=forbidden, `4`=not found, `5`=unreachable).

## 2. Workspaces & Profiles (Local + Cloud)

`tarmac` supports both **zero-config Local Mode** (auto-detecting the local backend via `~/.tarmac/local-runtime.json` or `http://127.0.0.1:19787` without requiring a token) and **Cloud Mode** workspaces saved in `~/.tarmac/config.json`:

- Inspect saved and auto-detected profiles:
  ```bash
  tarmac auth profiles --json
  tarmac auth whoami --json
  ```
- Switch default workspace:
  ```bash
  tarmac auth use local
  tarmac auth use cloud
  ```
- Target a specific workspace for a single command without changing defaults:
  - Add `--profile local` or `--profile cloud` (e.g., `tarmac devices list --profile cloud --json`).
  - For `devices register` / `devices update` (where `--profile` means hardware tier `eco|standard|full`), pass `--workspace <local|cloud>` instead.
- Log in to a cloud control plane (browser Device Flow or explicit token):
  ```bash
  tarmac auth login --profile cloud --url https://ops.example.com
  tarmac auth login --profile cloud --url https://ops.example.com --token <token>
  ```
- Run MCP Server or print beginner scenario prompts:
  ```bash
  tarmac mcp serve --profile local
  tarmac mcp serve --profile cloud
  tarmac guide
  tarmac prompt gpu
  ```

## 3. Standard Operational Workflow

1. **Discover hosts, versions, GPUs & ports before deploying**:
   ```bash
   tarmac devices list --json
   tarmac devices inspect <deviceId> --json
   tarmac ports list --device <deviceId> --json
   tarmac devices upgrade <deviceId> --json   # when updateAvailable is true
   ```
2. **Upload artifacts if needed**:
   ```bash
   tarmac fs push <localPath> <deviceId>:<remotePath> --json
   ```
3. **Deploy or update a supervised service** (with Vault secret injection & auto-recovery):
   ```bash
   tarmac services deploy --device <deviceId> --name <serviceName> \
     --runner process --cmd "<command>" --cwd "<workingDir>" \
     --port auto --secret-ref <scopeOrKey> --auto-recover true --json
   ```
   Supported `--runner` values: `process`, `docker`, `compose`, `systemd`, `winservice`.
   - **Reboot-safe `process` recovery (v0.2.3+)**: Services with `runner=process` and `autoRecover=true` are automatically rehydrated on Agent restart/boot with runtime Vault secret injection (decrypted env is never written to disk).
   - **Healthy uptime reset**: Continuous healthy runtime resets `restartCount` and down-alert flags (default 5 min, configurable via `TARMAC_HEALTHY_RESET_SECONDS`).
   - **Private `directUrl` proxy bypass**: CLI automatically adds `100.64.0.0/10`, RFC1918, loopback, link-local, `*.local`, and `*.ts.net` hosts to `NO_PROXY`/`no_proxy` (set `TARMAC_DIRECT_USE_PROXY=1` to force proxy).
   - **Cross-platform self-upgrade**: `tarmac devices upgrade <deviceId> [--binary <path>] [--queue]` uses a one-shot `TarmacAgentUpgrade` Scheduled Task on Windows to isolate the swap from `TarmacAgent`'s Job Object.
4. **Control lifecycle & inspect logs**:
   ```bash
   tarmac services start|stop|restart <deviceId>/<serviceName> --json
   tarmac services logs <deviceId>/<serviceName> --tail 200 --json
   ```
   `services start|restart` (and MCP `services_action`) automatically fall back to redeploying from Core's stored spec + Vault secrets if the Agent returns `404` after a reboot or restart.
5. **Run one-off commands with injected secrets**:
   ```bash
   tarmac exec --device <deviceId> --secret-ref <scopeOrKey> --cwd "<dir>" -- <command>
   ```
6. **Manage Vault secrets & Cron tasks**:
   ```bash
   tarmac secrets list --json
   tarmac secrets set <key> <value> --scope <scope> --json
   tarmac tasks list [--device <deviceId>] --json
   tarmac tasks create --device <deviceId> --name <name> --cmd "<cmd>" --cron "0 3 * * *" --json
   tarmac tasks run <taskId> --json
   ```
7. **Interactive / fallback SSH**:
   ```bash
   tarmac ssh <deviceIdOrName> [--user <user>] [--port <port>] [--key-secret <secretKey>] -- <command>
   ```

## 4. Security Rules

- **Never hardcode secrets or write plaintext `.env` files into repositories**: store secrets in Tarmac Vault and inject them at runtime via `--secret-ref`.
- **Never commit tokens or personal config** (`TARMAC_TOKEN`, `~/.tarmac/config.json`, `packages/core/wrangler.local.jsonc`) into git or `AGENTS.md`.
- **Ask before destructive or production-wide changes** when scope is ambiguous; prefer `--profile` / `--workspace` explicitly when both Local and Cloud devices exist.
