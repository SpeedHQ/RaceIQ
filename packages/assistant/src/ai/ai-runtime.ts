import { DEFAULT_LOCAL_ENDPOINT } from "@raceiq/shared/integrations/ai/local-reasoning";
import { chatGptReasoningLevels } from "@raceiq/shared/integrations/ai/openai-reasoning";
import { endpointRequiresModel } from "@raceiq/shared/integrations/ai/providers";
import type { ChatGptAccountBinding } from "@raceiq/shared/integrations/ai/chatgpt-subscription";
import { ChatGptSubscriptionAdapter } from "./chatgpt-subscription-adapter";
import { getChatGptCatalog } from "./chatgpt-subscription-catalog";
import type { LmStudioReasoningWire } from "./lm-studio-metadata";
import { resolveLocalReasoningPolicy } from "./lm-studio-reasoning";
import { assertEndpointApiKey, getAiProviderApiKey } from "@raceiq/assistant/ai/openai-compatible-provider";
import { isSupportedAiProvider } from "@raceiq/assistant/ai/provider-capabilities";
import { loadSettings, type AppSettings } from "@raceiq/runtime-config/settings";
import { AI_FEATURES, AI_PROVIDERS, subscriptionCatalogFeature, type AiFeature, type AiProvider } from "@raceiq/assistant/ai/ai-features";
import {
  AiProviderError,
} from "@raceiq/assistant/ai/provider-error";
import {
  AnthropicProviderAdapter,
  DeepSeekProviderAdapter,
  GeminiProviderAdapter,
  OpenAiCompatibleProviderAdapter,
  OpenAiProviderAdapter,
  resolvedAiFromAdapter,
} from "./provider-adapters";

import type { ResolvedAi } from "@raceiq/assistant/ai/ai-types";
const PROVIDER_ADAPTERS = {
  gemini: { create: (config: AdapterConfig, apiKey: string) => new GeminiProviderAdapter({ ...config, apiKey }), includeModelInError: true },
  openai: { create: (config: AdapterConfig, apiKey: string) => new OpenAiProviderAdapter({ ...config, apiKey }), includeModelInError: true },
  anthropic: { create: (config: AdapterConfig, apiKey: string) => new AnthropicProviderAdapter({ ...config, apiKey }), includeModelInError: false },
  deepseek: { create: (config: AdapterConfig, apiKey: string) => new DeepSeekProviderAdapter({ ...config, apiKey }), includeModelInError: false },
} satisfies Record<Exclude<AiProvider, "openai-compatible" | "chatgpt-subscription">, {
  create: (config: AdapterConfig, apiKey: string) => Parameters<typeof resolvedAiFromAdapter>[0];
  includeModelInError: boolean;
}>;

type AdapterConfig = { feature: AiFeature; model: string; thinkingBudget: number | null };


function sectionFor(feature: AiFeature): "Chat" | "Analysis" {
  return subscriptionCatalogFeature(feature) === "chat" ? "Chat" : "Analysis";
}

export function selectedAiSettings(settings: AppSettings, feature: AiFeature): {
  provider: string;
  model: string;
  thinkingBudget: number | null;
} {
  const config = AI_FEATURES[feature];
  const fallback = config.fallbackFeature ? AI_FEATURES[config.fallbackFeature] : undefined;
  const provider = settings[config.providerSetting] || (fallback ? settings[fallback.providerSetting] : "");
  const model = provider === "chatgpt-subscription" && fallback && !settings[config.providerSetting]
    ? settings[fallback.modelSetting]
    : settings[config.modelSetting] || (provider !== "chatgpt-subscription" && fallback ? settings[fallback.modelSetting] : "");
  return {
    provider,
    model,
    thinkingBudget: settings[config.thinkingBudgetSetting] ?? (fallback ? settings[fallback.thinkingBudgetSetting] : null),
  };
}

const noProviderMessage = (section: string): string => `No AI provider selected. Choose one in Settings → AI ${section}.`;
const noModelMessage = (section: string): string => `No AI model selected. Choose one in Settings → AI ${section}.`;

/** The provider for a chat turn, or the message that tells the driver what to choose first. */
export function chatSelection({ chatProvider, chatModel, localEndpoint }: AppSettings): { provider: Exclude<AppSettings["chatProvider"], ""> } | { error: string } {
  if (!chatProvider) return { error: noProviderMessage("Chat") };
  if (!chatModel.trim() && endpointRequiresModel(chatProvider, localEndpoint)) return { error: noModelMessage("Chat") };
  return { provider: chatProvider };
}

type SubscriptionHost = { bindActive(): Promise<ChatGptAccountBinding>; hasDirectLocalAiAccess(): boolean };
let subscriptionHost: SubscriptionHost | null = null;

export function configureSubscriptionHost(host: SubscriptionHost | null) {
  subscriptionHost = host;
}

async function resolveLocalAi(config: AdapterConfig, settings: AppSettings, reasoningWire?: LmStudioReasoningWire): Promise<ResolvedAi> {
  const apiKey = await getAiProviderApiKey("openai-compatible");
  const endpoint = settings.localEndpoint || DEFAULT_LOCAL_ENDPOINT;
  assertEndpointApiKey(endpoint, apiKey);
  const { localReasoningSetting } = AI_FEATURES[config.feature];
  const reasoningPolicy = localReasoningSetting
    ? await resolveLocalReasoningPolicy({ selection: settings[localReasoningSetting], endpoint, apiKey, model: config.model, wire: reasoningWire })
    : undefined;
  return resolvedAiFromAdapter(new OpenAiCompatibleProviderAdapter({ ...config, endpoint, apiKey, reasoningPolicy }));
}

type AiSource = "background-driver-profile";
type SubscriptionOptions = NonNullable<ConstructorParameters<typeof ChatGptSubscriptionAdapter>[3]>;

function subscriptionOptions(feature: AiFeature, model: string, settings: AppSettings, onUsage: SubscriptionOptions["onUsage"]): SubscriptionOptions | undefined {
  const levels = chatGptReasoningLevels(model);
  if (feature === "raceEngineer") return { onUsage, reasoningEffort: levels[0] };
  if (feature !== "chat") return undefined;
  const effort = settings.chatSubscriptionReasoningLevel;
  return { onUsage, reasoningEffort: effort && levels.includes(effort) ? effort : undefined };
}

async function resolveSubscriptionAi({ feature, model }: AdapterConfig, settings: AppSettings, source: AiSource | undefined, onUsage: SubscriptionOptions["onUsage"]): Promise<ResolvedAi> {
  const provider = "chatgpt-subscription";
  const backgroundAllowed = feature === "driverProfile" && source === "background-driver-profile" && settings.driverProfileBackgroundEnabled;
  if (!subscriptionHost || !(backgroundAllowed || subscriptionHost.hasDirectLocalAiAccess())) {
    throw new AiProviderError("ChatGPT is available only in the local RaceIQ app.", {
      code: "unsupported-operation", provider, modelId: model, statusCode: 403,
    });
  }
  const binding = await subscriptionHost.bindActive();
  const catalog = await getChatGptCatalog(binding);
  if (!catalog.some((entry) => entry.id === model && entry.features.includes(subscriptionCatalogFeature(feature)))) {
    throw new AiProviderError("Choose an available ChatGPT model in Settings.", {
      code: "unsupported-operation", provider, modelId: model, statusCode: 422,
    });
  }
  return resolvedAiFromAdapter(new ChatGptSubscriptionAdapter(feature, model, binding, subscriptionOptions(feature, model, settings, onUsage)));
}

export async function resolveAi(
  feature: AiFeature,
  settings: AppSettings = loadSettings(),
  source?: AiSource,
  onSubscriptionUsage?: SubscriptionOptions["onUsage"],
  reasoningWire?: LmStudioReasoningWire,
): Promise<ResolvedAi> {
  const selected = selectedAiSettings(settings, feature);
  const section = sectionFor(feature);
  if (!selected.provider) {
    throw new AiProviderError(noProviderMessage(section), {
      code: "missing-provider",
    });
  }

  const provider = selected.provider as AiProvider;
  if (!isSupportedAiProvider(provider)) {
    throw new AiProviderError(`Unsupported AI provider: ${selected.provider}`, {
      code: "unsupported-provider",
      provider: selected.provider,
    });
  }

  const model = selected.model.trim() || (endpointRequiresModel(provider, settings.localEndpoint) ? "" : AI_PROVIDERS[provider].defaultModel);
  if (!model) {
    throw new AiProviderError(noModelMessage(section), {
      code: "missing-model",
      provider,
    });
  }
  const config = { feature, model, thinkingBudget: selected.thinkingBudget };
  if (provider === "chatgpt-subscription") return resolveSubscriptionAi(config, settings, source, onSubscriptionUsage);
  if (provider === "openai-compatible") return resolveLocalAi(config, settings, reasoningWire);
  const apiKey = await getAiProviderApiKey(provider);
  const definition = PROVIDER_ADAPTERS[provider];
  if (!definition) {
    throw new AiProviderError(`Unsupported AI provider: ${provider}`, {
      code: "unsupported-provider",
      provider,
    });
  }
  if (!apiKey) {
    throw new AiProviderError(`${AI_PROVIDERS[provider].label} API key not set. Add it in Settings → AI ${section}.`, {
      code: "missing-api-key",
      provider,
      ...(definition.includeModelInError ? { modelId: model } : {}),
    });
  }
  return resolvedAiFromAdapter(definition.create(config, apiKey));
}
