import { useSettings } from "@raceiq/client-platform/hooks/settings";
import { m } from "@raceiq/client-platform/messages";
import { Input } from "@raceiq/client-ui/input";
import { SettingGroup, SettingRow } from "@raceiq/client-ui/setting-row";
import { Switch } from "@raceiq/client-ui/switch";
import { modelMustBePicked } from "@raceiq/shared/integrations/ai/providers";
import { AiModelRow, AiProviderNotices, AiProviderRow, AiThinkingRow } from "./AiPickers";
import type { AiDriverProfileState } from "./ai-state";
import { defaultModelForProvider } from "./recommended-model";

export function AiDriverProfileSection({ state }: { state: AiDriverProfileState }) {
  const { displaySettings } = useSettings();
  const {
    driverProfileBackgroundEnabled,
    setDriverProfileBackgroundEnabled,
    driverProfileProvider,
    setDriverProfileProvider,
    driverProfileModel,
    setDriverProfileModel,
    setDriverProfileThinkingBudget,
    driverProfileMaxOutputTokens,
    setDriverProfileMaxOutputTokens,
    driverProfileModelContextLength,
    driverProfileModels,
    hasDriverProfileProviderKey,
    canShowDriverProfileModelPicker,
    effectiveDriverProfileThinkingBudget,
    driverProfileModelSupportsThinking,
    aiProviders,
    aiModelsFetching,
    modelsRefreshing,
    refreshModels,
    isSaving,
    driverProfileProviderModelError,
    aiModelsError,
    driverProfileSaveError,
  } = state;
  const maxOutputTokens = Math.max(512, Math.min(32_768, driverProfileModelContextLength ?? 32_768));
  return (
    <SettingGroup title={m.ai_driver_profile_title()} description={m.ai_driver_profile_desc()}>
      <SettingRow id="ai-driver-profile-background" htmlFor="ai-driver-profile-background" label={m.ai_driver_profile_background_label()} help={m.ai_driver_profile_background_desc()}>
        <Switch id="ai-driver-profile-background" checked={driverProfileBackgroundEnabled} onCheckedChange={setDriverProfileBackgroundEnabled} />
      </SettingRow>
      <AiProviderRow
        feature="ai-driver-profile"
        value={driverProfileProvider}
        onChange={(value) => {
          setDriverProfileProvider(value);
          setDriverProfileModel(defaultModelForProvider(value));
          setDriverProfileThinkingBudget(null);
        }}
        providers={aiProviders}
        keyStatus={state.keyStatus}
      />
      {canShowDriverProfileModelPicker && (
        <AiModelRow
          feature="ai-driver-profile"
          loading={aiModelsFetching || modelsRefreshing}
          disabled={isSaving}
          refreshModels={refreshModels}
          value={driverProfileModel}
          onChange={(value) => {
            setDriverProfileModel(value);
            setDriverProfileThinkingBudget(null);
          }}
          models={driverProfileModels}
          explicit={modelMustBePicked(driverProfileProvider, displaySettings.localEndpoint)}
          recommend={false}
        />
      )}
      {driverProfileProvider !== "chatgpt-subscription" && (
        <SettingRow
          id="ai-driver-profile-max-output-tokens"
          htmlFor="ai-driver-profile-max-output-tokens"
          label={m.ai_max_output_tokens_label()}
          help={m.ai_max_output_tokens_desc({ max: String(maxOutputTokens) })}
        >
          <Input
            id="ai-driver-profile-max-output-tokens"
            type="number"
            min={512}
            max={maxOutputTokens}
            value={driverProfileMaxOutputTokens}
            onChange={(e) => setDriverProfileMaxOutputTokens(Number(e.target.value))}
            className="w-28 tabular-nums"
          />
        </SettingRow>
      )}
      {driverProfileProvider === "gemini" && canShowDriverProfileModelPicker && (
        <AiThinkingRow feature="ai-driver-profile" supported={driverProfileModelSupportsThinking} value={effectiveDriverProfileThinkingBudget} onChange={setDriverProfileThinkingBudget} />
      )}
      <AiProviderNotices
        provider={driverProfileProvider}
        hasKey={hasDriverProfileProviderKey}
        loading={aiModelsFetching}
        models={driverProfileModels}
        refreshModels={refreshModels}
        disabled={modelsRefreshing || isSaving}
        error={driverProfileProvider !== "" && hasDriverProfileProviderKey ? driverProfileProviderModelError || (aiModelsError ? m.ai_load_models_failed() : null) : null}
        saveError={driverProfileSaveError}
      />
    </SettingGroup>
  );
}
