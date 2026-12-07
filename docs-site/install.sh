#!/usr/bin/env bash
set -euo pipefail

# Tarmac One-Line Installer (macOS / Linux)
# Supports custom install directory via --dir <path> or TARMAC_DIR env var.
# Example:
#   curl -fsSL https://accsci.github.io/Tarmac/install.sh | bash -s -- --dir ~/.tarmac

REPO_URL="${TARMAC_REPO_URL:-https://github.com/ACCSCI/Tarmac.git}"
INSTALL_DIR="${TARMAC_DIR:-$HOME/.tarmac}"
BIN_DIR="${HOME}/.local/bin"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --dir|-d)
      INSTALL_DIR="$2"
      shift 2
      ;;
    *)
      shift
      ;;
  esac
done

echo ""
echo "  TARMAC · Fleet & Agent Control Plane Installer"
echo "  Install location: ${INSTALL_DIR}"
echo ""

if ! command -v git >/dev/null 2>&1; then
  echo "Error: git is required. Please install git first."
  exit 1
fi

if ! command -v bun >/dev/null 2>&1; then
  echo "Installing Bun runtime..."
  curl -fsSL https://bun.sh/install | bash
  export BUN_INSTALL="${HOME}/.bun"
  export PATH="${BUN_INSTALL}/bin:${PATH}"
fi

mkdir -p "$(dirname "${INSTALL_DIR}")" "${BIN_DIR}"

if [ -d "${INSTALL_DIR}/.git" ]; then
  echo "Updating existing installation at ${INSTALL_DIR}..."
  git -C "${INSTALL_DIR}" pull --ff-only
else
  echo "Cloning Tarmac into ${INSTALL_DIR}..."
  git clone --depth 1 "${REPO_URL}" "${INSTALL_DIR}"
fi

cd "${INSTALL_DIR}"
echo "Installing dependencies..."
bun install --frozen-lockfile 2>/dev/null || bun install

echo "Building single-binary tarmac CLI & tarmac-agent..."
mkdir -p "${INSTALL_DIR}/bin"
bun build packages/cli/src/index.ts --compile --outfile "${INSTALL_DIR}/bin/tarmac"
bun build packages/agent/src/index.ts --compile --outfile "${INSTALL_DIR}/bin/tarmac-agent"

ln -sf "${INSTALL_DIR}/bin/tarmac" "${BIN_DIR}/tarmac"
ln -sf "${INSTALL_DIR}/bin/tarmac-agent" "${BIN_DIR}/tarmac-agent"

echo ""
echo "✓ Installed tarmac & tarmac-agent to ${INSTALL_DIR}/bin"
echo "✓ Symlinked into ${BIN_DIR}"
echo ""
echo "Next step (browser login like cf auth login):"
echo "  tarmac auth login --url https://your-tarmac-domain"
echo ""
