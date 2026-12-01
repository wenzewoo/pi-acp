# pi-acp

A [Pi](https://pi.dev) plugin that serves the **Agent Client Protocol** (ACP) on stdio as
`pi acp`, so editors and ACP clients can drive the Pi coding agent.

This is not a separate agent process. The plugin creates sessions inside the running Pi
process through the Pi SDK and reuses the models, credentials, sessions, extensions, skills,
prompt templates, and MCP servers under the Pi config directory. Sessions started in your
editor can be resumed in the terminal with `pi --resume`, and the other way around.

[中文说明](README.zh-CN.md)

## Install

```bash
curl -fsSL https://raw.githubusercontent.com/wenzewoo/pi-acp/main/install.sh | sh
```

The installer verifies Node and Pi, installs the plugin, and puts a small `pi` wrapper first
on `PATH` so that `pi acp` starts the ACP server while every other `pi` invocation is passed
through to the real Pi binary. Existing wrappers are backed up, and `--uninstall` restores
them.

Other ways to install:

```bash
# npm (installs the plugin only)
npm install -g @wenzewoo/pi-acp

# Pi package manager
pi install npm:@wenzewoo/pi-acp
pi install git:github.com/wenzewoo/pi-acp@v0.1.0
```

`pi install` alone gives you the plugin but not the `pi acp` subcommand: Pi's extension API
cannot register CLI subcommands, so the subcommand needs the wrapper. Run
`install.sh --wrapper-only` to add the wrapper to an existing installation.

The plugin is discovered automatically when it lives in `~/.pi/agent/extensions/pi-acp`.
Point `install.sh --dir <path>` elsewhere and add that path to your Pi `extensions`
settings if you prefer a different location.

## Quick start

```bash
pi                       # run /login once, or:
pi acp --terminal-login  # run the Pi login flow from the terminal
```

Then register the agent in your ACP client. For Zed (`settings.json`):

```json
{
  "agent_servers": {
    "pi": {
      "type": "custom",
      "command": "pi",
      "args": ["acp"],
      "env": {}
    }
  }
}
```

Other clients use the same command and args. The workspace comes from the client's
`session/new` or `session/load` `cwd`, not from the directory the process was started in.

## Why a launcher script

Pi's extension API can register tools, `/` commands, CLI flags, and event handlers, but not
CLI subcommands. The plugin therefore ships a small launcher, `bin/pi-acp-launch.sh`: it
starts the normal `pi` binary in RPC mode with only this plugin loaded, and the plugin's
extension factory takes over stdio before Pi enters its TUI or RPC loop.

`acp` is a thin alias for that launcher. The plugin also registers an `--acp` flag, so the
same server can be started without the wrapper:

```bash
PI_ACP_SERVER=1 pi --mode rpc --no-session --no-extensions \
  -e ~/.pi/agent/extensions/pi-acp/src/extension.ts --acp
```

## Command line

```bash
pi acp                     # serve ACP on stdio
pi acp --help
pi acp --version
pi acp --terminal-login    # Pi login flow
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

`PI_ACP_DEBUG=1` writes verbose diagnostics to stderr. stdout carries ACP only.

## Features

- Initialization and capability negotiation, protocol version 1
- Auth: API key, OAuth, terminal login, gateway; `authenticate` and `logout`
- Sessions: `session/new`, `session/load`, `session/resume`, `session/fork`, `session/list`,
  `session/delete`, `session/close`
- Full prompt lifecycle, streamed text and thinking, `session/cancel`
- Tool calls: ACP kinds, titles, file locations, structured diffs, image results, execution output
- Client filesystem delegation: `fs/read_text_file`, `fs/write_text_file`
- Client terminal delegation: `terminal/create`, `terminal/output`, `terminal/wait_for_exit`,
  `terminal/kill`, `terminal/release`
- Permissions and elicitation: `session/request_permission`, `elicitation/create`
  - Approvals: `bash`/`write`/`edit`/`powershell` ask through `session/request_permission`
    before running, rendered as native allow/deny buttons; disable with `--no-approvals` or
    `PI_ACP_APPROVALS=0`
  - `ask` tool: the model can question the user, with option forms when the client supports
    elicitation and `request_permission` otherwise
- Session config options: model, thinking, auto-compaction, approval policy
- Plans: the `plan` tool is registered by default; ACP `plan` updates are sent unless the
  client rejects them; `session/load` restores the plan
- Session titles: the first user message names the session (truncated to 60 characters),
  emitted as `session_info_update` and stored as the Pi session name; `/name` overrides it and
  `session/load` replays it
- Standard ACP `systemPrompt` (`append` / `override`) plus the legacy `_meta.systemPrompt`
- Slash commands: adapter commands, prompt templates, skill commands, extension commands
- MCP: stdio and Streamable HTTP; client `mcpServers` are registered with Pi's MCP extension
- Usage: per-turn `usage_update` and usage in the prompt response
- Compaction, retry notices, session info, available commands, config option updates
- Extra workspace roots through `additionalDirectories`
- Extension methods under `_pi/*` and `_session/steering`

## Approvals and questions

Pi has no built-in approval policy, so the adapter does not rely on the kernel: the
`acp-approvals` inline extension decides allow, ask, or deny at `tool_call` time and uses
`session/request_permission` for the native buttons. Choices are "Allow once", "Always allow
this session", and "Reject"; the last two write to a session allowlist and to the blocked call
respectively.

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

The `ask` tool lets the model question the user: with `options` it prefers a single-select
form elicitation and falls back to `request_permission` (buttons are the options); without
`options` it needs elicitation free text and returns an explanation instead of hanging when
the client does not support it.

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
./install.sh --help
```

Run the standalone entry point while debugging:

```bash
PI_ACP_PI_PACKAGE_DIR="$HOME/.pi/agent/install/releases/$(cat "$HOME/.pi/agent/install/current-version")/node_modules/@earendil-works/pi-coding-agent" \
  node dist/bin.js
```

`npm test` runs the type checker, the formatter, and the build; CI does the same on Linux and
macOS.

## Credits

The ACP engine is adapted from the Apache-2.0 licensed
[@openma/pi-acp](https://github.com/openma-ai/pi-acp) and turned into a Pi plugin with plans,
standard `systemPrompt`, gated notifications and compaction, and the `pi acp` integration.
See `NOTICE` and `LICENSE`.
