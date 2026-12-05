/**
 * Per-turn statistics carried on the settle-time `usage_update`.
 *
 * Display-only and structured: clients get the numbers in `_meta.pi`, the
 * visible surface stays the client's own context/cost indicator. Nothing here
 * is written to the pi session file or sent to the model.
 */

import type { StopReason, Usage } from "@agentclientprotocol/sdk";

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

function formatCost(usd: number): string {
  if (usd <= 0) return "$0";
  if (usd < 0.0001) return "<$0.0001";
  return `$${usd.toFixed(4)}`;
}

const STOP_REASON_LABELS: Record<string, string> = {
  max_tokens: "Max tokens",
  max_turn_requests: "Max turn requests",
  refusal: "Refusal",
  cancelled: "Cancelled",
};

function speedOf(stats: TurnStats): number | undefined {
  const usage = stats.usage;
  return usage !== undefined && stats.generationMs > 0 && usage.outputTokens > 0
    ? usage.outputTokens / (stats.generationMs / 1_000)
    : undefined;
}

function formatSpeed(speed: number): string {
  return `${speed >= 100 ? Math.round(speed) : trim(speed)} tok/s`;
}

/**
 * Nerd Font glyphs (Font Awesome 4 set, bundled with every Nerd Font).
 * Emoji fallback if the client font has no Nerd Font: `⏱ ⚡ 📊`.
 */
const ICON_TIME = "\uf017"; // nf-fa-clock_o
const ICON_SPEED = "\uf0e7"; // nf-fa-bolt
const ICON_CONTEXT = "\uf1c0"; // nf-fa-database

/** Card title: the numbers that must be readable without expanding the card. */
export function formatTurnStatsTitle(
  stats: TurnStats,
  context: TurnContextUsage | undefined,
): string {
  const speed = speedOf(stats);
  const percent =
    context !== undefined && context.tokens !== null && context.contextWindow > 0
      ? Math.round((context.tokens / context.contextWindow) * 100)
      : undefined;
  return [
    `${ICON_TIME} ${formatDuration(stats.durationMs)}`,
    ...(speed !== undefined ? [`${ICON_SPEED} ${formatSpeed(speed)}`] : []),
    ...(percent !== undefined ? [`${ICON_CONTEXT} ${percent}%`] : []),
    ...(stats.stopReason !== "end_turn"
      ? [STOP_REASON_LABELS[stats.stopReason] ?? stats.stopReason]
      : []),
  ].join(" · ");
}

/** Card body: the detail behind the title, or an empty string when there is none. */
export function formatTurnStatsText(
  stats: TurnStats,
  context: TurnContextUsage | undefined,
): string {
  const usage = stats.usage;
  const lines: string[] = [];
  if (usage !== undefined) {
    const cached = (usage.cachedReadTokens ?? 0) + (usage.cachedWriteTokens ?? 0);
    const thought = usage.thoughtTokens ?? 0;
    lines.push(
      [
        `Tokens ${formatTokens(usage.inputTokens)}→${formatTokens(usage.outputTokens)}`,
        ...(cached > 0 ? [`Cache ${formatTokens(cached)}`] : []),
        ...(thought > 0 ? [`Think ${formatTokens(thought)}`] : []),
      ].join(" · "),
    );
  }
  const tail = [
    ...(stats.costUsd !== undefined ? [`Cost ${formatCost(stats.costUsd)}`] : []),
    ...(context !== undefined && context.tokens !== null
      ? [`Context ${formatTokens(context.tokens)}/${formatTokens(context.contextWindow)}`]
      : []),
  ];
  if (tail.length > 0) lines.push(tail.join(" · "));
  return lines.join("\n");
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
