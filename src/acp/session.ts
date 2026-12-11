/**
 * One ACP session ↔ one pi `AgentSessionRuntime`, in-process.
 *
 * Owns runtime creation (services, tools, extensions), event
 * projection to `session/update`, prompt lifecycle (inflight turn, steering,
 * cancellation), and teardown.
 */

import type {
  AgentSideConnection,
  AvailableCommand,
  McpServer,
  PlanEntry,
  SessionConfigOption,
  StopReason,
} from "@agentclientprotocol/sdk";
import type {
  AgentSession,
  AgentSessionEvent,
  AgentSessionRuntime,
  CreateAgentSessionRuntimeFactory,
  ModelRuntime,
  SessionManager,
  ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import { readFileSync } from "node:fs";
import { errorMessage, logDebug, logWarn } from "../log.ts";
import { piSdk } from "../pi/api.ts";
import type { Settings } from "../settings.ts";
import { availableCommandsFor } from "./commands.ts";
import { buildConfigOptions, CONFIG_APPROVALS, findModel, modelValue } from "./config-options.ts";
import { createDelegatedTools, type DelegationCapabilities } from "./delegation.ts";
import {
  authRequired,
  classifyFailure,
  internalError,
  invalidParams,
  looksLikeAuthError,
} from "./errors.ts";
import {
  createTappedEventBus,
  describeExtensionEvent,
  type TappedEventBus,
} from "./extension-events.ts";
import {
  extensionInventory,
  toolLabelLookup,
  toolOwnerLookup,
  type ExtensionInventoryEntry,
} from "./extension-inventory.ts";
import { buildReplay } from "./history.ts";
import { nextAssistantMessageId } from "./message-id.ts";
import { piMeta } from "./meta.ts";
import { piMcpExtensions, planAcpMcpServers } from "./mcp.ts";
import { createAskTool } from "./ask.ts";
import { summarizeTitle, titleFromPrompt } from "./session-title.ts";
import { createSubagentTool } from "./subagents/tool.ts";
import { discoverSubagents, type SubagentConfig } from "./subagents/agents.ts";
import { runSubagent, type SubagentOutcome } from "./subagents/child.ts";
import { stubTheme } from "./theme.ts";
import { createApprovalExtension } from "./approvals.ts";
import {
  APPROVAL_MODE_ENTRY,
  APPROVAL_MODE_OPTIONS,
  DEFAULT_APPROVAL_MODE,
  isApprovalMode,
  type ApprovalMode,
} from "./approvals-config.ts";
import { createPlanTool, PLAN_ENTRY_TYPE, PLAN_PROMPT_APPEND, PlanState } from "./plan.ts";
import type { SystemPromptSpec } from "./system-prompt.ts";
import { formatTurnStatsMarkdown, turnStatsMeta, type TurnStats } from "./turn-stats.ts";
import { resolveAliasedCliModel } from "./model-aliases.ts";
import {
  assistantStopReasonToAcp,
  SessionProjection,
  type SessionUpdate,
  type TerminalOutputMode,
} from "./translate.ts";
import { createAcpUiContext } from "./ui-context.ts";
import {
  ADDITIONAL_DIRECTORIES_ENTRY,
  AdditionalDirectoriesError,
  additionalDirectoriesSupported,
  persistedAdditionalDirectoriesRecord,
  savedAdditionalDirectories,
  scopeExtensionLoaded,
  validateAdditionalDirectories,
  workspaceScopeExtension,
  WorkspaceScope,
  type DirectoryPlan,
} from "./workspace-scope.ts";

export interface ClientFeatures {
  /** Display-terminal `_meta` extension the client renders (`_meta.terminal_output[_delta]`). */
  terminalOutput: TerminalOutputMode;
  /** `clientCapabilities.elicitation.form` present. */
  formElicitation: boolean;
  /** `clientCapabilities.elicitation.url` present. */
  urlElicitation: boolean;
  /** Send ACP `plan` session updates. On unless the client sends `plan: false`; disabled after the first rejection. */
  planUpdates: boolean;
  /** Register the `plan` tool. On unless the client explicitly sends `plan: false`. */
  planTool: boolean;
  /** `clientCapabilities.session.notices` present. */
  notices: boolean;
  /** `clientCapabilities.session.compaction` present. */
  compaction: boolean;
  /** `clientCapabilities.subagents` present. */
  subagents: boolean;
  delegation: DelegationCapabilities;
}

export interface SessionOpenOptions {
  conn: AgentSideConnection;
  cwd: string;
  settings: Settings;
  modelRuntime: ModelRuntime;
  features: ClientFeatures;
  mcpServers: readonly McpServer[] | undefined;
  /**
   * How ACP `additionalDirectories` apply. `cwd` stays the project root for
   * skills and AGENTS.md; these roots only widen filesystem scope.
   */
  directoryPlan: DirectoryPlan;
  /** Existing pi session file to open (load/resume) or fork from. */
  sessionFile?: string;
  fork?: boolean;
  reason: "new" | "load" | "resume" | "fork";
  /** System-level instructions supplied by the ACP client. */
  systemPrompt?: SystemPromptSpec;
}

interface Inflight {
  settlement?: Promise<void>;
  resolve: (reason: StopReason) => void;
  reject: (error: Error) => void;
}

function readFileOrNull(path: string): string | null {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}

export class PiAcpSession {
  readonly cwd: string;
  readonly conn: AgentSideConnection;
  readonly projection: SessionProjection;

  private runtime!: AgentSessionRuntime;
  private readonly settings: Settings;
  private readonly features: ClientFeatures;
  private resourceDiagnostics: string[] = [];
  private eventBus: TappedEventBus | undefined;
  private readonly scope: WorkspaceScope;
  private readonly directoryPlan: DirectoryPlan;
  private scopeReady = false;
  private unsubscribe: (() => void) | undefined;
  private inflight: Inflight | undefined;
  private cancelled = false;
  private readonly trustedProjects = new Set<string>();
  private closed = false;
  private deliveryError: Error | undefined;
  private closePromise: Promise<void> | undefined;
  private lastEmit: Promise<void> = Promise.resolve();
  private _sessionId = "";
  private startupDiagnostics: string[] = [];
  private approvalMode: ApprovalMode = DEFAULT_APPROVAL_MODE;
  private readonly systemPrompt: SystemPromptSpec | undefined;
  private readonly plan: PlanState;
  /** Tools the user approved for the rest of this session. */
  private readonly approvedTools = new Set<string>();
  /** Wall-clock start of the current turn, for the stats line. */
  private turnStartedAt: number | undefined;
  /** Live subagent sessions, aborted when this session closes. */
  private readonly childSessions = new Set<AgentSession>();
  /** Truncated first-prompt title, kept until the model rewrites it. */
  private placeholderTitle: string | undefined;
  private titleRefined = false;

  private constructor(options: SessionOpenOptions) {
    this.cwd = options.cwd;
    this.conn = options.conn;
    this.settings = options.settings;
    this.features = options.features;
    this.systemPrompt = options.systemPrompt;
    this.scope = new WorkspaceScope(options.cwd);
    this.directoryPlan = options.directoryPlan;
    this.plan = new PlanState({
      emit: (update) => this.emitPlan(update),
      persist: (entries) => this.persistPlan(entries),
    });
    this.projection = new SessionProjection({
      cwd: options.cwd,
      // A delegated client terminal owns the presentation; the display-terminal
      // extension only applies when pi runs the command itself.
      terminalOutput: options.features.delegation.terminal
        ? "none"
        : options.features.terminalOutput,
      files: { read: readFileOrNull },
      notices: options.features.notices,
      compaction: options.features.compaction,
    });
  }

  get sessionId(): string {
    return this._sessionId;
  }

  get session(): AgentSession {
    return this.runtime.session;
  }

  get isRunning(): boolean {
    return this.inflight !== undefined;
  }

  get diagnostics(): string[] {
    return [...this.startupDiagnostics, ...this.resourceDiagnostics];
  }

  /** Canonical additional roots currently in filesystem scope (not including `cwd`). */
  get additionalDirectories(): string[] {
    return this.scope.enforced ? this.scope.additionalDirectories : [];
  }

  /** True only when this session opted into the path boundary. */
  get additionalDirectoriesEnforced(): boolean {
    return this.scope.enforced;
  }

  /** Why a shell command is outside the session roots, if the boundary is on. */
  shellDenial(command: string): string | undefined {
    return this.scope.shellDenial(command);
  }

  /**
   * Grow the persisted root list (`_pi/add_directory`) and turn the boundary on.
   * Same policy as a lifecycle request: absolute, not a filesystem root, not `$HOME`, at most 16.
   */
  addAdditionalDirectory(filePath: string): string[] {
    if (!additionalDirectoriesSupported())
      throw invalidParams("additionalDirectories are not available");
    if (!this.scopeReady) throw invalidParams("workspace scope is not loaded");
    let next: string[];
    try {
      next = validateAdditionalDirectories(
        [...(this.scope.enforced ? this.scope.additionalDirectories : []), filePath],
        this.cwd,
      );
    } catch (error: unknown) {
      if (error instanceof AdditionalDirectoriesError) throw invalidParams(error.message);
      throw error;
    }
    const changed =
      !this.scope.enforced || !sameDirectories(next, this.scope.additionalDirectories);
    this.scope.enforced = true;
    this.scope.setAdditional(next);
    if (changed) this.persistDirectoryRecord(next, true);
    return this.additionalDirectories;
  }

  static async open(options: SessionOpenOptions): Promise<PiAcpSession> {
    const session = new PiAcpSession(options);
    try {
      await session.boot(options);
      return session;
    } catch (error) {
      session.closed = true;
      session.unsubscribe?.();
      await session.runtime?.dispose().catch(() => undefined);
      throw error;
    }
  }

  // ------------------------------------------------------------------ //
  // Runtime creation                                                    //
  // ------------------------------------------------------------------ //

  private async boot(options: SessionOpenOptions): Promise<void> {
    const { settings, modelRuntime } = options;
    const agentDir = settings.agentDir ?? piSdk.getAgentDir();
    const sessionDir = settings.sessionDir;

    let sessionManager: SessionManager;
    if (options.sessionFile !== undefined && options.fork === true) {
      sessionManager = piSdk.SessionManager.forkFrom(options.sessionFile, this.cwd, sessionDir);
    } else if (options.sessionFile !== undefined) {
      sessionManager = piSdk.SessionManager.open(options.sessionFile, sessionDir, this.cwd);
    } else {
      sessionManager = piSdk.SessionManager.create(this.cwd, sessionDir);
    }
    this._sessionId = sessionManager.getSessionId();

    const mcp = planAcpMcpServers(options.mcpServers);

    // Every `pi.events.emit` from any extension flows through here; see extension-events.ts.
    this.eventBus = createTappedEventBus((channel, data) => this.onExtensionEvent(channel, data));
    const scopeEnabled = additionalDirectoriesSupported();

    const createRuntime: CreateAgentSessionRuntimeFactory = async ({
      cwd,
      agentDir: dir,
      sessionManager: sm,
      sessionStartEvent,
    }) => {
      const trusted = this.resolveProjectTrust(cwd, dir);
      const settingsManager = piSdk.SettingsManager.create(cwd, dir, { projectTrusted: trusted });
      const services = await piSdk.createAgentSessionServices({
        cwd,
        agentDir: dir,
        settingsManager,
        modelRuntime,
        modelRuntimeSignal: AbortSignal.timeout(15_000),
        resourceLoaderOptions: {
          eventBus: this.eventBus,
          extensionFactories: [
            ...(scopeEnabled ? [workspaceScopeExtension(this.scope)] : []),
            ...(settings.approvals
              ? [
                  createApprovalExtension({
                    conn: this.conn,
                    sessionId: () => this._sessionId,
                    approved: this.approvedTools,
                    agentDir: dir,
                    cwd,
                    mode: () => this.approvalMode,
                    onDiagnostic: (message) => {
                      if (!this.resourceDiagnostics.includes(message))
                        this.resourceDiagnostics.push(message);
                    },
                  }),
                ]
              : []),
            ...(mcp.servers.length > 0 ? [...piMcpExtensions(dir), mcp.extension] : []),
          ],
          systemPromptOverride: (base) => this.systemPrompt?.replace ?? base,
          appendSystemPromptOverride: (base) => {
            const appended = [...base];
            if (this.systemPrompt?.append !== undefined) appended.push(this.systemPrompt.append);
            // A replaced system prompt suppresses Pi's generated rules section.
            if (this.features.planTool && this.systemPrompt?.replace !== undefined) {
              appended.push(PLAN_PROMPT_APPEND);
            }
            return appended;
          },
        },
      });
      const customTools: ToolDefinition[] = [];
      if (this.features.planTool) customTools.push(createPlanTool(this.plan) as ToolDefinition);
      customTools.push(
        createAskTool({
          conn: this.conn,
          sessionId: () => this._sessionId,
          formElicitation: () => this.features.formElicitation,
          // Not awaited: `cancel()` waits for the turn to go idle, and the turn is
          // waiting for this tool call to return.
          cancelTurn: () => {
            void this.cancel().catch((error: unknown) =>
              logDebug(`cancel from ask failed: ${errorMessage(error)}`),
            );
          },
        }) as ToolDefinition,
      );
      if (settings.delegation) {
        customTools.push(
          ...createDelegatedTools({
            conn: this.conn,
            sessionId: this._sessionId,
            cwd,
            caps: this.features.delegation,
            autoResizeImages: settingsManager.getImageAutoResize(),
            shellPath: settingsManager.getShellPath(),
            commandPrefix: settingsManager.getShellCommandPrefix(),
            onTerminal: (toolCallId, terminalId) => {
              const update = this.projection.attachClientTerminal(toolCallId, terminalId);
              if (update !== undefined) this.emit(update);
            },
          }),
        );
      }
      // A tool with no agents to hand work to can never succeed, so it is not registered
      // at all. The list is a registration-time snapshot: an agent file added later shows
      // up in `/subagent:<name>` only after a new session.
      const subagentAgents = settings.subagents
        ? discoverSubagents({ cwd, agentDir: dir, scope: trusted ? "both" : "user" }).agents
        : [];
      if (subagentAgents.length > 0) {
        customTools.push(
          createSubagentTool({
            conn: this.conn,
            parentSessionId: () => this._sessionId,
            cwd,
            agentDir: dir,
            modelRuntime,
            settings,
            features: this.features,
            scope: this.scope,
            scopeEnabled,
            trusted,
            approvalMode: () => this.approvalMode,
            onChild: (child) => this.childSessions.add(child),
            onClosed: (child) => this.childSessions.delete(child),
          }) as ToolDefinition,
        );
      }
      let model;
      let thinkingLevel: ThinkingLevel | undefined;
      if (settings.model !== undefined) {
        const resolved = resolveAliasedCliModel({ cliModel: settings.model, modelRuntime });
        if (resolved.error !== undefined) throw new Error(resolved.error);
        if (resolved.warning !== undefined) logWarn(resolved.warning);
        model = resolved.model;
        thinkingLevel = resolved.thinkingLevel;
      }
      const created = await piSdk.createAgentSessionFromServices({
        services,
        sessionManager: sm,
        sessionStartEvent,
        customTools,
        tools: process.platform === "win32" ? ["-bash", "+powershell"] : ["-powershell", "+bash"],
        ...(model !== undefined ? { model } : {}),
        ...(thinkingLevel !== undefined ? { thinkingLevel } : {}),
      });
      const diagnostics = [
        ...services.diagnostics,
        ...services.resourceLoader.getExtensions().errors.map(({ path, error }) => ({
          type: "error" as const,
          message: `Failed to load extension "${path}": ${error}`,
        })),
        ...(trusted || !piSdk.hasTrustRequiringProjectResources(cwd)
          ? []
          : [
              {
                type: "warning" as const,
                message: `Project resources in ${cwd}/.pi were not loaded (untrusted). Run /trust to load them.`,
              },
            ]),
      ];
      return { ...created, services, diagnostics };
    };

    this.runtime = await piSdk.createAgentSessionRuntime(createRuntime, {
      cwd: this.cwd,
      agentDir,
      sessionManager,
      ...(options.reason !== "new"
        ? {
            sessionStartEvent: {
              type: "session_start",
              reason: options.reason === "load" ? "resume" : options.reason,
            },
          }
        : {}),
    });
    // Factories run during runtime creation, including a failed `registerMcpServer`.
    this.resourceDiagnostics.push(...mcp.diagnostics);
    this.runtime.setRebindSession(async () => this.bindSession());
    this.startupDiagnostics = this.runtime.diagnostics.map((d) => `${d.type}: ${d.message}`);
    if (this.runtime.modelFallbackMessage !== undefined)
      this.startupDiagnostics.push(this.runtime.modelFallbackMessage);
    await this.bindSession();
    this.installDirectories(scopeEnabled);
  }

  /**
   * Apply the lifecycle plan. The boundary stays off unless the client sent
   * `additionalDirectories` or `_meta.pi.restoreAdditionalDirectories`.
   */
  private installDirectories(scopeEnabled: boolean): void {
    const plan = this.directoryPlan;
    if (plan.warning !== undefined) {
      logWarn(plan.warning);
      this.resourceDiagnostics.push(`warning: ${plan.warning}`);
    }
    if (scopeEnabled) {
      const loaded = this.session.resourceLoader
        .getExtensions()
        .extensions.map((extension) => extension.path);
      this.scopeReady = scopeExtensionLoaded(loaded);
    }
    if (!scopeEnabled || plan.kind === "ignored" || plan.kind === "off") {
      this.scope.enforced = false;
      this.scope.setAdditional([]);
      if (scopeEnabled && plan.kind === "off") this.deactivateSavedDirectories();
      return;
    }
    if (!this.scopeReady) {
      throw internalError("workspace scope failed to load; refusing to enforce a path boundary");
    }
    let directories = plan.directories;
    if (plan.kind === "restore") {
      const saved = savedAdditionalDirectories(this.session.sessionManager.getBranch());
      try {
        directories = validateAdditionalDirectories(saved, this.cwd);
      } catch (error: unknown) {
        if (error instanceof AdditionalDirectoriesError) throw invalidParams(error.message);
        throw error;
      }
    }
    this.scope.enforced = true;
    this.scope.setAdditional(directories);
    this.persistDirectoryRecord(directories, true);
  }

  /** Keep the saved list for a later restore, but stop reporting or enforcing it. */
  private deactivateSavedDirectories(): void {
    const branch = this.session.sessionManager.getBranch();
    const record = persistedAdditionalDirectoriesRecord(branch);
    if (!record.enforced) return;
    this.persistDirectoryRecord(record.directories, false);
  }

  private persistDirectoryRecord(directories: readonly string[], enforced: boolean): void {
    const record = persistedAdditionalDirectoriesRecord(this.session.sessionManager.getBranch());
    if (record.enforced === enforced && sameDirectories(record.directories, directories)) return;
    this.session.sessionManager.appendCustomEntry(ADDITIONAL_DIRECTORIES_ENTRY, {
      directories: [...directories],
      enforced,
    });
  }

  private resolveProjectTrust(cwd: string, agentDir: string): boolean {
    if (this.settings.trustProjects || this.trustedProjects.has(cwd)) return true;
    if (!piSdk.hasTrustRequiringProjectResources(cwd)) return true;
    try {
      const store = new piSdk.ProjectTrustStore(agentDir);
      const decision = store.get(cwd);
      if (decision !== null) return decision;
      const preference = piSdk.SettingsManager.create(cwd, agentDir, {
        projectTrusted: false,
      }).getDefaultProjectTrust();
      return preference === "always";
    } catch (error: unknown) {
      logDebug(`project trust lookup failed: ${errorMessage(error)}`);
      return false;
    }
  }

  /** Persist a trust decision for the session cwd and reload resources. */
  async trustProject(remember: boolean): Promise<void> {
    if (remember) {
      new piSdk.ProjectTrustStore(this.runtime.services.agentDir).set(this.cwd, true);
    }
    this.trustedProjects.add(this.cwd);
    this.session.settingsManager.setProjectTrusted(true);
    await this.session.reload();
  }

  private async bindSession(): Promise<void> {
    this.unsubscribe?.();
    const session = this.runtime.session;
    const theme = session.resourceLoader.getThemes().themes[0] ?? stubTheme();
    await session.bindExtensions({
      uiContext: createAcpUiContext({
        conn: this.conn,
        sessionId: this._sessionId,
        emit: (update) => this.emit(update),
        formElicitation: () => this.features.formElicitation,
        theme,
      }),
      mode: "rpc",
      commandContextActions: {
        waitForIdle: () => this.session.waitForIdle(),
        newSession: async (options) => {
          const result = await this.runtime.newSession(options);
          if (!result.cancelled) await this.bindSession();
          return { cancelled: result.cancelled };
        },
        fork: async (entryId, options) => {
          const result = await this.runtime.fork(entryId, options);
          if (!result.cancelled) await this.bindSession();
          return { cancelled: result.cancelled };
        },
        navigateTree: async (targetId, options) => {
          const result = await this.session.navigateTree(targetId, options);
          return { cancelled: result.cancelled };
        },
        switchSession: async (sessionPath, options) => {
          const result = await this.runtime.switchSession(sessionPath, options);
          if (!result.cancelled) await this.bindSession();
          return result;
        },
        reload: async () => {
          await this.session.reload();
          this.publishCommands();
        },
      },
      shutdownHandler: () => {
        logDebug("extension requested shutdown; ignored in ACP mode");
      },
      onError: (error) => {
        this.emit({
          sessionUpdate: "session_info_update",
          _meta: piMeta({
            event: "extension_error",
            extensionPath: error.extensionPath,
            hook: error.event,
            error: error.error,
          }),
        });
      },
    });
    this.projection.setContextWindow(session.model?.contextWindow);
    this.projection.setToolOwner(toolOwnerLookup(session));
    this.projection.setToolLabel(toolLabelLookup(session));
    this.unsubscribe = session.subscribe((event) => this.onSessionEvent(event));
    this.approvalMode = DEFAULT_APPROVAL_MODE;
    this.plan.reset();
    this.approvedTools.clear();
    this.restoreApprovalMode();
    this.restorePlan();
  }

  /** Loaded extensions with the tools/commands/custom types they own. */
  extensions(): ExtensionInventoryEntry[] {
    return extensionInventory(this.session);
  }

  private onSessionEvent(event: AgentSessionEvent): void {
    if (event.type === "message_start" && event.message.role === "assistant") {
      const manager = this.session.sessionManager;
      this.projection.noteAssistantMessageId(
        nextAssistantMessageId(manager.getLeafId(), manager.getEntries()),
      );
    }
    for (const update of this.projection.onEvent(event)) this.emit(update);
    if (event.type === "agent_settled") this.settle();
  }

  private onExtensionEvent(channel: string, data: unknown): void {
    const facts = describeExtensionEvent(channel, data);
    this.emit({
      sessionUpdate: "session_info_update",
      _meta: piMeta({ event: "extension_event", inferred: true, ...facts }),
    });
  }

  /** Deliver an ACP-originated event to extensions (`_pi/emit_event`). */
  injectExtensionEvent(channel: string, data: unknown): void {
    this.eventBus?.inject(channel, data);
  }

  // ------------------------------------------------------------------ //
  // Emission                                                            //
  // ------------------------------------------------------------------ //

  /**
   * Plan updates get their own channel: a client that rejects the update type must
   * not trip `deliveryError`, or every later update would be dropped silently.
   */
  private emitPlan(update: SessionUpdate): void {
    if (this.closed || !this.features.planUpdates) return;
    this.conn.sessionUpdate({ sessionId: this._sessionId, update }).catch((error: unknown) => {
      this.features.planUpdates = false;
      logWarn(`client rejected plan update; plan updates disabled: ${errorMessage(error)}`);
    });
  }

  emit(update: SessionUpdate): void {
    if (this.closed || this.deliveryError) return;
    this.lastEmit = this.lastEmit
      .then(() => {
        if (this.deliveryError) return;
        return this.conn.sessionUpdate({ sessionId: this._sessionId, update });
      })
      .catch((error: unknown) => {
        this.deliveryError ??= error instanceof Error ? error : new Error(String(error));
        logWarn(`session/update failed: ${errorMessage(error)}`);
      });
  }

  async flush(): Promise<void> {
    await this.lastEmit;
    if (this.deliveryError) throw this.deliveryError;
  }

  text(text: string): void {
    this.emit({ sessionUpdate: "agent_message_chunk", content: { type: "text", text } });
  }

  // ------------------------------------------------------------------ //
  // Surfaces                                                            //
  // ------------------------------------------------------------------ //

  configOptions(): SessionConfigOption[] {
    const options = buildConfigOptions(this.session);
    if (this.settings.approvals) {
      options.push({
        type: "select",
        id: CONFIG_APPROVALS,
        name: "Approvals",
        category: "_approvals",
        description: "When tool calls run without asking",
        currentValue: this.approvalMode,
        options: APPROVAL_MODE_OPTIONS.map((mode) => ({
          value: mode.value,
          name: mode.name,
          description: mode.description,
        })),
      });
    }
    return options;
  }

  get currentApprovalMode(): ApprovalMode {
    return this.approvalMode;
  }

  setApprovalMode(modeId: string): void {
    if (!this.settings.approvals) throw invalidParams("approvals are disabled (--no-approvals)");
    if (!isApprovalMode(modeId)) throw invalidParams(`unknown approval mode: ${modeId}`);
    if (modeId === this.approvalMode) return;
    this.approvalMode = modeId;
    this.persistApprovalMode();
    this.publishConfigOptions();
  }

  private persistApprovalMode(): void {
    try {
      this.session.sessionManager.appendCustomEntry(APPROVAL_MODE_ENTRY, {
        mode: this.approvalMode,
      });
    } catch (error: unknown) {
      logDebug(`could not persist approval mode: ${errorMessage(error)}`);
    }
  }

  private restoreApprovalMode(): void {
    const branch = this.session.sessionManager.getBranch();
    for (let index = branch.length - 1; index >= 0; index -= 1) {
      const entry = branch[index];
      if (entry?.type !== "custom" || entry.customType !== APPROVAL_MODE_ENTRY) continue;
      const data = entry.data as { mode?: unknown } | undefined;
      if (typeof data?.mode === "string" && isApprovalMode(data.mode))
        this.approvalMode = data.mode;
      break;
    }
  }

  private restorePlan(): void {
    const branch = this.session.sessionManager.getBranch();
    for (let index = branch.length - 1; index >= 0; index -= 1) {
      const entry = branch[index];
      if (entry?.type !== "custom" || entry.customType !== PLAN_ENTRY_TYPE) continue;
      const data = entry.data as { entries?: unknown } | undefined;
      if (Array.isArray(data?.entries)) this.plan.restore(data.entries as PlanEntry[]);
      break;
    }
  }

  private persistPlan(entries: readonly PlanEntry[]): void {
    try {
      this.session.sessionManager.appendCustomEntry(PLAN_ENTRY_TYPE, { entries });
    } catch (error: unknown) {
      logDebug(`could not persist ACP plan: ${errorMessage(error)}`);
    }
  }

  availableCommands(): AvailableCommand[] {
    return availableCommandsFor(
      this.session.resourceLoader.getSkills().skills,
      this.session.promptTemplates,
      this.subagentAgents(),
    );
  }

  /** Subagents this session can hand work to; project agents only when trusted. */
  subagentAgents(): SubagentConfig[] {
    if (!this.settings.subagents || this.runtime === undefined) return [];
    return discoverSubagents({
      cwd: this.cwd,
      agentDir: this.runtime.services.agentDir,
      scope: this.subagentScope(),
    }).agents;
  }

  private subagentScope(): "user" | "both" {
    if (this.runtime === undefined) return "user";
    const agentDir = this.runtime.services.agentDir;
    return this.resolveProjectTrust(this.cwd, agentDir) ? "both" : "user";
  }

  /**
   * Run one subagent outside a model turn, for the `/subagent:<name> <task>`
   * command. The child announces itself exactly like a model-driven one.
   */
  async runSubagentCommand(
    name: string,
    task: string,
  ): Promise<{ outcome?: SubagentOutcome; error?: string }> {
    if (!this.settings.subagents) return { error: "subagents are disabled (--no-subagents)" };
    const agentDir = this.runtime.services.agentDir;
    const trusted = this.subagentScope() === "both";
    const agents = discoverSubagents({
      cwd: this.cwd,
      agentDir,
      scope: trusted ? "both" : "user",
    }).agents;
    const agent = agents.find((candidate) => candidate.name === name);
    if (agent === undefined) {
      const known = agents.map((candidate) => `\`${candidate.name}\``).join(", ");
      return {
        error: `Unknown subagent \`${name}\`${known === "" ? "" : ` — available: ${known}`}`,
      };
    }
    const outcome = await runSubagent({
      conn: this.conn,
      parentSessionId: () => this._sessionId,
      cwd: this.cwd,
      agentDir,
      modelRuntime: this.runtime.services.modelRuntime,
      settings: this.settings,
      features: this.features,
      scope: this.scope,
      scopeEnabled: additionalDirectoriesSupported(),
      trusted,
      approvalMode: () => this.approvalMode,
      agent,
      task,
      signal: undefined,
      onChild: (child) => this.childSessions.add(child),
      onClosed: (child) => this.childSessions.delete(child),
    });
    return { outcome };
  }

  publishCommands(): void {
    this.emit({
      sessionUpdate: "available_commands_update",
      availableCommands: this.availableCommands(),
    });
  }

  publishConfigOptions(): void {
    this.emit({ sessionUpdate: "config_option_update", configOptions: this.configOptions() });
  }

  /** Title the session from its first prompt; no-op once a name exists. */
  autoTitle(prompt: string): void {
    if (this.session.sessionName !== undefined) return;
    const title = titleFromPrompt(prompt);
    if (title === undefined) return;
    try {
      this.session.setSessionName(title);
    } catch (error: unknown) {
      logDebug(`could not set session name: ${errorMessage(error)}`);
    }
    this.emit({ sessionUpdate: "session_info_update", title, updatedAt: new Date().toISOString() });
    // A slash command says nothing about the session, so it keeps its own label.
    if (!prompt.trimStart().startsWith("/")) this.placeholderTitle = title;
  }

  /**
   * Replace the truncated placeholder with a model-written title once the first
   * turn has settled. Best-effort: the placeholder stays on any failure, and a name
   * the client or pi set in the meantime wins.
   */
  private async refineTitle(): Promise<void> {
    if (this.titleRefined || this.placeholderTitle === undefined) return;
    this.titleRefined = true;
    const placeholder = this.placeholderTitle;
    const model = this.session.model;
    const modelRuntime = this.runtime?.services.modelRuntime;
    if (model === undefined || modelRuntime === undefined) return;
    const title = await summarizeTitle({
      modelRuntime,
      model,
      messages: this.session.messages,
    });
    if (title === undefined || title === placeholder || this.closed) return;
    if (this.session.sessionName !== placeholder) return;
    try {
      this.session.setSessionName(title);
    } catch (error: unknown) {
      logDebug(`could not set session name: ${errorMessage(error)}`);
      return;
    }
    this.emit({ sessionUpdate: "session_info_update", title, updatedAt: new Date().toISOString() });
  }

  replayHistory(): void {
    const manager = this.session.sessionManager;
    const replay = buildReplay(
      manager.buildContextEntries(),
      this.cwd,
      manager.getEntries(),
      toolLabelLookup(this.session),
    );
    for (const update of replay.updates) this.emit(update);
    if (replay.usage !== undefined) {
      this.emit({
        sessionUpdate: "session_info_update",
        _meta: piMeta({ event: "prompt_usage", usage: replay.usage }),
      });
    }
    const title = replay.title ?? this.session.sessionName;
    if (title !== undefined) {
      this.emit({
        sessionUpdate: "session_info_update",
        title,
        updatedAt: new Date().toISOString(),
      });
    }
  }

  async setModel(value: string): Promise<void> {
    const models = [...this.session.modelRuntime.getAvailableSnapshot()];
    const model = findModel(models, value);
    if (model === undefined) throw invalidParams(`unknown model: ${value}`);
    if (this.session.model !== undefined && modelValue(this.session.model) === modelValue(model))
      return;
    try {
      await this.session.setModel(model, { persist: true });
    } catch (error: unknown) {
      throw invalidParams(`cannot switch to ${value}: ${errorMessage(error)}`);
    }
    this.projection.setContextWindow(model.contextWindow);
  }

  setThinking(level: string): void {
    const levels = this.session.getAvailableThinkingLevels();
    if (!(levels as string[]).includes(level))
      throw invalidParams(`unknown thinking level: ${level}`);
    this.session.setThinkingLevel(level as ThinkingLevel, { persist: true });
  }

  // ------------------------------------------------------------------ //
  // Prompt lifecycle                                                    //
  // ------------------------------------------------------------------ //

  /**
   * Pi steer: deliver after the current assistant turn finishes its tool calls,
   * before the next model call. Used by `_session/steering` and by a concurrent
   * `session/prompt`. A follow-up that should wait until the turn ends is a
   * later `session/prompt` from the client (pi's Alt+Enter), not this path.
   */
  async steer(text: string, images: Parameters<AgentSession["steer"]>[1]): Promise<void> {
    await this.session.steer(text, images);
  }

  async prompt(text: string, images: Parameters<AgentSession["steer"]>[1]): Promise<StopReason> {
    if (this.closed || this.closePromise) throw internalError("session is closing or closed");
    if (this.deliveryError) throw this.deliveryError;
    if (this.inflight?.settlement) {
      await this.inflight.settlement;
      return this.prompt(text, images);
    }
    if (this.inflight !== undefined) {
      await this.steer(text, images);
      return "end_turn";
    }
    this.cancelled = false;
    this.projection.beginPrompt();
    this.projection.setContextWindow(this.session.model?.contextWindow);

    return new Promise<StopReason>((resolve, reject) => {
      const inflight: Inflight = { resolve, reject };
      this.inflight = inflight;
      let accepted = false;
      const run = this.session.prompt(text, {
        images: images !== undefined && images.length > 0 ? images : undefined,
        source: "rpc",
        // Called only after pi accepts the prompt (`started`, `handled`, or `queued`).
        preflightResult: () => {
          accepted = true;
          // Duration is measured from acceptance, so pre-prompt work does not count.
          this.turnStartedAt = Date.now();
        },
      });
      run.then(
        () => {
          // pi resolves prompt() after the full run; `agent_settled` normally settles
          // first, but a prompt that short-circuits (extension command, "handled"
          // input) never emits it.
          if (this.inflight === inflight && this.session.isIdle) this.settle();
        },
        (error: unknown) => {
          if (this.inflight !== inflight) return;
          this.inflight = undefined;
          const message = errorMessage(error);
          if (!accepted && looksLikeAuthError(error)) {
            inflight.reject(authRequired(message));
          } else if (!accepted) {
            inflight.reject(invalidParams(message));
          } else {
            inflight.reject(internalError(message));
          }
        },
      );
    });
  }

  private settle(): void {
    const inflight = this.inflight;
    if (inflight === undefined || inflight.settlement) return;
    if (this.placeholderTitle !== undefined) void this.refineTitle();
    const changes = this.projection.fileChanges();
    if (changes.length > 0) {
      this.emit({
        sessionUpdate: "session_info_update",
        _meta: piMeta({ event: "file_changes", files: changes }),
      });
    }
    const error = this.cancelled ? undefined : this.projection.promptError;
    const failureKind = error !== undefined ? classifyFailure(error) : undefined;
    if (error !== undefined && failureKind !== undefined) {
      this.emit({
        sessionUpdate: "session_info_update",
        _meta: piMeta({ event: "failure", kind: failureKind, message: error }),
      });
    }
    const cancelled = this.cancelled;
    const stopReason = assistantStopReasonToAcp(this.projection.lastAssistant);
    // A failed turn rejects `session/prompt`; ACP has no stop reason for that.
    const statsStopReason = cancelled ? "cancelled" : error !== undefined ? undefined : stopReason;
    // Display-only trailer: one message chunk keeps it out of the session file.
    this.emitTurnStats(statsStopReason);
    this.emitUsage();
    this.turnStartedAt = undefined;
    inflight.settlement = this.flush()
      .then(
        () => {
          if (cancelled) inflight.resolve("cancelled");
          else if (error !== undefined)
            inflight.reject(
              failureKind === "auth_required"
                ? authRequired(error, piMeta({ assistantError: true, failure: failureKind }))
                : internalError(error, piMeta({ assistantError: true, failure: failureKind })),
            );
          else inflight.resolve(stopReason);
        },
        (failure: unknown) => {
          inflight.reject(internalError(`session delivery failed: ${errorMessage(failure)}`));
        },
      )
      .finally(() => {
        if (this.inflight === inflight) this.inflight = undefined;
      });
  }

  /** Duration, tokens, cost and context of the turn that just finished. */
  private turnStats(stopReason: StopReason | undefined): TurnStats {
    const startedAt = this.turnStartedAt;
    const context = this.session.getContextUsage();
    return {
      durationMs: startedAt !== undefined ? Date.now() - startedAt : 0,
      generationMs: this.projection.promptGenerationMs(),
      usage: this.projection.promptUsage(),
      lastPrompt: this.projection.promptLastPrompt(),
      context:
        context !== undefined ? { used: context.tokens, window: context.contextWindow } : undefined,
      costUsd: this.projection.promptCost(),
      stopReason,
    };
  }

  /**
   * Append the stats for the turn that just settled. Display-only: it rides a
   * normal message chunk, so it never reaches the session file or the model.
   */
  private emitTurnStats(stopReason: StopReason | undefined): void {
    const stats = this.turnStats(stopReason);
    // No model request in this turn (e.g. an extension command): no stats line.
    if (stats.lastPrompt === undefined) return;
    this.emit({
      sessionUpdate: "agent_message_chunk",
      content: {
        type: "text",
        text: `\n\n\n${formatTurnStatsMarkdown(stats)}`,
      },
      _meta: piMeta(turnStatsMeta(stats)),
    });
  }

  /**
   * Keep the client's usage indicator current: context now, cumulative session
   * cost, and this turn's numbers in `_meta`.
   */
  private emitUsage(): void {
    const context = this.session.getContextUsage();
    const used = context?.tokens;
    const size = context?.contextWindow;
    if (used === undefined || used === null || size === undefined || size <= 0) return;
    const cost = this.session.getSessionStats().cost;
    this.emit({
      sessionUpdate: "usage_update",
      used,
      size,
      ...(cost > 0 ? { cost: { amount: cost, currency: "USD" } } : {}),
    });
  }

  async cancel(): Promise<void> {
    this.cancelled = true;
    this.session.clearQueue();
    this.session.abortBash();
    if (this.session.isCompacting) this.session.abortCompaction();
    if (this.session.isRetrying) this.session.abortRetry();
    try {
      await this.session.abort();
    } catch (error: unknown) {
      logDebug(`abort failed: ${errorMessage(error)}`);
    }
    this.projection.clearOpenToolCalls();
    // `agent_settled` follows the abort; settle defensively if it does not.
    if (this.inflight !== undefined && this.session.isIdle) this.settle();
  }

  close(): Promise<void> {
    this.closePromise ??= this.closeOnce();
    return this.closePromise;
  }

  private async closeOnce(): Promise<void> {
    if (this.closed) return;
    this.cancelled = true;
    try {
      await this.session.abort();
    } catch {
      // ignore
    }
    if (this.inflight !== undefined) this.settle();
    for (const child of this.childSessions) {
      await child
        .abort()
        .catch((error: unknown) => logDebug(`subagent abort failed: ${errorMessage(error)}`));
    }
    this.childSessions.clear();
    await this.flush().catch((error: unknown) =>
      logDebug(`close delivery failed: ${errorMessage(error)}`),
    );
    this.closed = true;
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    try {
      await this.runtime.dispose();
    } catch (error: unknown) {
      logDebug(`runtime dispose failed: ${errorMessage(error)}`);
    }
  }
}

function sameDirectories(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((dir, index) => dir === right[index]);
}
