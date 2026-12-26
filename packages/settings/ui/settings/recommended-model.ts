/** Claude model suggested for RaceIQ: fast and token-efficient. */
const RECOMMENDED_CLAUDE_MODEL = "claude-haiku-5-5";

/** True for the recommended model and its dated snapshots (e.g. claude-haiku-5-5-20260901). */
export function isRecommendedModel(modelId: string): boolean {
  return modelId === RECOMMENDED_CLAUDE_MODEL || modelId.startsWith(`${RECOMMENDED_CLAUDE_MODEL}-`);
}

/** Providers name their quick, small models with one of these words. */
const FAST_TIER = /(?:^|[-_/.])(?:flash|haiku|instant|lite|mini|nano)(?:$|[-_/.:])/i;

/** Suggested where the answer has to arrive quickly, such as the Race Engineer. */
export function isFastModel(modelId: string): boolean {
  return isRecommendedModel(modelId) || FAST_TIER.test(modelId);
}

/** Move recommended models to the top; the rest keep the provider's order. */
export function recommendedFirst<T extends { id: string }>(models: T[], recommends: (modelId: string) => boolean = isRecommendedModel): T[] {
  return [...models.filter((model) => recommends(model.id)), ...models.filter((model) => !recommends(model.id))];
}

/** DeepSeek model suggested for RaceIQ: the fast chat model. */
const RECOMMENDED_DEEPSEEK_MODEL = "deepseek-flash";

/** Model to preselect after switching provider: a recommended model when the provider has one. */
export function defaultModelForProvider(provider: string): string {
  if (provider === "anthropic") return RECOMMENDED_CLAUDE_MODEL;
  if (provider === "deepseek") return RECOMMENDED_DEEPSEEK_MODEL;
  return "";
}

/** Shown for Claude until (or if) the live model list loads, so selection never waits on the fetch. */
const FALLBACK_CLAUDE_MODELS: { id: string; name: string }[] = [
  { id: "claude-haiku-5-5", name: "Claude Haiku 5.5" },
  { id: "claude-sonnet-5-5", name: "Claude Sonnet 5.5" },
  { id: "claude-opus-5-5", name: "Claude Opus 5.5" },
];

export function modelsOrFallback<T extends { id: string; name: string; contextLength?: number }>(provider: string, models: T[]): (T | { id: string; name: string; contextLength?: number })[] {
  return models.length === 0 && provider === "anthropic" ? FALLBACK_CLAUDE_MODELS : models;
}
