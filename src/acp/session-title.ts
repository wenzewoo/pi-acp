/**
 * Session titles: a placeholder from the first prompt, then a model-written summary.
 *
 * The placeholder is the first meaningful line, truncated, so the client has a name
 * immediately. Once the first turn settles, one small completion rewrites it into a
 * short title that says what the session is about. Everything here is best-effort:
 * a failure keeps the placeholder and never reaches the transcript.
 */

import type { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { errorMessage, logDebug } from "../log.ts";

type ChatModel = Parameters<ModelRuntime["completeSimple"]>[0];

export const MAX_TITLE = 60;
const MAX_PROMPT_CHARS = 1_200;
const MAX_REPLY_CHARS = 500;
const TITLE_TIMEOUT_MS = 8_000;
const MAX_TOKENS = 24;

const INSTRUCTIONS = [
  "Write a title for a coding session.",
  "Rules: 3 to 6 words (or the equivalent short phrase), no quotes, no trailing period,",
  "no prefix like 'Title:'.",
  "Name the task or the area of the code, not the act of asking.",
  "Write the title in the language of the request; never translate it into English.",
  "Answer with the title only.",
].join(" ");

/** First meaningful line of a prompt: code fences dropped, markdown markers stripped. */
export function titleFromPrompt(text: string): string | undefined {
  const line = text
    .replace(/```[\s\S]*?```/g, " ")
    .split("\n")
    .map((part) => part.replace(/^[#>*\-\s]+/, "").trim())
    .find((part) => part !== "");
  if (line === undefined) return undefined;
  const collapsed = line.replace(/\s+/g, " ");
  return collapsed.length > MAX_TITLE ? `${collapsed.slice(0, MAX_TITLE - 1)}…` : collapsed;
}

/** Trim a model answer down to a usable title, or undefined when nothing is left. */
export function normalizeTitle(raw: string): string | undefined {
  let title = raw
    .split("\n")
    .map((line) => line.trim())
    .find((line) => line !== "");
  if (title === undefined) return undefined;
  title = title
    .replace(/^["'`“”‘’]+|["'`“”‘’]+$/g, "")
    .replace(/^(title|session)\s*[:：-]\s*/i, "")
    .replace(/\s+/g, " ")
    .replace(/[.;,。；，]+$/g, "")
    .trim();
  if (title === "") return undefined;
  return title.length > MAX_TITLE ? `${title.slice(0, MAX_TITLE - 1)}…` : title;
}

const SCRIPTS: readonly (readonly [RegExp, string])[] = [
  [/[\u3040-\u30ff]/, "Japanese"],
  [/[\uac00-\ud7af]/, "Korean"],
  [/[\u4e00-\u9fff]/, "Chinese"],
  [/[\u0400-\u04ff]/, "Russian"],
  [/[\u0600-\u06ff]/, "Arabic"],
  [/[\u0590-\u05ff]/, "Hebrew"],
  [/[\u0e00-\u0e7f]/, "Thai"],
  [/[\u0900-\u097f]/, "Hindi"],
];

/** Language of a prompt, from the first non-Latin script that appears; undefined otherwise. */
export function promptLanguage(text: string): string | undefined {
  return SCRIPTS.find(([pattern]) => pattern.test(text))?.[1];
}

function clip(text: string, limit: number): string {
  const trimmed = text.trim();
  return trimmed.length > limit ? `${trimmed.slice(0, limit)}…` : trimmed;
}

function textOf(message: unknown): string {
  const record = message as { role?: unknown; content?: unknown } | undefined;
  if (record?.role !== "user" && record?.role !== "assistant") return "";
  const content = record.content;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((part): part is { type: "text"; text: string } => {
      const block = part as { type?: unknown; text?: unknown };
      return block.type === "text" && typeof block.text === "string";
    })
    .map((part) => part.text)
    .join("\n")
    .trim();
}

export interface TitleSummaryInput {
  modelRuntime: ModelRuntime;
  model: ChatModel | undefined;
  /** Transcript so far; the first user message and first assistant reply are used. */
  messages: readonly unknown[];
  signal?: AbortSignal;
}

/**
 * Ask the session's own model for a title. Returns undefined when there is nothing to
 * summarize, no model is selected, or the request fails or times out.
 */
export async function summarizeTitle(input: TitleSummaryInput): Promise<string | undefined> {
  const { model } = input;
  if (model === undefined) return undefined;
  const firstUser = input.messages.map(textOf).find((text) => text !== "");
  if (firstUser === undefined) return undefined;
  const firstAssistant = input.messages
    .map((message) => {
      const record = message as { role?: unknown } | undefined;
      return record?.role === "assistant" ? textOf(message) : "";
    })
    .find((text) => text !== "");

  const language = promptLanguage(firstUser);
  const systemPrompt =
    language === undefined ? INSTRUCTIONS : `${INSTRUCTIONS}\nWrite the title in ${language}.`;
  const body = [
    "Request:",
    clip(firstUser, MAX_PROMPT_CHARS),
    ...(firstAssistant !== undefined
      ? ["", "Assistant reply:", clip(firstAssistant, MAX_REPLY_CHARS)]
      : []),
  ].join("\n");

  const timeout = AbortSignal.timeout(TITLE_TIMEOUT_MS);
  const signal = input.signal === undefined ? timeout : AbortSignal.any([input.signal, timeout]);
  try {
    const response = await input.modelRuntime.completeSimple(
      model,
      {
        systemPrompt,
        messages: [{ role: "user", content: body, timestamp: Date.now() }],
      },
      { maxTokens: MAX_TOKENS, temperature: 0.2, signal },
    );
    if (response.stopReason === "error") {
      logDebug(`title summary failed: ${response.errorMessage ?? "provider error"}`);
      return undefined;
    }
    const text = textOf({ role: "assistant", content: response.content });
    return normalizeTitle(text);
  } catch (error: unknown) {
    logDebug(`title summary failed: ${errorMessage(error)}`);
    return undefined;
  }
}
