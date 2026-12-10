#!/usr/bin/env bash
set -euo pipefail

# Tarmac One-Line Installer (macOS / Linux)
# Installs prebuilt zero-dependency binaries (CLI + Agent) and the global AI Agent Skill.
# Usage:
#   curl -fsSL https://accsci.github.io/Tarmac/install.sh | bash
#   curl -fsSL https://accsci.github.io/Tarmac/install.sh | bash -s -- --dir ~/.tarmac
#   curl -fsSL https://accsci.github.io/Tarmac/install.sh | bash -s -- --skill-only

REPO="ACCSCI/Tarmac"
INSTALL_DIR="${TARMAC_DIR:-$HOME/.tarmac}"
BIN_DIR="${HOME}/.local/bin"
SKILL_ONLY=0
NO_SKILL=0

while [[ $# -gt 0 ]]; do
  case "$1" in
    --dir|-d)
      INSTALL_DIR="$2"
      shift 2
      ;;
    --skill-only)
      SKILL_ONLY=1
      shift
      ;;
    --no-skill)
      NO_SKILL=1
      shift
      ;;
    *)
      shift
      ;;
  esac
done

install_skill() {
  local agents_dir="${HOME}/.agents/skills/tarmac"
  local claude_root="${HOME}/.claude/skills"
  local claude_dir="${claude_root}/tarmac"
  local pages_url="https://accsci.github.io/Tarmac/skill/SKILL.md"
  local raw_url="https://raw.githubusercontent.com/${REPO}/main/docs-site/skill/SKILL.md"

  mkdir -p "${agents_dir}" "${claude_root}"
  if ! curl -fsSL "${pages_url}" -o "${agents_dir}/SKILL.md"; then
    curl -fsSL "${raw_url}" -o "${agents_dir}/SKILL.md"
  fi

  if [ -L "${claude_dir}" ]; then
    ln -sfn "${agents_dir}" "${claude_dir}"
  elif [ -d "${claude_dir}" ]; then
    cp "${agents_dir}/SKILL.md" "${claude_dir}/SKILL.md"
  else
    ln -s "${agents_dir}" "${claude_dir}" || {
      mkdir -p "${claude_dir}"
      cp "${agents_dir}/SKILL.md" "${claude_dir}/SKILL.md"
    }
  fi

  echo "✓ Installed global Tarmac Agent Skill to ${agents_dir}/SKILL.md"
  echo "✓ Synced Claude skill entry at ${claude_dir}"
}

if [ "${SKILL_ONLY}" -eq 1 ]; then
  echo ""
  echo "  TARMAC · Global AI Agent Skill Installer"
  echo ""
  install_skill
  echo ""
  exit 0
fi

OS="$(uname -s | tr '[:upper:]' '[:lower:]')"
ARCH="$(uname -m)"
case "$ARCH" in
  x86_64|amd64) ARCH="x64" ;;
  arm64|aarch64) ARCH="arm64" ;;
  *) echo "Unsupported architecture: $ARCH"; exit 1 ;;
esac

case "$OS" in
  linux|darwin) TARGET="${OS}-${ARCH}" ;;
  *) echo "Unsupported OS: $OS"; exit 1 ;;
esac

echo ""
echo "  TARMAC · Prebuilt Binary & Agent Skill Installer (${TARGET})"
echo "  Install location: ${INSTALL_DIR}"
echo ""

mkdir -p "${INSTALL_DIR}/bin" "${BIN_DIR}"
TMP_DIR="$(mktemp -d)"
trap 'rm -rf "${TMP_DIR}"' EXIT

URL="https://github.com/${REPO}/releases/latest/download/tarmac-${TARGET}.tar.gz"
echo "Downloading ${URL}..."

if curl -fsSL "${URL}" -o "${TMP_DIR}/tarmac.tar.gz"; then
  tar -xzf "${TMP_DIR}/tarmac.tar.gz" -C "${TMP_DIR}"
  cp "${TMP_DIR}/tarmac-${TARGET}/tarmac" "${INSTALL_DIR}/bin/tarmac"
  cp "${TMP_DIR}/tarmac-${TARGET}/tarmac-agent" "${INSTALL_DIR}/bin/tarmac-agent"
  chmod +x "${INSTALL_DIR}/bin/tarmac" "${INSTALL_DIR}/bin/tarmac-agent"
else
  echo "Prebuilt archive unavailable; falling back to source build..."
  if ! command -v bun >/dev/null 2>&1; then
    curl -fsSL https://bun.sh/install | bash
    export PATH="${HOME}/.bun/bin:${PATH}"
  fi
  git clone --depth 1 "https://github.com/${REPO}.git" "${TMP_DIR}/src"
  (cd "${TMP_DIR}/src" && bun install && \
    bun build packages/cli/src/index.ts --compile --outfile "${INSTALL_DIR}/bin/tarmac" && \
    bun build packages/agent/src/index.ts --compile --outfile "${INSTALL_DIR}/bin/tarmac-agent")
fi

ln -sf "${INSTALL_DIR}/bin/tarmac" "${BIN_DIR}/tarmac"
ln -sf "${INSTALL_DIR}/bin/tarmac-agent" "${BIN_DIR}/tarmac-agent"

echo ""
echo "✓ Installed tarmac & tarmac-agent to ${INSTALL_DIR}/bin"
echo "✓ Linked into ${BIN_DIR}"

case ":${PATH}:" in
  *":${BIN_DIR}:"*) ;;
  *)
    echo ""
    echo "NOTE: ${BIN_DIR} is not currently in your PATH."
    echo "Add it to ~/.zshrc or ~/.bashrc:"
    echo "  export PATH=\"${BIN_DIR}:\$PATH\""
    ;;
esac

if [ "${NO_SKILL}" -eq 0 ]; then
  install_skill
fi

echo ""
echo "Next steps:"
echo "  • Local Mode (zero auth when Tarmac Desktop is running): tarmac auth profiles"
echo "  • Cloud Mode (browser approval): tarmac auth login --profile cloud --url https://ops.example.com"
echo ""
