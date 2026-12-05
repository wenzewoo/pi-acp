/**
 * Pre-execution preview of the file change an approval is about to allow.
 *
 * The gate runs on pi's `tool_call` event, before the tool writes anything, so
 * the new content exists only in the input: `write` carries it in `content`,
 * `edit` in `edits[]`. Replaying those against the current file lets the client
 * show a real diff inside the permission prompt instead of a bare file name.
 *
 * Only exact, unique, non-overlapping matches are replayed. pi also matches
 * fuzzily and normalizes line endings, so a preview that cannot be reproduced
 * exactly returns `undefined` and the prompt falls back to title and location
 * rather than showing a diff the tool would not produce.
 */

import { asRecord } from "./tool-facts.ts";

export interface FileChangePreview {
  /** Current content, or `null` when the tool creates the file. */
  oldText: string | null;
  newText: string;
}

/** A preview travels whole inside one JSON-RPC message, so it stays bounded. */
export const MAX_PREVIEW_BYTES = 256 * 1024;
const MAX_PREVIEW_LINES = 3000;

export function previewFileChange(
  toolName: string,
  input: unknown,
  oldText: string | null,
): FileChangePreview | undefined {
  const record = asRecord(input);
  if (toolName === "write") {
    const content = record["content"];
    if (typeof content !== "string" || content === oldText) return undefined;
    return bounded({ oldText, newText: content });
  }
  if (toolName !== "edit" || oldText === null) return undefined;
  const edits = record["edits"];
  if (!Array.isArray(edits) || edits.length === 0) return undefined;
  const matches: { index: number; length: number; newText: string }[] = [];
  for (const edit of edits) {
    const entry = asRecord(edit);
    const needle = entry["oldText"];
    const replacement = entry["newText"];
    if (typeof needle !== "string" || needle.length === 0) return undefined;
    if (typeof replacement !== "string") return undefined;
    const index = oldText.indexOf(needle);
    if (index < 0) return undefined;
    // pi refuses a non-unique oldText, so neither side of the diff is knowable.
    if (oldText.indexOf(needle, index + needle.length) >= 0) return undefined;
    matches.push({ index, length: needle.length, newText: replacement });
  }
  matches.sort((a, b) => a.index - b.index);
  for (let i = 1; i < matches.length; i += 1) {
    const previous = matches[i - 1];
    const current = matches[i];
    if (previous === undefined || current === undefined) return undefined;
    if (previous.index + previous.length > current.index) return undefined;
  }
  let newText = "";
  let cursor = 0;
  for (const match of matches) {
    newText += oldText.slice(cursor, match.index) + match.newText;
    cursor = match.index + match.length;
  }
  newText += oldText.slice(cursor);
  if (newText === oldText) return undefined;
  return bounded({ oldText, newText });
}

/** 1-based line of the first difference in the new text, for the prompt's location. */
export function firstChangedLine(oldText: string, newText: string): number | undefined {
  if (oldText === newText) return undefined;
  const oldLines = oldText.split("\n");
  const newLines = newText.split("\n");
  let index = 0;
  while (index < oldLines.length && index < newLines.length && oldLines[index] === newLines[index])
    index += 1;
  return index + 1;
}

/**
 * Rejects previews too large for one message. The line count looks at the new text
 * only: an edit's old text is about the same size, and counting both would halve the
 * usable limit for the common case.
 */
function bounded(preview: FileChangePreview): FileChangePreview | undefined {
  const bytes =
    Buffer.byteLength(preview.newText) +
    (preview.oldText === null ? 0 : Buffer.byteLength(preview.oldText));
  if (bytes > MAX_PREVIEW_BYTES) return undefined;
  const lines = preview.newText.split("\n").length;
  if (lines > MAX_PREVIEW_LINES) return undefined;
  return preview;
}
