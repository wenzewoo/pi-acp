# Codemode over ACP — design proposal

Status: **proposal only, nothing implemented.** No source file is changed by this document.

## What codemode is

The `codemode` tool lets the model write a JavaScript script that runs in a QuickJS sandbox and
calls pi's other tools through `tools.<name>(args)`, plus non-LLM models through
`models.classify()` / `models.generateImages()`. Only the script's output reaches the model, so
scripts can run calls in parallel and filter large results before the model sees them. Upstream
reference: pi `docs/codemode.md`.

It is not a pi core tool. It is a **built-in extension** (`builtin:codemode`) that registers an
inactive tool named `codemode`.

## Why it cannot run in pi-acp today

pi-acp drives sessions through the SDK, and SDK sessions **do not load built-in extensions**; the
resource loader is built from the factories the adapter passes in.

| Anchor | Today |
|---|---|
| `src/pi/host.ts:32` | `PI_SUPPORTED_RANGE = ">=1.3.0 <2"`; codemode exists since pi 0.99, so the range is fine |
| `src/pi/host.ts:35-50` | `REQUIRED_EXPORTS` lists `createMcpExtension` and `createToolSearchExtension`, but **not** `createCodemodeExtension` |
| `src/acp/session.ts:308-327` | `extensionFactories` = workspace scope, approvals, and (only when the client sent MCP servers) tool-search + mcp. Codemode is missing |
| `src/acp/subagents/child.ts:193-207` | child session factories = workspace scope, approvals. Codemode is missing |
| `src/acp/session.ts:299` | `SettingsManager.create(...)` then used directly; no `applyOverrides()` today |

Consequence: even with `"defaultTools": ["+codemode"]` in `~/.pi/agent/settings.json`, the tool
does not exist in an ACP session, so the setting silently does nothing.

## What ACP already gives us, and what it does not

Available (verified against `@agentclientprotocol/sdk` 1.9.0):

- `tool_call` / `tool_call_update` with `title`, `name`, `kind`, `status`, `content`,
  `locations`, `rawInput`, `rawOutput`, and `_meta` (free-form, namespaced here as
  `_meta.pi` — `src/acp/meta.ts`).
- `session/cancel` → pi abort, which reaches the running script and its nested calls.

Missing:

- **No tool declarations.** ACP never tells the client which tools exist, so `codemode.mode:
  "only"` (which hides declared tools from the model) has no client-side effect at all.
- **No `parentToolCallId`.** Nested-call ancestry only exists in pi-acp's own `_meta.pi` block
  (`src/acp/translate.ts:524-551`). Clients that do not know the key render every nested call as a
  top-level card, in arrival order.
- **No structured cost/timing UI.** `rawOutput` is opaque; Zed does not render it.

## Goals

1. The model can enable and use `codemode` in an ACP session, configured by pi settings.
2. A codemode call is readable in the client: which script ran, what it called, what it returned,
   how long it took, what it cost.
3. The existing guarantees keep holding for work done from scripts: approvals, workspace scope,
   cancellation, usage/cost accounting, subagent isolation.
4. Resume/replay does not lose the codemode summary.

## Non-goals (v1)

- A client-facing way to edit `codemode.mode` / `inlineBudget` (those stay pi settings).
- Streaming the script's `console` output token-by-token to the client.
- Using codemode as the transport for ACP MCP servers instead of `tool_search`.
- Per-session worker pools.

## Decision 1 — SDK extension factory, named `codemode`, hidden

Register `piSdk.createCodemodeExtension()` in `extensionFactories` as
`{ name: "codemode", hidden: true, factory: ... }`.

- `hidden: true` matches how tool-search and mcp are registered (`src/acp/mcp.ts:112-121`) and keeps
  it out of `extensionInventory()` (`src/acp/extension-inventory.ts:27`), so `toolOwner("codemode")`
  (and therefore `_meta.pi.extension`) stays empty — codemode is not a third-party extension whose
  calls a client should route elsewhere.
- No `options` argument: `createCodemodeExtension()` then reads `codemode.mode` and
  `codemode.inlineBudget` from the session settings on every call
  (`dist/extensions/codemode/index.js`, `readMode` / `readInlineBudget`). That keeps pi's
  `settings.json` as the single source of truth instead of introducing ACP-only knobs.
- `models` stays at its default (`true`): the `models` namespace is backed by
  `ctx.modelRegistry`, which the adapter already provides.

Rejected alternative: shelling out to `pi` CLI as an extension host. It duplicates startup, breaks
the approval/scope integration, and the SDK factory is a one-liner.

## Decision 2 — activation policy

Three candidates:

| Policy | Behaviour | Cost |
|---|---|---|
| A. settings only | register the factory; the tool becomes active only when the effective `defaultTools` names it (user `"defaultTools": ["+codemode"]`, or project settings) | zero surprise, zero change for existing users, but most users never see the feature |
| B. always on | `applyOverrides({ defaultTools: ["+codemode"] })` at `src/acp/session.ts:299` | one more tool in every session's loadout; the description spends up to `inlineBudget` tokens |
| C. MCP-triggered | enable when the client sends ACP MCP servers, mirroring pi's `autoEnableCodemode` | couples two features; ACP servers are registered with `deferred` exposure, so pi would activate `tool_search`, not codemode |

Recommendation: **A**, plus making B available behind an adapter flag (`--codemode` /
`PI_ACP_CODEMODE=1`, default off) for editors/users who want it everywhere. Note that
`["+codemode"]` is a *modifier* list, so `applyOverrides` adds to the inherited selection instead of
replacing the user's `defaultTools` (`mergeDefaultTools` semantics in pi's settings manager).

Subagent children (`src/acp/subagents/child.ts`) inherit the parent's active tool set, and an agent
file may name `codemode` in its `tools:` list, so the child resource loader needs the same factory
regardless of policy.

## Decision 3 — nested calls: contained in the parent card (A) vs separate cards (B)

pi emits one `tool_execution_start` / `_update` / `_end` triple per nested call, with
`parentToolCallId` set to the codemode call id and ids of the form `<codemode id>/<n>`
(`dist/core/nested-tool-calls.js:112-180`). `src/acp/translate.ts:263-269` already forwards them.

| | A. Contained (recommended) | B. Separate cards (today) |
|---|---|---|
| Transcript | one card per script; nested list lives inside it | one card per `tools.*` call |
| Ordering | stable | arrival order, may interleave with unrelated tools |
| Client support | plain `tool_call_update` content — works everywhere | needs a client that understands ancestry; ACP 1.9.0 has no field for it |
| Fidelity to pi | matches pi's own renderer ("Nested calls are not separate tool rows") | diverges |
| Long scripts | one update per progress tick, batched | 2 notifications per nested call; a 200-call script floods the client |

Recommendation: **A**. Suppress `tool_call` creation when `event.parentToolCallId !== undefined`
*and* the parent is a `codemode` call, and fold the nested status into the parent's content (name,
args preview, status icon, duration, error). Keep B for other `ctx.executeTool()` users (a
third-party orchestrating extension) where separation is the honest representation, or make it a
single toggle if that turns out to be too clever.

Open detail: with A, `onToolUpdate` / `onToolEnd` for a nested id must be routed to the parent
state, and cancellation of the parent must clear the child entries.

## Decision 4 — what the card shows

| Stage | Payload |
|---|---|
| create | `name: "codemode"`, `kind: "execute"`, `title` from the first meaningful script line (skip a leading `// @options:` line, cut to ~80 chars) with a `codemode` prefix, `rawInput: { code }` unchanged, and `content: [```js fenced script]` so the script is visible without expanding raw JSON |
| update | same script block, plus the nested-call list so far |
| end | script block + output, with the upstream header (`Script completed` / `Wall time N seconds` / `Output:`) stripped the way pi's renderer does; nested-call summary (ok/error counts, cost); `_meta.pi.codemode = { calls, fullOutputPath, wallTimeSeconds }`; `rawOutput` keeps the full result |

`locations` stays empty (a script has no single file). `fullOutputPath` matters because output over
`max_output_tokens` is truncated with the full text in a temp file.

The escalation of `_meta.pi` (rather than new ACP fields) is consistent with the rest of the
adapter: `src/acp/meta.ts` is the only namespace pi-acp writes and clients ignore unknown keys.

## Decision 5 — `mode: "only"` and `tool_search`

With `codemode.mode: "only"`, pi hides active built-in and extension tools from the model and lists
them in the codemode description instead. Clients see no difference (they never receive
declarations), but two adapter-visible effects are worth documenting:

- `tool_search`-declared MCP tools are hidden as well, so an ACP MCP server whose tools were loaded
  by search disappears from the model's view until the script side reaches it.
- The system prompt's tool list shrinks; pi-acp passes a client system prompt override only when the
  client sent one (`src/acp/session.ts:328-334`), so the default prompt stays consistent.

Recommendation: do not set `only` from the adapter. Leave it to the user's settings and document the
MCP interaction.

## Decision 6 — approvals and cost

- Nested calls run through the agent loop's tool pipeline (`_beforeToolCall` / `_afterToolCall` with
  `parentToolCallId`), so the approval extension (`src/acp/approvals.ts:154`) and the workspace scope
  guard (`src/acp/workspace-scope.ts:294`) already apply to `bash` / `write` / `edit` inside a
  script. No work needed — but it must be covered by a test.
- The `codemode` call itself is not gated: a script can read anything the tool pipeline allows and
  can spend money through `models.generateImages()`. Options: (a) do nothing (nested calls are still
  gated, image generation is explicit in the script), (b) ask for approval once per `codemode` call,
  (c) ask only when the script contains `models.` — a hint, not a guarantee, since `tools.codemode`
  cannot be called recursively but strings can be built at runtime. Recommendation: (a) for v1,
  document (b) as an opt-in later.
- Cost: `models.*` usage and nested-call usage are added to the codemode tool result and therefore
  to the session cost pi reports. `src/acp/turn-stats.ts` (message usage) already accounts for the
  tool result usage path; verify the codemode figures show up in `promptCost()`.

## Change list

P0 — without these the tool does not exist:

1. `src/pi/host.ts:35` — add `"createCodemodeExtension"` to `REQUIRED_EXPORTS`.
2. `src/acp/session.ts:308` — add the factory; `src/acp/session.ts:299` — activation per Decision 2.
3. `src/acp/subagents/child.ts:193` — add the factory for child sessions.
4. `src/settings.ts` — `--codemode` / `PI_ACP_CODEMODE`, doc row in `README.md` flag table (only needed for Decision 2 option B; policy A needs no flag).

P1 — display and replay:

5. `src/acp/tool-facts.ts:118` — `codemode` case in `classifyToolCall` (kind + title).
6. `src/acp/translate.ts` — script block / result rendering, header stripping, `_meta.pi.codemode`,
   and the Decision 3 routing for nested ids.
7. `src/acp/custom-entries.ts:79-83` — drop `codemode-store` entries next to `acp.mode` / `acp.plan`;
   they are adapter-internal state and would otherwise emit a `session_info_update` per `store()`.
8. `src/acp/history.ts:150-200` — replayed tool results carry pi's `nestedCalls`; fold them into the
   card so a resumed session shows the same summary as the live one.

P2 — docs and tests:

9. `README.md` — codemode section (how to enable, worker limit, `mode: "only"` caveat),
   `CHANGELOG.md` entry.
10. Tests: classifier unit tests for the title, projection tests for nested routing, one end-to-end
    run with a real script.

## Known limits and risks

- **Worker pool.** At most two codemode workers exist per pi process (`PI_CODEMODE_MAX_WORKERS`), and
  a cancelled worker keeps its slot until it exits. pi-acp runs every session, every subagent child,
  and every concurrent client in one process, so long scripts from one session can make another
  session's script wait (a script with no worker within 60 s fails without running). Document it;
  expose the env var rather than inventing a queue.
- **Cancellation.** `session/cancel` aborts the prompt; nested calls receive `options.signal`, and the
  codemode docs warn that on Bun a non-polling built-in can keep computing until it returns. Verify
  that a cancelled script ends `cancelled`, not `failed`, and that no child card is left
  `in_progress`.
- **Replay.** Nested calls are not persisted as messages; only the bounded `nestedCalls` record on the
  tool result message survives. Item 8 above is the only way to reconstruct them.
- **Loadout churn.** `codemode.mode` affects `prepareLoadout()` hidden declarations; since ACP has no
  declarations this is invisible, but prompt caching still depends on it, so do not toggle mode
  mid-session.
- **MCP timing.** A script that calls `searchTools()` or reads `ALL_TOOLS` waits for all MCP servers
  to connect; a script that names `mcp__<server>` waits only for that one. First-call latency after
  `session/new` is therefore expected.

## Verification checklist

1. `npm test` (typecheck + format + build) passes.
2. With `"defaultTools": ["+codemode"]`: the model can call `codemode`; a script that runs two
   `tools.bash()` calls in parallel returns one card with two nested entries and no separate cards.
3. `store()` / `load()` survive a second script in the same session and a resume; no
   `session_info_update` is emitted for `codemode-store`.
4. A script that calls `tools.write()` on a path outside the workspace triggers the workspace-scope
   rejection, and `bash` triggers the approval prompt.
5. A script that calls `tools.mcp__<acp-server>__<tool>()` works while the same tool is also
   reachable through `tool_search`.
6. `session/cancel` during a long script ends the turn `cancelled` and leaves no open cards.
7. A subagent whose agent file lists `codemode` in `tools:` can use it.
8. Generated images show as image content blocks in the card, and `fullOutputPath` appears in
   `_meta.pi.codemode` when output was truncated.

## Open questions

1. Is containment (Decision 3 A) unconditional, or a setting? Containment loses per-call
   timestamps in the client's own log, which some users rely on.
2. Should `--codemode` (Decision 2 B) exist at all, or is "edit settings.json" the only switch?
3. Approve `codemode` itself once per call? Costly for iterative scripts, safer for image models.
