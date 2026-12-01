/**
 * Tool-call approvals over ACP `session/request_permission`.
 *
 * Pi has no built-in approval policy: a gate is an extension `tool_call` handler
 * that can block. `request_permission` is the ACP call clients render natively
 * (Zed draws allow/reject buttons for it), so approvals use it directly instead
 * of the elicitation fallback in ui-context.ts.
 *
 * Which calls run, ask, or are refused comes from `<agentDir>/approvals.json`
 * (see approvals-config.ts). An allow rule runs the tool silently; an ask rule
 * (or the legacy fallback) prompts; a deny rule blocks with its reason.
 */

import type { AgentSideConnection, PermissionOption } from "@agentclientprotocol/sdk";
import type { InlineExtension } from "@earendil-works/pi-coding-agent";
import { join } from "node:path";
import { errorMessage, logWarn } from "../log.ts";
import {
  evaluateApprovals,
  loadApprovalsConfig,
  type ApprovalDecision,
  type ApprovalMode,
} from "./approvals-config.ts";

const ALLOW_ONCE = "allow-once";
const ALLOW_ALWAYS = "allow-always";
const REJECT = "reject-once";
const MAX_SUMMARY = 120;

export interface ApprovalDeps {
  conn: Pick<AgentSideConnection, "requestPermission">;
  sessionId: () => string;
  /** Tools the user already approved for the rest of this session. */
  approved: Set<string>;
  /** Agent dir holding `approvals.json`. */
  agentDir: string;
  /** Session cwd, for cwd-relative `path` rules. */
  cwd: string;
  /** Current approval mode (policy / yolo / readonly). */
  mode: () => ApprovalMode;
  /** Report an `approvals.json` problem to the client, once per distinct message. */
  onDiagnostic?: (message: string) => void;
}

const APPROVAL_OPTIONS: PermissionOption[] = [
  { optionId: ALLOW_ONCE, name: "Allow once", kind: "allow_once" },
  { optionId: ALLOW_ALWAYS, name: "Always allow this session", kind: "allow_always" },
  { optionId: REJECT, name: "Reject", kind: "reject_once" },
];

function summarize(toolName: string, input: unknown): string {
  const record =
    typeof input === "object" && input !== null ? (input as Record<string, unknown>) : {};
  for (const key of ["command", "file_path", "path", "filePath"]) {
    const value = record[key];
    if (typeof value !== "string" || value.trim() === "") continue;
    const firstLine = value.trim().split("\n")[0] ?? "";
    const text =
      firstLine.length > MAX_SUMMARY ? `${firstLine.slice(0, MAX_SUMMARY - 1)}…` : firstLine;
    return `${toolName}: ${text}`;
  }
  return toolName;
}

function denialReason(toolName: string, decision: ApprovalDecision): string {
  const rule = decision.rule !== undefined ? ` (approvals.json rule ${decision.rule})` : "";
  const detail = decision.reason !== undefined ? `: ${decision.reason}` : "";
  return `${toolName} is denied by policy${rule}${detail}`;
}

export function createApprovalExtension(deps: ApprovalDeps): InlineExtension {
  return {
    name: "acp-approvals",
    hidden: true,
    factory(pi) {
      const configFile = join(deps.agentDir, "approvals.json");
      const reported = new Set<string>();
      pi.on("tool_call", async (event) => {
        const { policy, diagnostics } = loadApprovalsConfig(configFile);
        for (const diagnostic of diagnostics) {
          if (reported.has(diagnostic)) continue;
          reported.add(diagnostic);
          logWarn(diagnostic);
          deps.onDiagnostic?.(`warning: ${diagnostic}`);
        }
        const decision = evaluateApprovals(
          { tool: event.toolName, input: event.input, cwd: deps.cwd },
          policy,
          deps.mode(),
        );
        if (decision.action === "allow") return;
        if (decision.action === "deny") {
          return { block: true, reason: denialReason(event.toolName, decision) };
        }
        if (deps.approved.has(event.toolName)) return;
        let response;
        try {
          response = await deps.conn.requestPermission({
            sessionId: deps.sessionId(),
            toolCall: {
              toolCallId: event.toolCallId,
              title: summarize(event.toolName, event.input),
              kind:
                event.toolName === "bash" || event.toolName === "powershell" ? "execute" : "edit",
              status: "pending",
              rawInput: event.input,
            },
            options: APPROVAL_OPTIONS,
          });
        } catch (error: unknown) {
          logWarn(`approval request failed: ${errorMessage(error)}`);
          return { block: true, reason: `approval request failed: ${errorMessage(error)}` };
        }
        const outcome = response.outcome;
        if (outcome.outcome !== "selected")
          return { block: true, reason: "user cancelled the approval prompt" };
        if (outcome.optionId === ALLOW_ALWAYS) {
          deps.approved.add(event.toolName);
          return;
        }
        if (outcome.optionId === ALLOW_ONCE) return;
        return { block: true, reason: `user rejected ${event.toolName}` };
      });
    },
  };
}
