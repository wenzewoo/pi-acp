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
  /** Assistant streaming time only, excluding tool execution and waiting. */
  generationMs: number;
  usage: Usage | undefined;
  /**
   * Prompt and cache split of the last model request in this turn: the context
   * the turn ended on, not a sum over all requests.
   */
  lastPrompt: { prompt: number; cachedRead: number; cachedWrite: number } | undefined;
  /** Context occupancy after the turn; `used` is null right after compaction, until the next reply. */
  context: { used: number | null; window: number } | undefined;
  /** Billed or catalog-estimated cost of this turn, when known. */
  costUsd: number | undefined;
  /** Undefined when the turn failed: `session/prompt` rejects instead of returning a stop reason. */
  stopReason: StopReason | undefined;
}

const trim = (value: number): string => {
  const rounded = Math.round(value * 10) / 10;
  return Number.isInteger(rounded) ? `${rounded}` : rounded.toFixed(1);
};

function formatTokens(value: number): string {
  if (value < 999.5) return `${Math.round(value)}`;
  if (value < 1_000_000) {
    // Round at the displayed precision first, so 999,950 prints 1M, not 1000k.
    const thousands = Math.round(value / 100) / 10;
    return thousands < 1_000 ? `${trim(thousands)}k` : "1M";
  }
  if (value < 1_000_000_000) {
    const millions = Math.round(value / 100_000) / 10;
    return millions < 1_000 ? `${trim(millions)}M` : "1B";
  }
  return `${trim(Math.round(value / 100_000_000) / 10)}B`;
}

function formatDuration(ms: number): string {
  if (ms < 1_000) return `${Math.round(ms)}ms`;
  if (ms < 59_500) return `${trim(ms / 1_000)}s`;
  // Carry the rounded seconds into the minutes: 119.5s must print 2m, not 1m60s.
  const totalSeconds = Math.round(ms / 1_000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return seconds === 0 ? `${minutes}m` : `${minutes}m${`${seconds}`.padStart(2, "0")}s`;
}

/** Output tokens per second, rounded to one decimal below 100 tok/s. */
function formatSpeed(tokensPerSecond: number): string {
  if (tokensPerSecond > 0 && tokensPerSecond < 0.1) return "<0.1tok/s";
  return `${tokensPerSecond >= 100 ? Math.round(tokensPerSecond) : trim(tokensPerSecond)}tok/s`;
}

/** Same formula and 0.1 s floor as the TUI extension, so both report one speed. */
function speedOf(stats: TurnStats): number | undefined {
  const usage = stats.usage;
  if (usage === undefined || usage.outputTokens <= 0) return undefined;
  return usage.outputTokens / Math.max(stats.generationMs / 1_000, 0.1);
}

interface TurnStatsCells {
  duration: string;
  speed: string | undefined;
  /** Last request's prompt volume, with cache hits/writes in parentheses. */
  input: string | undefined;
  output: string | undefined;
}

/** The numbers of one turn, already formatted; each renderer wraps them itself. */
function statsCells(stats: TurnStats): TurnStatsCells {
  const last = stats.lastPrompt;
  const cached = last !== undefined ? last.cachedRead + last.cachedWrite : 0;
  const speed = speedOf(stats);
  return {
    duration: formatDuration(stats.durationMs),
    speed: speed !== undefined ? formatSpeed(speed) : undefined,
    input:
      last === undefined
        ? undefined
        : `${formatTokens(last.prompt)}${cached > 0 ? ` (${formatTokens(cached)} cached)` : ""}`,
    output: stats.usage === undefined ? undefined : formatTokens(stats.usage.outputTokens),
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
    ...(stats.stopReason !== undefined ? { stopReason: stats.stopReason } : {}),
    ...(speed !== undefined ? { tokensPerSecond: Math.round(speed * 1_000) / 1_000 } : {}),
    ...(stats.lastPrompt !== undefined
      ? {
          lastPrompt: {
            prompt: stats.lastPrompt.prompt,
            cachedRead: stats.lastPrompt.cachedRead,
            cachedWrite: stats.lastPrompt.cachedWrite,
          },
        }
      : {}),
    ...(stats.context !== undefined
      ? {
          context: {
            used: stats.context.used,
            window: stats.context.window,
            ...(stats.context.used !== null && stats.context.window > 0
              ? { percent: Math.round((stats.context.used / stats.context.window) * 1_000) / 10 }
              : {}),
          },
        }
      : {}),
    ...(usage !== undefined
      ? {
          tokens: {
            input: usage.inputTokens,
            // Full prompt volume: uncached input plus cache reads and writes.
            prompt:
              usage.inputTokens + (usage.cachedReadTokens ?? 0) + (usage.cachedWriteTokens ?? 0),
            output: usage.outputTokens,
            cachedRead: usage.cachedReadTokens ?? 0,
            cachedWrite: usage.cachedWriteTokens ?? 0,
            // Omitted when the provider does not report a reasoning breakdown,
            // so 0 keeps meaning "reported as zero".
            ...(usage.thoughtTokens !== undefined ? { thought: usage.thoughtTokens } : {}),
            total: usage.totalTokens,
          },
        }
      : {}),
    ...(stats.costUsd !== undefined ? { costUsd: stats.costUsd } : {}),
  };
}
