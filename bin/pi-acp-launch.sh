#!/bin/sh
# Launcher for the `pi acp` subcommand.
#
# Pi's extension API has no CLI-subcommand hook. This script is part of the
# pi-acp plugin: it starts the normal Pi binary in RPC mode with only the
# plugin loaded, and the plugin's extension factory takes over before Pi's TUI
# or RPC loop starts, serving ACP on stdio inside the same process.

set -eu

pi_node_bin=${XDG_DATA_HOME:-$HOME/.local/share}/pi-node/current/bin
if [ -x "$pi_node_bin/node" ]; then
  PATH=$pi_node_bin:$PATH
  export PATH
fi

pi_acp_home=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
if [ ! -f "$pi_acp_home/src/extension.ts" ]; then
  printf 'pi acp: plugin entry missing at %s\n' "$pi_acp_home/src/extension.ts" >&2
  exit 1
fi

pi_agent_dir=${PI_AGENT_DIR-}
if [ -z "$pi_agent_dir" ]; then
  pi_agent_dir=$(CDPATH= cd -- "$pi_acp_home/../.." && pwd)
fi
pi_current_file=$pi_agent_dir/install/current-version
if [ -r "$pi_current_file" ]; then
  IFS= read -r pi_current_version < "$pi_current_file"
  pi_release_dir=$pi_agent_dir/install/releases/$pi_current_version
  pi_release_bin=$pi_release_dir/node_modules/.bin/pi
else
  pi_release_bin=$(command -v pi || true)
  pi_release_dir=
fi
if [ -z "${pi_release_bin-}" ] || [ ! -x "$pi_release_bin" ]; then
  printf 'pi acp: could not locate the Pi executable\n' >&2
  exit 1
fi

if [ -z "${PI_ACP_PI_PACKAGE_DIR-}" ] && [ -n "${pi_release_dir-}" ]; then
  PI_ACP_PI_PACKAGE_DIR=$pi_release_dir/node_modules/@earendil-works/pi-coding-agent
  export PI_ACP_PI_PACKAGE_DIR
fi

while [ $# -gt 0 ]; do
  case "$1" in
    --help|-h)
      exec node "$pi_acp_home/dist/bin.js" --help
      ;;
    --version|-v)
      exec node "$pi_acp_home/dist/bin.js" --version
      ;;
    --agent-dir)
      [ $# -ge 2 ] || { printf 'pi acp: --agent-dir requires a value\n' >&2; exit 2; }
      PI_CODING_AGENT_DIR=$2
      export PI_CODING_AGENT_DIR
      shift 2
      ;;
    --model)
      [ $# -ge 2 ] || { printf 'pi acp: --model requires a value\n' >&2; exit 2; }
      PI_ACP_MODEL=$2
      export PI_ACP_MODEL
      shift 2
      ;;
    --pi-package-dir)
      [ $# -ge 2 ] || { printf 'pi acp: --pi-package-dir requires a value\n' >&2; exit 2; }
      PI_ACP_PI_PACKAGE_DIR=$2
      export PI_ACP_PI_PACKAGE_DIR
      shift 2
      ;;
    --session-dir)
      [ $# -ge 2 ] || { printf 'pi acp: --session-dir requires a value\n' >&2; exit 2; }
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
      exec node "$pi_acp_home/dist/bin.js" --terminal-login
      ;;
    --)
      shift
      break
      ;;
    *)
      printf 'pi acp: unknown option: %s\n' "$1" >&2
      exit 2
      ;;
  esac
done
if [ $# -gt 0 ]; then
  printf 'pi acp: unexpected argument: %s\n' "$1" >&2
  exit 2
fi

unset PI_ACP_ACTIVE
PI_ACP_SERVER=1
export PI_ACP_SERVER
exec "$pi_release_bin" --mode rpc --no-session --no-extensions -e "$pi_acp_home/src/extension.ts" --acp
