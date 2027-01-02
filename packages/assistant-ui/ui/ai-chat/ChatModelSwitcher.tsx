import { AI_PROVIDERS, type AiProvider, isAiProvider } from "@raceiq/shared/integrations/ai/providers";
import type { DisplaySettings } from "@raceiq/shared/platform/runtime/display-settings";
import { useSaveSettings, useSettings } from "@raceiq/client-platform/hooks/settings";
import { m } from "@raceiq/client-platform/messages";
import { type ChatModelFeature, chatModelInUse } from "@raceiq/client-platform/settings/is-ai-configured";
import { AiModelPicker, modelsOrFallback, useAiModelData } from "@raceiq/settings/ui";

function modelSettings(feature: ChatModelFeature, provider: AiProvider, model: string): Partial<DisplaySettings> {
  if (feature === "chat") return { chatModel: model, chatThinkingBudget: null };
  return model ? { paintShopProvider: provider, paintShopModel: model } : { paintShopProvider: "", paintShopModel: "" };
}

export function ChatModelSwitcher({ feature = "chat" }: { feature?: ChatModelFeature }) {
  const { displaySettings } = useSettings();
  const saveSettings = useSaveSettings();
  const { provider, model: chosenModel } = chatModelInUse(displaySettings, feature);
  const hasOwnModel = feature === "paintShop" && displaySettings.paintShopProvider !== "";
  const currentModel = chosenModel || (provider ? AI_PROVIDERS[provider].defaultModel : "");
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

  if (!provider || (models.length === 0 && !aiModelsFetching && !hasOwnModel)) return null;

  return (
    <div className="-ms-2 flex min-w-0 max-w-full items-center gap-1">
      <AiModelPicker
        id="ai-chat-inline-model"
        value={currentModel}
        onChange={(model) => {
          if (model !== currentModel) saveSettings.mutate(modelSettings(feature, provider, model));
        }}
        models={models}
        explicit
        emptyLabel={hasOwnModel ? m.race_engineer_use_chat_settings() : undefined}
        className="h-7 max-w-44"
      />
      {saveSettings.isError && <span role="alert" className="truncate text-status-danger">{feature === "chat" ? m.ai_save_chat_settings_failed() : m.paint_shop_model_save_failed()}</span>}
    </div>
  );
}
