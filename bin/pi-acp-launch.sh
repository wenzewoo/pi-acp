#!/bin/sh
# Launcher for the `pi acp` subcommand.
#
# Pi's extension API has no CLI-subcommand hook. This script is part of the
# pi-acp plugin: it starts the normal Pi binary in RPC mode with only the
# plugin loaded, and the plugin's extension factory takes over before Pi's TUI
# or RPC loop starts, serving ACP on stdio inside the same process.
#
# The plugin does not assume where it or Pi is installed:
#
# - the Pi binary comes from $PI_REAL_PI, then a managed install next to the
#   agent dir, then the first `pi` on PATH that is not a pi-acp wrapper;
# - the agent dir comes from $PI_AGENT_DIR, then the hosted layout
#   (<agent>/extensions/pi-acp), then ~/.pi/agent.

set -eu

# Marker read by the `pi` wrapper and by this script to skip wrappers when
# looking for the real Pi binary on PATH.
PI_ACP_WRAPPER_MARK='pi-acp-wrapper: skip when locating the real pi binary'

die() {
  printf 'pi acp: %s\n' "$*" >&2
  exit 1
}

self_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
plugin_dir=$(CDPATH= cd -- "$self_dir/.." && pwd)

plugin_version() {
  sed -n 's/^[[:space:]]*"version":[[:space:]]*"\([^"]*\)".*/\1/p' "$plugin_dir/package.json" 2>/dev/null | head -n 1
}

is_acp_wrapper() {
  [ -f "$1" ] || return 1
  grep -q 'pi-acp-wrapper' "$1" 2>/dev/null
}

resolve_agent_dir() {
  if [ -n "${PI_AGENT_DIR-}" ]; then
    printf '%s\n' "$PI_AGENT_DIR"
    return 0
  fi
  parent=$(CDPATH= cd -- "$plugin_dir/.." && pwd 2>/dev/null || true)
  grandparent=$(CDPATH= cd -- "$plugin_dir/../.." && pwd 2>/dev/null || true)
  if [ -n "$parent" ] && [ "$(basename "$parent")" = "extensions" ] &&
     [ -n "$grandparent" ] && [ -d "$grandparent/install" ]; then
    printf '%s\n' "$grandparent"
    return 0
  fi
  printf '%s\n' "${HOME:?HOME is not set}/.pi/agent"
}

managed_pi_bin() {
  version_file=$1/install/current-version
  [ -r "$version_file" ] || return 1
  IFS= read -r current_version < "$version_file" || return 1
  [ -n "${current_version-}" ] || return 1
  printf '%s\n' "$1/install/releases/$current_version/node_modules/.bin/pi"
}

path_pi_bin() {
  old_ifs=$IFS
  IFS=:
  for dir in $PATH; do
    [ -n "$dir" ] || dir=.
    candidate=$dir/pi
    if [ -f "$candidate" ] && [ -x "$candidate" ] && ! is_acp_wrapper "$candidate"; then
      IFS=$old_ifs
      printf '%s\n' "$candidate"
      return 0
    fi
  done
  IFS=$old_ifs
  return 1
}

agent_dir=$(resolve_agent_dir)

pi_bin=${PI_REAL_PI-}
if [ -z "$pi_bin" ] || [ ! -x "$pi_bin" ]; then
  pi_bin=$(managed_pi_bin "$agent_dir" || true)
fi
if [ -z "${pi_bin-}" ] || [ ! -x "$pi_bin" ]; then
  pi_bin=$(path_pi_bin || true)
fi
[ -n "${pi_bin-}" ] && [ -x "$pi_bin" ] ||
  die "could not locate the Pi executable; install pi or set PI_REAL_PI"

if [ -z "${PI_ACP_PI_PACKAGE_DIR-}" ]; then
  version_file=$agent_dir/install/current-version
  if [ -r "$version_file" ]; then
    IFS= read -r current_version < "$version_file" || true
    if [ -n "${current_version-}" ] &&
       [ -d "$agent_dir/install/releases/$current_version/node_modules/@earendil-works/pi-coding-agent" ]; then
      PI_ACP_PI_PACKAGE_DIR=$agent_dir/install/releases/$current_version/node_modules/@earendil-works/pi-coding-agent
      export PI_ACP_PI_PACKAGE_DIR
    fi
  fi
fi

# Node entry points (`--terminal-login`, and `--help` for the full text) need
# the adapter's own dependencies. Prefer the build output, fall back to
# running the TypeScript sources directly with Node's type stripping.
run_node_entry() {
  command -v node >/dev/null 2>&1 || die "node is required to run this command"
  if [ -f "$plugin_dir/dist/bin.js" ]; then
    exec node "$plugin_dir/dist/bin.js" "$@"
  fi
  if [ -d "$plugin_dir/node_modules/semver" ]; then
    exec node --experimental-strip-types --no-warnings "$plugin_dir/src/bin.ts" "$@"
  fi
  die "dependencies are missing; run 'npm install' in $plugin_dir (or install the npm package)"
}

while [ $# -gt 0 ]; do
  case "$1" in
    --help|-h)
      run_node_entry --help
      ;;
    --version|-v)
      version=$(plugin_version)
      printf 'pi acp %s\n' "${version:-unknown}"
      exit 0
      ;;
    --agent-dir)
      [ $# -ge 2 ] || die "--agent-dir requires a value"
      PI_CODING_AGENT_DIR=$2
      export PI_CODING_AGENT_DIR
      shift 2
      ;;
    --model)
      [ $# -ge 2 ] || die "--model requires a value"
      PI_ACP_MODEL=$2
      export PI_ACP_MODEL
      shift 2
      ;;
    --pi-package-dir)
      [ $# -ge 2 ] || die "--pi-package-dir requires a value"
      PI_ACP_PI_PACKAGE_DIR=$2
      export PI_ACP_PI_PACKAGE_DIR
      shift 2
      ;;
    --session-dir)
      [ $# -ge 2 ] || die "--session-dir requires a value"
      PI_ACP_SESSION_DIR=$2
      export PI_ACP_SESSION_DIR
      shift 2
      ;;
    --trust-projects)
      PI_ACP_TRUST_PROJECTS=1
      export PI_ACP_TRUST_PROJECTS
      shift
      ;;
    --no-delegation)
      PI_ACP_DELEGATION=0
      export PI_ACP_DELEGATION
      shift
      ;;
    --terminal-login)
      run_node_entry --terminal-login
      ;;
    --)
      shift
      break
      ;;
    *)
      die "unknown option: $1"
      ;;
  esac
done
if [ $# -gt 0 ]; then
  die "unexpected argument: $1"
fi

unset PI_ACP_ACTIVE
PI_ACP_SERVER=1
export PI_ACP_SERVER
exec "$pi_bin" --mode rpc --no-session --no-extensions -e "$plugin_dir/src/extension.ts" --acp
