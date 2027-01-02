import { useSettings } from "@raceiq/client-platform/hooks/settings";
import { m } from "@raceiq/client-platform/messages";
import { SettingGroup } from "@raceiq/client-ui/setting-row";
import { modelMustBePicked } from "@raceiq/shared/integrations/ai/providers";
import { AiModelRow, AiProviderNotices, AiProviderRow } from "./AiPickers";
import type { AiAutoTuneState } from "./ai-state";
import { defaultModelForProvider } from "./recommended-model";

export function AiAutoTuneSection({ state }: { state: AiAutoTuneState }) {
  const { displaySettings } = useSettings();
  const {
    autoTuneProvider,
    setAutoTuneProvider,
    autoTuneModel,
    setAutoTuneModel,
    hasAutoTuneProviderKey,
    autoTuneModels,
    canShowAutoTuneModelPicker,
    aiProviders,
    aiModelsFetching,
    modelsRefreshing,
    refreshModels,
    isSaving,
    autoTuneProviderModelError,
    aiModelsError,
    autoTuneSaveError,
  } = state;
  return (
    <SettingGroup title={m.ai_auto_tune_provider_title()} description={autoTuneProvider !== "chatgpt-subscription" && m.ai_auto_tune_provider_desc()}>
      <AiProviderRow
        feature="ai-auto-tune"
        value={autoTuneProvider}
        onChange={(value) => {
          setAutoTuneProvider(value);
          setAutoTuneModel(defaultModelForProvider(value));
        }}
        providers={aiProviders}
        keyStatus={state.keyStatus}
      />
      {canShowAutoTuneModelPicker && (
        <AiModelRow
          feature="ai-auto-tune"
          loading={aiModelsFetching || modelsRefreshing}
          disabled={isSaving}
          refreshModels={refreshModels}
          value={autoTuneModel}
          onChange={setAutoTuneModel}
          models={autoTuneModels}
          explicit={modelMustBePicked(autoTuneProvider, displaySettings.localEndpoint)}
          recommend={false}
        />
      )}
      <AiProviderNotices
        provider={autoTuneProvider}
        hasKey={hasAutoTuneProviderKey}
        loading={aiModelsFetching}
        models={autoTuneModels}
        refreshModels={refreshModels}
        disabled={modelsRefreshing || isSaving}
        error={autoTuneProvider !== "" && hasAutoTuneProviderKey ? autoTuneProviderModelError || (aiModelsError ? m.ai_load_models_failed() : null) : null}
        saveError={autoTuneSaveError}
      />
    </SettingGroup>
  );
}
