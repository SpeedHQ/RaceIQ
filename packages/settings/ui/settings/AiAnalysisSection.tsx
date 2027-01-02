import { useSettings } from "@raceiq/client-platform/hooks/settings";
import { m } from "@raceiq/client-platform/messages";
import { SettingGroup } from "@raceiq/client-ui/setting-row";
import { endpointRequiresModel } from "@raceiq/shared/integrations/ai/providers";
import { AiModelRow, AiProviderNotices, AiProviderRow, AiThinkingRow } from "./AiPickers";
import { type AiAnalysisState, refreshAfterModelChange } from "./ai-state";
import { LocalReasoningField } from "./LocalReasoningLevel";
import { OpenAiReasoningLevel } from "./OpenAiReasoningLevel";
import { defaultModelForProvider } from "./recommended-model";

export function AiAnalysisSection({ state }: { state: AiAnalysisState }) {
  const { displaySettings } = useSettings();
  const {
    provider,
    setProvider,
    model,
    setModel,
    setThinkingBudget,
    hasProviderKey,
    canShowModelPicker,
    models,
    modelSupportsThinking,
    effectiveThinkingBudget,
    aiProviders,
    aiModelsFetching,
    modelsRefreshing,
    refreshModels,
    isSaving,
    providerModelError,
    aiModelsError,
    saveError,
  } = state;
  return (
    <SettingGroup title={m.ai_analysis_provider_title()} description={provider !== "chatgpt-subscription" && m.ai_analysis_provider_desc()}>
      <AiProviderRow
        feature="ai-analysis"
        value={provider}
        onChange={(value) => {
          setProvider(value);
          setModel(defaultModelForProvider(value));
          setThinkingBudget(null);
        }}
        providers={aiProviders}
        keyStatus={state.keyStatus}
      />
      {canShowModelPicker && (
        <AiModelRow
          feature="ai-analysis"
          loading={aiModelsFetching || modelsRefreshing}
          disabled={isSaving}
          refreshModels={refreshModels}
          value={model}
          onChange={(value) => {
            setModel(value);
            setThinkingBudget(null);
            refreshAfterModelChange(provider, refreshModels);
          }}
          models={models}
          explicit={provider === "chatgpt-subscription" || endpointRequiresModel(provider, displaySettings.localEndpoint)}
        />
      )}
      <LocalReasoningField id="ai-analysis-reasoning" state={state.localReasoning} />
      {provider === "openai" && <OpenAiReasoningLevel id="ai-analysis-reasoning" value={state.reasoningLevel} onChange={state.setReasoningLevel} />}
      {provider === "gemini" && canShowModelPicker && modelSupportsThinking && (
        <AiThinkingRow feature="ai-analysis" supported value={effectiveThinkingBudget} onChange={setThinkingBudget} />
      )}
      <AiProviderNotices
        provider={provider}
        hasKey={hasProviderKey}
        loading={aiModelsFetching}
        models={models}
        refreshModels={refreshModels}
        disabled={modelsRefreshing || isSaving}
        error={providerModelError || (aiModelsError ? m.ai_load_models_failed() : null)}
        saveError={saveError}
      />
      {refreshModels.isError && <p className="text-app-detail text-status-danger" role="alert">{m.ai_refresh_models_failed()}</p>}
    </SettingGroup>
  );
}
