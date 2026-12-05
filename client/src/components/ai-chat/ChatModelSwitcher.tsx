import { isAiProvider } from "@raceiq/shared/integrations/ai/providers";
import { AiModelPicker } from "@/components/settings/AiPickers";
import { modelsOrFallback } from "@/components/settings/recommended-model";
import { useAiModelData } from "@/components/settings/useAiModelData";
import { useSaveSettings, useSettings } from "@/hooks/settings";
import { m } from "@/paraglide/messages";

export function ChatModelSwitcher() {
  const { displaySettings } = useSettings();
  const saveSettings = useSaveSettings();
  const provider = displaySettings.chatProvider ?? "";
  const currentModel = displaySettings.chatModel ?? "";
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
    <div className="flex min-w-0 flex-1 items-center gap-1">
      <AiModelPicker
        id="ai-chat-inline-model"
        value={currentModel}
        onChange={(model) => {
          if (model && model !== currentModel) saveSettings.mutate({ chatModel: model, chatThinkingBudget: null });
        }}
        models={models}
        explicit
        className="h-7 w-full max-w-56"
      />
      {saveSettings.isError && <span role="alert" className="truncate text-status-danger">{m.ai_save_chat_settings_failed()}</span>}
    </div>
  );
}
