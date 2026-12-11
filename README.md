# pi-acp

A standalone [Pi](https://pi.dev) adapter that serves the **Agent Client Protocol** (ACP) on
stdio as `pi-acp`, so editors and ACP clients can drive the Pi coding agent.

It is not a separate agent: it loads the Pi SDK from the installation you already run and reuses
its models, credentials, sessions, extensions, skills, prompt templates, and MCP servers. A
session started in your editor can be resumed in the terminal with `pi --resume`, and the other
way around.

[中文说明](README.zh-CN.md)

<p align="center">
  <img src="docs/images/zed.webp" alt="pi-acp inside Zed" width="520">
</p>

A session in Zed's agent panel: streamed replies, the visible plan, an edit diff, approvals,
and the `ask` form, all rendered natively.

## Install

**1. Install Pi**

```bash
curl -fsSL https://pi.dev/install.sh | sh
```

**2. Install pi-acp**

```bash
npm install -g @wenzewoo/pi-acp
```

Needs Node >= 22.19. The package installs no copy of Pi; it loads the installation you already
run. `--pi-package-dir` (or `PI_ACP_PI_PACKAGE_DIR`) points it at a specific installation.

**3. Register it in Zed**

`~/.config/zed/settings.json`:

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

Sign in once, then pick **Pi Agent** in the agent panel:

```bash
pi-acp --terminal-login
```

Other ACP clients take the same entry. Updating is
`npm install -g @wenzewoo/pi-acp@latest`; removing is `npm uninstall -g @wenzewoo/pi-acp`.

### Windows

```powershell
powershell -c "irm https://pi.dev/install.ps1 | iex"
npm install -g @wenzewoo/pi-acp
```

Zed takes the same `Pi Agent` entry. If it cannot resolve `pi-acp` from `PATH`, use
`%APPDATA%\npm\pi-acp.cmd` as `command`. Under WSL, install inside WSL and set `command` to
`wsl` with args `["-e", "pi-acp"]`.

## Features

**Sessions** — new, load, resume, fork, list, delete, close. Text and thinking stream;
`session/cancel` stops a turn.

**Turn stats** — every settled turn ends with one italic line:
`◷ 5.3s · ↯ 164tok/s · ⇡ 55.6k (54.3k cached) ⇣ 301`. Ordinary Unicode, no Nerd Font needed.
`⇡` is the full prompt volume (uncached input plus cache reads and writes); cache reads and
writes are broken out in parentheses. Speed is output tokens over decode time, from the first
streamed token to the message end, so time-to-first-token and tool calls do not dilute it. Thought
tokens, cost and the stop reason stay out of the transcript and ride in `_meta.pi`.

**Tool calls** — ACP kinds, titles, file locations, structured diffs, image results, execution
output. Card titles drop a leading `cd <cwd> &&`, show paths relative to the session, and name the
directory a search covers.

**Approvals** — `bash`, `write`, `edit` and `powershell` ask through `session/request_permission`
before running, as native allow/deny buttons. `write`/`edit` prompts carry the diff the call would
apply. Rules live in `approvals.json`; see [Approvals](#approvals).

**The `ask` tool** — the model can question you, with a single-select form plus a "Your own
answer" field when the client supports elicitation, and buttons otherwise. Dismissing it cancels
the turn instead of handing back a guessable result.

**Plans** — the `plan` tool is registered by default, ACP `plan` updates are sent when the client
declares the capability, and `session/load` restores the checklist.

**Session titles** — the first user message names the session immediately, then one small
completion rewrites it into a 3-6 word summary once the first turn settles.

**Slash commands** — the adapter's own `/status`, `/compact`, `/session`, `/export`, `/command`,
plus your prompt templates, one command per skill (`/skills:<name> [instructions]`), and one per
subagent (`/subagent:<name> <task>`), so the command menu doubles as the skill menu.

**Subagents** — the `subagent` tool runs tasks in agents with their own context window, tool set
and system prompt; `tasks: [...]` runs several in parallel. Clients that advertise
`clientCapabilities.subagents` (Zed does) see each child as a session with its own title, state and
usage. Agents are markdown files in `<agent dir>/agents/*.md` and `.pi/agents/*.md`.

**Delegation** — the client's filesystem (`fs/read_text_file`, `fs/write_text_file`) and terminal
(`terminal/create`, `output`, `wait_for_exit`, `kill`, `release`). `--no-delegation` keeps
everything local.

**MCP** — stdio and Streamable HTTP; client `mcpServers` are registered with Pi's MCP extension.

**Usage** — `usage_update` during a turn and again when it settles, plus usage in the prompt
response.

**Also** — standard ACP `systemPrompt` (`append` / `override`), auth via API key, OAuth, terminal
login or gateway, compaction and retry notices, additional workspace roots through
`additionalDirectories`, and `_pi/*` extension methods.

## Command line

```bash
pi-acp                     # serve ACP on stdio
pi-acp --version
pi-acp --terminal-login    # Pi login flow
pi-acp --help
```

Every option has an environment variable:

| Option | Environment | Meaning |
| --- | --- | --- |
| `--agent-dir <path>` | `PI_CODING_AGENT_DIR` | Pi config dir, default `~/.pi/agent` |
| `--model <provider/id>` | `PI_ACP_MODEL` | Model for new sessions |
| `--pi-package-dir <path>` | `PI_ACP_PI_PACKAGE_DIR` | Pi installation to load |
| `--session-dir <path>` | `PI_ACP_SESSION_DIR` | Session storage directory |
| `--trust-projects` | `PI_ACP_TRUST_PROJECTS=1` | Load project `.pi/` resources |
| `--no-delegation` | `PI_ACP_DELEGATION=0` | Do not use client fs/terminal capabilities |
| `--no-subagents` | `PI_ACP_SUBAGENTS=0` | Do not register the `subagent` tool |
| `--no-approvals` | `PI_ACP_APPROVALS=0` | Turn approvals off |

`PI_ACP_DEBUG=1` writes verbose diagnostics to stderr. stdout carries ACP only.

## Approvals

The `Approvals` session config option picks the mode:

| Mode | Behavior |
| --- | --- |
| `Policy` (default) | Decide from `approvals.json` |
| `YOLO` | Run everything without asking or denying |
| `Read-only` | Deny `bash`/`powershell`/`write`/`edit` and `mcp__*`, allow the rest; `deny` rules still apply |

The policy file is `<agent dir>/approvals.json` (default `~/.pi/agent/approvals.json`). Rules are
evaluated in file order and the first match wins, so put `deny` first:

```json
{
  "version": 1,
  "default": "ask",
  "rules": [
    { "tool": "bash", "command": "\\brm\\s+-rf?\\b", "action": "deny", "reason": "recursive delete" },
    { "tool": "write|edit", "path": "**/.env*", "action": "deny", "reason": "secrets file" },
    { "tool": "read|grep|find|ls", "action": "allow" },
    { "tool": "bash", "action": "ask" }
  ]
}
```

| Field | Meaning |
| --- | --- |
| `tool` | Tool name, `*`/`?` glob, `\|` means or; omitted matches every tool |
| `command` | Regex for `bash`/`powershell`, against the raw command |
| `path` | Glob (`*` stays in one directory, `**` crosses), against absolute and cwd-relative paths |
| `input` | Regex against `JSON.stringify(input)` |
| `action` | `allow`, `ask`, or `deny` |
| `reason` | Message handed back to the model on `deny` |

Edits take effect without restarting the session (mtime cache). Invalid JSON drops the whole file
and falls back to asking. `"default": "deny"` is allowlist mode. When nothing matches and there is
no `default`, `bash`/`write`/`edit`/`powershell` ask and everything else runs.

## Limitations

- ACP stable v1 only; ACP v2 is still a preview.
- No audio prompts.
- No MCP SSE transport (deprecated by the MCP spec); stdio and Streamable HTTP only.
- Pi core does not create ACP sub-sessions, so `subagent_update` is never sent. Third-party
  subagent extensions that publish on the Pi event bus are forwarded as `_meta` extension events.
- `Read-only` is a tool-level restriction, not an OS sandbox. Only open projects you trust.

## Credits

The ACP engine is adapted from the Apache-2.0 licensed
[@openma/pi-acp](https://github.com/openma-ai/pi-acp). See `NOTICE` and `LICENSE`.
