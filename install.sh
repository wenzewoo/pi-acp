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
CONFIGURE_ZED=${PI_ACP_CONFIGURE_ZED:-ask}
ZED_SETTINGS=${ZED_SETTINGS:-}
ZED_CONFIGURED=0
SHOW_WINDOWS_STEPS=0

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
  --configure-zed         Add the Pi Agent entry to Zed's settings.json without asking
  --no-configure          Do not ask, do not touch any client configuration
  --zed-settings <path>   Zed settings file to consider (default: ~/.config/zed/settings.json)
  --uninstall             Remove the launcher (and the install dir with --purge)
  --purge                 With --uninstall, also remove the install directory
  --dry-run               Print what would happen and exit
  --windows-steps         Print the manual Windows steps and exit
  -h, --help              Show this message

The install directory defaults to \$XDG_DATA_HOME/pi-acp (or ~/.local/share/pi-acp).
It is a standalone tool, not a Pi extension: nothing is added to Pi's extensions.

Pi itself is a peer dependency the launcher loads. When no Pi installation is
found, this script runs the official installer from $PI_INSTALL_URL unless
--no-pi is given. Pi is installed for the current user and is not removed by
--uninstall.

Registering the agent with Zed is opt-in: the script asks once, and only when it
finds a Zed settings.json without a Pi Agent entry. Without a terminal it asks
nothing and prints the snippet instead.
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

# Ask a yes/no question on the controlling terminal. `curl … | sh` makes stdin the
# script itself, so the prompt and the answer both use /dev/tty; without one this
# returns "no" and the caller falls back to printing instructions.
ask_yes_no() {
  _question=$1
  if ! (: <>/dev/tty) 2>/dev/null; then
    return 1
  fi
  printf '%s [y/N] ' "$_question" >/dev/tty
  _answer=
  if ! IFS= read -r _answer </dev/tty; then
    printf '\n' >/dev/tty
    return 1
  fi
  case $_answer in
    y | Y | yes | YES | Yes) return 0 ;;
    *) return 1 ;;
  esac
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

# This installer is a POSIX shell script. Windows gets the same result from a few
# PowerShell steps instead, which `--windows-steps` prints on any platform.
windows_manual_steps() {
  cat <<'EOF'
pi-acp installs with a POSIX shell script, so Windows needs manual steps.
macOS and Linux users can ignore this page.

PowerShell:

  # 1. Node.js >= 22.19
  winget install OpenJS.NodeJS.LTS

  # 2. Pi, the SDK this adapter loads (pi.dev's installer is POSIX, so use npm)
  npm install -g @earendil-works/pi-coding-agent@^1

  # 3. pi-acp
  git clone --depth 1 https://github.com/wenzewoo/pi-acp.git "$env:USERPROFILE\.pi-acp"
  cd "$env:USERPROFILE\.pi-acp"
  npm install
  npm run build

  # 4. Register it with Zed in %USERPROFILE%\.config\zed\settings.json,
  #    replacing <you> with your user name:
  #
  #    "agent_servers": {
  #      "Pi Agent": {
  #        "type": "custom",
  #        "command": "node",
  #        "args": ["C:\\Users\\<you>\\.pi-acp\\dist\\bin.js"],
  #        "env": {}
  #      }
  #    }

  # 5. Sign in once (the pi-acp launcher is a shell script, so call node directly)
  node "$env:USERPROFILE\.pi-acp\dist\bin.js" --terminal-login

Updating: git pull, then npm install and npm run build in the checkout.
Removing: delete the checkout and the "Pi Agent" entry from settings.json;
          npm uninstall -g @earendil-works/pi-coding-agent removes Pi.

Using WSL instead: run this installer inside WSL, and point Zed's "command" at
"wsl" with args ["-e", "pi-acp"] so launches happen in the Linux environment.
EOF
}

platform_is_windows() {
  if [ "${OS:-}" = "Windows_NT" ]; then
    return 0
  fi
  case $(uname -s 2>/dev/null || printf '') in
    MINGW* | MSYS* | CYGWIN*) return 0 ;;
  esac
  return 1
}

zed_settings_path() {
  if [ -n "$ZED_SETTINGS" ]; then
    printf '%s\n' "$ZED_SETTINGS"
    return 0
  fi
  for candidate in "$HOME/.config/zed/settings.json" "$HOME/.zed/settings.json"; do
    if [ -f "$candidate" ]; then
      printf '%s\n' "$candidate"
      return 0
    fi
  done
  return 1
}

# Add the Pi Agent entry to Zed's settings.json (JSONC). The file may be JSONC with
# trailing commas and comments, so this edits text instead of parsing/re-serializing:
# comments and formatting stay, the result is validated, and any failure restores
# the backup. Running it twice is a no-op.
configure_zed() {
  case $CONFIGURE_ZED in
    0 | no | false | off)
      say "Left client configuration alone (--no-configure)"
      return 0
      ;;
  esac
  settings=$(zed_settings_path) || {
    say "No Zed settings found; add the snippet below to your client by hand"
    return 0
  }
  launcher=$PREFIX/bin/pi-acp
  # Checked before asking: a configured client needs no question and no prompt.
  if grep -q '"Pi Agent"[[:space:]]*:' "$settings" 2>/dev/null; then
    ZED_CONFIGURED=1
    say "$settings already has a \"Pi Agent\" entry; left unchanged"
    return 0
  fi
  if [ "$DRY_RUN" -eq 1 ]; then
    say "would ask before adding \"Pi Agent\" (command: $launcher) to $settings"
    return 0
  fi
  case $CONFIGURE_ZED in
    1 | yes | true | on) ;;
    *)
      if ! ask_yes_no "Configure Zed to run pi-acp? Adds a \"Pi Agent\" entry to $settings (backup first)."; then
        say "Left $settings alone; pass --configure-zed to add it, or copy the snippet below"
        return 0
      fi
      ;;
  esac
  command -v node >/dev/null 2>&1 || {
    warn "node is required to edit $settings; add the snippet below by hand"
    return 0
  }
  result=$(node - "$settings" "$launcher" <<'NODE'
const fs = require("node:fs");

const [file, launcher] = process.argv.slice(2);
const original = fs.readFileSync(file, "utf8");

if (/"Pi Agent"\s*:/.test(original)) {
  console.log("already");
  process.exit(0);
}

const entry = `{ "type": "custom", "command": ${JSON.stringify(launcher)}, "args": [], "env": {} }`;
const lineIndent = (index) => {
  const start = original.lastIndexOf("\n", index) + 1;
  return /^[ \t]*/.exec(original.slice(start))[0];
};

let updated;
const keyIndex = original.search(/"agent_servers"\s*:/);
if (keyIndex >= 0) {
  const braceIndex = original.indexOf("{", keyIndex);
  if (braceIndex < 0) {
    console.error("agent_servers is not an object");
    process.exit(2);
  }
  const indent = `${lineIndent(keyIndex)}  `;
  const rest = original.slice(braceIndex + 1);
  if (/^[ \t\r\n]*\}/.test(rest)) {
    // Empty object: keep the closing brace where it is, no trailing comma.
    updated =
      original.slice(0, braceIndex + 1) +
      `\n${indent}"Pi Agent": ${entry}\n${lineIndent(keyIndex)}` +
      rest.replace(/^[ \t\r\n]+/, "");
  } else {
    updated =
      original.slice(0, braceIndex + 1) +
      `\n${indent}"Pi Agent": ${entry},` +
      rest;
  }
} else {
  const closeIndex = original.lastIndexOf("}");
  if (closeIndex < 0) {
    console.error("settings.json has no closing brace");
    process.exit(2);
  }
  const head = original.slice(0, closeIndex);
  const trimmed = head.replace(/\s+$/, "");
  const needsComma = !/[,{]$/.test(trimmed);
  const indent = `${lineIndent(closeIndex)}  `;
  updated =
    trimmed +
    (needsComma ? "," : "") +
    `\n${indent}"agent_servers": {\n` +
    `${indent}  "Pi Agent": ${entry}\n` +
    `${indent}}\n` +
    original.slice(closeIndex);
}

// Validate: drop comments and trailing commas, then parse.
const stripped = (() => {
  let out = "";
  for (let i = 0; i < updated.length; i += 1) {
    const c = updated[i];
    const n = updated[i + 1];
    if (c === '"') {
      let j = i + 1;
      out += c;
      while (j < updated.length) {
        const ch = updated[j];
        out += ch;
        if (ch === "\\") {
          out += updated[j + 1] ?? "";
          j += 2;
          continue;
        }
        j += 1;
        if (ch === '"') break;
      }
      i = j - 1;
      continue;
    }
    if (c === "/" && n === "/") {
      while (i < updated.length && updated[i] !== "\n") i += 1;
      out += "\n";
      continue;
    }
    if (c === "/" && n === "*") {
      i += 2;
      while (i < updated.length && !(updated[i] === "*" && updated[i + 1] === "/")) i += 1;
      i += 1;
      continue;
    }
    out += c;
  }
  return out.replace(/,(\s*[}\]])/g, "$1");
})();

try {
  JSON.parse(stripped);
} catch (error) {
  console.error(`result would not parse: ${error.message}`);
  process.exit(3);
}

const backup = `${file}.bak.${new Date().toISOString().replace(/[:.]/g, "-")}`;
fs.copyFileSync(file, backup);
fs.writeFileSync(file, updated);
console.log(`added ${backup}`);
NODE
) || {
    warn "could not update $settings; add the snippet below by hand"
    return 0
  }
  case $result in
    already*)
      ZED_CONFIGURED=1
      say "$settings already has a \"Pi Agent\" entry; left unchanged"
      ;;
    added*)
      ZED_CONFIGURED=1
      say "Added \"Pi Agent\" to $settings (backup: ${result#added })"
      ;;
    *) say "Zed configuration: $result" ;;
  esac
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

# What the user still has to do by hand: sign in once, and register the agent when
# the installer did not (or could not) do it.
print_next_steps() {
  if [ "$ZED_CONFIGURED" -eq 1 ]; then
    say ""
    say "Zed is configured: \"Pi Agent\" runs $PREFIX/bin/pi-acp."
    say "Restart Zed, or reload the window, to pick it up."
  else
    say ""
    say "Register the agent with your ACP client (Zed: settings.json):"
    cat <<EOF

  "agent_servers": {
    "Pi Agent": {
      "type": "custom",
      "command": "$PREFIX/bin/pi-acp",
      "args": [],
      "env": {}
    }
  }
EOF
    say ""
    say "The client picks the workspace; no cwd flag is needed."
  fi
  say ""
  say "Sign in once first: pi-acp --terminal-login   (or run pi and use /login)"
  say "Docs: https://$GITHUB_REPO"
}

uninstall() {
  launcher=$PREFIX/bin/pi-acp
  run rm -f "$launcher"
  say "Removed $launcher"
  say "If you no longer use it, remove the \"Pi Agent\" entry from your Zed settings.json"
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
    --configure-zed)
      CONFIGURE_ZED=1
      shift
      ;;
    --no-configure)
      CONFIGURE_ZED=0
      shift
      ;;
    --zed-settings)
      [ $# -ge 2 ] || die "--zed-settings requires a value"
      ZED_SETTINGS=$2
      shift 2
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
    --windows-steps)
      SHOW_WINDOWS_STEPS=1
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

if [ "$SHOW_WINDOWS_STEPS" -eq 1 ]; then
  windows_manual_steps
  exit 0
fi

if platform_is_windows; then
  windows_manual_steps >&2
  exit 1
fi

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
configure_zed
path_note
smoke_test
print_next_steps
