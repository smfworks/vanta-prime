#!/usr/bin/env bash
# Safe local installer for Vanta Prime. Installs from this checked-out
# repository only. Does not download a remote script and does not require root.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BIN_DIR="${VANTA_BIN_DIR:-${HOME}/.local/bin}"
INSTALL_SYSTEMD=0

usage() {
  cat <<'EOF'
Usage: ./install.sh [--install-systemd]

Install Vanta Prime from this local repository:
  - require Node.js >= 22 and pnpm
  - install workspace dependencies and build packages
  - write a user-level wrapper at ${VANTA_BIN_DIR:-$HOME/.local/bin}/vanta

Afterwards, run 'vanta init' once and then 'vanta console'.

Options:
  --install-systemd   Write a systemd user unit (no root required)
  --help, -h          Show this help
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --install-systemd)
      INSTALL_SYSTEMD=1
      shift
      ;;
    --help|-h)
      usage
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      usage >&2
      exit 1
      ;;
  esac
done

need_cmd() {
  if ! command -v "$1" >/dev/null 2>&1; then
    echo "$2" >&2
    exit 1
  fi
}

need_cmd node "Node.js >= 22 is required but 'node' was not found on PATH. Install Node.js 22 or newer and re-run ./install.sh."
need_cmd pnpm "pnpm is required but was not found on PATH. Install pnpm 9+ (for example: corepack enable && corepack prepare pnpm@10 --activate) and re-run ./install.sh."

NODE_MAJOR="$(node -p "process.versions.node.split('.')[0]")"
if [[ "${NODE_MAJOR}" -lt 22 ]]; then
  echo "Node.js >= 22 is required (found $(node -v)). Upgrade Node.js and re-run ./install.sh." >&2
  exit 1
fi

echo "Installing Vanta Prime from ${ROOT}"
cd "${ROOT}"

if [[ -f pnpm-lock.yaml ]]; then
  if ! pnpm install --frozen-lockfile; then
    echo "pnpm install --frozen-lockfile failed; retrying with pnpm install." >&2
    pnpm install
  fi
else
  pnpm install
fi

pnpm build

mkdir -p "${BIN_DIR}"
WRAPPER="${BIN_DIR}/vanta"
CLI_BIN="${ROOT}/packages/cli/dist/bin.js"
NODE_BIN="$(command -v node)"

if [[ ! -f "${CLI_BIN}" ]]; then
  echo "CLI build output is missing at ${CLI_BIN}." >&2
  exit 1
fi

cat > "${WRAPPER}" <<EOF
#!/usr/bin/env bash
exec "${NODE_BIN}" "${CLI_BIN}" "\$@"
EOF
chmod 0755 "${WRAPPER}"

echo "Installed wrapper: ${WRAPPER}"
echo "Ensure ${BIN_DIR} is on PATH, then run:"
echo "  vanta init"
echo "  vanta console"
echo
echo "'vanta console' starts the gateway on 127.0.0.1:18789 and opens the Operator"
echo "Console in your browser. Add --no-open to print the address instead."

if [[ "${INSTALL_SYSTEMD}" -eq 1 ]]; then
  TEMPLATE="${ROOT}/packaging/systemd/vanta-prime.service.template"
  UNIT_DIR="${XDG_CONFIG_HOME:-${HOME}/.config}/systemd/user"
  UNIT_PATH="${UNIT_DIR}/vanta-prime.service"
  VANTA_HOME_DIR="${VANTA_HOME:-${HOME}/.vanta-prime}"

  if [[ ! -f "${TEMPLATE}" ]]; then
    echo "systemd template missing at ${TEMPLATE}." >&2
    exit 1
  fi

  mkdir -p "${UNIT_DIR}"
  sed \
    -e "s|{{NODE}}|${NODE_BIN}|g" \
    -e "s|{{CLI_BIN}}|${CLI_BIN}|g" \
    -e "s|{{REPO_ROOT}}|${ROOT}|g" \
    -e "s|{{VANTA_HOME}}|${VANTA_HOME_DIR}|g" \
    "${TEMPLATE}" > "${UNIT_PATH}"
  chmod 0644 "${UNIT_PATH}"

  echo "Wrote systemd user unit: ${UNIT_PATH}"
  echo "Enable it with:"
  echo "  systemctl --user daemon-reload && systemctl --user enable --now vanta-prime.service"
fi
