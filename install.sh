#!/bin/sh
# pi-acp installer.
#
# Installs the plugin, then puts a small `pi` wrapper first on PATH so that
# `pi acp` starts the ACP server while every other `pi` invocation goes to the
# real Pi binary.
#
# Usage:
#   curl -fsSL https://raw.githubusercontent.com/wenzewoo/pi-acp/main/install.sh | sh
#   ./install.sh --source npm --yes
#   ./install.sh --uninstall

set -eu

REPO_URL="https://github.com/wenzewoo/pi-acp.git"
PACKAGE_NAME="@wenzewoo/pi-acp"
GITHUB_REPO="github.com/wenzewoo/pi-acp"
WRAPPER_MARK="pi-acp-wrapper"

SOURCE=auto
REF=main
PREFIX=${PREFIX:-$HOME/.local}
PLUGIN_DIR=${PI_ACP_DIR:-$HOME/.pi/agent/extensions/pi-acp}
AGENT_DIR=${PI_AGENT_DIR:-}
ASSUME_YES=0
WITH_WRAPPER=1
WRAPPER_ONLY=0
UNINSTALL=0
PURGE=0
DRY_RUN=0

usage() {
  cat <<'EOF'
Install pi-acp, the Agent Client Protocol plugin for Pi.

Options:
  --source auto|npm|git   Where to install from (default: auto)
  --ref <ref>             Git ref to install (default: main)
  --dir <path>            Plugin directory (default: ~/.pi/agent/extensions/pi-acp)
  --prefix <path>         Where the `pi` wrapper goes (default: ~/.local)
  --agent-dir <path>      Pi config dir the wrapper should prefer
  --no-wrapper            Install the plugin only; do not touch `pi` on PATH
  --wrapper-only          Only (re)write the `pi` wrapper for --dir
  --yes                   Do not ask for confirmation
  --uninstall             Remove the wrapper (and the plugin with --purge)
  --purge                 With --uninstall, also remove the plugin directory
  --dry-run               Print what would happen and exit
  -h, --help              Show this message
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

confirm() {
  [ "$ASSUME_YES" -eq 1 ] && return 0
  printf '%s [y/N] ' "$1"
  read -r reply || return 1
  case $reply in
    y | Y | yes | YES) return 0 ;;
    *) return 1 ;;
  esac
}

is_wrapper() {
  [ -f "$1" ] && grep -q "$WRAPPER_MARK" "$1" 2>/dev/null
}

real_pi_bin() {
  old_ifs=$IFS
  IFS=:
  for dir in $PATH; do
    [ -n "$dir" ] || dir=.
    candidate=$dir/pi
    if [ -f "$candidate" ] && [ -x "$candidate" ] && ! is_wrapper "$candidate"; then
      IFS=$old_ifs
      printf '%s\n' "$candidate"
      return 0
    fi
  done
  IFS=$old_ifs
  return 1
}

check_node() {
  command -v node >/dev/null 2>&1 || die "node is required (>=22.19)"
  if ! node -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>22||(a===22&&b>=19)?0:1)'; then
    die "node >=22.19 is required, found $(node --version)"
  fi
}

check_git() {
  command -v git >/dev/null 2>&1 || die "git is required for --source git"
}

installed_version() {
  if [ -f "$PLUGIN_DIR/package.json" ]; then
    sed -n 's/^[[:space:]]*"version":[[:space:]]*"\([^"]*\)".*/\1/p' "$PLUGIN_DIR/package.json" | head -n 1
  fi
}

npm_available() {
  command -v npm >/dev/null 2>&1 || return 1
  npm view "$PACKAGE_NAME" version >/dev/null 2>&1
}

install_from_git() {
  check_git
  if [ -d "$PLUGIN_DIR/.git" ]; then
    say "Updating $PLUGIN_DIR (git, ref $REF)"
    run git -C "$PLUGIN_DIR" fetch --depth 1 origin "$REF"
    run git -C "$PLUGIN_DIR" checkout --force FETCH_HEAD
  else
    [ -e "$PLUGIN_DIR" ] && [ -n "$(ls -A "$PLUGIN_DIR" 2>/dev/null)" ] &&
      die "$PLUGIN_DIR exists and is not a git checkout; move it away or use --dir"
    say "Cloning $REPO_URL into $PLUGIN_DIR"
    run mkdir -p "$(dirname "$PLUGIN_DIR")"
    run git clone --depth 1 --branch "$REF" "$REPO_URL" "$PLUGIN_DIR"
  fi
}

install_from_npm() {
  command -v npm >/dev/null 2>&1 || die "npm is required for --source npm"
  say "Installing $PACKAGE_NAME globally with npm"
  run npm install -g "$PACKAGE_NAME"
}

resolve_npm_plugin_dir() {
  root=$(npm root -g 2>/dev/null) || die "could not read the npm global root"
  printf '%s\n' "$root/$PACKAGE_NAME"
}

install_dependencies() {
  [ -f "$PLUGIN_DIR/package.json" ] || return 0
  command -v npm >/dev/null 2>&1 || {
    warn "npm not found; run 'npm install --omit=dev' in $PLUGIN_DIR or install the npm package instead"
    return 0
  }
  say "Installing runtime dependencies"
  run npm install --omit=dev --ignore-scripts --no-audit --no-fund --prefix "$PLUGIN_DIR"
}

write_wrapper() {
  bin_dir=$PREFIX/bin
  if [ -z "$AGENT_DIR" ]; then
    AGENT_DIR=$HOME/.pi/agent
  fi
  REAL_PI=$(real_pi_bin || true)
  wrapper=$bin_dir/pi
  run mkdir -p "$bin_dir"

  if [ -f "$wrapper" ] && ! is_wrapper "$wrapper"; then
    backup=$wrapper.pi-acp-backup
    warn "$wrapper already exists and was not created by pi-acp"
    say "A backup will be kept at $backup"
    confirm "Replace $wrapper?" || die "aborted; leaving $wrapper untouched"
    run cp -p "$wrapper" "$backup"
  fi

  if [ "$DRY_RUN" -eq 1 ]; then
    say "would write $wrapper"
    return 0
  fi

  cat >"$wrapper" <<EOF
#!/bin/sh
# $WRAPPER_MARK: skip when locating the real pi binary.
# Generated by pi-acp. Remove with: install.sh --uninstall
PI_ACP_PLUGIN_DIR='$PLUGIN_DIR'
PI_ACP_AGENT_DIR='$AGENT_DIR'
PI_REAL_PI='$REAL_PI'

case "\${1-}" in
  acp)
    shift
    PI_AGENT_DIR="\${PI_AGENT_DIR:-\$PI_ACP_AGENT_DIR}" exec sh "\$PI_ACP_PLUGIN_DIR/bin/pi-acp-launch.sh" "\$@"
    ;;
esac

if [ -n "\${PI_REAL_PI-}" ] && [ -x "\${PI_REAL_PI}" ]; then
  exec "\$PI_REAL_PI" "\$@"
fi

old_ifs=\$IFS
IFS=:
for dir in \$PATH; do
  [ -n "\$dir" ] || dir=.
  candidate=\$dir/pi
  if [ -f "\$candidate" ] && [ -x "\$candidate" ] && ! grep -q '$WRAPPER_MARK' "\$candidate" 2>/dev/null; then
    IFS=\$old_ifs
    exec "\$candidate" "\$@"
  fi
done
IFS=\$old_ifs

# Managed Pi install: <agent dir>/install/current-version names the release.
for agent in "\$PI_ACP_AGENT_DIR" "\$HOME/.pi/agent"; do
  [ -n "\$agent" ] || continue
  version_file=\$agent/install/current-version
  [ -r "\$version_file" ] || continue
  IFS= read -r current_version <"\$version_file" || continue
  managed=\$agent/install/releases/\$current_version/node_modules/.bin/pi
  [ -x "\$managed" ] || continue
  IFS=\$old_ifs
  exec "\$managed" "\$@"
done

if [ -x "\$PI_ACP_AGENT_DIR/bin/pi" ]; then
  exec "\$PI_ACP_AGENT_DIR/bin/pi" "\$@"
fi
if [ -x "\$HOME/.pi/agent/bin/pi" ]; then
  exec "\$HOME/.pi/agent/bin/pi" "\$@"
fi

printf '%s\n' 'pi: could not locate the real pi binary (set PI_REAL_PI)' >&2
exit 127
EOF
  chmod 755 "$wrapper"
  say "Wrote $wrapper"
}

path_note() {
  bin_dir=$PREFIX/bin
  case ":$PATH:" in
    *":$bin_dir:"*) ;;
    *) warn "$bin_dir is not on PATH; add: export PATH=\"$bin_dir:\$PATH\"" ;;
  esac
}

smoke_test() {
  wrapper=$PREFIX/bin/pi
  [ -x "$wrapper" ] || return 0
  if out=$("$wrapper" acp --version 2>&1); then
    say "Verified: $out"
  else
    warn "verification failed: $out"
  fi
}

print_client_config() {
  cat <<EOF

Add this to your ACP client (Zed: settings.json):

  "agent_servers": {
    "pi": {
      "type": "custom",
      "command": "$PREFIX/bin/pi",
      "args": ["acp"],
      "env": {}
    }
  }

Notes:
  - Sign in first with: pi acp --terminal-login   (or run pi and use /login)
  - The ACP client picks the workspace; no cwd flag is needed.
  - Docs: https://$GITHUB_REPO
EOF
}

uninstall() {
  wrapper=$PREFIX/bin/pi
  backup=$wrapper.pi-acp-backup
  if is_wrapper "$wrapper"; then
    run rm -f "$wrapper"
    say "Removed $wrapper"
    if [ -f "$backup" ]; then
      run mv "$backup" "$wrapper"
      say "Restored $wrapper from backup"
    fi
  else
    say "No pi-acp wrapper at $wrapper"
  fi
  if [ "$PURGE" -eq 1 ]; then
    case $PLUGIN_DIR in
      "" | / | "$HOME") die "refusing to purge $PLUGIN_DIR" ;;
    esac
    run rm -rf "$PLUGIN_DIR"
    say "Removed $PLUGIN_DIR"
  fi
  case $PACKAGE_NAME in
    "") ;;
    *)
      if command -v npm >/dev/null 2>&1 && npm ls -g --depth 0 "$PACKAGE_NAME" >/dev/null 2>&1; then
        say "npm package $PACKAGE_NAME is still installed; remove it with: npm uninstall -g $PACKAGE_NAME"
      fi
      ;;
  esac
}

while [ $# -gt 0 ]; do
  case $1 in
    --source)
      [ $# -ge 2 ] || die "--source requires a value"
      SOURCE=$2
      shift 2
      ;;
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
    --no-wrapper)
      WITH_WRAPPER=0
      shift
      ;;
    --wrapper-only)
      WRAPPER_ONLY=1
      shift
      ;;
    --yes | -y)
      ASSUME_YES=1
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

case $SOURCE in
  auto | npm | git) ;;
  *) die "--source must be auto, npm, or git" ;;
esac

check_node

if [ "$UNINSTALL" -eq 1 ]; then
  uninstall
  exit 0
fi

if [ "$WRAPPER_ONLY" -eq 1 ]; then
  [ -f "$PLUGIN_DIR/package.json" ] || die "no plugin at $PLUGIN_DIR; drop --wrapper-only"
  WITH_WRAPPER=1
  write_wrapper
  path_note
  smoke_test
  print_client_config
  exit 0
fi

if [ "$SOURCE" = auto ]; then
  if npm_available; then
    SOURCE=npm
  else
    SOURCE=git
  fi
fi

case $SOURCE in
  npm)
    install_from_npm
    PLUGIN_DIR=$(resolve_npm_plugin_dir)
    ;;
  git)
    install_from_git
    install_dependencies
    ;;
esac

if [ "$DRY_RUN" -eq 0 ]; then
  [ -f "$PLUGIN_DIR/package.json" ] || die "plugin not found at $PLUGIN_DIR"
fi

version=$(installed_version)
say "Installed ${PACKAGE_NAME} ${version:-unknown} at $PLUGIN_DIR"

if [ "$WITH_WRAPPER" -eq 1 ]; then
  write_wrapper
  path_note
  smoke_test
  print_client_config
else
  say "Skipping the pi wrapper; point your ACP client at:"
  say "  command: sh, args: [\"$PLUGIN_DIR/bin/pi-acp-launch.sh\"]"
fi
