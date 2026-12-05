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

import type {
  AgentSideConnection,
  PermissionOption,
  ToolCallContent,
  ToolCallLocation,
} from "@agentclientprotocol/sdk";
import type { InlineExtension } from "@earendil-works/pi-coding-agent";
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { errorMessage, logDebug, logWarn } from "../log.ts";
import { firstChangedLine, MAX_PREVIEW_BYTES, previewFileChange } from "./approval-preview.ts";
import {
  evaluateApprovals,
  loadApprovalsConfig,
  type ApprovalDecision,
  type ApprovalMode,
} from "./approvals-config.ts";
import { piMeta } from "./meta.ts";
import {
  absoluteToolPath,
  classifyToolCall,
  diffStats,
  isFileMutationTool,
  relativeDisplayPath,
  stripRedundantCd,
} from "./tool-facts.ts";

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

/** The three choices README documents; clients render these as native buttons. */
const APPROVAL_OPTIONS: PermissionOption[] = [
  { optionId: ALLOW_ONCE, name: "Allow once", kind: "allow_once" },
  { optionId: ALLOW_ALWAYS, name: "Always allow this session", kind: "allow_always" },
  { optionId: REJECT, name: "Reject", kind: "reject_once" },
];

function summarize(toolName: string, input: unknown, cwd: string): string {
  const record =
    typeof input === "object" && input !== null ? (input as Record<string, unknown>) : {};
  for (const key of ["command", "file_path", "path", "filePath"]) {
    const value = record[key];
    if (typeof value !== "string" || value.trim() === "") continue;
    // Shown the way the tool card shows it: a path or a command inside the session is short.
    const shown =
      key === "command"
        ? stripRedundantCd(value.trim(), cwd, toolName === "powershell")
        : relativeDisplayPath(value.trim(), cwd);
    const firstLine = shown.split("\n")[0] ?? "";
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

/**
 * Content for the permission prompt: the diff `write`/`edit` would produce, so the
 * user approves the change and not just the path. Nothing is executed here, and a
 * change that cannot be replayed exactly falls back to the path alone.
 */
async function changePreview(
  toolName: string,
  input: unknown,
  cwd: string,
): Promise<{ content?: ToolCallContent[]; locations?: ToolCallLocation[] }> {
  if (!isFileMutationTool(toolName)) return {};
  const path = absoluteToolPath(input, cwd);
  if (path === undefined) return {};
  const oldText = await readTextOrNull(path);
  // An unreadable file keeps the path only: guessing either side would lie.
  if (oldText === undefined) return { locations: [{ path }] };
  const preview = previewFileChange(toolName, input, oldText);
  if (preview === undefined) return { locations: [{ path }] };
  const line = preview.oldText === null ? 1 : firstChangedLine(preview.oldText, preview.newText);
  return {
    content: [
      {
        type: "diff",
        path,
        ...(preview.oldText !== null ? { oldText: preview.oldText } : {}),
        newText: preview.newText,
        _meta: piMeta({
          fileChange: preview.oldText === null ? "add" : "update",
          diffStats: diffStats(preview.oldText, preview.newText),
        }),
      },
    ],
    locations: [{ path, ...(line !== undefined ? { line } : {}) }],
  };
}

/**
 * `null` when the file does not exist yet, `undefined` when it cannot be previewed:
 * unreadable, not a regular file, or too large to send in one request.
 */
async function readTextOrNull(path: string): Promise<string | null | undefined> {
  try {
    const info = await stat(path);
    if (!info.isFile() || info.size > MAX_PREVIEW_BYTES) return undefined;
    const text = await readFile(path, "utf8");
    // A NUL byte means binary: a line diff of it means nothing.
    return text.includes("\0") ? undefined : text;
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    logDebug(`approval preview cannot read ${path}: ${errorMessage(error)}`);
    return undefined;
  }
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
          const preview = await changePreview(event.toolName, event.input, deps.cwd);
          response = await deps.conn.requestPermission({
            sessionId: deps.sessionId(),
            toolCall: {
              toolCallId: event.toolCallId,
              title: summarize(event.toolName, event.input, deps.cwd),
              // Was hardcoded to `edit` for every non-shell tool, which mislabelled
              // approved `read` and MCP calls; the projection already classifies them.
              kind: classifyToolCall(event.toolName, event.input, deps.cwd).kind,
              status: "pending",
              rawInput: event.input,
              ...preview,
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
