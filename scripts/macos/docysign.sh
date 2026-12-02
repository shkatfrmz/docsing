#!/usr/bin/env bash
# DocySign helper for macOS.
#
#   ./scripts/macos/docysign.sh install          Install what is missing, build, create .env
#   ./scripts/macos/docysign.sh start            Start in this terminal (Ctrl+C stops)
#   ./scripts/macos/docysign.sh update           Pull the latest code, rebuild, restart the service
#   ./scripts/macos/docysign.sh service-install  Run on boot and restart on crash (launchd, needs sudo)
#   ./scripts/macos/docysign.sh service-remove   Stop running on boot
#   ./scripts/macos/docysign.sh status           Is the service running?
#   ./scripts/macos/docysign.sh logs             Follow the service's log
#
# Every command that runs the app first installs or updates packages and
# rebuilds the frontend, but only when something changed. Node.js and git
# are installed with Homebrew when they are missing.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
LABEL=app.docysign
PLIST="/Library/LaunchDaemons/${LABEL}.plist"
LOG_DIR="$ROOT/logs"
NODE_MAJOR_MIN=20

say()  { printf '\033[1m==>\033[0m %s\n' "$*"; }
warn() { printf '\033[33mwarning:\033[0m %s\n' "$*" >&2; }
die()  { printf '\033[31merror:\033[0m %s\n' "$*" >&2; exit 1; }

# Homebrew lives in different places on Apple silicon and Intel Macs.
load_brew() {
  command -v brew >/dev/null 2>&1 && return 0
  for b in /opt/homebrew/bin/brew /usr/local/bin/brew; do
    [ -x "$b" ] && { eval "$("$b" shellenv)"; return 0; }
  done
  return 1
}

ensure_brew() {
  load_brew && return
  say "Homebrew is not installed; installing it (it will ask for your password)"
  /bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"
  load_brew || die "Homebrew did not install. Install Node.js ${NODE_MAJOR_MIN}+ from https://nodejs.org instead, then run this again."
}

node_major() {
  command -v node >/dev/null 2>&1 || { echo 0; return; }
  node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0
}

ensure_node() {
  load_brew || true
  if [ "$(node_major)" -ge "$NODE_MAJOR_MIN" ] && command -v npm >/dev/null 2>&1; then return; fi
  say "Node.js ${NODE_MAJOR_MIN}+ is not installed; installing it with Homebrew"
  ensure_brew
  brew install node
  hash -r
  [ "$(node_major)" -ge "$NODE_MAJOR_MIN" ] || die "Node.js ${NODE_MAJOR_MIN}+ is still not available (found: $(node -v 2>/dev/null || echo none))."
  say "Node.js $(node -v) ready"
}

ensure_git() {
  # /usr/bin/git on macOS is a stub until the developer tools are installed.
  if git --version >/dev/null 2>&1; then return; fi
  say "git is not installed; installing it with Homebrew"
  ensure_brew
  brew install git
}

hash_files() {
  (cd "$ROOT" && find "$@" -type f -not -path '*/node_modules/*' -print0 2>/dev/null \
    | sort -z | xargs -0 shasum -a 256 | shasum -a 256 | cut -d' ' -f1)
}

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
  # The address on the interface that carries the default route.
  local ip="" iface
  iface="$(route -n get default 2>/dev/null | awk '/interface:/ {print $2}')"
  [ -n "$iface" ] && ip="$(ipconfig getifaddr "$iface" 2>/dev/null || true)"
  if [ -z "$ip" ]; then
    for iface in en0 en1 en2; do
      ip="$(ipconfig getifaddr "$iface" 2>/dev/null || true)"
      [ -n "$ip" ] && break
    done
  fi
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

service_installed() { [ -f "$PLIST" ]; }
service_running() { sudo launchctl print "system/${LABEL}" 2>/dev/null | grep -q "state = running"; }

cmd_install() {
  ensure_git
  prepare
  say "Installed. Start it with: $0 start   (or run on boot: $0 service-install)"
}

cmd_start() {
  prepare
  if service_installed; then
    die "DocySign is installed as a service. Use '$0 status' or '$0 logs', or '$0 service-remove' first."
  fi
  if curl -fsS -m 2 "http://127.0.0.1:$(port)/api/health" >/dev/null 2>&1; then
    die "DocySign is already running on port $(port)."
  fi
  say "Starting DocySign on port $(port). Ctrl+C stops it."
  cd "$ROOT/backend" && exec node server.js
}

restart_service() {
  sudo launchctl kickstart -k "system/${LABEL}"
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
    restart_service
    sleep 2
    service_running && say "Running on port $(port)" || die "The service did not start. See: $0 logs"
  else
    say "Updated. Restart DocySign if it is running."
  fi
}

cmd_service_install() {
  prepare
  local user node
  user="$(id -un)"
  node="$(command -v node)"
  mkdir -p "$LOG_DIR"
  say "Installing the launchd service '${LABEL}' (runs as $user, starts on boot)"
  sudo tee "$PLIST" >/dev/null <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${LABEL}</string>
  <key>UserName</key><string>${user}</string>
  <key>WorkingDirectory</key><string>${ROOT}/backend</string>
  <key>ProgramArguments</key>
  <array>
    <string>${node}</string>
    <string>server.js</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict><key>NODE_ENV</key><string>production</string></dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>5</integer>
  <key>StandardOutPath</key><string>${LOG_DIR}/docysign.log</string>
  <key>StandardErrorPath</key><string>${LOG_DIR}/docysign.log</string>
</dict>
</plist>
PLIST
  sudo chown root:wheel "$PLIST"
  sudo chmod 644 "$PLIST"
  sudo launchctl bootout "system/${LABEL}" 2>/dev/null || true
  sudo launchctl bootstrap system "$PLIST"
  sleep 2
  if service_running; then
    say "DocySign is running on port $(port) and will start on boot. If macOS asks whether node may accept incoming connections, choose Allow."
  else
    die "The service did not start. See: $0 logs"
  fi
}

cmd_service_remove() {
  service_installed || { say "The service is not installed."; return; }
  sudo launchctl bootout "system/${LABEL}" 2>/dev/null || true
  sudo rm -f "$PLIST"
  say "Service removed. Your data in backend/data and backend/uploads is untouched."
}

cmd_status() {
  if ! service_installed; then
    say "The service is not installed. Use '$0 service-install' to add it."
  elif service_running; then
    say "DocySign is running on port $(port)."
  else
    warn "DocySign is installed as a service but not running. See: $0 logs"
  fi
}

cmd_logs() {
  [ -f "$LOG_DIR/docysign.log" ] || die "No log yet at $LOG_DIR/docysign.log"
  tail -n 100 -f "$LOG_DIR/docysign.log"
}

case "${1:-}" in
  install)          cmd_install ;;
  start)            cmd_start ;;
  update)           cmd_update ;;
  service-install)  cmd_service_install ;;
  service-remove)   cmd_service_remove ;;
  status)           cmd_status ;;
  logs)             cmd_logs ;;
  *) sed -n '2,15p' "$0" | sed 's/^# \{0,1\}//'; exit 1 ;;
esac
