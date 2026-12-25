import type { AiProvider } from "@raceiq/shared/integrations/ai/providers";
import { useState } from "react";
import type { LiveEngineerModelData, LiveEngineerSettingsPatch } from "../../contracts/ui-host";
import { Button, useMessages, useSaveSettings, useSettings } from "../bindings";
import { useLiveEngineerHost } from "../host";
import { EngineerVoiceMode, EngineerWakeHint } from "../radio/EngineerVoiceControls";
import { useLiveEngineerStore } from "../store";
import { TalkKeySetting } from "./TalkKeySetting";

interface EngineerModelChoice { provider: AiProvider | ""; model: string }

/** The settings to save, or null while a chosen provider still needs a model. No provider means AI Chat settings. */
export function engineerModelPatch({ provider, model }: EngineerModelChoice): LiveEngineerSettingsPatch | null {
  if (!provider) return { raceEngineerProvider: "", raceEngineerModel: "" };
  return model ? { raceEngineerProvider: provider, raceEngineerModel: model } : null;
}

function subscriptionReady({ aiProviders }: LiveEngineerModelData): boolean {
  return aiProviders?.some((entry) => entry.id === "chatgpt-subscription" && entry.ready) ?? false;
}

function useProviderModels(provider: AiProvider | "") {
  const { aiSettings } = useLiveEngineerHost();
  const savedKeys = aiSettings.useKeyStatus();
  const data = aiSettings.useAiModelData(provider ? [provider] : [], savedKeys);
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
    models: aiSettings.modelsOrFallback(provider, offered),
  };
}

/** Shown with the other AI features, where drivers look for it. */
export function EngineerAiSection() {
  const m = useMessages();
  return <div className="mt-8"><EngineerModelSetting title={m.settings_radio_race_engineer()} titleClassName="mb-4 text-sm font-semibold text-app-text" /></div>;
}

function EngineerModelSetting({ title, titleClassName }: { title: string; titleClassName: string }) {
  const m = useMessages();
  const { aiSettings: { AiProviderPicker, defaultModelForProvider } } = useLiveEngineerHost();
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

  return <section aria-labelledby="race-engineer-model-title" className="space-y-4">
    <div className="space-y-1">
      <h3 id="race-engineer-model-title" className={titleClassName}>{title}</h3>
      <p className="text-sm text-app-text-muted">{m.race_engineer_settings_model_desc()}</p>
    </div>
    <div className="max-w-xs">
      <label htmlFor="race-engineer-provider" className="mb-1 block text-xs text-app-text-muted">{m.ai_provider_label()}</label>
      <AiProviderPicker
        id="race-engineer-provider"
        value={choice.provider}
        onChange={(value) => choose({ provider: value as AiProvider | "", model: defaultModelForProvider(value) })}
        providers={available.data.aiProviders}
        keyStatus={available.keyStatus}
        emptyLabel={m.race_engineer_use_chat_settings()}
      />
    </div>
    {choice.provider && <EngineerModelField choice={choice} available={available} onChange={(model) => choose({ ...choice, model })} />}
    {saveError && <p role="alert" className="text-sm text-status-danger">{m.race_engineer_settings_save_failed()}</p>}
    <SlowModelWarning />
    <p className="text-sm text-app-text-muted">{m.race_engineer_privacy()}</p>
  </section>;
}

function EngineerModelField({ choice, available: { data, hasKey, loading, models }, onChange }: {
  choice: EngineerModelChoice;
  available: ReturnType<typeof useProviderModels>;
  onChange: (model: string) => void;
}) {
  const m = useMessages();
  const { aiSettings: { AiModelPicker } } = useLiveEngineerHost();
  const providerError = choice.provider ? (data.aiModelsError || (!loading && hasKey && models.length === 0)) : false;
  return <div className="space-y-1">
    <div className="flex items-center gap-2">
      <label htmlFor="race-engineer-model" className="text-xs text-app-text-muted">{m.ai_model_label()}</label>
      <Button type="button" variant="app-ghost" size="app-sm" disabled={loading || !hasKey} onClick={() => data.refreshModels.mutate()}>{m.ai_refresh()}</Button>
      {loading && <span role="status" className="text-xs text-app-text-muted">{m.ai_loading_models()}</span>}
    </div>
    {(models.length > 0 || choice.model) && <AiModelPicker id="race-engineer-model" value={choice.model} onChange={onChange} models={models} explicit fast className="w-full max-w-xs" />}
    <p className="text-xs text-app-text-muted">{m.race_engineer_fast_model_hint()}</p>
    {!hasKey && <p className="text-xs text-app-text-muted">{m.ai_add_key_hint()}</p>}
    {providerError && <p role="alert" className="text-xs text-status-danger">{data.aiModelsError ? m.ai_load_models_failed() : m.ai_no_models()}</p>}
    {!choice.model && <p role="status" className="text-xs text-status-warning">{m.race_engineer_model_required()}</p>}
  </div>;
}

function SlowModelWarning() {
  const m = useMessages();
  const slow = useLiveEngineerStore((state) => state.conversation?.modelSlow ?? false);
  return slow ? <p role="status" className="text-sm text-status-warning">{m.race_engineer_model_slow()}</p> : null;
}

export function EngineerQuestionSettings() {
  const m = useMessages();
  return <div className="space-y-6">
    <EngineerModelSetting title={m.race_engineer_settings_model_title()} titleClassName="font-medium" />
    <section aria-labelledby="race-engineer-voice-title" className="space-y-4">
      <h3 id="race-engineer-voice-title" className="font-medium">{m.race_engineer_settings_voice_title()}</h3>
      <div className="space-y-1">
        <EngineerVoiceMode />
        <p className="text-xs text-app-text-muted">{m.race_engineer_voice_mode_hint()}</p>
        <EngineerWakeHint />
      </div>
      <TalkKeySetting />
    </section>
  </div>;
}
