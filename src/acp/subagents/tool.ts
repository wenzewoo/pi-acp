/**
 * Model-callable `subagent` tool: run tasks in subagents.
 *
 * One call may carry a single `{ agent, task }` or a `tasks` list that runs in
 * parallel; each child is announced separately, so a client that supports
 * subagent sessions (Zed) shows one card per child with its own title.
 *
 * The tool is registered only when at least one agent is defined for the session's
 * scope, because with no agents every call would fail. Whether the children are exposed
 * as ACP subagent sessions depends on `clientCapabilities.subagents`. Without it the
 * children still run and their answers come back as the tool result, so the feature does
 * not disappear on clients that do not understand child sessions.
 *
 * Project-local agents (`.pi/agents`) are repo-controlled prompts, so they are
 * only offered for a trusted project.
 */

import type { AgentSideConnection } from "@agentclientprotocol/sdk";
import type { AgentSession, ModelRuntime, ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Type, type Static } from "typebox";
import { errorMessage, logDebug } from "../../log.ts";
import type { Settings } from "../../settings.ts";
import type { ApprovalMode } from "../approvals-config.ts";
import type { WorkspaceScope } from "../workspace-scope.ts";
import { discoverSubagents, type AgentScope, type SubagentConfig } from "./agents.ts";
import { runSubagent, type SubagentClientFeatures, type SubagentOutcome } from "./child.ts";

const MAX_OUTPUT_BYTES = 50 * 1024;
const MAX_OUTPUT_LINES = 2_000;
const MAX_PARALLEL = 8;
const MAX_CONCURRENCY = 4;

const taskItem = Type.Object({
  agent: Type.String({ description: "Name of the subagent to run" }),
  task: Type.String({
    description:
      "Complete, self-contained instructions: the subagent sees nothing of this conversation",
  }),
});

const subagentParameters = Type.Object({
  agent: Type.Optional(Type.String({ description: "Subagent name (single-task form)" })),
  task: Type.Optional(Type.String({ description: "Task for `agent` (single-task form)" })),
  tasks: Type.Optional(
    Type.Array(taskItem, {
      description: `Run several subagents in parallel (max ${MAX_PARALLEL}, ${MAX_CONCURRENCY} at a time)`,
    }),
  ),
});

type SubagentParams = Static<typeof subagentParameters>;

export interface SubagentToolDeps {
  conn: AgentSideConnection;
  parentSessionId: () => string;
  cwd: string;
  agentDir: string;
  modelRuntime: ModelRuntime;
  settings: Settings;
  features: SubagentClientFeatures;
  scope: WorkspaceScope;
  scopeEnabled: boolean;
  /** Project resources are loaded for this cwd, so `.pi/agents` may be offered. */
  trusted: boolean;
  approvalMode: () => ApprovalMode;
  onChild: (child: AgentSession) => void;
  onClosed: (child: AgentSession) => void;
}

interface Planned {
  agent: SubagentConfig;
  task: string;
}

interface Attempt {
  name: string;
  outcome?: SubagentOutcome;
  error?: string;
}

/** Head-truncate over-long child output, keeping the tail out of the tool result. */
function truncate(text: string): string {
  const lines = text.split("\n");
  let out = lines.slice(0, MAX_OUTPUT_LINES).join("\n");
  if (Buffer.byteLength(out, "utf8") > MAX_OUTPUT_BYTES) {
    let bytes = 0;
    const kept: string[] = [];
    for (const line of out.split("\n")) {
      const size = Buffer.byteLength(`${line}\n`, "utf8");
      if (bytes + size > MAX_OUTPUT_BYTES) break;
      kept.push(line);
      bytes += size;
    }
    out = kept.join("\n");
  }
  return out === text
    ? text
    : `${out}\n\n[truncated: output exceeded ${MAX_OUTPUT_LINES} lines or ${MAX_OUTPUT_BYTES} bytes]`;
}

function agentList(agents: readonly SubagentConfig[]): string {
  if (agents.length === 0)
    return "No subagents are defined. Add `<name>.md` with `name` and `description` frontmatter to the agent dir's `agents/` directory.";
  return agents
    .map((agent) => `- ${agent.name} (${agent.source}): ${agent.description}`)
    .join("\n");
}

function usageLine(stats: ReturnType<AgentSession["getSessionStats"]>): string {
  const tokens = stats.tokens;
  return `usage: in ${tokens.input}, out ${tokens.output}, cache read ${tokens.cacheRead}, cache write ${tokens.cacheWrite}, cost $${stats.cost.toFixed(4)}`;
}

/** Fixed-size worker pool; `run` must not reject. */
async function pool<T, R>(
  items: readonly T[],
  limit: number,
  run: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const index = next;
      next += 1;
      if (index >= items.length) return;
      results[index] = await run(items[index] as T);
    }
  });
  await Promise.all(workers);
  return results;
}

/** Turn the two accepted call shapes into one list, or explain what is missing. */
function plan(params: SubagentParams, agents: readonly SubagentConfig[]): Planned[] | string {
  if (params.tasks !== undefined && params.tasks.length > 0) {
    if (params.agent !== undefined || params.task !== undefined)
      return "Pass either `tasks` or `agent` + `task`, not both.";
    if (params.tasks.length > MAX_PARALLEL)
      return `At most ${MAX_PARALLEL} subagents per call, got ${params.tasks.length}.`;
    const planned: Planned[] = [];
    for (const item of params.tasks) {
      const agent = agents.find((candidate) => candidate.name === item.agent);
      if (agent === undefined) return `Unknown subagent "${item.agent}".\n\n${agentList(agents)}`;
      planned.push({ agent, task: item.task });
    }
    return planned;
  }
  if (params.agent === undefined || params.task === undefined)
    return `Pass \`tasks\` for parallel work, or \`agent\` and \`task\` for one subagent.\n\n${agentList(agents)}`;
  const agent = agents.find((candidate) => candidate.name === params.agent);
  if (agent === undefined) return `Unknown subagent "${params.agent}".\n\n${agentList(agents)}`;
  return [{ agent, task: params.task }];
}

function report(attempts: readonly Attempt[], parallel: boolean): string {
  return attempts
    .map((attempt) => {
      const { name, outcome, error } = attempt;
      if (error !== undefined)
        return `${parallel ? `## ${name}` : "Subagent"}\n\n${name} failed: ${error}`;
      if (outcome === undefined) return `${name}: no result`;
      const body = outcome.text === "" ? "(the subagent produced no text)" : truncate(outcome.text);
      const lines = [
        `${name} finished (${outcome.stopReason}).`,
        "",
        body,
        "",
        usageLine(outcome.stats),
      ];
      return parallel ? `## ${name}\n\n${lines.join("\n")}` : lines.join("\n");
    })
    .join("\n\n");
}

export function createSubagentTool(
  deps: SubagentToolDeps,
): ToolDefinition<typeof subagentParameters> {
  const scope: AgentScope = deps.trusted ? "both" : "user";
  // Discovered per call, not once per session: editing an agent file applies to the next
  // call without a restart. The description below is a snapshot taken when the tool is
  // registered, and registering at all requires at least one agent to exist by then.
  const discover = () => discoverSubagents({ cwd: deps.cwd, agentDir: deps.agentDir, scope });
  const discovered = discover();

  return {
    name: "subagent",
    label: "Subagent",
    description: [
      "Run tasks in subagents: separate agents with their own context windows, tool selections and system prompts. Use them for work that would otherwise flood this conversation with intermediate output, or for specialized agents.",
      "",
      "Pass `agent` + `task` for one subagent, or `tasks: [{ agent, task }, ...]` to run several in parallel. Each task must stand alone: a subagent does not see this conversation.",
      "",
      "Available subagents:",
      agentList(discovered.agents),
    ].join("\n"),
    promptSnippet: "Run tasks in subagents with their own context windows",
    promptGuidelines: [
      "Write each task so it stands alone; a subagent cannot see this conversation.",
      "Prefer a read-only subagent for exploration and keep writes in the main conversation unless the task needs them.",
      "Use `tasks` when the work splits into independent pieces; a single subagent is cheaper than two.",
    ],
    parameters: subagentParameters,
    async execute(_toolCallId, params, signal, onUpdate) {
      const agents = discover().agents;
      const planned = plan(params, agents);
      if (typeof planned === "string") {
        return {
          content: [{ type: "text" as const, text: planned }],
          details: { error: "invalid_parameters" },
        };
      }
      if (signal?.aborted === true) {
        return {
          content: [{ type: "text" as const, text: "Subagent was cancelled before starting." }],
          details: { cancelled: true },
        };
      }
      const parallel = planned.length > 1;
      onUpdate?.({
        content: [
          {
            type: "text" as const,
            text: `Running ${planned.map((item) => item.agent.name).join(", ")}…`,
          },
        ],
        details: { agents: planned.map((item) => item.agent.name) },
      });

      const attempts = await pool(planned, MAX_CONCURRENCY, async (item): Promise<Attempt> => {
        try {
          const outcome = await runSubagent({
            conn: deps.conn,
            parentSessionId: deps.parentSessionId,
            cwd: deps.cwd,
            agentDir: deps.agentDir,
            modelRuntime: deps.modelRuntime,
            settings: deps.settings,
            features: deps.features,
            scope: deps.scope,
            scopeEnabled: deps.scopeEnabled,
            trusted: deps.trusted,
            approvalMode: deps.approvalMode,
            agent: item.agent,
            task: item.task,
            signal,
            onChild: deps.onChild,
            onClosed: deps.onClosed,
          });
          return { name: item.agent.name, outcome };
        } catch (error: unknown) {
          logDebug(`subagent ${item.agent.name} failed: ${errorMessage(error)}`);
          return { name: item.agent.name, error: errorMessage(error) };
        }
      });

      return {
        content: [{ type: "text" as const, text: report(attempts, parallel) }],
        details: {
          agents: attempts.map((attempt) => ({
            agent: attempt.name,
            childSessionId: attempt.outcome?.childSessionId,
            stopReason: attempt.outcome?.stopReason,
            cancelled: attempt.outcome?.cancelled,
            usage: attempt.outcome?.stats.tokens,
            cost: attempt.outcome?.stats.cost,
            ...(attempt.error !== undefined ? { error: attempt.error } : {}),
          })),
        },
      };
    },
  };
}
