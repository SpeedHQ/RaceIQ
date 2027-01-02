import { AI_PROVIDERS, endpointRequiresModel, isAiProvider } from "@raceiq/shared/integrations/ai/providers";
import { useSaveSettings, useSettings } from "@raceiq/client-platform/hooks/settings";
import { m } from "@raceiq/client-platform/messages";
import { AiModelPicker, modelsOrFallback, useAiModelData } from "@raceiq/settings/ui";

export function ChatModelSwitcher() {
  const { displaySettings } = useSettings();
  const saveSettings = useSaveSettings();
  const provider = displaySettings.chatProvider ?? "";
  const hasDefaultModel = provider !== "" && !endpointRequiresModel(provider, displaySettings.localEndpoint);
  const currentModel = displaySettings.chatModel || (hasDefaultModel ? AI_PROVIDERS[provider].defaultModel : "");
  const keyStatus: Record<string, boolean> = {
    gemini: !!displaySettings.geminiApiKeySet,
    openai: !!displaySettings.openaiApiKeySet,
    anthropic: !!displaySettings.anthropicApiKeySet,
    deepseek: !!displaySettings.deepseekApiKeySet,
  };
  const { aiModels, aiModelsFetching } = useAiModelData(isAiProvider(provider) ? [provider] : [], keyStatus);
  const models = provider === "chatgpt-subscription"
    ? (aiModels?.["chatgpt-subscription"] ?? []).filter((entry) => entry.features.includes("chat"))
    : modelsOrFallback(provider, isAiProvider(provider) ? (aiModels?.[provider] ?? []) : []);

  if (!provider || (models.length === 0 && !aiModelsFetching)) return null;

  return (
    <div className="-ms-2 flex min-w-0 max-w-full items-center gap-1">
      <AiModelPicker
        id="ai-chat-inline-model"
        value={currentModel}
        onChange={(model) => {
          if (model && model !== currentModel) saveSettings.mutate({ chatModel: model, chatThinkingBudget: null });
        }}
        models={models}
        explicit
        className="h-7 max-w-44"
      />
      {saveSettings.isError && <span role="alert" className="truncate text-status-danger">{m.ai_save_chat_settings_failed()}</span>}
    </div>
  );
}
