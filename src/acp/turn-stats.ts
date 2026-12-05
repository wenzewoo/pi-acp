/**
 * Per-turn statistics: elapsed time, model speed, token usage, cost and context.
 *
 * Rendered as one italic line appended to the assistant message when the turn
 * settles, plus a structured copy in `_meta.pi` for clients that read it.
 * Display-only: nothing is written to the pi session file and the model never
 * sees it.
 */

import type { StopReason, Usage } from "@agentclientprotocol/sdk";
import { readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export interface TurnContextUsage {
  /** Estimated context tokens, or null when unknown (right after compaction). */
  tokens: number | null;
  contextWindow: number;
}

export interface TurnStats {
  /** From `session/prompt` acceptance to `agent_settled`. */
  durationMs: number;
  /** Assistant streaming time only, excluding tool execution. */
  generationMs: number;
  usage: Usage | undefined;
  /** Billed or catalog-estimated cost of this turn, when known. */
  costUsd: number | undefined;
  stopReason: StopReason;
}

export type IconStyle = "nerd" | "emoji";

export interface IconGlyphs {
  time: string;
  speed: string;
  tokens: string;
  context: string;
  cost: string;
}

/** Font Awesome 4 glyphs, bundled with every Nerd Font. */
const NERD: IconGlyphs = {
  time: "\uf017", // nf-fa-clock_o
  speed: "\uf0e7", // nf-fa-bolt
  tokens: "\uf0ec", // nf-fa-exchange
  context: "\uf1c0", // nf-fa-database
  cost: "\uf155", // nf-fa-dollar
};

const EMOJI: IconGlyphs = {
  time: "⏱",
  speed: "⚡",
  tokens: "🔄",
  context: "📊",
  cost: "💵",
};

export function isIconStyle(value: string): value is IconStyle {
  return value === "nerd" || value === "emoji";
}

export function glyphsFor(style: IconStyle): IconGlyphs {
  return style === "nerd" ? NERD : EMOJI;
}

/** Font directories worth scanning, most likely first. */
function fontRoots(): string[] {
  const home = homedir();
  const roots: string[] = [];
  if (process.platform === "darwin") {
    roots.push(join(home, "Library/Fonts"), "/Library/Fonts", "/System/Library/Fonts");
  } else if (process.platform === "win32") {
    const local = process.env["LOCALAPPDATA"];
    if (local !== undefined) roots.push(join(local, "Microsoft/Windows/Fonts"));
    roots.push("C:\\Windows\\Fonts");
  } else {
    roots.push(
      join(home, ".local/share/fonts"),
      join(home, ".fonts"),
      "/usr/share/fonts",
      "/usr/local/share/fonts",
    );
  }
  return roots;
}

function dirHasNerdFont(dir: string, depth: number): boolean {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return false;
  }
  for (const entry of entries) {
    if (entry.isDirectory()) {
      if (depth > 0 && dirHasNerdFont(join(dir, entry.name), depth - 1)) return true;
      continue;
    }
    if (/nerd/i.test(entry.name)) return true;
  }
  return false;
}

let detected: boolean | undefined;

/** True when a Nerd Font file is installed locally. Cached for the process. */
export function hasNerdFont(): boolean {
  detected ??= fontRoots().some((root) => dirHasNerdFont(root, 3));
  return detected;
}

/** Explicit choice wins; otherwise trust the local font list, then fall back to emoji. */
export function resolveIconStyle(explicit: IconStyle | undefined): IconStyle {
  if (explicit !== undefined) return explicit;
  return hasNerdFont() ? "nerd" : "emoji";
}

const STOP_REASON_LABELS: Record<string, string> = {
  max_tokens: "Max tokens",
  max_turn_requests: "Max turn requests",
  refusal: "Refusal",
  cancelled: "Cancelled",
};

const trim = (value: number): string => {
  const rounded = Math.round(value * 10) / 10;
  return Number.isInteger(rounded) ? `${rounded}` : rounded.toFixed(1);
};

function formatTokens(value: number): string {
  if (value >= 1_000_000) return `${trim(value / 1_000_000)}M`;
  if (value >= 1_000) return `${trim(value / 1_000)}k`;
  return `${Math.round(value)}`;
}

function formatDuration(ms: number): string {
  if (ms < 1_000) return `${Math.max(1, Math.round(ms))}ms`;
  if (ms < 60_000) return `${trim(ms / 1_000)}s`;
  const minutes = Math.floor(ms / 60_000);
  const seconds = Math.round((ms % 60_000) / 1_000);
  return seconds === 0 ? `${minutes}m` : `${minutes}m${`${seconds}`.padStart(2, "0")}s`;
}

/** Output tokens per second, rounded to one decimal below 100 tok/s. */
function formatSpeed(tokensPerSecond: number): string {
  return `${tokensPerSecond >= 100 ? Math.round(tokensPerSecond) : trim(tokensPerSecond)} tok/s`;
}

function formatCost(usd: number): string {
  if (usd <= 0) return "$0";
  if (usd < 0.0001) return "<$0.0001";
  return `$${usd.toFixed(4)}`;
}

function speedOf(stats: TurnStats): number | undefined {
  const usage = stats.usage;
  return usage !== undefined && stats.generationMs > 0 && usage.outputTokens > 0
    ? usage.outputTokens / (stats.generationMs / 1_000)
    : undefined;
}

/** The stats line: one italic-friendly string with every number of the turn. */
export function formatTurnStatsLine(
  stats: TurnStats,
  context: TurnContextUsage | undefined,
  icons: IconGlyphs,
): string {
  const usage = stats.usage;
  const speed = speedOf(stats);
  const cached =
    usage !== undefined ? (usage.cachedReadTokens ?? 0) + (usage.cachedWriteTokens ?? 0) : 0;
  const thought = usage?.thoughtTokens ?? 0;
  const percent =
    context !== undefined && context.tokens !== null && context.contextWindow > 0
      ? Math.round((context.tokens / context.contextWindow) * 100)
      : undefined;
  const tokens =
    usage === undefined
      ? undefined
      : [
          `${formatTokens(usage.inputTokens)}→${formatTokens(usage.outputTokens)}`,
          ...(cached > 0 ? [`${formatTokens(cached)} Cached`] : []),
          ...(thought > 0 ? [`${formatTokens(thought)} Think`] : []),
        ].join(" ");
  return [
    `${icons.time} ${formatDuration(stats.durationMs)}`,
    ...(speed !== undefined ? [`${icons.speed} ${formatSpeed(speed)}`] : []),
    ...(tokens !== undefined ? [`${icons.tokens} ${tokens}`] : []),
    ...(percent !== undefined ? [`${icons.context} ${percent}%`] : []),
    ...(stats.costUsd !== undefined ? [`${icons.cost} ${formatCost(stats.costUsd)}`] : []),
    ...(stats.stopReason !== "end_turn"
      ? [STOP_REASON_LABELS[stats.stopReason] ?? stats.stopReason]
      : []),
  ].join(" · ");
}

/** `_meta.pi` payload for the turn that just settled. */
export function turnStatsMeta(stats: TurnStats): Record<string, unknown> {
  const usage = stats.usage;
  const speed = speedOf(stats);
  return {
    event: "turn_stats",
    durationMs: stats.durationMs,
    generationMs: stats.generationMs,
    stopReason: stats.stopReason,
    ...(speed !== undefined ? { tokensPerSecond: Math.round(speed * 10) / 10 } : {}),
    ...(usage !== undefined
      ? {
          tokens: {
            input: usage.inputTokens,
            output: usage.outputTokens,
            cachedRead: usage.cachedReadTokens ?? 0,
            cachedWrite: usage.cachedWriteTokens ?? 0,
            thought: usage.thoughtTokens ?? 0,
            total: usage.totalTokens,
          },
        }
      : {}),
    ...(stats.costUsd !== undefined ? { costUsd: stats.costUsd } : {}),
  };
}
