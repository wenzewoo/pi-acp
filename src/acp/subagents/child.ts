/**
 * One child `AgentSession` per delegated task.
 *
 * The child runs in-process with its own context window, session file, tool
 * selection and system prompt. Its events are projected twice:
 *
 * - clients that advertise `clientCapabilities.subagents` get the child
 *   announced with `subagent_update` and then the child's own `session/update`
 *   frames (child session id, child message ids);
 * - every other client only sees the `subagent` tool call, whose result carries
 *   the child's final message.
 *
 * Approvals and the workspace boundary are the parent's: the child gets the same
 * approval extension and the same `WorkspaceScope` instance.
 */

import type {
  AgentSideConnection,
  RequestPermissionRequest,
  RequestPermissionResponse,
  SubagentUpdate,
  Usage,
} from "@agentclientprotocol/sdk";
import type {
  AgentSession,
  ModelRuntime,
  SessionManager,
  ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import { errorMessage, logDebug } from "../../log.ts";
import { piSdk } from "../../pi/api.ts";
import type { Settings } from "../../settings.ts";
import { createApprovalExtension } from "../approvals.ts";
import type { ApprovalMode } from "../approvals-config.ts";
import { createAskTool } from "../ask.ts";
import { nextAssistantMessageId } from "../message-id.ts";
import { resolveAliasedCliModel } from "../model-aliases.ts";
import { stubTheme } from "../theme.ts";
import { SessionProjection } from "../translate.ts";
import { createAcpUiContext } from "../ui-context.ts";
import { workspaceScopeExtension, type WorkspaceScope } from "../workspace-scope.ts";
import type { SubagentConfig } from "./agents.ts";

type AgentMessage = AgentSession["messages"][number];
type SessionUpdate = Parameters<AgentSideConnection["sessionUpdate"]>[0]["update"];

/** Custom entry marking a session file as a child, with the parent it belongs to. */
export const SUBAGENT_ENTRY = "acp.subagent";

/** What the child needs from the client, structurally matching `ClientFeatures`. */
export interface SubagentClientFeatures {
  /** The client understands exposed subagent sessions. */
  subagents: boolean;
  formElicitation: boolean;
  notices: boolean;
  compaction: boolean;
}

export interface SubagentRunOptions {
  conn: AgentSideConnection;
  parentSessionId: () => string;
  cwd: string;
  agentDir: string;
  modelRuntime: ModelRuntime;
  settings: Settings;
  features: SubagentClientFeatures;
  scope: WorkspaceScope;
  scopeEnabled: boolean;
  trusted: boolean;
  approvalMode: () => ApprovalMode;
  agent: SubagentConfig;
  task: string;
  signal: AbortSignal | undefined;
  /** Called once the child exists, so the parent can abort it on close. */
  onChild: (child: AgentSession) => void;
  onClosed: (child: AgentSession) => void;
}

export interface SubagentOutcome {
  childSessionId: string;
  text: string;
  stopReason: string;
  cancelled: boolean;
  stats: ReturnType<AgentSession["getSessionStats"]>;
}

function assistantText(message: AgentMessage | undefined): string {
  if (message === undefined || message.role !== "assistant") return "";
  return message.content
    .filter((part): part is { type: "text"; text: string } => part.type === "text")
    .map((part) => part.text)
    .join("\n")
    .trim();
}

function lastAssistant(messages: readonly AgentMessage[]): AgentMessage | undefined {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message !== undefined && message.role === "assistant") return message;
  }
  return undefined;
}

/** pi stop reasons → ACP `idle.stopReason`. */
function acpStopReason(message: AgentMessage | undefined): string {
  const reason =
    message !== undefined && message.role === "assistant" ? message.stopReason : undefined;
  switch (reason) {
    case "length":
      return "max_tokens";
    case "aborted":
      return "cancelled";
    case "error":
      return "error";
    default:
      return "end_turn";
  }
}

function acpUsage(stats: ReturnType<AgentSession["getSessionStats"]>): Usage {
  return {
    totalTokens: stats.tokens.total,
    inputTokens: stats.tokens.input,
    outputTokens: stats.tokens.output,
    cachedReadTokens: stats.tokens.cacheRead,
    cachedWriteTokens: stats.tokens.cacheWrite,
  };
}

/** Title the client shows for the child card: the agent plus the first task line. */
function childTitle(agent: SubagentConfig, task: string): string {
  const line = task.split("\n", 1)[0]?.trim() ?? "";
  const short = line.length > 60 ? `${line.slice(0, 59)}…` : line;
  return short === "" ? agent.name : `${agent.name}: ${short}`;
}

export async function runSubagent(options: SubagentRunOptions): Promise<SubagentOutcome> {
  const { agent, features, conn } = options;
  const sessionManager: SessionManager = piSdk.SessionManager.create(
    options.cwd,
    options.settings.sessionDir,
  );
  const childSessionId = sessionManager.getSessionId();

  // One ordered queue for every frame the child emits, so the announcement, the
  // child's own updates and the final state cannot overtake each other.
  let frames: Promise<void> = Promise.resolve();
  const send = (sessionId: string, update: SessionUpdate): void => {
    if (!features.subagents) return;
    frames = frames
      .then(() => conn.sessionUpdate({ sessionId, update }))
      .catch((error: unknown) =>
        logDebug(`subagent session/update failed: ${errorMessage(error)}`),
      );
  };
  /** Child-scoped announcement, sent on the parent session. */
  const announce = (patch: Omit<SubagentUpdate, "sessionId">): void => {
    send(options.parentSessionId(), {
      sessionUpdate: "subagent_update",
      sessionId: childSessionId,
      ...patch,
    } as SessionUpdate);
  };
  const emitChild = (update: SessionUpdate): void => send(childSessionId, update);

  // A pending approval is the child's `requires_action` state, so the client can
  // render the prompt against the child it already knows.
  const permission = async (
    request: RequestPermissionRequest,
  ): Promise<RequestPermissionResponse> => {
    announce({ state: { state: "requires_action" } });
    try {
      return await conn.requestPermission(request);
    } finally {
      announce({ state: { state: "running" } });
    }
  };

  // Requests the client must answer (approvals, elicitation) carry a session id it knows:
  // the child when the child was announced, the parent otherwise. A client that never
  // received the announcement would reject or ignore a request for an unknown session.
  const clientSessionId = features.subagents ? childSessionId : options.parentSessionId();

  const settingsManager = piSdk.SettingsManager.create(options.cwd, options.agentDir, {
    projectTrusted: options.trusted,
  });
  const services = await piSdk.createAgentSessionServices({
    cwd: options.cwd,
    agentDir: options.agentDir,
    settingsManager,
    modelRuntime: options.modelRuntime,
    resourceLoaderOptions: {
      extensionFactories: [
        ...(options.scopeEnabled ? [workspaceScopeExtension(options.scope)] : []),
        ...(options.settings.approvals
          ? [
              createApprovalExtension({
                conn: { requestPermission: permission },
                sessionId: () => clientSessionId,
                // A child's "always allow" must not widen the parent's set.
                approved: new Set<string>(),
                agentDir: options.agentDir,
                cwd: options.cwd,
                mode: options.approvalMode,
              }),
            ]
          : []),
      ],
      appendSystemPromptOverride: (base) =>
        agent.systemPrompt.trim() === "" ? [...base] : [...base, agent.systemPrompt],
    },
  });

  let model;
  if (agent.model !== undefined) {
    const resolved = resolveAliasedCliModel({
      cliModel: agent.model,
      modelRuntime: options.modelRuntime,
    });
    if (resolved.error !== undefined) throw new Error(resolved.error);
    model = resolved.model;
  }

  // Assigned right after creation; the ask tool only runs once the child exists.
  let session: AgentSession | undefined;
  const customTools: ToolDefinition[] = [
    createAskTool({
      conn,
      sessionId: () => clientSessionId,
      formElicitation: () => features.formElicitation,
      // Not awaited: `abort()` waits for the child to go idle, and the child is
      // waiting for this tool call to return.
      cancelTurn: () => {
        void session
          ?.abort()
          .catch((error: unknown) =>
            logDebug(`subagent ask cancel failed: ${errorMessage(error)}`),
          );
      },
    }) as ToolDefinition,
  ];

  // An agent's allowlist narrows the child's tools; `ask` stays available so the
  // child can still put a question to the user.
  const tools =
    agent.tools === undefined
      ? process.platform === "win32"
        ? ["-bash", "+powershell"]
        : ["-powershell", "+bash"]
      : [...agent.tools, "ask"];

  const created = await piSdk.createAgentSessionFromServices({
    services,
    sessionManager,
    customTools,
    ...(model !== undefined ? { model } : {}),
    tools,
  });
  const child = created.session;
  session = child;
  options.onChild(child);

  const projection = new SessionProjection({
    cwd: options.cwd,
    terminalOutput: "none",
    notices: features.notices,
    compaction: features.compaction,
  });
  const unsubscribe = child.subscribe((event) => {
    if (event.type === "message_start" && event.message.role === "assistant") {
      projection.noteAssistantMessageId(
        nextAssistantMessageId(child.sessionManager.getLeafId(), child.sessionManager.getEntries()),
      );
    }
    for (const update of projection.onEvent(event)) emitChild(update);
  });

  const onAbort = (): void => {
    void child
      .abort()
      .catch((error: unknown) => logDebug(`subagent abort failed: ${errorMessage(error)}`));
  };
  options.signal?.addEventListener("abort", onAbort, { once: true });

  // Announced before anything else the child emits, including extension hooks
  // that run during binding.
  announce({
    title: childTitle(agent, options.task),
    description: agent.description,
    state: { state: "running" },
  });

  // The child's session file carries the parent link so a later load can tell
  // them apart; `fork-point` already assumes children live in their own files.
  child.sessionManager.appendCustomEntry(SUBAGENT_ENTRY, {
    parentSessionId: options.parentSessionId(),
    agent: agent.name,
    filePath: agent.filePath,
  });

  let cancelled = false;
  let failure: unknown;
  try {
    const theme = services.resourceLoader.getThemes().themes[0] ?? stubTheme();
    await child.bindExtensions({
      uiContext: createAcpUiContext({
        conn,
        sessionId: childSessionId,
        emit: emitChild,
        formElicitation: () => features.formElicitation,
        theme,
      }),
      mode: "rpc",
    });
    if (options.signal?.aborted === true) cancelled = true;
    else await child.prompt(options.task);
  } catch (error: unknown) {
    cancelled = options.signal?.aborted === true;
    if (!cancelled) failure = error;
  } finally {
    options.signal?.removeEventListener("abort", onAbort);
  }

  const messages = child.messages;
  const stats = child.getSessionStats();
  const stopReason = cancelled
    ? "cancelled"
    : failure !== undefined
      ? "error"
      : acpStopReason(lastAssistant(messages));
  announce({
    state: {
      state: "idle",
      stopReason,
      ...(stats.tokens.total > 0 ? { usage: acpUsage(stats) } : {}),
    },
  });
  const text = assistantText(lastAssistant(messages));

  // Deliver the announcement and the idle state before the tool result reaches
  // the model, then release the child.
  await frames;
  unsubscribe();
  options.onClosed(child);
  try {
    child.dispose();
  } catch (error: unknown) {
    logDebug(`subagent dispose failed: ${errorMessage(error)}`);
  }

  if (failure !== undefined) throw failure;
  return {
    childSessionId,
    text,
    stopReason,
    cancelled,
    stats,
  };
}
