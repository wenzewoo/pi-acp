# Subagents over ACP — design proposal

Status: **M1 + M2 implemented** (single mode). Parallel and chain modes are not built yet;
see Milestones.

## Why this is possible at all

Two halves already exist:

- **ACP**: `@agentclientprotocol/sdk` 1.9.0 ships the experimental subagent surface —
  `clientCapabilities.subagents`, `sessionUpdate: "subagent_update"`
  (`{ sessionId, title?, description?, capabilities?, state? }`), `StateUpdate`
  (`running` / `requires_action` / `idle` / `unknown`) and `SubagentSessionCapabilities`
  (`cancel`). Child events travel on the same connection, so the client needs no child
  `session/load` or subscription.
- **pi**: `piSdk.createAgentSession()` builds an isolated `AgentSession` in-process. The
  bundled `examples/extensions/subagent` shows the same feature built on child `pi`
  processes (`--mode json -p --no-session`) with single / parallel / chain modes.

`src/acp/agent.ts:341` already records `this.features.subagents = present(caps?.subagents)`
and `src/acp/session.ts:96-97` documents it, but nothing consumes the flag. The adapter
was built with this slot in mind.

## Client support: Zed (verified)

Zed 1.31.0 advertises the capability. Every `initialize` pi-acp receives from Zed carries
(see `~/Library/Logs/Zed/Zed.log`):

```json
"subagents": {}
```

Zed's binary contains the client side as well: `crates/acp_thread/src/subagents.rs`,
`SubagentUpdate` / `subagent_update`, `SubagentSessionCapabilities`, the UI strings
`Subagent Started` / `Subagent Completed` / `Subagent Cancelled` / `Subagent Maximized` /
`Stop Subagent`, and these guard rails:

| Zed string | What it implies for the adapter |
|---|---|
| `Ignoring a subagent update for`, `No subagent session found with id` | the announce must precede child traffic, and ids must be stable |
| `ACP subagent sessions are closed with their parent` | child lifetime is tied to the parent; do not outlive it |
| `Subagent sessions are loaded with their parent` | child state is expected to travel with the parent on load (favours decision 5, option C) |
| `Cannot delete a subagent session` | the client will not delete children; adapter owns cleanup |
| `Maximum subagent depth (`, `Native subagent returned an unsupported stop reason` | client-side limits exist; depth still has to be bounded by the adapter |

Consequence: for Zed the `subagent_update` path is the **primary** path, not a fallback. The
fallback below only matters for older Zed builds and other clients.

## Goals

1. A `subagent` tool the parent model can call to run tasks in child agents with their own
   context windows, returning only each child's final answer to the parent. One call may carry
   `tasks: [...]` to run several children in parallel.
2. Child traffic visible to clients that advertise `clientCapabilities.subagents`
   (`subagent_update` announcement plus child session updates).
3. No weakening of the existing guarantees: approvals, workspace scope, cancellation and
   usage stay correct for child work.

## Non-goals (v1)

- Nested delegation (a child spawning its own children). The `subagent` tool is not
  registered on child sessions.
- Chain mode (`{ chain: [...] }` with a `{previous}` placeholder).
- Subprocess isolation, per-agent MCP servers, per-agent extension sets.
- `session/new` from the client for a child, or child persistence across adapter restarts.

## Decision 1 — in-process child session (chosen) over subprocess

| | In-process `createAgentSession` | Subprocess `pi --mode json` |
|---|---|---|
| Context isolation | yes (own session + context window) | yes (own process) |
| Approvals | reuse `createApprovalExtension` directly | must re-plumb over IPC; client approval would be proxied twice |
| Workspace scope | share the same `WorkspaceScope` instance | must re-inject via CLI flags; boundary can drift |
| Cancellation | `AbortSignal` into the child run | signal forwarding, SIGTERM/SIGKILL escalation |
| Client delegation (fs/terminal) | reuse `createDelegatedTools` | would need the JSON protocol to carry it |
| Failure modes | a throw in the parent process | spawn failures, JSON parse, orphaned children |
| Config parity | same settings/resource loader | second startup, second config read |

In-process wins on every axis that matters for ACP correctness. The subprocess model exists
in pi because the TUI needs a separate process, not because isolation requires one.

## Decision 2 — child traffic shape

```
parent prompt
  -> model calls `subagent { agent, task }` (or `{ tasks: [...] }`)
     -> subagent_update (announce: child sessionId, title, description, {cancel}, state: running)
     -> child session updates (sessionUpdate with child sessionId) for tool calls and text
     -> subagent_update (state: idle, stopReason, usage)
  -> tool result = child's final message text (truncated)
```

- The announcement must be sent **before** any child traffic (protocol requirement).
- Child `sessionUpdate` frames reuse `SessionProjection`, but emit with the **child**
  session id and the child message ids. `PiAcpSession.emit()` hard-codes
  `this._sessionId` (`src/acp/session.ts:627`), so the projection needs an emit target
  parameter instead of reaching into the parent session.
- `state: requires_action` while an approval is pending on a child; back to `running`
  afterwards. This is what makes the child list readable in a client.

## Manual invocation: `/subagent:<name> <task>`

ACP has no toolbar slot and no "run this agent" request, so the only surface a client can offer
for manual invocation is the advertised command list (`available_commands_update`), which Zed
renders as its `/` menu. Each discovered agent is therefore published as
`/subagent:<name> <task>` (`SUBAGENT_COMMAND_PREFIX` in `commands.ts`):

- the command runs the child immediately, with no model turn and no parent tokens;
- it emits a `tool_call` named `subagent` plus the child's own `subagent_update` /
  `session/update` frames, so the manual path looks the same in the panel as a delegated one;
- the reply is a table with agent, stop reason, duration, tokens, cost and child session id,
  followed by the child's answer;
- agents are read when the command list is published, so adding a file shows up after
  `/reload` or a new session;
- the entries are appended **after** the skill commands, so the adapter's own commands, the
  user's prompt templates and the skills keep the top of the menu.

Zed's own toolbar cannot be extended through ACP; anything that looks like a per-agent button has
to be a command in that menu.

## Decision 3 — approvals bridge

`createApprovalExtension` (`src/acp/approvals.ts`) already takes `conn`, a `sessionId`
getter, an agent dir, a cwd and a mode. Reuse it as-is, with the child's session id in the
getter, so `request_permission` carries the child session id and the client can render it
against the child it just saw announced.

As built, `session/request_permission` for child work carries the **child** session id, and
the approval extension is constructed with `sessionId: () => childSessionId`. The child's
`approved` set is separate from the parent's. Verified against Zed 1.31: a delegated `bash`
call raised the permission prompt with the child announced, and the child went
`requires_action` -> `running` -> `idle`. If a future RFD revision demands the parent id,
only that getter changes.

Rules that stay unchanged: deny rules block silently, allow rules run without a prompt,
`approved` is per-session — child approvals must **not** populate the parent's
`approvedTools` set (a child's "always allow" cannot widen the parent).

## Decision 4 — workspace boundary

Share the parent's `WorkspaceScope` instance when constructing the child
(`workspaceScopeExtension(this.scope)`), so read/write/edit/grep/find/ls/bash see the same
roots. `additionalDirectories` is not re-derived from the child; the child inherits.

## Decision 5 — persistence

| Option | Consequence |
|---|---|
| A. Own session file in the session dir | transcripts survive; `session/list` grows; fork/history need to know they are children |
| B. `SessionManager.inMemory()` | no growth, no replay; child state lost on restart |
| C. Own file, marked with a custom entry | A plus a filterable marker |

Recommend **C**: `SessionManager.create(cwd, dir)` for the child plus a custom entry
`acp.subagent = { parentSessionId, toolCallId, agent }`. `src/acp/fork-point.ts:133`
already assumes "subagent transcripts live in their own session files", and Zed states that
`Subagent sessions are loaded with their parent`, so C matches both expectations; the marker
keeps `session/list` able to hide or group them later.

The `subagent` tool result stays in the parent transcript as a normal tool call, so replay
of the parent does not need child state.

## Decision 6 — usage accounting

Default: child usage is **not** folded into the parent's totals (matches pi's subagent
example). It is reported on the child's `idle` state (`usage`) and in the tool result
summary so the user can see cost. Folding it in would double-count if the parent later
re-reads the child transcript, and would break `usage_update` monotonicity assumptions.

## Decision 7 — cancellation

- Parent turn aborted → `AbortSignal` into the child run → child `agent_settled` with
  `stopReason: cancelled`; tool result reports cancellation.
- Client `session/cancel` on a child is **not wired yet**, so no `capabilities.cancel` is
  announced. Announcing a capability without handling it would leave the client waiting.
- Adapter shutdown / `session/close` → abort every live child of that session.

## Decision 8 — fallback when the client lacks `subagents`

Zed 1.31+ advertises the capability, so on Zed the full path is used. Other clients and
older Zed builds will not send `clientCapabilities.subagents`. Two behaviours:

- **Fallback (recommended)**: still run the child, but present it as a single `tool_call`
  with streamed child text as tool-call content. No `subagent_update`, no child session
  ids on the wire. Costs nothing extra to implement, keeps the tool usable everywhere.
- Refuse to register the tool (feature becomes unreachable for most clients) — rejected.

## Module layout (as built)

```
src/acp/subagents/agents.ts   discovery + frontmatter: <agent dir>/agents/*.md and
                              .pi/agents/*.md (nearest, trusted projects only)
src/acp/subagents/child.ts    one child AgentSession: create, announce, project events,
                              run the prompt, abort, state transitions, dispose
src/acp/subagents/tool.ts     the `subagent` ToolDefinition: agent lookup, single and
                              parallel plan, result formatting, output cap
src/acp/theme.ts              shared `ctx.ui.theme` stub (extracted from session.ts)
```

Changes to the existing files:

- `src/acp/session.ts` — registers `subagent` when `settings.subagents` is on **and** at
  least one agent is defined for the session's scope (with none, every call would fail), keeps
  a `Set<AgentSession>` of live children and aborts them in `close()`.
- `src/settings.ts` — `--no-subagents` / `PI_ACP_SUBAGENTS=0`, default on.
- `src/acp/agent.ts` — unchanged; `features.subagents` was already captured at
  `initialize` and is now consumed.
- `/agents` (listing command) is not implemented; the tool description lists the agents
  the session can hand work to.

## Security

- Project-local agents (`.pi/agents/*.md`) are repo-controlled prompts; default scope is
  `user`, matching pi. Enabling `project`/`both` requires the same trust decision as
  `.pi/` extensions.
- Child tools default to the parent's active tool set minus `subagent`; an agent's
  frontmatter may narrow it further, never widen it beyond the parent.
- Approval rules apply to children exactly as to the parent (same `approvals.json`).

## Failure handling

| Failure | Behaviour |
|---|---|
| Unknown agent name | tool error listing available agents |
| Child session creation throws | tool error with the message; parent turn continues |
| Child stop reason `error` | tool error carrying the child's message; child announced, then `idle` with `stopReason: error` |
| Child aborted | tool result `cancelled`, no error |
| Output over cap | truncate head, same limits as pi's example (50 KB / 2,000 lines) |
| Concurrency | max 4 concurrent, 8 per call (v2 modes only) |

## Testing

- Unit: agent frontmatter parsing; capability gating (client with/without `subagents`);
  `AgentSessionEvent` → `SessionUpdate` mapping; abort propagation.
- Integration: fake `AgentSideConnection` recording frames; assert announce precedes child
  traffic, ids are the child's, `subagent_update` ordering and final state.
- Manual: Zed (fallback path) and a client that advertises `subagents`.

## Milestones

1. **M1** done: `subagent` tool, single mode, in-process child, tool-call output.
2. **M2** done: `subagent_update` announce, child traffic on the child session id, state
   transitions (`running` / `requires_action` / `idle` with usage), child abort.
3. **M3** partly done: parallel `{ tasks: [...] }` is implemented (max 8 per call, 4 in
   flight, each child announced with its own title). Still open: chain mode, an `/agents`
   listing command, and a client `session/cancel` route for a child (nothing advertises
   `capabilities.cancel` yet).

## Open questions

1. ~~`request_permission` for child work: child id or parent id?~~ Resolved: the child id
   (see decision 3).
2. Do child updates reuse the parent's `messageId` space or the child's? Assumed child's;
   the child projection numbers its own ids, so two children cannot collide.
3. Should `session/list` show child sessions, hide them, or mark them?
4. Is `_meta.pi.subagent` worth defining now, or wait until the RFD stabilizes?
5. Does the parent's `agent_settled` have to wait for children, or can the parent settle
   with children live? (Assumed: the tool call blocks, so the parent cannot settle first.)
