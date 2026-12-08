---
name: tarmac
description: "Operate Tarmac (CLI or MCP) to inspect registered Linux/Windows/macOS devices, check listening ports, deploy or restart services (process/docker/compose/systemd/winservice), inject encrypted Vault secrets (--secret-ref) without plaintext .env files, push files, run remote commands, open SSH sessions, and manage cron tasks across local and cloud workspaces. Trigger whenever the user asks to deploy, inspect ports/logs, run a service on another host or locally via Tarmac, manage secrets in Tarmac Vault, or configure Tarmac for a project."
---

# Tarmac Agent Operations Guide

Use Tarmac to inspect hosts, deploy and supervise services, inject encrypted secrets without writing plaintext credentials into repositories, and run scheduled or one-off commands across Local Mode and self-hosted Cloud Mode workspaces.

## 1. Tool Selection Priority

1. **MCP tools first (if configured)**: Call native `tarmac` MCP tools (`overview`, `devices_list`, `devices_inspect`, `ports_list`, `services_list`, `services_deploy`, `services_action`, `services_logs`, `secrets_list`, `secrets_get`, `tasks_list`, `tasks_run`, `exec_command`, `alerts_list`) when available.
2. **CLI fallback (`tarmac ... --json`)**: When MCP is not attached, run `tarmac` commands in the terminal with `--json` for structured output.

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
- Run MCP Server for a specific workspace:
  ```bash
  tarmac mcp serve --profile local
  tarmac mcp serve --profile cloud
  ```

## 3. Standard Operational Workflow

1. **Discover hosts & ports before deploying**:
   ```bash
   tarmac devices list --json
   tarmac devices inspect <deviceId> --json
   tarmac ports list --device <deviceId> --json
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
4. **Control lifecycle & inspect logs**:
   ```bash
   tarmac services start|stop|restart <deviceId>/<serviceName> --json
   tarmac services logs <deviceId>/<serviceName> --tail 200 --json
   ```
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
- **Never commit tokens** (`TARMAC_TOKEN`, `~/.tarmac/config.json`) into git or `AGENTS.md`.
- **Ask before destructive or production-wide changes** when scope is ambiguous; prefer `--profile` / `--workspace` explicitly when both Local and Cloud devices exist.
