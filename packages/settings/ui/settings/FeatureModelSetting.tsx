import { useSaveSettings, useSettings } from "@raceiq/client-platform/hooks/settings";
import { m } from "@raceiq/client-platform/messages";
import { Button } from "@raceiq/client-ui/button";
import { SettingGroup, SettingRow } from "@raceiq/client-ui/setting-row";
import type { AiProvider } from "@raceiq/shared/integrations/ai/providers";
import type { DisplaySettings } from "@raceiq/shared/platform/runtime/display-settings";
import { type ReactNode, useState } from "react";
import { AiModelPicker, AiProviderRow } from "./AiPickers";
import { providerKeyStatus } from "./ai-state";
import { defaultModelForProvider, modelsOrFallback } from "./recommended-model";
import { type AiModelData, useAiModelData } from "./useAiModelData";

export interface ModelChoice { provider: AiProvider | ""; model: string }

/** The choice to save, or null while a chosen provider still needs a model. No provider means AI Chat settings. */
export function completeChoice({ provider, model }: ModelChoice): ModelChoice | null {
  if (!provider) return { provider: "", model: "" };
  return model ? { provider, model } : null;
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

interface FeatureModelSettingProps {
  title: string;
  description: string;
  saveFailed: string;
  /** Starts the ids of the rows. */
  feature: string;
  saved: ModelChoice;
  /** The settings to save, or null while the choice is incomplete. */
  toPatch(choice: ModelChoice): Partial<DisplaySettings> | null;
  /** Recommends quick models, with the reason. */
  fastHint?: string;
  children?: ReactNode;
}

/** The model of a feature that uses the AI Chat settings until it has its own. */
export function FeatureModelSetting({ title, description, saveFailed, feature, saved, toPatch, fastHint, children }: FeatureModelSettingProps) {
  const saveSettings = useSaveSettings();
  const [draft, setDraft] = useState<ModelChoice | null>(null);
  const [saveError, setSaveError] = useState(false);
  const choice = draft ?? saved;
  const available = useProviderModels(choice.provider);

  const choose = (next: ModelChoice) => {
    setDraft(next);
    setSaveError(false);
    const patch = toPatch(next);
    if (patch) saveSettings.mutate(patch, {
      onError: () => setSaveError(true),
      onSuccess: () => setDraft((current) => (current === next ? null : current)),
    });
  };

  return <SettingGroup title={title} description={description}>
    <AiProviderRow
      feature={feature}
      value={choice.provider}
      onChange={(value) => choose({ provider: value as AiProvider | "", model: defaultModelForProvider(value) })}
      providers={available.data.aiProviders}
      keyStatus={available.keyStatus}
      emptyLabel={m.race_engineer_use_chat_settings()}
    />
    {choice.provider && <FeatureModelRow id={`${feature}-model`} choice={choice} available={available} fastHint={fastHint} onChange={(model) => choose({ ...choice, model })} />}
    {saveError && <p role="alert" className="text-app-detail text-status-danger">{saveFailed}</p>}
    {children}
  </SettingGroup>;
}

function FeatureModelRow({ id, choice, available, fastHint, onChange }: {
  id: string;
  choice: ModelChoice;
  available: ReturnType<typeof useProviderModels>;
  fastHint?: string;
  onChange: (model: string) => void;
}) {
  const { data, hasKey, loading, models } = available;
  const pickable = models.length > 0 || choice.model !== "";
  return <div className="space-y-2 text-app-detail">
    <SettingRow
      id={id}
      htmlFor={pickable ? id : undefined}
      label={m.ai_model_label()}
      help={<>{fastHint && <p>{fastHint}</p>}{loading && <p role="status">{m.ai_loading_models()}</p>}</>}
    >
      <Button type="button" variant="app-ghost" size="app-sm" disabled={loading || !hasKey} onClick={() => data.refreshModels.mutate()}>{m.ai_refresh()}</Button>
      {pickable && <div className="w-65 max-w-full"><AiModelPicker id={id} value={choice.model} onChange={onChange} models={models} explicit fast={!!fastHint} /></div>}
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
