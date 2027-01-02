import { useSaveSettings, useSettings } from "@raceiq/client-platform/hooks/settings";
import { m } from "@raceiq/client-platform/messages";
import { Button } from "@raceiq/client-ui/button";
import { SettingGroup, SettingRow } from "@raceiq/client-ui/setting-row";
import { useLiveEngineerStore } from "@raceiq/live-engineer/ui";
import type { AiProvider } from "@raceiq/shared/integrations/ai/providers";
import type { DisplaySettings } from "@raceiq/shared/platform/runtime/display-settings";
import { useState } from "react";
import { AiModelPicker, AiProviderRow } from "./AiPickers";
import { providerKeyStatus } from "./ai-state";
import { defaultModelForProvider, modelsOrFallback } from "./recommended-model";
import { type AiModelData, useAiModelData } from "./useAiModelData";

interface EngineerModelChoice { provider: AiProvider | ""; model: string }

type EngineerModelPatch = Pick<DisplaySettings, "raceEngineerProvider" | "raceEngineerModel">;

/** The settings to save, or null while a chosen provider still needs a model. No provider means AI Chat settings. */
export function engineerModelPatch({ provider, model }: EngineerModelChoice): EngineerModelPatch | null {
  if (!provider) return { raceEngineerProvider: "", raceEngineerModel: "" };
  return model ? { raceEngineerProvider: provider, raceEngineerModel: model } : null;
}

function subscriptionReady({ aiProviders }: AiModelData): boolean {
  return aiProviders?.some((entry) => entry.id === "chatgpt-subscription" && entry.ready) ?? false;
}

function useProviderModels(provider: AiProvider | "") {
  const savedKeys = providerKeyStatus(useSettings().displaySettings);
  const data = useAiModelData(provider ? [provider] : [], savedKeys);
  const keyStatus: Record<string, boolean> = { ...savedKeys, "chatgpt-subscription": subscriptionReady(data) };
  const loading = data.aiModelsFetching || data.modelsRefreshing;
  const offered = provider === "chatgpt-subscription"
    ? (keyStatus[provider] && !loading && !data.aiModelsError ? data.aiModels?.[provider] ?? [] : []).filter((entry) => entry.features.includes("chat"))
    : provider ? data.aiModels?.[provider] ?? [] : [];
  return {
    data,
    keyStatus,
    loading,
    hasKey: provider === "openai-compatible" || !!keyStatus[provider],
    models: modelsOrFallback(provider, offered),
  };
}

/** Shown with the other AI features, where drivers look for it. */
export function EngineerAiSection() {
  return <EngineerModelSetting title={m.settings_radio_race_engineer()} feature="ai-race-engineer" />;
}

export function EngineerModelSetting({ title, feature = "race-engineer" }: { title: string; /** Starts the ids of the rows, which appear in two sections. */ feature?: string }) {
  const { displaySettings } = useSettings();
  const saveSettings = useSaveSettings();
  const [draft, setDraft] = useState<EngineerModelChoice | null>(null);
  const [saveError, setSaveError] = useState(false);
  const choice = draft ?? { provider: displaySettings.raceEngineerProvider, model: displaySettings.raceEngineerModel };
  const available = useProviderModels(choice.provider);

  const choose = (next: EngineerModelChoice) => {
    setDraft(next);
    setSaveError(false);
    const patch = engineerModelPatch(next);
    if (patch) saveSettings.mutate(patch, {
      onError: () => setSaveError(true),
      onSuccess: () => setDraft((current) => (current === next ? null : current)),
    });
  };

  return <SettingGroup title={title} description={m.race_engineer_settings_model_desc()}>
    <AiProviderRow
      feature={feature}
      help={m.race_engineer_fast_model_hint()}
      value={choice.provider}
      onChange={(value) => choose({ provider: value as AiProvider | "", model: defaultModelForProvider(value) })}
      providers={available.data.aiProviders}
      keyStatus={available.keyStatus}
      emptyLabel={m.race_engineer_use_chat_settings()}
    />
    {choice.provider && <EngineerModelRow id={`${feature}-model`} choice={choice} available={available} onChange={(model) => choose({ ...choice, model })} />}
    {saveError && <p role="alert" className="text-app-detail text-status-danger">{m.race_engineer_settings_save_failed()}</p>}
    <SlowModelWarning />
    <p className="text-app-detail text-app-text-secondary">{m.race_engineer_privacy()}</p>
  </SettingGroup>;
}

function EngineerModelRow({ id, choice, available, onChange }: {
  id: string;
  choice: EngineerModelChoice;
  available: ReturnType<typeof useProviderModels>;
  onChange: (model: string) => void;
}) {
  const { data, hasKey, loading, models } = available;
  const pickable = models.length > 0 || choice.model !== "";
  return <div className="space-y-2 text-app-detail">
    <SettingRow
      id={id}
      htmlFor={pickable ? id : undefined}
      label={m.ai_model_label()}
      help={loading && <span role="status">{m.ai_loading_models()}</span>}
    >
      <Button type="button" variant="app-ghost" size="app-sm" disabled={loading || !hasKey} onClick={() => data.refreshModels.mutate()}>{m.ai_refresh()}</Button>
      {pickable && <div className="w-65 max-w-full"><AiModelPicker id={id} value={choice.model} onChange={onChange} models={models} explicit fast /></div>}
    </SettingRow>
    <ProviderNotices available={available} />
    {!choice.model && <p role="status" className="text-status-warning">{m.race_engineer_model_required()}</p>}
  </div>;
}

function ProviderNotices({ available: { data, hasKey, loading, models } }: { available: ReturnType<typeof useProviderModels> }) {
  const providerError = data.aiModelsError || (!loading && hasKey && models.length === 0);
  return <>
    {!hasKey && <p className="text-app-text-secondary">{m.ai_add_key_hint()}</p>}
    {providerError && <p role="alert" className="text-status-danger">{data.aiModelsError ? m.ai_load_models_failed() : m.ai_no_models()}</p>}
  </>;
}

function SlowModelWarning() {
  const slow = useLiveEngineerStore((state) => state.conversation?.modelSlow ?? false);
  return slow ? <p role="status" className="text-app-detail text-status-warning">{m.race_engineer_model_slow()}</p> : null;
}
