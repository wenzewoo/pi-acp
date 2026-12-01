/**
 * Plans backed by a model-callable tool.
 *
 * Pi has no server-side plan source, so the adapter exposes one small tool
 * that lets the model publish and update its checklist. The state is
 * persisted as a custom session entry and replayed on session/load.
 */

import type { PlanEntry, PlanEntryPriority, PlanEntryStatus } from "@agentclientprotocol/sdk";
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import type { SessionUpdate } from "./translate.ts";

export const PLAN_ENTRY_TYPE = "acp.plan";
const MAX_ENTRIES = 50;

export interface PlanEntryInput {
  content: string;
  status?: PlanEntryStatus;
  priority?: PlanEntryPriority;
}

export interface PlanCallbacks {
  emit(update: SessionUpdate): void;
  persist(entries: readonly PlanEntry[]): void;
}

function normalizeEntry(entry: PlanEntryInput): PlanEntry {
  const content = entry.content.trim();
  if (content.length === 0) throw new Error("plan entry content must not be empty");
  const status = entry.status ?? "pending";
  const priority = entry.priority ?? "medium";
  if (!["pending", "in_progress", "completed"].includes(status)) {
    throw new Error(`invalid plan status: ${String(status)}`);
  }
  if (!["high", "medium", "low"].includes(priority)) {
    throw new Error(`invalid plan priority: ${String(priority)}`);
  }
  return { content, status, priority };
}

export class PlanState {
  private entries: PlanEntry[] = [];
  private readonly callbacks: PlanCallbacks;

  constructor(callbacks: PlanCallbacks) {
    this.callbacks = callbacks;
  }

  current(): PlanEntry[] {
    return this.entries.map((entry) => ({ ...entry }));
  }

  /** Replace the complete list, as required by the ACP plan update contract. */
  set(rawEntries: readonly PlanEntryInput[]): PlanEntry[] {
    const entries = rawEntries.slice(0, MAX_ENTRIES).map(normalizeEntry);
    this.entries = entries;
    this.publish();
    this.callbacks.persist(entries);
    return this.current();
  }

  /** Restore persisted entries without writing them back. */
  restore(rawEntries: readonly PlanEntry[]): void {
    try {
      this.entries = rawEntries.slice(0, MAX_ENTRIES).map(normalizeEntry);
    } catch {
      this.entries = [];
    }
    if (this.entries.length > 0) this.publish();
  }

  clear(): void {
    this.entries = [];
    this.publish();
    this.callbacks.persist([]);
  }

  /** Drop in-memory state without emitting or persisting (session replacement). */
  reset(): void {
    this.entries = [];
  }

  private publish(): void {
    this.callbacks.emit({ sessionUpdate: "plan", entries: this.current() });
  }
}

const planParameters = Type.Object({
  entries: Type.Array(
    Type.Object({
      content: Type.String({ description: "Human-readable step description" }),
      status: Type.Optional(
        Type.Union(
          [Type.Literal("pending"), Type.Literal("in_progress"), Type.Literal("completed")],
          {
            description: "Current execution status (default: pending)",
          },
        ),
      ),
      priority: Type.Optional(
        Type.Union([Type.Literal("high"), Type.Literal("medium"), Type.Literal("low")], {
          description: "Relative importance (default: medium)",
        }),
      ),
    }),
    {
      description:
        "The complete plan. Always send every step with its current status; the client replaces the previous plan.",
    },
  ),
});

export function createPlanTool(plan: PlanState): ToolDefinition<typeof planParameters> {
  return {
    name: "plan",
    label: "Plan",
    description:
      "Create or update the visible execution plan for a multi-step task. Send the complete list of steps with their current status. Use an empty list to clear the plan.",
    promptSnippet: "Maintain the visible execution plan for multi-step work",
    promptGuidelines: [
      "Use plan for tasks with several distinct steps; update it as work progresses.",
      "Mark exactly one step in_progress while working on it and completed when it is done.",
    ],
    parameters: planParameters,
    async execute(_toolCallId, params) {
      const entries = plan.set(params.entries);
      const summary =
        entries.length === 0
          ? "Plan cleared."
          : entries
              .map((entry, index) => `${index + 1}. [${entry.status}] ${entry.content}`)
              .join("\n");
      return {
        content: [{ type: "text", text: summary }],
        details: { entries },
      };
    },
  };
}
