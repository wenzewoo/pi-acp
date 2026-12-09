# pi-acp

A standalone [Pi](https://pi.dev) adapter that serves the **Agent Client Protocol** (ACP) on
stdio as `pi-acp`, so editors and ACP clients can drive the Pi coding agent.

Run it as `pi-acp`. It is not a separate agent: the adapter loads the Pi SDK from your
installed Pi and reuses the models, credentials, sessions, extensions, skills, prompt
templates, and MCP servers under the Pi config directory. Sessions started in your editor can
be resumed in the terminal with `pi --resume`, and the other way around.

[中文说明](README.zh-CN.md)

<p align="center">
  <img src="docs/images/zed.webp" alt="pi-acp inside Zed" width="520">
</p>

A session in Zed's agent panel: streamed replies, the visible plan, an edit diff, approvals,
and the `ask` form, all rendered natively.

## Install

> **Transitional install path.** `@wenzewoo/pi-acp` is not published yet, so there is no npm
> one-liner and no prebuilt package. `install-dev.sh` downloads the source, installs the build
> toolchain, and builds `dist/` on your machine. Once the package is published,
> `npm install -g @wenzewoo/pi-acp` becomes the normal install path.

```bash
git clone --depth 1 https://github.com/wenzewoo/pi-acp.git ~/.pi/agent/extensions/pi-acp
~/.pi/agent/extensions/pi-acp/install-dev.sh
```

The installer works on the checkout it lives in: it verifies Node, installs the dependencies
including the build toolchain, builds `dist/`, and puts `pi-acp` in `~/.local/bin`. It never
clones or updates anything, and it never wraps or replaces the `pi` command. When no Pi
installation is found it runs the official installer from `https://pi.dev/install.sh` (no TTY
needed — it continues with its defaults); pass `--no-pi` to skip that step and install Pi
yourself. The checkout lives under `extensions/`, but pi-acp is not a Pi extension: Pi does not
load it.

`pi-acp` needs Node >= 22.19 and a Pi installation. A Pi installed by the official installer
(`~/.local/bin/pi` → `~/.pi/agent/install/releases/<version>/`) is detected automatically, as is
one in your project's `node_modules` or on `PATH`. `--pi-package-dir` (or
`PI_ACP_PI_PACKAGE_DIR`) points it at a specific installation.

`install-dev.sh --uninstall` removes only the launcher; the checkout stays where it is. Neither
`--uninstall` nor anything else removes Pi itself.
`--prefix <path>` moves the launcher out of `~/.local/bin`, and `--agent-dir <path>` points it at a
different Pi config directory. Updating is `git pull` followed by running the script again.

The installer also offers to register the agent for you: when it finds Zed's `settings.json`
(`~/.config/zed/settings.json`, or `--zed-settings <path>`) it asks first, then adds a `Pi Agent`
entry pointing at the launcher, keeping your comments, formatting and trailing commas intact and
writing a timestamped backup. The answer defaults to no, and with no terminal it asks nothing at
all. An existing `Pi Agent` entry is left untouched, so re-running is safe. `--configure-zed`
answers yes in advance, `--no-configure` skips the question, and other ACP clients get the snippet
printed instead.

### Windows

`install-dev.sh` is a POSIX shell script for **macOS and Linux**; it exits with instructions on
Windows (Git Bash, MSYS and Cygwin included). `./install-dev.sh --windows-steps` prints the same
page anywhere. On Windows, in PowerShell:

```powershell
winget install OpenJS.NodeJS.LTS                                  # Node >= 22.19
npm install -g @earendil-works/pi-coding-agent@^1                  # Pi (pi.dev's installer is POSIX)
git clone --depth 1 https://github.com/wenzewoo/pi-acp.git "$env:USERPROFILE\.pi\agent\extensions\pi-acp"
cd "$env:USERPROFILE\.pi\agent\extensions\pi-acp"
npm install
npm run build
```

Then register it in `%USERPROFILE%\.config\zed\settings.json`. The `pi-acp` launcher is a shell
script, so point Zed at `node` running the built entry point:

```json
{
  "agent_servers": {
    "Pi Agent": {
      "type": "custom",
      "command": "node",
      "args": ["C:\\Users\\<you>\\.pi\\agent\\extensions\\pi-acp\\dist\\bin.js"],
      "env": {}
    }
  }
}
```

Sign in once with `node "$env:USERPROFILE\.pi\agent\extensions\pi-acp\dist\bin.js" --terminal-login`.
Updating is `git pull` followed by `npm install` and `npm run build`; removing is deleting the
checkout and the `Pi Agent` entry. Under WSL, run this installer inside WSL instead and set Zed's `command` to `wsl`
with args `["-e", "pi-acp"]`.

## Quick start

```bash
pi-acp --version
pi                        # run /login once, or:
pi-acp --terminal-login   # run the Pi login flow from the terminal
```

The installer already registers the agent with Zed. For another client, or to set it up by hand
(Zed `settings.json`):

```json
{
  "agent_servers": {
    "Pi Agent": {
      "type": "custom",
      "command": "pi-acp",
      "args": [],
      "env": {}
    }
  }
}
```

Other clients use the same command with no args. The workspace comes from the client's
`session/new` or `session/load` `cwd`, not from the directory the process was started in.

## How it runs

`bin/pi-acp` is a small shell launcher. It finds your Pi installation (managed install next
to the agent dir, a project dependency, the package behind `pi` on `PATH`, or the npm global
root), exports `PI_ACP_PI_PACKAGE_DIR`, and starts the adapter with Node. The adapter then
loads that exact `@earendil-works/pi-coding-agent` and serves ACP on stdin/stdout.

The `pi` command is not involved, so the adapter can be updated independently of Pi and a Pi
self-update cannot replace the launcher.

## Command line

```bash
pi-acp                     # serve ACP on stdio
pi-acp --help
pi-acp --version
pi-acp --terminal-login    # Pi login flow
```

Every option also has an environment variable:

| Option | Environment | Meaning |
| --- | --- | --- |
| `--agent-dir <path>` | `PI_CODING_AGENT_DIR` | Pi config dir, default `~/.pi/agent` |
| `--model <provider/id>` | `PI_ACP_MODEL` | Model for new sessions |
| `--pi-package-dir <path>` | `PI_ACP_PI_PACKAGE_DIR` | Pi installation to load |
| `--session-dir <path>` | `PI_ACP_SESSION_DIR` | Session storage directory |
| `--trust-projects` | `PI_ACP_TRUST_PROJECTS=1` | Load project `.pi/` resources |
| `--no-delegation` | `PI_ACP_DELEGATION=0` | Do not use client fs/terminal capabilities |
| `--no-subagents` | `PI_ACP_SUBAGENTS=0` | Do not register the `subagent` tool |

`PI_ACP_DEBUG=1` writes verbose diagnostics to stderr. stdout carries ACP only.

## Features

- Initialization and capability negotiation, protocol version 1
- Auth: API key, OAuth, terminal login, gateway; `authenticate` and `logout`
- Sessions: `session/new`, `session/load`, `session/resume`, `session/fork`, `session/list`,
  `session/delete`, `session/close`
- Full prompt lifecycle, streamed text and thinking, `session/cancel`
- Turn stats: each settled turn ends with one italic line appended to the assistant message
  — `◷ 5.3s · ↯ 164tok/s · ⇡ 132 (54.3k cached) ⇣ 301` — clock, bolt and dashed up/down arrows
  drawn from ordinary Unicode symbols, so no Nerd Font or private-use glyph is needed and the cached
  count keeps its word. The line is italic and sits after a blank line, so it reads as
  metadata instead of assistant prose. Speed is output tokens over assistant
  streaming time only, so tool calls do not dilute it.
  Thought tokens and the stop reason stay out of the line and only ride in `_meta.pi`
  (`durationMs`, `generationMs`, `tokensPerSecond`,
  `tokens{input,output,cachedRead,cachedWrite,thought,total}`, `costUsd`, `stopReason`); a
  settle-time `usage_update` refreshes the client's own context/cost indicator. None of it is
  written to the session file or sent to the model, and `session/load` does not replay it
- Tool calls: ACP kinds, titles, file locations, structured diffs, image results, execution output;
a card title drops a leading `cd <session cwd> &&` (or `;` in PowerShell), shows a file inside the
session relative to it, names the directory a search covers and the path argument of an MCP or
extension tool, while `rawInput` and `locations` keep the originals
- Client filesystem delegation: `fs/read_text_file`, `fs/write_text_file`
- Client terminal delegation: `terminal/create`, `terminal/output`, `terminal/wait_for_exit`,
  `terminal/kill`, `terminal/release`
- Permissions and elicitation: `session/request_permission`, `elicitation/create`
  - Approvals: `bash`/`write`/`edit`/`powershell` ask through `session/request_permission`
    before running, rendered as native allow/deny buttons; `write`/`edit` prompts carry the diff
    the call would apply; disable with `--no-approvals` or `PI_ACP_APPROVALS=0`
  - `ask` tool: the model can question the user, with option forms when the client supports
    elicitation and `request_permission` otherwise
- Session config options: model, thinking, approval policy
- Plans: the `plan` tool is registered by default; ACP `plan` updates are sent unless the
  client rejects them; `session/load` restores the plan
- Session titles: the first user message names the session immediately, truncated as a
  placeholder, then a single small completion on the session's own model rewrites it into a
  3-6 word summary once the first turn settles. Both go out as `session_info_update` and are
  stored as the Pi session name, which `session/load` replays; a name the client or pi set in the
  meantime wins, and a failed summary keeps the placeholder
- Standard ACP `systemPrompt` (`append` / `override`) plus the legacy `_meta.systemPrompt`
- Slash commands: the adapter's own commands — `/status`, `/compact`, `/session`, `/export`,
  `/command` — plus your own prompt templates (`<agent dir>/prompts/*.md`,
  `<project>/.pi/prompts/*.md`), one flat command per skill, `/skills:<name> [instructions]`, and
  one `/subagent:<name> <task>` per subagent at the end of the list, so the command list itself is
  the skill menu. Commands injected by extensions, resources shipped
  by packages, and pi's other native commands stay with Pi and are not advertised (typing
  `/skill:<name>` still works)
- Subagents: the `subagent` tool runs tasks in agents with their own context window, tool set and
  system prompt; `tasks: [...]` runs several in parallel. Clients that advertise
  `clientCapabilities.subagents` (Zed does) see each child as a session with `subagent_update`
  state, its own title, `requires_action` while an approval is pending and `idle` with its usage;
  other clients get the answer as the tool result. Agents are markdown files with frontmatter in
  `<agent dir>/agents/*.md`, plus `.pi/agents/*.md` for a trusted project; `--no-subagents`
  removes the tool. ACP has no toolbar surface, so each agent is also published as the slash
  command `/subagent:<name> <task>`, which runs that one child directly without a parent model
  turn — the manual entry point in the client's command menu
- MCP: stdio and Streamable HTTP; client `mcpServers` are registered with Pi's MCP extension
- Usage: `usage_update` during a turn (context) and again when it settles (context + cumulative
  session cost), plus usage in the prompt response
- Compaction, retry notices, session info, available commands, config option updates
- Extra workspace roots through `additionalDirectories`
- Extension methods under `_pi/*` and `_session/steering`

## Approvals and questions

Pi has no built-in approval policy, so the adapter does not rely on the kernel: the
`acp-approvals` inline extension decides allow, ask, or deny at `tool_call` time and uses
`session/request_permission` for the native buttons. Choices are "Allow once", "Always allow
this session", and "Reject"; the last two write to a session allowlist and to the blocked call
respectively. An `edit` or `write` prompt carries the diff it would apply, replayed from the tool
input against the current file before anything runs, so the change is reviewable while the
buttons are still on screen; a change that cannot be replayed exactly shows the path only.

### Approval modes (config option `Approvals`)

| Mode | Behavior |
| --- | --- |
| `Policy` (default) | Decide entirely from `approvals.json` |
| `YOLO` | Run everything without asking or denying; `approvals.json` is ignored |
| `Read-only` | Deny `bash`/`powershell`/`write`/`edit` and `mcp__*`, allow everything else; `deny` rules in `approvals.json` still apply |

- The approval mode is stored in a Pi session custom entry and restored by `session/load`.
- `--no-approvals` / `PI_ACP_APPROVALS=0` turns approvals off entirely and hides the dropdown.

### `approvals.json`

The policy file is `<agent dir>/approvals.json` (default `~/.pi/agent/approvals.json`):

```json
{
  "version": 1,
  "default": "ask",
  "rules": [
    { "tool": "bash", "command": "\\brm\\s+-rf?\\b", "action": "deny", "reason": "recursive delete" },
    { "tool": "write|edit", "path": "**/.env*", "action": "deny", "reason": "secrets file" },
    { "tool": "bash", "command": "^\\s*git (status|diff|log)\\b", "action": "allow" },
    { "tool": "write|edit", "path": "src/**", "action": "allow" },
    { "tool": "read|grep|find|ls", "action": "allow" },
    { "tool": "mcp__github__*", "action": "ask" },
    { "tool": "bash", "action": "ask" }
  ]
}
```

Rule fields:

| Field | Meaning |
| --- | --- |
| `tool` | Tool name, `*`/`?` glob, `\|` means or (arrays work too); omitted matches every tool |
| `command` | Regex for `bash`/`powershell`, matched against the raw command string |
| `path` | Glob (`*` stays in one directory, `**` crosses), matched against absolute and cwd-relative paths |
| `input` | Regex matched against `JSON.stringify(input)` for parameters the fields above cannot reach |
| `action` | `allow` runs it, `ask` prompts, `deny` blocks |
| `reason` | Message handed back to the model on `deny` |

- Rules are evaluated in file order and the first match wins, so put `deny` first.
- When nothing matches, `default` decides; without it the old behavior applies (`bash`,
  `write`, `edit`, `powershell` ask, everything else runs).
- `"default": "deny"` is allowlist mode.
- Tools the user allowed for the session are not asked again while they resolve to `ask`;
  `deny` always applies.
- The file is read with an mtime cache, so edits take effect without restarting the session.
- Invalid JSON or invalid rules drop the whole file (no partial trust), fall back to asking,
  and report the reason in session diagnostics.
- `--no-approvals` / `PI_ACP_APPROVALS=0` disables approvals and ignores the policy file.
- The plugin never writes this file; "Always allow" lives in session memory only.

The `ask` tool lets the model question the user. With `options` it prefers a single-select
form elicitation plus a "Your own answer" text field, so the options are a shortcut rather
than a closed set, and falls back to `request_permission` (buttons are the options plus
"Other (type your own answer)", which returns an instruction to re-ask without options).
Without `options` it needs elicitation free text and returns an explanation instead of
hanging when the client does not support it. Dismissing the prompt is a cancel, not an
answer: the turn ends with `stopReason: "cancelled"` instead of handing the model a result it
could guess past.

## How plans work

Pi core has no plan state. The plugin registers a `plan` tool so the model can submit a full
step list with statuses in one call, and persists the state in the Pi session.

The tool is registered by default regardless of client capabilities; only an explicit
`plan: false` from the client turns it off. ACP `plan` session updates are sent only when the
client declares the `plan` capability, so a client that does not understand the update cannot
break the whole `session/update` channel.

## Limitations

- ACP stable v1 only; ACP v2 is still a preview.
- No audio prompts (`audio: false` during initialization).
- No MCP SSE transport (deprecated by the MCP spec); stdio and Streamable HTTP are available.
- Pi core does not create ACP sub-sessions, so `subagent_update` is never sent. Third-party
  subagent extensions that publish on the Pi event bus are forwarded as `_meta` extension
  events for clients to map as they see fit.
- The `readonly` approval mode is a tool-level restriction, not an OS sandbox; still only open
  projects you trust.

## Development

```bash
npm install
npm run typecheck
npm run build
./install-dev.sh --help
```

Run the launcher directly while debugging:

```bash
./bin/pi-acp --version
./bin/pi-acp
```

`npm test` runs the type checker, the formatter, and the build; CI does the same on Linux and
macOS.

## Credits

The ACP engine is adapted from the Apache-2.0 licensed
[@openma/pi-acp](https://github.com/openma-ai/pi-acp) and turned into a Pi adapter with plans,
standard `systemPrompt`, gated notifications and compaction, and the standalone `pi-acp`
launcher. See `NOTICE` and `LICENSE`.
