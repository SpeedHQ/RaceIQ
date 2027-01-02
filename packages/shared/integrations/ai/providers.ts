export const AI_PROVIDERS = {
  gemini: { name: "Google Gemini", label: "Gemini", environmentKey: "GOOGLE_GENERATIVE_AI_API_KEY", defaultModel: "gemini-flash-latest" },
  openai: { name: "OpenAI", label: "OpenAI", environmentKey: "OPENAI_API_KEY", defaultModel: "gpt-4o-mini" },
  anthropic: { name: "Claude (Anthropic)", label: "Anthropic", environmentKey: "ANTHROPIC_API_KEY", defaultModel: "claude-haiku-5-5" },
  deepseek: { name: "DeepSeek", label: "DeepSeek", environmentKey: "DEEPSEEK_API_KEY", defaultModel: "deepseek-flash" },
  "chatgpt-subscription": { name: "ChatGPT subscription", label: "ChatGPT subscription", environmentKey: null, defaultModel: "" },
  "openai-compatible": { name: "OpenAI-compatible", label: "OpenAI-compatible", environmentKey: null, defaultModel: "local-model" },
} as const;

export type AiProvider = keyof typeof AI_PROVIDERS;

export function isAiProvider(value: string): value is AiProvider {
  return Object.hasOwn(AI_PROVIDERS, value);
}

function isLoopbackEndpoint(endpoint: string): boolean {
  const url = endpoint.includes("://") ? endpoint : `http://${endpoint}`;
  if (!URL.canParse(url)) return false;
  const { hostname } = new URL(url);
  return hostname === "localhost" || hostname.endsWith(".localhost") || hostname === "[::1]" || /^127(\.\d+){3}$/.test(hostname);
}

/** A local server answers any model name with the model it has loaded; a remote one only knows its own names, so the driver has to pick one. */
export function endpointRequiresModel(provider: string, endpoint: string | undefined): boolean {
  const configured = endpoint?.trim();
  return provider === "openai-compatible" && !!configured && !isLoopbackEndpoint(configured);
}

/** Whether the driver has to choose a model, because the provider has no default that works. */
export function modelMustBePicked(provider: string, endpoint: string | undefined): boolean {
  return provider === "chatgpt-subscription" || endpointRequiresModel(provider, endpoint);
}

/** Most OpenAI-compatible servers run locally without a key; OpenRouter rejects every chat request without one. */
export function endpointRequiresApiKey(endpoint: string | undefined): boolean {
  if (!endpoint || !URL.canParse(endpoint)) return false;
  const { hostname } = new URL(endpoint);
  return hostname === "openrouter.ai" || hostname.endsWith(".openrouter.ai");
}
