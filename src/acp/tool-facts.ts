/**
 * Tool-call classification shared by live projection and history replay (pure).
 */

import type { ToolCallLocation, ToolKind } from "@agentclientprotocol/sdk";
import { isAbsolute, resolve as resolvePath, sep } from "node:path";

const MAX_TITLE_LENGTH = 80;
/** Shell cards need more room: one line of a script is rarely the whole story. */
const MAX_COMMAND_TITLE_LENGTH = 200;
/** Share of the title kept before the ellipsis; the tail holds the decisive flags. */
const COMMAND_HEAD_SHARE = 0.6;

export interface ToolCallFacts {
  kind: ToolKind;
  title: string;
  locations: ToolCallLocation[];
}

export function firstLine(text: string, limit = MAX_TITLE_LENGTH): string {
  const line = text.split("\n", 1)[0] ?? "";
  return line.length > limit ? `${line.slice(0, limit - 1)}…` : line;
}

/**
 * Card title for a command. Multi-line commands collapse onto one line — the first line alone
 * hides what a script actually does — with line breaks kept visible as `;` separators.
 */
export function commandTitle(command: string, limit = MAX_COMMAND_TITLE_LENGTH): string {
  const flat = command
    .replace(/\\[ \t]*\r?\n\s*/g, " ")
    .replace(/\r?\n\s*/g, " ; ")
    .replace(/[^\S\n]+/g, " ")
    .trim();
  if (flat.length <= limit) return flat;
  // Keep both ends: `uv run ... pytest tests/a.py` loses `-k foo` in a head-only cut.
  const head = Math.ceil((limit - 1) * COMMAND_HEAD_SHARE);
  const tail = limit - 1 - head;
  return `${flat.slice(0, head)}…${flat.slice(-tail)}`;
}

export function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/**
 * Split a command into its steps. `&&`, `;` and newlines all start a new step in both bash and
 * PowerShell, which is enough to follow `cd` without parsing the shell properly.
 */
const STEP_SEPARATOR = /\s*(?:&&|;|\r?\n)\s*/;
/** `cd <target>` as a whole step; the target never contains a separator or whitespace unquoted. */
const CD_STEP = /^cd\s+(?:"([^"]*)"|'([^']*)'|([^\s;&|]+))$/;

function cdTarget(step: string): string | undefined {
  const match = CD_STEP.exec(step.trim());
  if (match === null) return undefined;

  const target = match[1] ?? match[2] ?? match[3];
  // `cd -`, `cd ~user` and `cd $VAR` depend on shell state, so their target cannot be resolved
  // statically; they are left alone everywhere.
  if (
    target === undefined ||
    target.length === 0 ||
    target === "-" ||
    target.startsWith("$") ||
    target.startsWith("~")
  ) {
    return undefined;
  }
  return target;
}

/**
 * Drop leading `cd <dir>` steps from a card title. The card header already names the directory,
 * and repeating it pushes the actual command out of the title. Display only: `rawInput` keeps the
 * command the user can re-run.
 */
export function stripRedundantCd(command: string, cwd: string): string {
  let rest = command;
  let stripped = false;
  for (;;) {
    const separator = STEP_SEPARATOR.exec(rest);
    const head = separator === null ? rest : rest.slice(0, separator.index);
    if (cdTarget(head) === undefined) break;

    if (separator === null) {
      // The whole command is just `cd <dir>`: nothing left to show.
      return command.trim() === head.trim() ? command : rest;
    }
    rest = rest.slice(separator.index + separator[0].length);
    stripped = true;
  }
  if (!stripped) return command;
  // `cd <dir> && \` + newline leaves a continuation that would become the first line.
  const continued = rest.replace(/^\\[ \t]*\r?\n\s*/, "");
  return continued.trim().length > 0 ? continued : command;
}

/**
 * Directory the command actually runs in: the last resolvable `cd` step, or the session directory.
 * The card header shows it, so a command that moves itself is not labelled with the session root.
 */
export function commandDirectory(command: string, cwd: string): string {
  let current = resolvePath(cwd);
  for (const step of command.split(STEP_SEPARATOR)) {
    const target = cdTarget(step);
    if (target !== undefined) current = isAbsolute(target) ? target : resolvePath(current, target);
  }
  return current;
}

/**
 * Card-title form of a path: absolute paths inside the session directory lose that
 * prefix, because the session already says where the project is. Anything outside the
 * session keeps its absolute form, and a relative input is left as the model wrote it.
 */
export function relativeDisplayPath(path: string, cwd: string): string {
  if (!isAbsolute(path)) return path;
  const base = resolvePath(cwd);
  const absolute = resolvePath(path);
  // The session directory itself has no relative form; "." is what a shell would use.
  if (absolute === base) return ".";
  const prefix = base.endsWith(sep) ? base : `${base}${sep}`;
  // Compared verbatim: a case or symlink difference is left visible instead of guessed.
  return absolute.startsWith(prefix) ? absolute.slice(prefix.length) : path;
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

export function toolPath(args: unknown): string | undefined {
  const record = asRecord(args);
  for (const key of ["path", "file_path", "filePath", "file"]) {
    const value = asString(record[key]);
    if (value !== undefined) return value;
  }
  return undefined;
}

export function absoluteToolPath(args: unknown, cwd: string): string | undefined {
  const path = toolPath(args);
  if (path === undefined) return undefined;
  return isAbsolute(path) ? path : resolvePath(cwd, path);
}

export function isShellTool(name: string): boolean {
  return name === "bash" || name === "powershell";
}

export function isFileMutationTool(name: string): boolean {
  return name === "edit" || name === "write";
}

export function isMcpTool(name: string): boolean {
  return name.startsWith("mcp__");
}

/** Split `mcp__<server>__<tool>` into its parts. */
export function parseMcpToolName(name: string): { server: string; tool: string } | undefined {
  if (!isMcpTool(name)) return undefined;
  const rest = name.slice("mcp__".length);
  const index = rest.indexOf("__");
  if (index <= 0) return undefined;
  return { server: rest.slice(0, index), tool: rest.slice(index + 2) };
}

export function classifyToolCall(
  name: string,
  args: unknown,
  cwd: string,
  line?: number,
  /** Human-readable name of a custom tool, from its `ToolDefinition.label`. */
  label?: string,
): ToolCallFacts {
  const record = asRecord(args);
  const absPath = absoluteToolPath(record, cwd);
  const displayPath = toolPath(record);
  const shownPath = displayPath !== undefined ? relativeDisplayPath(displayPath, cwd) : undefined;
  const locations: ToolCallLocation[] =
    absPath !== undefined ? [{ path: absPath, ...(line !== undefined ? { line } : {}) }] : [];
  const facts = (kind: ToolKind, title: string): ToolCallFacts => ({ kind, title, locations });
  /** Search cards name the directory searched, not just the query. */
  const searched = (base: string): string =>
    shownPath === undefined ? base : `${base} in ${shownPath}`;

  switch (name) {
    case "bash": {
      const command = asString(record["command"]);
      return facts(
        "execute",
        command !== undefined ? commandTitle(stripRedundantCd(command, cwd)) : name,
      );
    }
    case "powershell": {
      const command = asString(record["command"]);
      return facts(
        "execute",
        command !== undefined ? commandTitle(stripRedundantCd(command, cwd)) : name,
      );
    }
    case "read":
      return facts("read", shownPath !== undefined ? `Read ${shownPath}` : "Read file");
    case "write":
      return facts("edit", shownPath !== undefined ? `Write ${shownPath}` : "Write file");
    case "edit":
      return facts("edit", shownPath !== undefined ? `Edit ${shownPath}` : "Edit file");
    case "grep": {
      const pattern = asString(record["pattern"]);
      return facts(
        "search",
        searched(pattern !== undefined ? `Search '${firstLine(pattern, 50)}'` : "Search"),
      );
    }
    case "find": {
      const pattern = asString(record["pattern"]);
      return facts(
        "search",
        searched(pattern !== undefined ? `Find ${firstLine(pattern, 50)}` : "Find files"),
      );
    }
    case "ls":
      return facts("search", shownPath !== undefined ? `List ${shownPath}` : "List directory");
    case "ask": {
      // The question is the point of the card: a bare `ask` says nothing when collapsed.
      const question = asString(record["question"]);
      return facts("other", question !== undefined ? `Ask '${firstLine(question, 60)}'` : "Ask");
    }
    case "subagent": {
      // Same shape as every other card: `<tool name> <agents>`, so the collapsed card still says
      // which agents ran.
      const tool = label !== undefined && label.trim().length > 0 ? label : name;
      const tasks = record["tasks"];
      const agents = Array.isArray(tasks)
        ? tasks
            .map((item) => asString(asRecord(item)["agent"]))
            .filter((agent): agent is string => agent !== undefined)
        : [];
      if (agents.length > 0) return facts("think", `${tool} ${agents.join(", ")}`);

      const agent = asString(record["agent"]);
      if (agent === undefined) return facts("think", tool);
      const task = asString(record["task"]);
      return facts(
        "think",
        task === undefined ? `${tool} ${agent}` : `${tool} ${agent} '${firstLine(task, 50)}'`,
      );
    }
    default:
      break;
  }

  const mcp = parseMcpToolName(name);
  const lowered = (mcp?.tool ?? name).toLowerCase();
  // Every card reads `<human-readable tool name> <subject>`: no separator beyond a space, so a
  // label never has to be parsed apart from its argument. MCP tools keep `server tool` as the name.
  const base =
    mcp !== undefined
      ? `${mcp.server} ${mcp.tool}`
      : label !== undefined && label.trim().length > 0
        ? label
        : name;
  const withSubject = (detail: string | undefined): string =>
    detail === undefined ? base : `${base} ${detail}`;
  const query = asString(record["query"]) ?? asString(record["pattern"]);
  const quoted = query !== undefined ? `'${firstLine(query, 50)}'` : undefined;

  if (/(^|_)(grep|glob|find|search|ls|list)($|_)/.test(lowered)) {
    return facts("search", searched(withSubject(quoted)));
  }
  if (/(fetch|web|http|browse|url)/.test(lowered)) {
    const url = asString(record["url"]);
    if (url !== undefined) return facts("fetch", withSubject(firstLine(url, 60)));
    // A web tool without `url` is a search: quote the query so the card reads as one.
    return quoted !== undefined ? facts("search", withSubject(quoted)) : facts("fetch", base);
  }
  if (/(delete|remove|rm)($|_)/.test(lowered)) return facts("delete", withSubject(shownPath));
  if (/(move|rename|mv)($|_)/.test(lowered)) return facts("move", withSubject(shownPath));
  if (/(think|plan|todo|reason)/.test(lowered)) return facts("think", base);
  if (/(job|task|run|exec|shell|command)/.test(lowered)) return facts("execute", base);
  return facts("other", withSubject(shownPath));
}

/** Text content of a pi tool result (`{content:[{type:"text"}], details}`), joined. */
export function toolResultText(result: unknown): string {
  const record = asRecord(result);
  const content = record["content"];
  if (!Array.isArray(content)) return "";
  const texts: string[] = [];
  for (const block of content) {
    const b = asRecord(block);
    if (b["type"] === "text" && typeof b["text"] === "string") texts.push(b["text"]);
  }
  return texts.join("");
}

export interface ToolResultImage {
  data: string;
  mimeType: string;
}

export function toolResultImages(result: unknown): ToolResultImage[] {
  const record = asRecord(result);
  const content = record["content"];
  if (!Array.isArray(content)) return [];
  const images: ToolResultImage[] = [];
  for (const block of content) {
    const b = asRecord(block);
    if (
      b["type"] === "image" &&
      typeof b["data"] === "string" &&
      typeof b["mimeType"] === "string"
    ) {
      images.push({ data: b["data"], mimeType: b["mimeType"] });
    }
  }
  return images;
}

/** 1-based line of a unique `needle` occurrence, or undefined when absent/ambiguous. */
export function findUniqueLineNumber(text: string, needle: string): number | undefined {
  if (needle.length === 0) return undefined;
  const first = text.indexOf(needle);
  if (first < 0) return undefined;
  if (text.indexOf(needle, first + needle.length) >= 0) return undefined;
  let line = 1;
  for (let i = 0; i < first; i += 1) if (text.charCodeAt(i) === 10) line += 1;
  return line;
}

/** `oldText` needles from pi's edit input (`{ path, edits: [{oldText,newText}] }`, legacy top-level too). */
export function editOldTexts(args: unknown): string[] {
  const record = asRecord(args);
  const out: string[] = [];
  if (typeof record["oldText"] === "string") out.push(record["oldText"]);
  let edits: unknown = record["edits"];
  if (typeof edits === "string") {
    try {
      edits = JSON.parse(edits);
    } catch {
      edits = undefined;
    }
  }
  if (Array.isArray(edits)) {
    for (const edit of edits) {
      const oldText = asRecord(edit)["oldText"];
      if (typeof oldText === "string" && !out.includes(oldText)) out.push(oldText);
    }
  }
  return out;
}

export interface DiffStats {
  added: number;
  removed: number;
}

/**
 * Line counts for a change. Lines are matched as a multiset (moves count as
 * remove + add), which is O(n) and matches what review UIs display for
 * add/delete badges closely enough.
 */
export function diffStats(oldText: string | null, newText: string): DiffStats {
  const split = (text: string): string[] =>
    text.length === 0 ? [] : text.replace(/\n$/, "").split("\n");
  const newLines = split(newText);
  if (oldText === null) return { added: newLines.length, removed: 0 };
  const oldLines = split(oldText);
  const counts = new Map<string, number>();
  for (const line of oldLines) counts.set(line, (counts.get(line) ?? 0) + 1);
  let added = 0;
  for (const line of newLines) {
    const remaining = counts.get(line) ?? 0;
    if (remaining > 0) counts.set(line, remaining - 1);
    else added += 1;
  }
  let removed = 0;
  for (const remaining of counts.values()) removed += remaining;
  return { added, removed };
}

export function fenceShellOutput(text: string): string {
  const trimmed = text.replace(/\n+$/, "");
  return trimmed.length === 0 ? "" : `\`\`\`sh\n${trimmed}\n\`\`\`\n`;
}
