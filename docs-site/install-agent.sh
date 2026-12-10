#!/usr/bin/env bash
set -euo pipefail

# Tarmac Agent Zero-Dependency Installer (Linux systemd + macOS launchd)
# Usage:
#   curl -fsSL https://accsci.github.io/Tarmac/install-agent.sh | bash -s -- \
#     --core-url https://ops.example.com \
#     --device-id dev_xxx \
#     --agent-token agt_xxx \
#     --signing-secret sig_xxx \
#     --profile standard

REPO="ACCSCI/Tarmac"
CORE_URL="${TARMAC_CORE_URL:-}"
DEVICE_ID="${TARMAC_DEVICE_ID:-}"
AGENT_TOKEN="${TARMAC_AGENT_TOKEN:-}"
SIGNING_SECRET="${TARMAC_SIGNING_SECRET:-}"
PROFILE="${TARMAC_PROFILE:-standard}"
AGENT_PORT="${TARMAC_AGENT_PORT:-8788}"
DIRECT_URL="${TARMAC_DIRECT_URL:-}"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --core-url) CORE_URL="$2"; shift 2 ;;
    --device-id) DEVICE_ID="$2"; shift 2 ;;
    --agent-token) AGENT_TOKEN="$2"; shift 2 ;;
    --signing-secret) SIGNING_SECRET="$2"; shift 2 ;;
    --profile) PROFILE="$2"; shift 2 ;;
    --port) AGENT_PORT="$2"; shift 2 ;;
    --direct-url) DIRECT_URL="$2"; shift 2 ;;
    *) shift ;;
  esac
done

: "${CORE_URL:?Missing --core-url or TARMAC_CORE_URL}"
: "${DEVICE_ID:?Missing --device-id or TARMAC_DEVICE_ID}"
: "${AGENT_TOKEN:?Missing --agent-token or TARMAC_AGENT_TOKEN}"
: "${SIGNING_SECRET:?Missing --signing-secret or TARMAC_SIGNING_SECRET}"

OS="$(uname -s | tr '[:upper:]' '[:lower:]')"
ARCH="$(uname -m)"
case "$ARCH" in
  x86_64|amd64) ARCH="x64" ;;
  arm64|aarch64) ARCH="arm64" ;;
  *) echo "Unsupported architecture: $ARCH"; exit 1 ;;
esac

case "$OS" in
  linux|darwin) TARGET="${OS}-${ARCH}" ;;
  *) echo "Unsupported OS: $OS (use install-agent.ps1 on Windows)"; exit 1 ;;
esac

echo ""
echo "  TARMAC AGENT · Installer (${TARGET})"
echo "  Device: ${DEVICE_ID} -> ${CORE_URL}"
echo ""

TMP_DIR="$(mktemp -d)"
trap 'rm -rf "${TMP_DIR}"' EXIT
STAGE_BIN="${TMP_DIR}/tarmac-agent"

SCRIPT_DIR=""
if [ -n "${BASH_SOURCE[0]:-}" ] && [ -f "${BASH_SOURCE[0]}" ]; then
  SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
fi

if [ -n "${SCRIPT_DIR}" ] && [ -f "${SCRIPT_DIR}/tarmac-agent" ]; then
  echo "Using colocated tarmac-agent (${SCRIPT_DIR}/tarmac-agent)..."
  cp "${SCRIPT_DIR}/tarmac-agent" "${STAGE_BIN}"
elif [ -f "./tarmac-agent" ]; then
  echo "Using local ./tarmac-agent..."
  cp "./tarmac-agent" "${STAGE_BIN}"
else
  URL="https://github.com/${REPO}/releases/latest/download/tarmac-${TARGET}.tar.gz"
  echo "Downloading ${URL}..."
  if curl -fsSL "${URL}" -o "${TMP_DIR}/tarmac.tar.gz"; then
    tar -xzf "${TMP_DIR}/tarmac.tar.gz" -C "${TMP_DIR}"
    cp "${TMP_DIR}/tarmac-${TARGET}/tarmac-agent" "${STAGE_BIN}"
  else
    echo "Prebuilt release archive unavailable; building from source..."
    if ! command -v bun >/dev/null 2>&1; then
      curl -fsSL https://bun.sh/install | bash
      export PATH="${HOME}/.bun/bin:${PATH}"
    fi
    git clone --depth 1 "https://github.com/${REPO}.git" "${TMP_DIR}/src"
    (cd "${TMP_DIR}/src" && bun install && bun build packages/agent/src/index.ts --compile --outfile "${STAGE_BIN}")
  fi
fi
chmod +x "${STAGE_BIN}"

q() {
  printf "'%s'" "$(printf '%s' "$1" | sed "s/'/'\\\\''/g")"
}

ENV_CONTENT="TARMAC_CORE_URL=$(q "${CORE_URL}")
TARMAC_DEVICE_ID=$(q "${DEVICE_ID}")
TARMAC_AGENT_TOKEN=$(q "${AGENT_TOKEN}")
TARMAC_SIGNING_SECRET=$(q "${SIGNING_SECRET}")
TARMAC_PROFILE=$(q "${PROFILE}")
TARMAC_AGENT_PORT=$(q "${AGENT_PORT}")
TARMAC_DIRECT_URL=$(q "${DIRECT_URL}")"

if [ "${OS}" = "darwin" ]; then
  INSTALL_DIR="${HOME}/.tarmac-agent"
  BIN_PATH="${INSTALL_DIR}/tarmac-agent"
  ENV_FILE="${INSTALL_DIR}/agent.env"
  PLIST="${HOME}/Library/LaunchAgents/com.tarmac.agent.plist"

  mkdir -p "${INSTALL_DIR}" "${HOME}/Library/LaunchAgents"
  cp "${STAGE_BIN}" "${BIN_PATH}"
  chmod 755 "${BIN_PATH}"
  printf '%s\n' "${ENV_CONTENT}" > "${ENV_FILE}"
  chmod 600 "${ENV_FILE}"

  cat > "${PLIST}" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>com.tarmac.agent</string>
  <key>ProgramArguments</key>
  <array>
    <string>/bin/bash</string>
    <string>-lc</string>
    <string>set -a &amp;&amp; source "${ENV_FILE}" &amp;&amp; exec "${BIN_PATH}"</string>
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>${INSTALL_DIR}/agent.log</string>
  <key>StandardErrorPath</key>
  <string>${INSTALL_DIR}/agent.err.log</string>
</dict>
</plist>
EOF

  launchctl bootout "gui/$(id -u)" "${PLIST}" >/dev/null 2>&1 || true
  if ! launchctl bootstrap "gui/$(id -u)" "${PLIST}" >/dev/null 2>&1; then
    launchctl unload "${PLIST}" >/dev/null 2>&1 || true
    launchctl load -w "${PLIST}"
  fi
  echo ""
  echo "✓ Tarmac Agent installed and running via launchd (${PLIST})"
  exit 0
fi

# Linux systemd (root/sudo system service, or user systemd fallback)
SUDO=""
if [ "$(id -u)" -ne 0 ] && command -v sudo >/dev/null 2>&1; then
  SUDO="sudo"
fi

if [ "$(id -u)" -eq 0 ] || [ -n "${SUDO}" ]; then
  ${SUDO} systemctl stop tarmac-agent >/dev/null 2>&1 || true
  ${SUDO} mkdir -p /opt/tarmac-agent
  ${SUDO} cp "${STAGE_BIN}" /opt/tarmac-agent/tarmac-agent
  ${SUDO} chmod 755 /opt/tarmac-agent/tarmac-agent
  printf '%s\n' "${ENV_CONTENT}" | ${SUDO} tee /etc/tarmac-agent.env >/dev/null
  ${SUDO} chmod 600 /etc/tarmac-agent.env

  ${SUDO} tee /etc/systemd/system/tarmac-agent.service >/dev/null <<EOF
[Unit]
Description=Tarmac Fleet Agent
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
EnvironmentFile=/etc/tarmac-agent.env
ExecStart=/opt/tarmac-agent/tarmac-agent
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
EOF

  ${SUDO} systemctl daemon-reload
  ${SUDO} systemctl enable --now tarmac-agent
  echo ""
  echo "✓ Tarmac Agent running as systemd service (tarmac-agent.service)"
  echo "  If using a cloud firewall / ufw, make sure TCP port ${AGENT_PORT} is reachable from your controller/Tailscale."
else
  INSTALL_DIR="${HOME}/.local/share/tarmac-agent"
  BIN_PATH="${INSTALL_DIR}/tarmac-agent"
  ENV_FILE="${INSTALL_DIR}/agent.env"
  UNIT_DIR="${HOME}/.config/systemd/user"
  mkdir -p "${INSTALL_DIR}" "${UNIT_DIR}"
  cp "${STAGE_BIN}" "${BIN_PATH}"
  chmod 755 "${BIN_PATH}"
  printf '%s\n' "${ENV_CONTENT}" > "${ENV_FILE}"
  chmod 600 "${ENV_FILE}"

  cat > "${UNIT_DIR}/tarmac-agent.service" <<EOF
[Unit]
Description=Tarmac Fleet Agent (User)
After=network-online.target

[Service]
Type=simple
EnvironmentFile=${ENV_FILE}
ExecStart=${BIN_PATH}
Restart=always
RestartSec=5

[Install]
WantedBy=default.target
EOF

  systemctl --user daemon-reload
  systemctl --user enable --now tarmac-agent
  echo ""
  echo "✓ Tarmac Agent running as user systemd service"
  echo "  Tip: if headless over SSH, run 'loginctl enable-linger $USER' so it stays running after logout."
fi
