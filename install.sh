#!/bin/sh
# pi-acp installer.
#
# Installs the standalone `pi-acp` launcher. It does not wrap or replace the
# `pi` command: `pi-acp` loads the Pi SDK from your installation and serves
# Agent Client Protocol on stdio.
#
# The npm package is prepared but not published yet; this script is the install
# path until it is.
#
# Usage:
#   curl -fsSL https://raw.githubusercontent.com/wenzewoo/pi-acp/main/install.sh | sh
#   ./install.sh --uninstall

set -eu

REPO_URL="https://github.com/wenzewoo/pi-acp.git"
PACKAGE_NAME="@wenzewoo/pi-acp"
GITHUB_REPO="github.com/wenzewoo/pi-acp"

REF=main
PREFIX=${PREFIX:-$HOME/.local}
DATA_DIR=${XDG_DATA_HOME:-$HOME/.local/share}
PLUGIN_DIR=${PI_ACP_DIR:-$DATA_DIR/pi-acp}
AGENT_DIR=${PI_AGENT_DIR:-}
UNINSTALL=0
PURGE=0
DRY_RUN=0
INSTALL_PI=${PI_ACP_INSTALL_PI:-1}
PI_INSTALL_URL=${PI_INSTALL_URL:-https://pi.dev/install.sh}

usage() {
  cat <<EOF
Install pi-acp, the standalone Agent Client Protocol server for Pi.

The npm package @wenzewoo/pi-acp is not published yet; this script is the install
path until it is.

Options:
  --ref <ref>             Git ref to install (default: main)
  --dir <path>            Install directory (default: $PLUGIN_DIR)
  --prefix <path>         Where the pi-acp launcher goes (default: ~/.local)
  --agent-dir <path>      Pi config dir the launcher should use
  --with-pi               Install Pi with the official installer when it is missing (default)
  --no-pi                 Never install Pi; only report that it is missing
  --uninstall             Remove the launcher (and the install dir with --purge)
  --purge                 With --uninstall, also remove the install directory
  --dry-run               Print what would happen and exit
  -h, --help              Show this message

The install directory defaults to \$XDG_DATA_HOME/pi-acp (or ~/.local/share/pi-acp).
It is a standalone tool, not a Pi extension: nothing is added to Pi's extensions.

Pi itself is a peer dependency the launcher loads. When no Pi installation is
found, this script runs the official installer from $PI_INSTALL_URL unless
--no-pi is given. Pi is installed for the current user and is not removed by
--uninstall.
EOF
}

say() { printf '%s\n' "$*"; }
warn() { printf 'pi-acp: %s\n' "$*" >&2; }
die() {
  printf 'pi-acp: %s\n' "$*" >&2
  exit 1
}

run() {
  if [ "$DRY_RUN" -eq 1 ]; then
    say "would run: $*"
    return 0
  fi
  "$@"
}

check_node() {
  command -v node >/dev/null 2>&1 || die "node is required (>=22.19)"
  if ! node -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>22||(a===22&&b>=19)?0:1)'; then
    die "node >=22.19 is required, found $(node --version)"
  fi
}

check_git() {
  command -v git >/dev/null 2>&1 || die "git is required"
}

pi_present() {
  command -v pi >/dev/null 2>&1 && return 0
  [ -x "${AGENT_DIR:-$HOME/.pi/agent}/bin/pi" ] && return 0
  return 1
}

pi_version() {
  command -v pi >/dev/null 2>&1 && pi --version 2>/dev/null | head -n 1
}

install_pi() {
  if [ "$DRY_RUN" -eq 1 ]; then
    say "would run: curl -fsSL $PI_INSTALL_URL | sh"
    return 0
  fi
  command -v curl >/dev/null 2>&1 || {
    warn "curl is required to install Pi; install it manually: $PI_INSTALL_URL"
    return 1
  }
  say "Installing Pi from $PI_INSTALL_URL"
  # The Pi installer needs no TTY: without one it continues with its defaults.
  if ! curl -fsSL "$PI_INSTALL_URL" | sh; then
    warn "Pi installation failed; install it manually: $PI_INSTALL_URL"
    return 1
  fi
}

ensure_pi() {
  if pi_present; then
    say "Found Pi $(pi_version || echo '(version unknown)')"
    return 0
  fi
  if [ "$INSTALL_PI" -eq 0 ]; then
    warn "Pi is not installed. pi-acp needs it at runtime: $PI_INSTALL_URL"
    return 0
  fi
  install_pi || return 0
  if [ "$DRY_RUN" -eq 1 ]; then
    return 0
  fi
  if pi_present; then
    say "Installed Pi $(pi_version || echo '')"
  else
    warn "Pi was installed but is not on PATH yet; open a new shell or add its bin directory to PATH"
  fi
}

installed_version() {
  if [ -f "$PLUGIN_DIR/package.json" ]; then
    sed -n 's/^[[:space:]]*"version":[[:space:]]*"\([^"]*\)".*/\1/p' "$PLUGIN_DIR/package.json" | head -n 1
  fi
}

plugin_name() {
  [ -f "$1/package.json" ] || return 1
  sed -n 's/^[[:space:]]*"name":[[:space:]]*"\([^"]*\)".*/\1/p' "$1/package.json" | head -n 1
}

install_from_git() {
  check_git
  if [ -d "$PLUGIN_DIR/.git" ]; then
    say "Updating $PLUGIN_DIR (git, ref $REF)"
    run git -C "$PLUGIN_DIR" fetch --depth 1 origin "$REF"
    run git -C "$PLUGIN_DIR" checkout --force FETCH_HEAD
    return 0
  fi
  if [ "$(plugin_name "$PLUGIN_DIR" || true)" = "$PACKAGE_NAME" ]; then
    say "Using the existing plugin at $PLUGIN_DIR (not a git checkout; update it with git)"
    return 0
  fi
  if [ -e "$PLUGIN_DIR" ] && [ -n "$(ls -A "$PLUGIN_DIR" 2>/dev/null)" ]; then
    die "$PLUGIN_DIR exists and is not a pi-acp checkout; move it away or use --dir"
  fi
  say "Cloning $REPO_URL into $PLUGIN_DIR"
  run mkdir -p "$(dirname "$PLUGIN_DIR")"
  run git clone --depth 1 --branch "$REF" "$REPO_URL" "$PLUGIN_DIR"
}

install_dependencies() {
  [ -f "$PLUGIN_DIR/package.json" ] || return 0
  command -v npm >/dev/null 2>&1 || die "npm is required to install dependencies"
  say "Installing runtime dependencies"
  run npm install --omit=dev --ignore-scripts --no-audit --no-fund --prefix "$PLUGIN_DIR"
}

write_launcher() {
  bin_dir=$PREFIX/bin
  if [ -z "$AGENT_DIR" ]; then
    AGENT_DIR=$HOME/.pi/agent
  fi
  launcher=$bin_dir/pi-acp
  run mkdir -p "$bin_dir"

  if [ "$DRY_RUN" -eq 1 ]; then
    say "would write $launcher"
    return 0
  fi

  cat >"$launcher" <<EOF
#!/bin/sh
# pi-acp launcher, generated by pi-acp. Remove with: install.sh --uninstall
PI_AGENT_DIR='$AGENT_DIR'
export PI_AGENT_DIR
exec sh '$PLUGIN_DIR/bin/pi-acp' "\$@"
EOF
  chmod 755 "$launcher"
  say "Wrote $launcher"
}

path_note() {
  bin_dir=$PREFIX/bin
  case ":$PATH:" in
    *":$bin_dir:"*) ;;
    *) warn "$bin_dir is not on PATH; add: export PATH=\"$bin_dir:\$PATH\"" ;;
  esac
}

smoke_test() {
  launcher=$PREFIX/bin/pi-acp
  [ -x "$launcher" ] || return 0
  if out=$("$launcher" --version 2>&1); then
    say "Verified: $out"
  else
    warn "verification failed: $out"
  fi
}

print_client_config() {
  cat <<EOF

Add this to your ACP client (Zed: settings.json):

  "agent_servers": {
    "Pi Agent": {
      "type": "custom",
      "command": "pi-acp",
      "args": [],
      "env": {}
    }
  }

Notes:
  - Sign in first with: pi-acp --terminal-login   (or run pi and use /login)
  - The ACP client picks the workspace; no cwd flag is needed.
  - Docs: https://$GITHUB_REPO
EOF
}

uninstall() {
  launcher=$PREFIX/bin/pi-acp
  run rm -f "$launcher"
  say "Removed $launcher"
  if [ "$PURGE" -eq 1 ]; then
    case $PLUGIN_DIR in
      "" | / | "$HOME") die "refusing to purge $PLUGIN_DIR" ;;
    esac
    run rm -rf "$PLUGIN_DIR"
    say "Removed $PLUGIN_DIR"
  fi
}

while [ $# -gt 0 ]; do
  case $1 in
    --ref)
      [ $# -ge 2 ] || die "--ref requires a value"
      REF=$2
      shift 2
      ;;
    --dir)
      [ $# -ge 2 ] || die "--dir requires a value"
      PLUGIN_DIR=$2
      shift 2
      ;;
    --prefix)
      [ $# -ge 2 ] || die "--prefix requires a value"
      PREFIX=$2
      shift 2
      ;;
    --agent-dir)
      [ $# -ge 2 ] || die "--agent-dir requires a value"
      AGENT_DIR=$2
      shift 2
      ;;
    --with-pi)
      INSTALL_PI=1
      shift
      ;;
    --no-pi)
      INSTALL_PI=0
      shift
      ;;
    --uninstall)
      UNINSTALL=1
      shift
      ;;
    --purge)
      PURGE=1
      shift
      ;;
    --dry-run)
      DRY_RUN=1
      shift
      ;;
    -h | --help)
      usage
      exit 0
      ;;
    *)
      warn "unknown option: $1"
      usage >&2
      exit 2
      ;;
  esac
done

check_node

if [ "$UNINSTALL" -eq 1 ]; then
  uninstall
  exit 0
fi

install_from_git
if [ "$DRY_RUN" -eq 0 ]; then
  [ -f "$PLUGIN_DIR/package.json" ] || die "plugin not found at $PLUGIN_DIR"
  install_dependencies
fi

version=$(installed_version)
say "Installed ${PACKAGE_NAME} ${version:-unknown} at $PLUGIN_DIR"

ensure_pi

write_launcher
path_note
smoke_test
print_client_config
