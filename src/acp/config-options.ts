/**
 * ACP session config options for a pi session: model and thinking
 * level. Options are derived from pi’s current session.
 */

import type { SessionConfigOption } from "@agentclientprotocol/sdk";
import type { AgentSession } from "@earendil-works/pi-coding-agent";
import type { Model } from "@earendil-works/pi-ai";
import { modelLookupCandidates } from "./model-aliases.ts";

export const CONFIG_MODEL = "model";
export const CONFIG_THINKING = "thinking";
export const CONFIG_MODE = "mode";
export const CONFIG_APPROVALS = "approvals";

const THINKING_LABELS: Record<string, string> = {
  off: "Off",
  minimal: "Minimal",
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra high",
  max: "Max",
};

/** Display label for a thinking level; values stay lowercase on the wire. */
export function thinkingLabel(level: string): string {
  return THINKING_LABELS[level] ?? level.charAt(0).toUpperCase() + level.slice(1);
}

export function modelValue(model: Pick<Model<string>, "provider" | "id">): string {
  return `${model.provider}/${model.id}`;
}

function findExact(models: readonly Model<string>[], value: string): Model<string> | undefined {
  const exact = models.find((model) => modelValue(model) === value);
  if (exact !== undefined) return exact;
  const byId = models.filter((model) => model.id === value);
  return byId.length === 1 ? byId[0] : undefined;
}

/** Resolve `provider/id` (preferred) or a bare model id against the available models. */
export function findModel(models: readonly Model<string>[], value: string): Model<string> | undefined {
  for (const candidate of modelLookupCandidates(value)) {
    const exact = findExact(models, candidate);
    if (exact !== undefined) return exact;
  }
  const lowered = value.toLowerCase();
  const fuzzy = models.filter(
    (model) =>
      modelValue(model).toLowerCase().includes(lowered) || model.name.toLowerCase().includes(lowered),
  );
  return fuzzy.length === 1 ? fuzzy[0] : undefined;
}

export function buildConfigOptions(session: AgentSession): SessionConfigOption[] {
  const options: SessionConfigOption[] = [];

  const available = session.modelRuntime.getAvailableSnapshot();
  const current = session.model;
  const seen = new Set<string>();
  const modelOptions: { value: string; name: string; description: string | null }[] = [];
  const push = (model: Model<string>): void => {
    const value = modelValue(model);
    if (seen.has(value)) return;
    seen.add(value);
    modelOptions.push({
      value,
      name: model.name,
      description: `${model.provider} · ${model.id}`,
    });
  };
  if (current !== undefined) push(current);
  for (const model of available) push(model);
  if (modelOptions.length > 0) {
    // Group by provider when more than one provider is live; flat list otherwise.
    const providers = new Set(modelOptions.map((option) => option.value.split("/", 1)[0]));
    const currentValue = current !== undefined ? modelValue(current) : modelOptions[0]!.value;
    if (providers.size > 1) {
      const groups = [...providers].map((provider) => ({
        group: provider ?? "other",
        name: provider ?? "other",
        options: modelOptions.filter((option) => option.value.split("/", 1)[0] === provider),
      }));
      options.push({
        type: "select",
        id: CONFIG_MODEL,
        name: "Model",
        category: "model",
        currentValue,
        options: groups,
      });
    } else {
      options.push({
        type: "select",
        id: CONFIG_MODEL,
        name: "Model",
        category: "model",
        currentValue,
        options: modelOptions,
      });
    }
  }

  if (session.supportsThinking()) {
    const levels = session.getAvailableThinkingLevels();
    if (levels.length >= 2) {
      options.push({
        type: "select",
        id: CONFIG_THINKING,
        name: "Thinking",
        category: "thought_level",
        description: "Reasoning effort for this session",
        currentValue: session.thinkingLevel,
        options: levels.map((level) => ({ value: level, name: thinkingLabel(level) })),
      });
    }
  }

  return options;
}
