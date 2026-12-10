#!/usr/bin/env bash
set -euo pipefail

# Tarmac Agent Linux systemd installer
# Usage:
#   TARMAC_CORE_URL=https://tarmac.example.com \
#   TARMAC_DEVICE_ID=dev_xxx \
#   TARMAC_AGENT_TOKEN=agt_xxx \
#   TARMAC_SIGNING_SECRET=sig_xxx \
#   TARMAC_PROFILE=standard \
#   sudo -E bash deploy/install-agent.sh

: "${TARMAC_CORE_URL:?TARMAC_CORE_URL is required}"
: "${TARMAC_DEVICE_ID:?TARMAC_DEVICE_ID is required}"
: "${TARMAC_AGENT_TOKEN:?TARMAC_AGENT_TOKEN is required}"
: "${TARMAC_SIGNING_SECRET:?TARMAC_SIGNING_SECRET is required}"

INSTALL_DIR="/opt/tarmac-agent"
BIN_PATH="${INSTALL_DIR}/tarmac-agent"
ENV_FILE="/etc/tarmac-agent.env"
SERVICE_FILE="/etc/systemd/system/tarmac-agent.service"

mkdir -p "${INSTALL_DIR}"

if [ -f "./tarmac-agent" ]; then
  cp "./tarmac-agent" "${BIN_PATH}"
  chmod +x "${BIN_PATH}"
  EXEC_START="${BIN_PATH}"
elif [ -f "./dist/tarmac-agent" ]; then
  systemctl stop tarmac-agent >/dev/null 2>&1 || true
  cp "./dist/tarmac-agent" "${BIN_PATH}"
  chmod +x "${BIN_PATH}"
  EXEC_START="${BIN_PATH}"
else
  BUN_BIN="$(command -v bun || true)"
  if [ -z "${BUN_BIN}" ]; then
    echo "Error: neither ./dist/tarmac-agent nor bun found. Build binary with 'pnpm --filter @tarmac/agent build' or install bun."
    exit 1
  fi
  EXEC_START="${BUN_BIN} $(pwd)/packages/agent/src/index.ts"
fi

cat > "${ENV_FILE}" <<EOF
TARMAC_CORE_URL=${TARMAC_CORE_URL}
TARMAC_DEVICE_ID=${TARMAC_DEVICE_ID}
TARMAC_AGENT_TOKEN=${TARMAC_AGENT_TOKEN}
TARMAC_SIGNING_SECRET=${TARMAC_SIGNING_SECRET}
TARMAC_PROFILE=${TARMAC_PROFILE:-standard}
TARMAC_AGENT_PORT=${TARMAC_AGENT_PORT:-8788}
TARMAC_DIRECT_URL=${TARMAC_DIRECT_URL:-}
EOF
chmod 600 "${ENV_FILE}"

cat > "${SERVICE_FILE}" <<EOF
[Unit]
Description=Tarmac Fleet Agent
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
EnvironmentFile=${ENV_FILE}
ExecStart=${EXEC_START}
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable --now tarmac-agent
systemctl status tarmac-agent --no-pager
