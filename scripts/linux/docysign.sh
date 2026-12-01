#!/usr/bin/env bash
# DocySign helper for Linux.
#
#   ./scripts/linux/docysign.sh install          Install what is missing, build, create .env
#   ./scripts/linux/docysign.sh start            Start in this terminal (Ctrl+C stops)
#   ./scripts/linux/docysign.sh update           Pull the latest code, rebuild, restart the service
#   ./scripts/linux/docysign.sh service-install  Run on boot and restart on crash (systemd, needs sudo)
#   ./scripts/linux/docysign.sh service-remove   Stop running on boot
#   ./scripts/linux/docysign.sh status           Is the service running?
#   ./scripts/linux/docysign.sh logs             Follow the service's log
#
# Every command that runs the app first installs or updates packages and
# rebuilds the frontend, but only when something changed.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
SERVICE=docysign
UNIT="/etc/systemd/system/${SERVICE}.service"
NODE_MAJOR_MIN=20

say()  { printf '\033[1m==>\033[0m %s\n' "$*"; }
warn() { printf '\033[33mwarning:\033[0m %s\n' "$*" >&2; }
die()  { printf '\033[31merror:\033[0m %s\n' "$*" >&2; exit 1; }

as_root() {
  if [ "$(id -u)" -eq 0 ]; then "$@"
  elif command -v sudo >/dev/null 2>&1; then sudo "$@"
  else die "This step needs root. Run it as root or install sudo."
  fi
}

pkg_manager() {
  for pm in apt-get dnf yum zypper pacman apk; do
    command -v "$pm" >/dev/null 2>&1 && { echo "$pm"; return; }
  done
  echo ""
}

install_packages() {
  local pm; pm="$(pkg_manager)"
  case "$pm" in
    apt-get) as_root apt-get update -y && as_root apt-get install -y "$@" ;;
    dnf)     as_root dnf install -y "$@" ;;
    yum)     as_root yum install -y "$@" ;;
    zypper)  as_root zypper --non-interactive install "$@" ;;
    pacman)  as_root pacman -Sy --noconfirm "$@" ;;
    apk)     as_root apk add "$@" ;;
    *)       die "No supported package manager found. Install $* yourself, then run this again." ;;
  esac
}

node_major() {
  command -v node >/dev/null 2>&1 || { echo 0; return; }
  node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0
}

ensure_node() {
  if [ "$(node_major)" -ge "$NODE_MAJOR_MIN" ] && command -v npm >/dev/null 2>&1; then return; fi
  if command -v node >/dev/null 2>&1; then
    say "Node.js $(node -v) is too old; installing the current LTS release"
  else
    say "Node.js is not installed; installing the current LTS release"
  fi
  local pm; pm="$(pkg_manager)"
  command -v curl >/dev/null 2>&1 || install_packages curl
  case "$pm" in
    apt-get)
      curl -fsSL https://deb.nodesource.com/setup_lts.x | as_root bash -
      as_root apt-get install -y nodejs ;;
    dnf|yum)
      curl -fsSL https://rpm.nodesource.com/setup_lts.x | as_root bash -
      as_root "$pm" install -y nodejs ;;
    pacman) install_packages nodejs npm ;;
    zypper) install_packages nodejs npm ;;
    apk)    install_packages nodejs npm ;;
    *)      die "Install Node.js ${NODE_MAJOR_MIN} or later from https://nodejs.org, then run this again." ;;
  esac
  hash -r
  [ "$(node_major)" -ge "$NODE_MAJOR_MIN" ] || die "Node.js ${NODE_MAJOR_MIN}+ is still not available (found: $(node -v 2>/dev/null || echo none))."
  say "Node.js $(node -v) ready"
}

ensure_git() {
  command -v git >/dev/null 2>&1 && return
  say "git is not installed; installing it"
  install_packages git
}

hash_files() {
  # Prints one hash for the given files and folders, ignoring node_modules.
  (cd "$ROOT" && find "$@" -type f -not -path '*/node_modules/*' -print0 2>/dev/null \
    | sort -z | xargs -0 sha256sum | sha256sum | cut -d' ' -f1)
}

# Runs `npm ci` only when package-lock.json changed since the last install.
ensure_packages() {
  local dir="$1" flags="$2" stamp want
  stamp="$ROOT/$dir/node_modules/.docysign-installed"
  want="$(hash_files "$dir/package-lock.json" "$dir/package.json")-${flags}-$(node -v)"
  if [ -f "$stamp" ] && [ "$(cat "$stamp")" = "$want" ]; then return; fi
  say "Installing packages in $dir"
  (cd "$ROOT/$dir" && npm ci $flags --no-audit --no-fund)
  echo "$want" > "$stamp"
}

ensure_build() {
  local stamp="$ROOT/frontend/dist/.docysign-build" want
  want="$(hash_files frontend/src frontend/index.html frontend/vite.config.js frontend/package-lock.json)"
  if [ -f "$stamp" ] && [ "$(cat "$stamp")" = "$want" ] && [ -f "$ROOT/frontend/dist/index.html" ]; then return; fi
  say "Building the frontend"
  (cd "$ROOT/frontend" && npm run build)
  echo "$want" > "$stamp"
}

env_value() {
  [ -f "$ROOT/.env" ] || return 0
  grep -E "^[[:space:]]*$1=" "$ROOT/.env" | tail -n1 | cut -d= -f2- | tr -d '"'"'"' \r'
}

port() { local p; p="$(env_value PORT)"; echo "${p:-3001}"; }

ensure_env() {
  [ -f "$ROOT/.env" ] && return
  # The address used to reach other networks, so not docker0 or a VPN.
  local ip=""
  if command -v ip >/dev/null 2>&1; then
    ip="$(ip -4 route get 1.1.1.1 2>/dev/null | awk '{for (i = 1; i < NF; i++) if ($i == "src") { print $(i + 1); exit }}')"
  fi
  [ -n "$ip" ] || ip="$(hostname -I 2>/dev/null | awk '{print $1}')"
  ip="${ip:-localhost}"
  say "Creating .env with APP_URL=http://${ip}:3001"
  say "If people reach this server by another address or name, change APP_URL in $ROOT/.env"
  # Only the address and port: everything else (mail, sign-in) is optional and
  # listed in .env.example. Copying that file would set its placeholder values.
  printf '%s\n' \
    "# DocySign settings. See .env.example for every option." \
    "APP_URL=http://${ip}:3001" \
    "PORT=3001" > "$ROOT/.env"
}

prepare() {
  ensure_node
  ensure_packages backend "--omit=dev"
  ensure_packages frontend ""
  ensure_build
  ensure_env
}

has_systemd() { command -v systemctl >/dev/null 2>&1 && [ -d /run/systemd/system ]; }
service_installed() { [ -f "$UNIT" ]; }

open_firewall() {
  local p; p="$(port)"
  if command -v ufw >/dev/null 2>&1 && as_root ufw status 2>/dev/null | grep -q "Status: active"; then
    say "Opening port $p in ufw"; as_root ufw allow "$p/tcp" >/dev/null
  elif command -v firewall-cmd >/dev/null 2>&1 && as_root firewall-cmd --state >/dev/null 2>&1; then
    say "Opening port $p in firewalld"
    as_root firewall-cmd --permanent --add-port="$p/tcp" >/dev/null && as_root firewall-cmd --reload >/dev/null
  fi
}

cmd_install() {
  ensure_git
  prepare
  say "Installed. Start it with: $0 start   (or run on boot: $0 service-install)"
}

cmd_start() {
  prepare
  if service_installed && systemctl is-active --quiet "$SERVICE"; then
    die "DocySign is already running as a service. Use '$0 status' or '$0 logs'."
  fi
  if curl -fsS -m 2 "http://127.0.0.1:$(port)/api/health" >/dev/null 2>&1; then
    die "DocySign is already running on port $(port)."
  fi
  say "Starting DocySign on port $(port). Ctrl+C stops it."
  cd "$ROOT/backend" && exec node server.js
}

cmd_update() {
  if [ -d "$ROOT/.git" ]; then
    ensure_git
    say "Pulling the latest code"
    git -C "$ROOT" pull --ff-only || die "git pull failed. Local changes? See 'git -C $ROOT status'."
  else
    warn "Not a git checkout, so nothing to pull. Rebuilding what is here."
  fi
  prepare
  if service_installed; then
    say "Restarting the service"
    as_root systemctl restart "$SERVICE"
    sleep 2
    systemctl is-active --quiet "$SERVICE" && say "Running on port $(port)" || die "The service did not start. See: $0 logs"
  else
    say "Updated. Restart DocySign if it is running."
  fi
}

cmd_service_install() {
  has_systemd || die "systemd was not found. Start the app with '$0 start' under your own process manager instead."
  prepare
  local user node
  user="${SUDO_USER:-$(id -un)}"
  node="$(command -v node)"
  [ "$user" = "root" ] && warn "The service will run as root. Run this as a normal user (with sudo available) to avoid that."
  say "Installing the systemd service '$SERVICE' (runs as $user)"
  as_root tee "$UNIT" >/dev/null <<UNIT
[Unit]
Description=DocySign
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=${user}
WorkingDirectory=${ROOT}/backend
Environment=NODE_ENV=production
ExecStart=${node} server.js
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
UNIT
  as_root systemctl daemon-reload
  as_root systemctl enable --now "$SERVICE"
  open_firewall
  sleep 2
  if systemctl is-active --quiet "$SERVICE"; then
    say "DocySign is running on port $(port) and will start on boot."
  else
    die "The service did not start. See: $0 logs"
  fi
}

cmd_service_remove() {
  service_installed || { say "The service is not installed."; return; }
  as_root systemctl disable --now "$SERVICE" || true
  as_root rm -f "$UNIT"
  as_root systemctl daemon-reload
  say "Service removed. Your data in backend/data and backend/uploads is untouched."
}

cmd_status() {
  if service_installed; then systemctl status "$SERVICE" --no-pager || true
  else say "The service is not installed. Use '$0 service-install' to add it."
  fi
}

cmd_logs() {
  service_installed || die "The service is not installed, so there is no service log."
  journalctl -u "$SERVICE" -f -n 100
}

case "${1:-}" in
  install)          cmd_install ;;
  start)            cmd_start ;;
  update)           cmd_update ;;
  service-install)  cmd_service_install ;;
  service-remove)   cmd_service_remove ;;
  status)           cmd_status ;;
  logs)             cmd_logs ;;
  *) sed -n '2,14p' "$0" | sed 's/^# \{0,1\}//'; exit 1 ;;
esac
