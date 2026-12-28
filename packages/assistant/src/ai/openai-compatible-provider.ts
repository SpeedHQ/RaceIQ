import { AiProviderError } from "./provider-error";
import { AI_PROVIDERS, type AiProvider } from "./ai-features";
import { isSupportedAiProvider } from "./provider-capabilities";
import { endpointRequiresApiKey } from "@raceiq/shared/integrations/ai/providers";
import { getSecret } from "@raceiq/backend-core/runtime/platform/keystore";

export type ConfiguredAiProvider = AiProvider;


export async function getAiProviderApiKey(provider: ConfiguredAiProvider): Promise<string | undefined> {
  if (!isSupportedAiProvider(provider)) {
    throw new AiProviderError(`Unsupported AI provider: ${provider}`, { code: "unsupported-provider", provider });
  }
  if (provider === "chatgpt-subscription") return undefined;
  const key = await getSecret(`${provider}-api-key`);
  return key || undefined;
}
export function assertEndpointApiKey(endpoint: string, apiKey: string | undefined): void {
  if (apiKey || !endpointRequiresApiKey(endpoint)) return;
  throw new AiProviderError("OpenRouter API key not set. Add it in Settings → AI.", {
    code: "missing-api-key",
    provider: "openai-compatible",
  });
}
export async function requireAiProviderApiKey(provider: Exclude<ConfiguredAiProvider, "openai-compatible">): Promise<string> {
  const key = await getAiProviderApiKey(provider);
  if (!key) {
    throw new AiProviderError(`${AI_PROVIDERS[provider].label} API key not set. Configure it in Settings.`, {
      code: "missing-api-key",
      provider,
    });
  }
  return key;
}

export async function configureAiProviderEnvironment(
  provider: ConfiguredAiProvider,
  localEndpoint = "http://localhost:1234/v1",
): Promise<string | undefined> {
  if (provider === "chatgpt-subscription") return undefined;
  const apiKey = await getAiProviderApiKey(provider);
  if (provider !== "openai-compatible" && !apiKey) {
    throw new AiProviderError(`${AI_PROVIDERS[provider].label} API key not set. Configure it in Settings.`, {
      code: "missing-api-key",
      provider,
    });
  }
  if (provider === "openai-compatible") assertEndpointApiKey(localEndpoint, apiKey);
  // Model callbacks resolve credentials from the keystore, not process.env.
  return apiKey;
}

export const getLocalApiKey = () => getAiProviderApiKey("openai-compatible");
export const configureLocalOpenAiEnvironment = (endpoint: string) => configureAiProviderEnvironment("openai-compatible", endpoint);
