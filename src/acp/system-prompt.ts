/**
 * Standard ACP `systemPrompt` lifecycle field plus the original `_meta`
 * variant used by existing clients.
 */

import { invalidParams } from "./errors.ts";

export interface SystemPromptSpec {
  /** Replace Pi's built-in system prompt. */
  replace?: string;
  /** Append system-level instructions to Pi's prompt. */
  append?: string;
}

function textFromContent(content: unknown): string {
  if (!Array.isArray(content)) throw invalidParams("systemPrompt.content must be an array");
  if (content.length === 0) throw invalidParams("systemPrompt.content must not be empty");
  const parts: string[] = [];
  for (const block of content) {
    if (
      block === null ||
      typeof block !== "object" ||
      (block as { type?: unknown }).type !== "text"
    ) {
      throw invalidParams("systemPrompt.content supports only text blocks");
    }
    const text = (block as { text?: unknown }).text;
    if (typeof text !== "string") throw invalidParams("systemPrompt text block requires text");
    parts.push(text);
  }
  return parts.join("\n\n");
}

/**
 * Parse a standard ACP `systemPrompt` value:
 * `{ mode: "append" | "override", content: TextContent[] }`.
 * A bare string is accepted as an override for compatibility with early clients.
 */
export function parseSystemPrompt(value: unknown): SystemPromptSpec | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value === "string") {
    return value.length > 0 ? { replace: value } : undefined;
  }
  if (typeof value !== "object" || Array.isArray(value)) {
    throw invalidParams("systemPrompt must be an object or string");
  }
  const record = value as Record<string, unknown>;
  if ("mode" in record || "content" in record) {
    const mode = record["mode"];
    if (mode !== "append" && mode !== "override") {
      throw invalidParams(`unsupported systemPrompt mode: ${String(mode)}`);
    }
    const text = textFromContent(record["content"]);
    return mode === "override" ? { replace: text } : { append: text };
  }
  // Legacy shape: { replace?: string, append?: string }.
  const replace = record["replace"];
  const append = record["append"];
  if (replace !== undefined && typeof replace !== "string") {
    throw invalidParams("systemPrompt.replace must be a string");
  }
  if (append !== undefined && typeof append !== "string") {
    throw invalidParams("systemPrompt.append must be a string");
  }
  const spec: SystemPromptSpec = {};
  if (typeof replace === "string" && replace.length > 0) spec.replace = replace;
  if (typeof append === "string" && append.length > 0) spec.append = append;
  return Object.keys(spec).length > 0 ? spec : undefined;
}

/** Read the lifecycle field, falling back to `_meta.systemPrompt`. */
export function readSystemPrompt(params: {
  systemPrompt?: unknown;
  _meta?: unknown;
}): SystemPromptSpec | undefined {
  if (params.systemPrompt !== undefined && params.systemPrompt !== null) {
    return parseSystemPrompt(params.systemPrompt);
  }
  const meta = params._meta;
  if (meta === null || typeof meta !== "object") return undefined;
  return parseSystemPrompt((meta as Record<string, unknown>)["systemPrompt"]);
}
