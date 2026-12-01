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

/**
 * Short provider prefix for model labels, one entry for every provider pi-ai
 * ships (see its `builtinProviders()`). Providers outside that catalog, such as
 * user-defined gateways, fall back to their display name.
 */
const PROVIDER_LABELS: Readonly<Record<string, string>> = {
  "amazon-bedrock": "Bedrock",
  "ant-ling": "Ant Ling",
  anthropic: "Anthropic",
  azure: "Azure",
  baseten: "Baseten",
  cerebras: "Cerebras",
  "cloudflare-ai-gateway": "CF Gateway",
  "cloudflare-workers-ai": "CF Workers",
  deepseek: "DeepSeek",
  fireworks: "Fireworks",
  "github-copilot": "Copilot",
  google: "Google",
  "google-vertex": "Vertex",
  groq: "Groq",
  huggingface: "Hugging Face",
  "kimi-coding": "Kimi",
  meta: "Meta",
  minimax: "MiniMax",
  "minimax-cn": "MiniMax CN",
  mistral: "Mistral",
  moonshotai: "Moonshot",
  "moonshotai-cn": "Moonshot CN",
  nvidia: "NVIDIA",
  openai: "OpenAI",
  "openai-codex": "Codex",
  opencode: "Zen",
  "opencode-go": "Go",
  openrouter: "OpenRouter",
  "qwen-token-plan": "Qwen Team",
  "qwen-token-plan-cn": "Qwen Team CN",
  "qwen-token-plan-individual": "Qwen Individual",
  "qwen-token-plan-individual-cn": "Qwen Individual CN",
  radius: "Radius",
  together: "Together",
  typesafe: "TypeSafe",
  "vercel-ai-gateway": "Vercel",
  xai: "xAI",
  xiaomi: "Xiaomi",
  "xiaomi-token-plan-ams": "Xiaomi AMS",
  "xiaomi-token-plan-cn": "Xiaomi CN",
  "xiaomi-token-plan-sgp": "Xiaomi SGP",
  zai: "Z.AI",
  "zai-coding-cn": "Z.AI Coding",
};

function formatTokens(tokens: number): string {
  const compact = (value: number): string => `${Number(value.toFixed(1))}`;
  if (tokens >= 1_000_000) return `${compact(tokens / 1_000_000)}M`;
  if (tokens >= 1_000) return `${compact(tokens / 1_000)}K`;
  return `${tokens}`;
}

function formatPrice(rate: number): string {
  return `$${Number(rate.toFixed(2))}`;
}

/** Two-line option description: provider and model names, then the specs. */
export function modelDescription(model: Model<string>, providerName: string): string {
  const { input, output } = model.cost;
  const specs = [
    model.id,
    `${formatTokens(model.contextWindow)} context`,
    `${formatTokens(model.maxTokens)} output`,
    model.reasoning ? "reasoning" : undefined,
    model.input.length > 0 ? model.input.join("+") : "text",
    input === 0 && output === 0 ? "free" : `${formatPrice(input)}/${formatPrice(output)} per Mtok`,
  ].filter((part) => part !== undefined);
  return `${providerName} · ${model.name}\n${specs.join(" · ")}`;
}

function findExact(models: readonly Model<string>[], value: string): Model<string> | undefined {
  const exact = models.find((model) => modelValue(model) === value);
  if (exact !== undefined) return exact;
  const byId = models.filter((model) => model.id === value);
  return byId.length === 1 ? byId[0] : undefined;
}

/** Resolve `provider/id` (preferred) or a bare model id against the available models. */
export function findModel(
  models: readonly Model<string>[],
  value: string,
): Model<string> | undefined {
  for (const candidate of modelLookupCandidates(value)) {
    const exact = findExact(models, candidate);
    if (exact !== undefined) return exact;
  }
  const lowered = value.toLowerCase();
  const fuzzy = models.filter(
    (model) =>
      modelValue(model).toLowerCase().includes(lowered) ||
      model.name.toLowerCase().includes(lowered),
  );
  return fuzzy.length === 1 ? fuzzy[0] : undefined;
}

export function buildConfigOptions(session: AgentSession): SessionConfigOption[] {
  const options: SessionConfigOption[] = [];

  const available = session.modelRuntime.getAvailableSnapshot();
  const current = session.model;
  const seen = new Set<string>();
  const models: Model<string>[] = [];
  const collect = (model: Model<string>): void => {
    const value = modelValue(model);
    if (seen.has(value)) return;
    seen.add(value);
    models.push(model);
  };
  if (current !== undefined) collect(current);
  for (const model of available) collect(model);
  if (models.length > 0) {
    const providerName = (provider: string): string =>
      session.modelRuntime.getProvider(provider)?.name ?? provider;
    const prefix = (provider: string): string =>
      PROVIDER_LABELS[provider] ?? providerName(provider);
    const entry = (model: Model<string>, prefixed: boolean) => ({
      value: modelValue(model),
      name: prefixed ? `${prefix(model.provider)}: ${model.name}` : model.name,
      description: modelDescription(model, providerName(model.provider)),
    });
    // Group by provider when more than one provider is live: the group name then
    // names the provider, so entries stay unprefixed. A single-provider list is
    // flat and each entry carries the prefix instead.
    const providers = [...new Set(models.map((model) => model.provider))];
    const currentValue = current !== undefined ? modelValue(current) : modelValue(models[0]!);
    options.push({
      type: "select",
      id: CONFIG_MODEL,
      name: "Model",
      category: "model",
      currentValue,
      options:
        providers.length > 1
          ? providers.map((provider) => ({
              group: providerName(provider),
              name: providerName(provider),
              options: models
                .filter((model) => model.provider === provider)
                .map((model) => entry(model, false)),
            }))
          : models.map((model) => entry(model, true)),
    });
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
