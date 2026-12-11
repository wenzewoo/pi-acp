# Changelog

All notable changes to this project are documented here. Pi reads this file to show package
updates, so keep the version headings in the `## [x.y.z]` form.

## [0.3.6]

- Use `powershell` by default on Windows and `bash` on Linux/macOS in main sessions,
  subagents without an explicit tool allowlist, and delegated client terminals

## [0.3.5]

- Turn stats now match the TUI extension's definition. `⇡` is the prompt of the turn's last model
  request — the context the turn ended on — with cached tokens in parentheses; it is no longer the
  sum over every request (which could exceed the window) or the window meter. `⇣` is all output
  generated in the turn, and speed is output over assistant message streaming time, so tool
  execution does not dilute it. Billed totals, the last request's cache split and context-window
  occupancy stay in `_meta.pi` as `tokens.prompt`, `lastPrompt` and `context`

## [0.3.4]

- Turn stats are now arithmetically exact at their rounding boundaries: `119.5s` prints `2m`
  instead of `1m60s`, `999,950` tokens print `1M` instead of `1000k`, and a zero-length turn
  prints `0ms` instead of `1ms`. `⇡` is the full prompt volume (uncached input plus cache reads
  and writes, matching pi's own session view) with cache reads and writes broken out, so it is no
  longer possible to read `132 (54.3k cached)` as a 132-token prompt; `_meta.pi` carries the same
  total as `tokens.prompt`. Speed is output tokens over
  decode time — the first streamed token to the message end — so time-to-first-token no longer
  lowers it; `_meta.pi` carries `decodeMs` next to `tokensPerSecond` for auditability. A reported
  reasoning count of 0 is kept distinct from a provider that reports none, and a failed turn no
  longer claims `stopReason: "end_turn"` in `_meta.pi`

## [0.3.3]

- Fixed `pi-acp` failing to start on Windows with "the Pi installation at
  `$basedir/node_modules/@earendil-works/pi-coding-agent` has no readable version in package.json".
  npm installs the `pi` shims as plain files there rather than as the POSIX symlink into the
  package, so `realpath` cannot resolve them and the path has to come from the shim text. Only
  cmd's `%~dp0` was expanded; sh and PowerShell shims name the directory `$basedir`, and that
  literal was taken as a package directory

## [0.3.2]

- Every tool card now reads `<human-readable tool name> <subject>` and nothing else: `Web Search
  '今天的新闻'`, `Ask 'Which database?'`, `exa web_search_exa 'q'`. Custom tools use their
  `ToolDefinition.label` instead of the internal name (`websearch`); pi keeps `label` out of
  `ToolInfo`, so the lookup goes through `AgentSession.getToolDefinition()`, and history replay uses
  the same lookup so reconnecting does not rename cards. A web tool without a `url` argument is
  classed as a search instead of a fetch. Subagent cards follow the same shape instead of naming
  agents as the tool (`Subagent reviewer, tester`, `Subagent reviewer 'check the diff'`), and the
  dead `delegate` case is gone
- Shell cards flatten multi-line commands onto one line (`set -e ; cd /tmp ; cp a b`) instead of
  showing only the first line. Long commands keep 200 characters from both ends
  (`uv run … --cov-report=term-missing`), because the decisive flags sit at the end and a head-only
  cut dropped them
- The echoed command in the display terminal is no longer reduced to its first line: multi-line
  scripts are echoed whole (up to 4000 characters)
- A card title drops any leading `cd <dir>` step, not only one naming the session directory, and
  the card header now shows the directory the command moves into. Previously `cd
  extensions/pi-acp && npm test` kept the `cd` in the title and the header still said
  `/Users/…/.pi/agent`. The approval prompt keeps the command untouched, since it must not hide
  what will run
- A shell card no longer registers its display terminal while the command is still streaming: the
  header was frozen at the session directory before the arguments arrived

## [0.3.1]

- `pi-acp` now greets on startup instead of hanging silently: one stderr line with the adapter
  version, the Pi version it loaded and where it came from, and — when stdin is a terminal — a
  note that it is waiting for an ACP client. stdout stays protocol-only

- Fixed the npm install running on no Pi at all: `ownPeerPackageDir` used to walk up from the
  package and treat the Pi in the shared `node_modules` — the global prefix you installed into, or a
  project root — as the peer dependency npm had installed automatically, so `path` and `global`
  candidates were both rejected and `pi-acp` exited with "could not find a
  @earendil-works/pi-coding-agent installation". Only a copy inside this package's own
  `node_modules` counts as the auto-installed peer now
- The shell launcher is gone: the npm `bin` (`dist/bin.js`) is the only entry point. `bin/pi-acp`
  resolved node and Pi for itself, which npm installs never reach, and `install-dev.sh` was only a
  wrapper around it; both are removed together with the instructions that mentioned them. A client
  that launches the agent from a desktop icon has a minimal `PATH` and must be given one that
  contains `node`

## [0.3.0]

- Published to npm as `@wenzewoo/pi-acp`. `npm install -g @wenzewoo/pi-acp` replaces
  `install-dev.sh` as the install path; the script stays for building from a checkout

- Shell tool calls echo their command into the display terminal before any output, so a silent
  script (`python3 - <<'EOF' ... EOF`) no longer leaves the card's terminal pane blank and looking
  stuck. Control characters in the command are flattened before it reaches the pane

- Restored the `plan` tool and ACP `plan` session updates, which an earlier change removed. The
  adapter registers the tool by default, sends `plan` updates unless the client rejects them, and
  `session/load` restores the stored checklist

- `ask` with `options` no longer offers a closed choice: the elicitation form now carries a
  "Your own answer" text field next to the options, and typed text wins over the selection. The
  `request_permission` fallback gains an "Other (type your own answer)" button that returns an
  instruction to re-ask without options, since buttons cannot carry typed input

- The installer is now `install-dev.sh` and no longer clones or updates the repository: it
  installs the checkout it lives in, from source. Clone to `~/.pi/agent/extensions/pi-acp` first,
  then run the script. It installs the build toolchain and runs `npm run build`, so the launcher
  can load `dist/`. `--dir`, `--ref` and `--purge` are gone; `--uninstall` removes only the
  launcher, and updating is `git pull` followed by re-running the script

- Cancelling an `ask` question now ends the turn with `stopReason: "cancelled"` instead of
  returning "The user cancelled the question" to the model, which used to keep going and could
  guess or ask again. Dismissing a main-session question cancels that session's turn; dismissing
  a subagent's question aborts only that child. Clients that cannot ask free-text questions still
  get the explanation result, since that is a capability gap and not a user decision

- Turn stats: each settled turn ends with one italic line appended to the assistant message
  — `◷ 5.3s · ↯ 164tok/s · ⇡ 132 (54.3k cached) ⇣ 301` — clock, bolt and dashed up/down arrows
  from ordinary Unicode symbols instead of Nerd Font glyphs, so no font is required and cached tokens
  keep their word. The line is italic and sits after a blank line, so it reads as metadata
  instead of assistant prose. Speed is output tokens over assistant
  streaming time only, so tool execution does not dilute it.
  Thought tokens and the stop reason stay out of the line and only ride in `_meta.pi`, and a
  settle-time `usage_update` refreshes the client's context/cost indicator with the
  session's cumulative cost — the protocol defines that field as cumulative, while the per-message
  `usage_update` used to carry one message's cost. Display-only: nothing is written to the pi session
  file, the model never sees it, and `session/load` does not replay it

- Subagents: the model can call a new `subagent` tool to run tasks in child `AgentSession`s
  with their own context window, tool allowlist, model and appended system prompt. A call passes
  either `agent` + `task` or `tasks: [...]`, which runs up to 8 children with 4 in flight, so one
  call can show several children at once. Every subagent is also published as the slash command
  `/subagent:<name> <task>`, which runs that child directly without a parent model turn — ACP has
  no toolbar surface, so the command list is the manual entry point. Agents are
  markdown files with `name` / `description` frontmatter in `<agent dir>/agents/*.md`, plus
  `.pi/agents/*.md` for a trusted project. Clients that advertise
  `clientCapabilities.subagents` (Zed 1.31 does) get the child announced with `subagent_update`
  — title, description, `running`, `requires_action` while an approval is pending, and `idle`
  with the child's usage — followed by the child's own `session/update` frames on the child
  session id. Other clients simply get the child's answer as the tool result. A child inherits
  the parent's approval policy and workspace boundary, writes its transcript to its own session
  file with an `acp.subagent` marker, and never widens the parent's "always allow" set. Turn it
  off with `--no-subagents` / `PI_ACP_SUBAGENTS=0`
- `install.sh` offers to register the agent with Zed, and asks first: the question appears only
  when `settings.json` exists and has no `Pi Agent` entry, the answer defaults to no, and without a
  terminal it asks nothing. On yes it adds the entry pointing at the absolute launcher path, editing
  the JSONC text so comments, formatting and trailing commas survive, validating the result and
  restoring a timestamped backup on failure. An existing entry is left alone, so re-running is a
  no-op; `--configure-zed` answers yes in advance, `--no-configure` skips the question, and
  `--zed-settings <path>` targets another file.
- `install.sh` is explicitly macOS/Linux only. On Windows (Git Bash, MSYS, Cygwin included) it
  prints the manual PowerShell steps and exits 1; `--windows-steps` prints the same page on any
  platform. The steps install Pi with npm, build the checkout, and point Zed at `node` running
  `dist/bin.js`, because the `pi-acp` launcher is a shell script.
- `install.sh` now installs Pi when it finds none: it runs the official installer from
  `https://pi.dev/install.sh`, which continues with its defaults when there is no TTY, then reports
  the version it found. `--no-pi` (or `PI_ACP_INSTALL_PI=0`) skips that step, and `--uninstall`
  never removes Pi.
- Pi installed by the official installer is detected without `--pi-package-dir`. That install keeps
  the package under `<agent dir>/install/releases/<version>/node_modules` with a shell launcher in
  `<agent dir>/bin`, so neither walking up from the executable nor reading its text finds Pi; the
  resolver now reads `<agent dir>/install/current-version` and checks the release it names, refusing
  any version that is not a plain directory name.
- Session titles are summarized instead of only truncated: the first prompt still names the
  session immediately as a placeholder, and once the first turn settles one small completion on the
  session's own model (8s timeout, 24 output tokens) rewrites it into a 3-6 word title. A slash
  command keeps its placeholder because it says nothing about the session, a name set by the client
  or pi wins over the rewrite, and a failed summary leaves the placeholder in place.
- Shrunk the advertised slash command surface to the commands the adapter implements itself plus
  the user's own commands: `/status`, `/compact`, `/session`, `/export`, `/command`, the user's
  prompt templates, and one command per skill. `/model`, `/thinking`, `/autocompact`, `/name`,
  `/rename`, `/tools`, `/skills`, `/steering`, `/follow-up`, `/queue` and `/reload` are no longer
  advertised (clients drive model and thinking through config options) and `/changelog` is gone
  entirely. Anything pi still handles natively works when typed, it is just not published as an
  `available_commands_update` entry
- Prompt template and skill advertising follows the user, not plugins: agent-dir and project
  `prompts/*.md` keep their description and argument hint, while commands registered by
  extensions and templates shipped by packages are not published. Adapter commands come first,
  then prompt templates, then skills
- One flat command per skill, `/skills:<name> [instructions]`: the command list itself is the
  skill menu, since most ACP clients render no second level and a separate `skills` command adds
  nothing. A skill command expands to `/skill:<name>` and runs as that turn's prompt; an unknown
  name answers with the available skills as a table. `/skill:<name>` still works when typed; it is
  just not advertised
- Built-in command output renders as compact markdown tables instead of plain lines: `/session`
  splits tokens into input/output/cache rows, `/compact` reports tokens before/after and the
  reduction above its summary, `/export` reports file, size and message count, and `/command` reports
  exit status, duration and output size
- Renamed the `/bash` slash command to `/command` so it no longer collides with the `bash` tool name
- Removed the `plan` tool and ACP `plan` session updates: the client-side checklist cost a
tool call per step and the model's own output already carries the plan. Sessions keep their
old `acp.plan` entries, which are still skipped during replay.
- An `ask` tool call is titled with the question (`Ask: Which database?`, first line, 60 chars)
instead of the bare tool name, so the panel shows what is being asked without expanding the card.
- `edit` and `write` approvals now carry the diff the call would apply, replayed from the tool
input against the current file before anything runs, so the permission prompt shows the change
and not just a path. Only exact, unique, non-overlapping matches are replayed, and previews over
256 KiB or 3000 lines, and files that are not plain text, are dropped, so a change pi would
produce differently shows the path instead of a wrong diff. The prompt's `kind` also comes from
the same classifier as the tool card, which stops approved `read` and MCP calls from being
labelled as edits.
- A shell card title drops a leading `cd <session cwd> &&` (or `cd .`, repeated steps too): pi's
  shell tool already starts in that directory, so the step only pushed the real command out of
  the title. PowerShell also drops the `;`-separated form. Only an exact match on the session
  directory is removed, and only the title changes: `rawInput` keeps the command as run, so
  `cd ..`, `cd $PWD` or a symlinked path still shows. The approval prompt shortens the command
  the same way, while `rawInput` keeps it verbatim.
- File cards follow the same rule: a path inside the session directory is shown relative to it
  (`Edit src/acp/agent.ts`, not `Edit /Users/.../src/acp/agent.ts`), including `read`, `write` and
  `ls`. Paths outside the session, and paths the model already wrote relative, are untouched; the
  comparison is verbatim, so a case or symlink difference stays visible instead of being guessed.
  `locations` and the diff's `path` keep the absolute path, which is what the client needs to
  open the file, while the prompt title uses the same relative form as the card.
- Search and third-party cards name their target too: `grep` and `find` append the directory they
  search (`Search for 'needle' in src/acp`), and an MCP or extension tool that takes a path shows
  it the same way (`fs: read src/a.ts`, `fs: remove dist`). A path outside the session stays
  absolute, and a tool without a path argument keeps its bare label.
- Model descriptions read as two short lines instead of one long run-on: `OpenCode Go · DeepSeek
  V4.1 Flash 1017`, then `1M ctx · 393.2K out · reasoning · image`. The model id, the price and a
  plain `text` input are gone — the id is already the option value, the client prices the session
  itself, and text is the default

## [0.2.0]

Standalone `pi-acp` command.

- npm packaging is prepared (optional Pi peers, public scoped access, build on publish) but the
  package is not published yet; `install.sh` remains the install path until it is
- The Pi SDK packages are optional peers, so a future npm install pulls no second copy of Pi;
  `pi-acp` loads the Pi installation you already run
- The Pi extension is gone: the package ships `dist` only and is used as the `pi-acp` command
- Model config options name their provider: `Go: DeepSeek V4.1 Flash`, using short prefixes for
  common providers and the provider display name otherwise; grouped lists keep the provider in the
  group header instead
- Model descriptions lead with the provider and model names, then the model id, context window,
  max output, reasoning support, input modalities and price
- Run the ACP server directly as `pi-acp`; the adapter loads the Pi SDK from your Pi
  installation and never goes through the `pi` command
- `install.sh` puts a `pi-acp` launcher in `~/.local/bin` instead of wrapping `pi`; installing
  overwrites an existing `pi-acp` and `--uninstall` deletes it (no backups, no `--yes`, no old
  0.1.0 `pi` wrapper cleanup)
- Default install directory is `$XDG_DATA_HOME/pi-acp` (`~/.local/share/pi-acp`), not Pi's
  `extensions` directory
- `bin/pi-acp` launcher: resolves the agent dir and managed Pi install, uses the managed node
  when `node` is not on `PATH`, and runs `dist/bin.js` or the TypeScript sources
- `typebox` is a runtime dependency so a checkout runs without a build step
- Removed the `pi acp` subcommand, the `--acp` flag, the in-process plugin server, and the Pi
  extension itself
- Client configuration is `command: "pi-acp"` with no args

## [0.1.0]

First public release.

- Pi plugin that serves Agent Client Protocol v1 on stdio as `pi acp`
- `install.sh` one-liner: clones the plugin, installs dependencies, and writes a `pi` wrapper,
  with backup, idempotency, `--uninstall`, and `--dry-run` support
- Launcher no longer depends on a fixed directory layout or on prebuilt `dist/` output: it
  locates the real Pi binary from `PI_REAL_PI`, a managed install, or `PATH` while skipping
  pi-acp wrappers
- Session config options: model, thinking, auto-compaction, approval policy
- Approval policy with `approvals.json` (`policy`, `yolo`, `readonly` modes)
- `ask` tool, plan tool and ACP `plan` updates, session titles, MCP servers, slash commands
- Package metadata: `@wenzewoo/pi-acp`, peer dependencies on the Pi SDK, repository, changelog
