import { AI_PROVIDERS, endpointRequiresApiKey, type AiProvider as RegisteredAiProvider } from "@raceiq/shared/integrations/ai/providers";
type AiProvider = "" | RegisteredAiProvider;

interface AiConfigSettings {
  aiProvider?: AiProvider;
  geminiApiKeySet?: boolean;
  aiModel?: string;
  openaiApiKeySet?: boolean;
  anthropicApiKeySet?: boolean;
  deepseekApiKeySet?: boolean;
  openaiCompatibleApiKeySet?: boolean;
  localEndpoint?: string;
  chatGptSubscriptionConnected?: boolean;
  chatProvider?: AiProvider;
  chatModel?: string;
}

function isProviderConfigured(provider: AiProvider, settings: AiConfigSettings): boolean {
  if (provider === "openai-compatible") return !!settings.openaiCompatibleApiKeySet || !endpointRequiresApiKey(settings.localEndpoint);
  if (provider === "openai") return !!settings.openaiApiKeySet;
  if (provider === "anthropic") return !!settings.anthropicApiKeySet;
  if (provider === "deepseek") return !!settings.deepseekApiKeySet;
  if (provider === "gemini") return !!settings.geminiApiKeySet;
  if (provider === "chatgpt-subscription") return !!settings.chatGptSubscriptionConnected;
  return false;
}

function hasModel(provider: AiProvider | undefined, model: string | undefined): boolean {
  return Boolean(provider && (model?.trim() || AI_PROVIDERS[provider].defaultModel));
}

export function isAiConfigured(settings: AiConfigSettings): boolean {
  return isProviderConfigured(settings.aiProvider ?? "", settings);
}

export function isAiAnalysisConfigured(settings: AiConfigSettings): boolean {
  return hasModel(settings.aiProvider, settings.aiModel) && isAiConfigured(settings);
}
export function isAiChatConfigured(settings: AiConfigSettings): boolean {
  return hasModel(settings.chatProvider, settings.chatModel) && isProviderConfigured(settings.chatProvider ?? "", settings);
}

export function launchAiFeature(aiConfigured: boolean, openFeature: () => void, configureAi: () => void): void {
  if (aiConfigured) {
    openFeature();
    return;
  }
  configureAi();
}
