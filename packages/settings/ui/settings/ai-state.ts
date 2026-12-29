import type { LocalModelReasoning, LocalReasoningOption } from "@raceiq/shared/integrations/ai/local-reasoning";
import type { OpenAiReasoningLevel } from "@raceiq/shared/integrations/ai/openai-reasoning";

type ProviderInfo = { id: string; name: string };
type AsyncAction = { mutate: () => void; isPending: boolean; isError: boolean };
export type ProviderSetupState = {
  keys: Record<string, string>;
  setKey: (provider: string, value: string) => void;
  saveKey: (provider: string, value: string) => Promise<void>;
  localEndpoint: string;
  saveEndpoint: (value: string) => Promise<void>;
  keyStatus: Record<string, boolean>;
};
export type ModelInfo = { id: string; name: string };

export interface LocalReasoningState {
  visible: boolean;
  reasoning: LocalModelReasoning | null;
  value: LocalReasoningOption | null;
  loading: boolean;
  checking: boolean;
  problem: string | null;
  choose: (option: LocalReasoningOption | null) => void;
}

type KeyInfo = { label: string; placeholder: string; helpText: string; helpUrl?: string };

export interface AiAnalysisState {
  provider: string;
  setProvider: (value: string) => void;
  model: string;
  setModel: (value: string) => void;
  thinkingBudget: number | null;
  setThinkingBudget: (value: number | null) => void;
  reasoningLevel: OpenAiReasoningLevel;
  setReasoningLevel: (value: OpenAiReasoningLevel) => void;
  localReasoning: LocalReasoningState;
  apiKey: string;
  setApiKey: (value: string) => void;
  keyInfo?: KeyInfo;
  keyStatus: Record<string, boolean>;
  hasProviderKey: boolean;
  canShowModelPicker: boolean;
  models: ModelInfo[];
  modelSupportsThinking: boolean;
  effectiveThinkingBudget: number | null;
  canSaveAnalysis: boolean;
  aiProviders?: ProviderInfo[];
  aiModelsFetching: boolean;
  modelsRefreshing: boolean;
  refreshModels: AsyncAction;
  isSaving: boolean;
  providerModelError: string | null;
  aiModelsError: boolean;
  handleSave: () => Promise<void>;
  clearKey: (provider: string) => Promise<void>;
  saveError: string | null;
}

export interface AiChatState {
  chatProvider: string;
  setChatProvider: (value: string) => void;
  chatModel: string;
  setChatModel: (value: string) => void;
  chatThinkingBudget: number | null;
  setChatThinkingBudget: (value: number | null) => void;
  chatReasoningLevel: OpenAiReasoningLevel;
  setChatReasoningLevel: (value: OpenAiReasoningLevel) => void;
  localReasoning: LocalReasoningState;
  chatSubscriptionReasoningLevel: OpenAiReasoningLevel | null;
  setChatSubscriptionReasoningLevel: (value: OpenAiReasoningLevel | null) => void;
  chatApiKey: string;
  setChatApiKey: (value: string) => void;
  keyStatus: Record<string, boolean>;
  hasChatProviderKey: boolean;
  chatModels: ModelInfo[];
  canShowChatModelPicker: boolean;
  chatModelSupportsThinking: boolean;
  effectiveChatThinkingBudget: number | null;
  canSaveChat: boolean;
  aiProviders?: ProviderInfo[];
  aiModelsFetching: boolean;
  modelsRefreshing: boolean;
  refreshModels: AsyncAction;
  isSaving: boolean;
  chatProviderModelError: string | null;
  aiModelsError: boolean;
  clearKey: (provider: string) => Promise<void>;
  handleChatSave: () => Promise<void>;
  chatSaveError: string | null;
}

export interface AiAutoTuneState {
  autoTuneProvider: string;
  setAutoTuneProvider: (value: string) => void;
  autoTuneModel: string;
  setAutoTuneModel: (value: string) => void;
  autoTuneApiKey: string;
  setAutoTuneApiKey: (value: string) => void;
  keyStatus: Record<string, boolean>;
  hasAutoTuneProviderKey: boolean;
  autoTuneModels: ModelInfo[];
  canShowAutoTuneModelPicker: boolean;
  aiProviders?: ProviderInfo[];
  aiModelsFetching: boolean;
  modelsRefreshing: boolean;
  refreshModels: AsyncAction;
  isSaving: boolean;
  autoTuneProviderModelError: string | null;
  aiModelsError: boolean;
  canSaveAutoTune: boolean;
  handleAutoTuneSave: () => Promise<void>;
  autoTuneSaveError: string | null;
}

export interface AiDriverProfileState {
  driverProfileBackgroundEnabled: boolean;
  setDriverProfileBackgroundEnabled: (value: boolean) => void;
  driverProfileProvider: string;
  setDriverProfileProvider: (value: string) => void;
  driverProfileModel: string;
  setDriverProfileModel: (value: string) => void;
  driverProfileThinkingBudget: number | null;
  setDriverProfileThinkingBudget: (value: number | null) => void;
  driverProfileMaxOutputTokens: number;
  setDriverProfileMaxOutputTokens: (value: number) => void;
  driverProfileModelContextLength?: number;
  driverProfileApiKey: string;
  setDriverProfileApiKey: (value: string) => void;
  keyStatus: Record<string, boolean>;
  hasDriverProfileProviderKey: boolean;
  driverProfileKeyInfo?: KeyInfo;
  driverProfileModels: ModelInfo[];
  canShowDriverProfileModelPicker: boolean;
  driverProfileModelSupportsThinking: boolean;
  effectiveDriverProfileThinkingBudget: number | null;
  aiProviders?: ProviderInfo[];
  aiModelsFetching: boolean;
  modelsRefreshing: boolean;
  refreshModels: AsyncAction;
  isSaving: boolean;
  driverProfileProviderModelError: string | null;
  aiModelsError: boolean;
  canSaveDriverProfile: boolean;
  clearDriverProfileKey: (provider: string) => Promise<void>;
  handleDriverProfileSave: () => Promise<void>;
  driverProfileSaveError: string | null;
}

/** A local server's list also says which thinking options the picked model has. */
export function refreshAfterModelChange(provider: string, refreshModels: AsyncAction): void {
  if (provider === "openai-compatible") refreshModels.mutate();
}

export const GEMINI_THINKING_BUDGET_OPTIONS = [
  { label: "1,024", value: 1024 },
  { label: "2,048", value: 2048 },
  { label: "4,096", value: 4096 },
  { label: "8,192", value: 8192 },
] as const;
export const PROVIDER_KEY_MAP: Record<string, string> = { gemini: "gemini", openai: "openai", anthropic: "anthropic", deepseek: "deepseek", "openai-compatible": "openai-compatible" };
type ProviderKeyFlags = Partial<Record<"geminiApiKeySet" | "openaiApiKeySet" | "anthropicApiKeySet" | "deepseekApiKeySet" | "openaiCompatibleApiKeySet", boolean>>;

/** Which providers have a saved key. The ChatGPT subscription signs in instead, so callers add it. */
export function providerKeyStatus(settings: ProviderKeyFlags): Record<string, boolean> {
  return {
    gemini: !!settings.geminiApiKeySet,
    openai: !!settings.openaiApiKeySet,
    anthropic: !!settings.anthropicApiKeySet,
    deepseek: !!settings.deepseekApiKeySet,
    "openai-compatible": !!settings.openaiCompatibleApiKeySet,
  };
}

export const PROVIDER_KEY_LABELS: Record<string, KeyInfo> = {
  gemini: { label: "Gemini API Key", placeholder: "AIza...", helpText: "Get a free API key from", helpUrl: "https://aistudio.google.com/apikey" },
  openai: { label: "OpenAI API Key", placeholder: "sk-...", helpText: "Get an API key from", helpUrl: "https://platform.openai.com/api-keys" },
  anthropic: { label: "Anthropic API Key", placeholder: "sk-ant-...", helpText: "Get an API key from", helpUrl: "https://console.anthropic.com/settings/keys" },
  deepseek: { label: "DeepSeek API Key", placeholder: "sk-...", helpText: "Get an API key from", helpUrl: "https://platform.deepseek.com/api_keys" },
  "openai-compatible": { label: "OpenAI-compatible API Key (optional)", placeholder: "Optional bearer token", helpText: "Sent as a Bearer token to the configured endpoint." },
};
