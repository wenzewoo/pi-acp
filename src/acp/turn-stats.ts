/**
 * Per-turn statistics: elapsed time, model speed and token usage.
 *
 * Rendered as one italic line appended to the assistant message when the turn
 * settles, plus a structured copy in `_meta.pi` for clients that read it.
 * Display-only: nothing is written to the pi session file and the model never
 * sees it.
 */

import type { StopReason, Usage } from "@agentclientprotocol/sdk";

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
  return `${tokensPerSecond >= 100 ? Math.round(tokensPerSecond) : trim(tokensPerSecond)}tok/s`;
}

function speedOf(stats: TurnStats): number | undefined {
  const usage = stats.usage;
  return usage !== undefined && stats.generationMs > 0 && usage.outputTokens > 0
    ? usage.outputTokens / (stats.generationMs / 1_000)
    : undefined;
}

interface TurnStatsCells {
  duration: string;
  speed: string | undefined;
  /** Input plus the cached count in parentheses, when any tokens hit the cache. */
  input: string | undefined;
  output: string | undefined;
}

/** The numbers of one turn, already formatted; each renderer wraps them itself. */
function statsCells(stats: TurnStats): TurnStatsCells {
  const usage = stats.usage;
  const speed = speedOf(stats);
  const cached =
    usage !== undefined ? (usage.cachedReadTokens ?? 0) + (usage.cachedWriteTokens ?? 0) : 0;
  return {
    duration: formatDuration(stats.durationMs),
    speed: speed !== undefined ? formatSpeed(speed) : undefined,
    input:
      usage === undefined
        ? undefined
        : `${formatTokens(usage.inputTokens)}${
            cached > 0 ? ` (${formatTokens(cached)} cached)` : ""
          }`,
    output: usage === undefined ? undefined : formatTokens(usage.outputTokens),
  };
}

/** The stats line as ACP markdown: one italic line holding every number. */
export function formatTurnStatsMarkdown(stats: TurnStats): string {
  const cell = statsCells(stats);
  const body = [
    `◷ ${cell.duration}`,
    ...(cell.speed !== undefined ? [`↯ ${cell.speed}`] : []),
    ...(cell.input !== undefined && cell.output !== undefined
      ? [`⇡ ${cell.input} ⇣ ${cell.output}`]
      : []),
  ].join(" · ");
  return `*${body}*`;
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
