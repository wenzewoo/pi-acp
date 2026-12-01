/**
 * `~/.pi/agent/approvals.json`: per-tool policy for tool-call approvals.
 *
 * Rules are evaluated in file order and the first match wins, so `deny` rules
 * belong at the top. Anything the file does not answer falls back to the legacy
 * behavior (shell/file mutations ask, everything else runs). An unreadable or
 * invalid file is ignored as a whole: dropping only the bad rules could turn a
 * `deny` into an `allow`.
 */

import { readFileSync, statSync } from "node:fs";
import { isAbsolute, relative } from "node:path";
import { absoluteToolPath, toolPath } from "./tool-facts.ts";

export type ApprovalAction = "allow" | "ask" | "deny";

/**
 * How the policy is applied, chosen per session (ACP config option `approvals`).
 *
 * - `policy`: `approvals.json` decides; unmatched calls keep the legacy gate.
 * - `yolo`: everything runs, the file is ignored entirely.
 * - `readonly`: file `deny` rules still apply, mutations are refused, reads run.
 */
export type ApprovalMode = "policy" | "yolo" | "readonly";

/** Session custom entry storing the chosen mode. */
export const APPROVAL_MODE_ENTRY = "acp.approvals";
export const DEFAULT_APPROVAL_MODE: ApprovalMode = "policy";

const APPROVAL_MODES: ReadonlySet<string> = new Set(["policy", "yolo", "readonly"]);

export function isApprovalMode(value: string): value is ApprovalMode {
  return APPROVAL_MODES.has(value);
}

/**
 * Dropdown entries. Clients that only render `name` must still convey the
 * behavior, so each label carries it.
 */
export const APPROVAL_MODE_OPTIONS: readonly {
  value: ApprovalMode;
  name: string;
  description: string;
}[] = [
  { value: "policy", name: "Policy", description: "allow / ask / deny rules from approvals.json" },
  { value: "yolo", name: "YOLO", description: "run every tool call without asking" },
  {
    value: "readonly",
    name: "Read-only",
    description: "deny shell, file writes, and MCP tools; allow reads",
  },
];

/** Tools that ask when no rule and no `default` decides otherwise. */
export const FALLBACK_ASK_TOOLS: ReadonlySet<string> = new Set([
  "bash",
  "powershell",
  "write",
  "edit",
]);

const SHELL_TOOLS: ReadonlySet<string> = new Set(["bash", "powershell"]);
/** Tools refused in `readonly` mode. */
const MUTATING_TOOLS: ReadonlySet<string> = new Set(["bash", "powershell", "write", "edit"]);
const ACTIONS: ReadonlySet<string> = new Set(["allow", "ask", "deny"]);
const CONFIG_VERSION = 1;

export interface ApprovalContext {
  tool: string;
  input: unknown;
  cwd: string;
}

export interface ApprovalDecision {
  action: ApprovalAction;
  /** Rule-provided reason (`deny` only). */
  reason?: string;
  /** 1-based rule number in `approvals.json`. */
  rule?: number;
}

interface GlobPattern {
  regex: RegExp;
  /** Absolute patterns only match the absolute path. */
  absolute: boolean;
}

interface CompiledRule {
  /** `tool` glob; undefined matches every tool. */
  tool?: RegExp;
  command?: RegExp;
  path?: GlobPattern[];
  input?: RegExp;
  action: ApprovalAction;
  reason?: string;
}

export interface ApprovalsPolicy {
  rules: CompiledRule[];
  defaultAction?: ApprovalAction;
}

export interface ApprovalsLoad {
  policy: ApprovalsPolicy;
  /** Configuration problems; empty for a missing file and for a valid one. */
  diagnostics: string[];
}

export const EMPTY_POLICY: ApprovalsPolicy = Object.freeze({ rules: [] }) as ApprovalsPolicy;

// ---------------------------------------------------------------------- //
// Loading                                                                 //
// ---------------------------------------------------------------------- //

interface CacheEntry {
  mtimeMs: number;
  size: number;
  result: ApprovalsLoad;
}

const cache = new Map<string, CacheEntry>();

/**
 * Read and compile `file`, reusing the previous result until its mtime or size
 * changes, so editing the file takes effect without restarting the session.
 */
export function loadApprovalsConfig(file: string): ApprovalsLoad {
  let stat;
  try {
    stat = statSync(file);
  } catch {
    cache.delete(file);
    return { policy: EMPTY_POLICY, diagnostics: [] };
  }
  const hit = cache.get(file);
  if (hit !== undefined && hit.mtimeMs === stat.mtimeMs && hit.size === stat.size)
    return hit.result;
  let result: ApprovalsLoad;
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (error: unknown) {
    result = invalid(`cannot read ${file}: ${message(error)}`);
    cache.set(file, { mtimeMs: stat.mtimeMs, size: stat.size, result });
    return result;
  }
  result = parseApprovalsConfig(text, file);
  cache.set(file, { mtimeMs: stat.mtimeMs, size: stat.size, result });
  return result;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function invalid(detail: string): ApprovalsLoad {
  return {
    policy: EMPTY_POLICY,
    diagnostics: [`${detail}; approvals fall back to asking`],
  };
}

// ---------------------------------------------------------------------- //
// Parsing                                                                 //
// ---------------------------------------------------------------------- //

/** Compile a raw `approvals.json` document. Invalid content ignores the whole file. */
export function parseApprovalsConfig(text: string, label = "approvals.json"): ApprovalsLoad {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error: unknown) {
    return invalid(`${label} is not valid JSON: ${message(error)}`);
  }
  if (!isRecord(raw)) return invalid(`${label} must contain a JSON object`);
  if (raw["version"] !== undefined && raw["version"] !== CONFIG_VERSION) {
    return invalid(`${label} has unsupported version ${JSON.stringify(raw["version"])}`);
  }

  const defaultAction = raw["default"];
  if (defaultAction !== undefined && !isAction(defaultAction)) {
    return invalid(`${label} "default" must be one of allow, ask, deny`);
  }

  const rawRules = raw["rules"];
  if (rawRules !== undefined && !Array.isArray(rawRules)) {
    return invalid(`${label} "rules" must be an array`);
  }

  const rules: CompiledRule[] = [];
  for (const [index, rawRule] of (rawRules ?? []).entries()) {
    const parsed = compileRule(rawRule);
    if ("error" in parsed) return invalid(`${label} rule ${index + 1}: ${parsed.error}`);
    rules.push(parsed.rule);
  }
  return {
    policy: {
      rules,
      ...(defaultAction !== undefined ? { defaultAction } : {}),
    },
    diagnostics: [],
  };
}

function compileRule(value: unknown): { rule: CompiledRule } | { error: string } {
  if (!isRecord(value)) return { error: "must be an object" };
  const action = value["action"];
  if (!isAction(action)) return { error: '"action" must be one of allow, ask, deny' };

  const rule: CompiledRule = { action };

  const tool = value["tool"];
  if (tool !== undefined) {
    const patterns = typeof tool === "string" ? [tool] : Array.isArray(tool) ? tool : undefined;
    if (patterns === undefined || patterns.length === 0) {
      return { error: '"tool" must be a string or a non-empty array of strings' };
    }
    const sources: string[] = [];
    for (const pattern of patterns) {
      if (typeof pattern !== "string" || pattern.trim().length === 0) {
        return { error: '"tool" entries must be non-empty strings' };
      }
      sources.push(globSource(pattern.trim(), { path: false, alternation: true }));
    }
    rule.tool = new RegExp(`^(?:${sources.join("|")})$`);
  }

  const command = value["command"];
  if (command !== undefined) {
    if (typeof command !== "string" || command.length === 0) {
      return { error: '"command" must be a non-empty regular expression string' };
    }
    const compiled = compileRegex(command);
    if (compiled === undefined)
      return { error: `"command" is not a valid regular expression: ${command}` };
    rule.command = compiled;
  }

  const input = value["input"];
  if (input !== undefined) {
    if (typeof input !== "string" || input.length === 0) {
      return { error: '"input" must be a non-empty regular expression string' };
    }
    const compiled = compileRegex(input);
    if (compiled === undefined)
      return { error: `"input" is not a valid regular expression: ${input}` };
    rule.input = compiled;
  }

  const path = value["path"];
  if (path !== undefined) {
    const patterns = typeof path === "string" ? [path] : Array.isArray(path) ? path : undefined;
    if (patterns === undefined || patterns.length === 0) {
      return { error: '"path" must be a string or a non-empty array of strings' };
    }
    const compiled: GlobPattern[] = [];
    for (const pattern of patterns) {
      if (typeof pattern !== "string" || pattern.trim().length === 0) {
        return { error: '"path" entries must be non-empty strings' };
      }
      compiled.push(compileGlob(pattern.trim()));
    }
    rule.path = compiled;
  }

  const reason = value["reason"];
  if (reason !== undefined) {
    if (typeof reason !== "string" || reason.length === 0) {
      return { error: '"reason" must be a non-empty string' };
    }
    rule.reason = reason;
  }
  return { rule };
}

function compileRegex(source: string): RegExp | undefined {
  try {
    return new RegExp(source);
  } catch {
    return undefined;
  }
}

function isAction(value: unknown): value is ApprovalAction {
  return typeof value === "string" && ACTIONS.has(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

// ---------------------------------------------------------------------- //
// Evaluation                                                              //
// ---------------------------------------------------------------------- //

/** First matching rule decides; no match falls back to `default` or the legacy gate. */
export function evaluateApprovals(
  context: ApprovalContext,
  policy: ApprovalsPolicy,
  mode: ApprovalMode = "policy",
): ApprovalDecision {
  if (mode === "yolo") return { action: "allow" };
  const decision = matchRules(context, policy);
  if (mode === "policy") return decision;
  if (isMutatingTool(context.tool)) {
    return { action: "deny", reason: "read-only approvals mode" };
  }
  // `readonly` also drops every ask: reads run, the file's deny rules stay.
  return decision.action === "deny"
    ? decision
    : { action: "allow", ...(decision.rule !== undefined ? { rule: decision.rule } : {}) };
}

function isMutatingTool(tool: string): boolean {
  return MUTATING_TOOLS.has(tool) || tool.startsWith("mcp__");
}

function matchRules(context: ApprovalContext, policy: ApprovalsPolicy): ApprovalDecision {
  const shellCommand = SHELL_TOOLS.has(context.tool)
    ? stringField(context.input, "command")
    : undefined;
  const rawPath = toolPath(context.input);
  const absolutePath = absoluteToolPath(context.input, context.cwd) ?? rawPath;
  const pathTargets =
    rawPath === undefined ? [] : pathCandidates(absolutePath ?? rawPath, context.cwd);
  const inputText = context.input === undefined ? "" : safeJson(context.input);

  for (const [index, rule] of policy.rules.entries()) {
    if (rule.tool !== undefined && !rule.tool.test(context.tool)) continue;
    // A `command` rule only speaks about shell tools; other tools never match it.
    if (
      rule.command !== undefined &&
      (shellCommand === undefined || !rule.command.test(shellCommand))
    )
      continue;
    if (
      rule.path !== undefined &&
      !pathTargets.some((target) => rule.path!.some((glob) => glob.regex.test(target)))
    )
      continue;
    if (rule.input !== undefined && !rule.input.test(inputText)) continue;
    return {
      action: rule.action,
      ...(rule.reason !== undefined ? { reason: rule.reason } : {}),
      rule: index + 1,
    };
  }

  const action = policy.defaultAction ?? (FALLBACK_ASK_TOOLS.has(context.tool) ? "ask" : "allow");
  return { action };
}

/** Absolute path (posix form) plus the cwd-relative path when it stays inside cwd. */
function pathCandidates(absolute: string, cwd: string): string[] {
  const target = toPosix(absolute);
  const candidates = [target];
  const rel = toPosix(relative(cwd, absolute));
  if (rel.length > 0 && !rel.startsWith("..") && !isAbsolute(rel)) candidates.push(rel);
  return candidates;
}

function toPosix(path: string): string {
  return path.replaceAll("\\", "/");
}

function stringField(input: unknown, key: string): string | undefined {
  if (!isRecord(input)) return undefined;
  const value = input[key];
  return typeof value === "string" ? value : undefined;
}

function safeJson(value: unknown): string {
  try {
    return JSON.stringify(value) ?? "";
  } catch {
    return "";
  }
}

// ---------------------------------------------------------------------- //
// Globs                                                                   //
// ---------------------------------------------------------------------- //

function compileGlob(pattern: string): GlobPattern {
  const normalized = toPosix(pattern);
  return {
    regex: new RegExp(`^${globSource(normalized, { path: true })}$`),
    absolute: isAbsolute(pattern) || pattern.startsWith("~"),
  };
}

/**
 * Glob → regex source. `*` and `?` stay inside one path segment; `**` crosses
 * segments, and `**\/` also matches zero segments (`src/**\/x` matches `src/x`).
 * Tool names accept `|` as alternation (`write|edit`).
 */
function globSource(glob: string, options: { path: boolean; alternation?: boolean }): string {
  const segment = options.path ? "[^/]" : "[\\s\\S]";
  let out = "";
  for (let i = 0; i < glob.length; i += 1) {
    const char = glob[i]!;
    if (char === "*") {
      if (glob[i + 1] === "*") {
        i += 1;
        if (glob[i + 1] === "/") {
          i += 1;
          out += "(?:.*/)?";
        } else {
          out += ".*";
        }
      } else {
        out += `${segment}*`;
      }
      continue;
    }
    if (options.alternation === true && char === "|") {
      out += "|";
      continue;
    }
    if (char === "?" && options.path) {
      out += segment;
      continue;
    }
    out += escapeRegExp(char);
  }
  return out;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
}
