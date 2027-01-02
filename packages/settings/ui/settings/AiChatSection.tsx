import { useSettings } from "@raceiq/client-platform/hooks/settings";
import { m } from "@raceiq/client-platform/messages";
import { SettingGroup } from "@raceiq/client-ui/setting-row";
import { chatGptReasoningLevels } from "@raceiq/shared/integrations/ai/openai-reasoning";
import { endpointRequiresModel } from "@raceiq/shared/integrations/ai/providers";
import { AiModelRow, AiProviderNotices, AiProviderRow, AiThinkingRow } from "./AiPickers";
import { type AiChatState, refreshAfterModelChange } from "./ai-state";
import { LocalReasoningField } from "./LocalReasoningLevel";
import { OpenAiReasoningLevel } from "./OpenAiReasoningLevel";
import { defaultModelForProvider } from "./recommended-model";

export function AiChatSection({ state }: { state: AiChatState }) {
  const { displaySettings } = useSettings();
  const {
    chatProvider,
    setChatProvider,
    chatModel,
    setChatModel,
    setChatThinkingBudget,
    hasChatProviderKey,
    chatModels,
    canShowChatModelPicker,
    chatModelSupportsThinking,
    effectiveChatThinkingBudget,
    aiProviders,
    aiModelsFetching,
    modelsRefreshing,
    refreshModels,
    isSaving,
    chatProviderModelError,
    aiModelsError,
    chatSaveError,
  } = state;
  return (
    <SettingGroup title={m.ai_chat_provider_title()} description={chatProvider !== "chatgpt-subscription" && m.ai_chat_provider_desc()}>
      <AiProviderRow
        feature="ai-chat"
        value={chatProvider}
        onChange={(value) => {
          setChatProvider(value);
          setChatModel(defaultModelForProvider(value));
          setChatThinkingBudget(null);
        }}
        providers={aiProviders}
        keyStatus={state.keyStatus}
      />
      {canShowChatModelPicker && (
        <AiModelRow
          feature="ai-chat"
          loading={aiModelsFetching || modelsRefreshing}
          disabled={isSaving}
          refreshModels={refreshModels}
          value={chatModel}
          onChange={(value) => {
            setChatModel(value);
            setChatThinkingBudget(null);
            refreshAfterModelChange(chatProvider, refreshModels);
          }}
          models={chatModels}
          explicit={chatProvider === "chatgpt-subscription" || endpointRequiresModel(chatProvider, displaySettings.localEndpoint)}
        />
      )}
      <LocalReasoningField id="ai-chat-reasoning" state={state.localReasoning} />
      {chatProvider === "openai" && <OpenAiReasoningLevel id="ai-chat-reasoning" value={state.chatReasoningLevel} onChange={state.setChatReasoningLevel} />}
      {chatProvider === "chatgpt-subscription" && chatModel && (
        <OpenAiReasoningLevel
          id="ai-chat-reasoning"
          levels={chatGptReasoningLevels(chatModel)}
          value={state.chatSubscriptionReasoningLevel}
          onChange={state.setChatSubscriptionReasoningLevel}
        />
      )}
      {chatProvider === "gemini" && canShowChatModelPicker && (
        <AiThinkingRow feature="ai-chat" supported={chatModelSupportsThinking} value={effectiveChatThinkingBudget} onChange={setChatThinkingBudget} />
      )}
      <AiProviderNotices
        provider={chatProvider}
        hasKey={hasChatProviderKey}
        loading={aiModelsFetching}
        models={chatModels}
        refreshModels={refreshModels}
        disabled={modelsRefreshing || isSaving}
        error={chatProvider !== "" && hasChatProviderKey ? chatProviderModelError || (aiModelsError ? m.ai_load_models_failed() : null) : null}
        saveError={chatSaveError}
      />
    </SettingGroup>
  );
}
