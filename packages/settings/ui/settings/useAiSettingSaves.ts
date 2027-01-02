import { m } from "@raceiq/client-platform/messages";
import type { useSaveSettings } from "@raceiq/client-platform/hooks/settings";
import { authenticatedFetch } from "@raceiq/client-platform/rpc/client";
import { isSameSelection, normalizeLocalEndpoint, selectionApplies } from "@raceiq/shared/integrations/ai/local-reasoning";
import { useMutation, type QueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import { PROVIDER_KEY_MAP } from "./ai-state";
import { geminiBudget, type useAnalysisDraft, type useAutoTuneDraft, type useChatDraft, type useDriverProfileDraft } from "./useAiSettingDrafts";

type SaveSettings = ReturnType<typeof useSaveSettings>;
type SaveApiKey = ReturnType<typeof useSaveApiKey>;
type Savers = { qc: QueryClient; saveSettings: SaveSettings; saveApiKey: SaveApiKey };
type SaveContext = Savers & { settingsLoaded: boolean; models: { id: string }[] };
type ReasoningSaveContext = SaveContext & { localEndpoint: string };
type FeatureDraft = { provider: string; apiKeyRef: { current: string }; setApiKey: (value: string) => void; setSaveError: (message: string | null) => void };
type FeatureSave = { updates: Record<string, unknown>; onSaved: () => void; onFailed?: (err: unknown) => void; failureText: () => string };

const KEY_STATUS_FIELDS: Record<string, string> = {
  gemini: "geminiApiKeySet",
  openai: "openaiApiKeySet",
  anthropic: "anthropicApiKeySet",
  deepseek: "deepseekApiKeySet",
  "openai-compatible": "openaiCompatibleApiKeySet",
};

function updateSettingsInCache(qc: QueryClient, updates: Record<string, unknown>) {
  qc.setQueryData(["settings"], (prev: unknown) => {
    if (!prev || typeof prev !== "object") return prev;
    return { ...(prev as Record<string, unknown>), ...updates };
  });
}

function updateKeyStatusInSettingsCache(qc: QueryClient, providerKeyId: string, isSet: boolean) {
  const field = KEY_STATUS_FIELDS[providerKeyId];
  updateSettingsInCache(qc, field ? { [field]: isSet } : {});
}

async function putApiKey(payload: { provider: string; apiKey: string }) {
  const res = await authenticatedFetch("/api/ai-key", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
  if (!res.ok) throw new Error(m.ai_save_key_failed());
}

export function useSaveApiKey() {
  return useMutation({ mutationFn: putApiKey });
}

export function useProviderSetup(qc: QueryClient, saveSettings: SaveSettings, localEndpoint: string, onServerChanged: () => void) {
  const [keys, setKeys] = useState<Record<string, string>>({});
  const saveKey = useCallback(
    async (providerKeyId: string, apiKey: string) => {
      await putApiKey({ provider: providerKeyId, apiKey });
      updateKeyStatusInSettingsCache(qc, providerKeyId, apiKey.trim().length > 0);
      setKeys((previous) => previous[providerKeyId] === apiKey ? { ...previous, [providerKeyId]: "" } : previous);
      qc.invalidateQueries({ queryKey: ["settings"] });
    },
    [qc],
  );
  const saveEndpoint = useCallback(
    async (endpoint: string) => {
      updateSettingsInCache(qc, { localEndpoint: endpoint });
      await saveSettings.mutateAsync({ localEndpoint: endpoint });
      // The server dropped both thinking choices with the endpoint they were checked on.
      if (normalizeLocalEndpoint(endpoint) !== normalizeLocalEndpoint(localEndpoint)) onServerChanged();
      // The model list belongs to the endpoint; drop the previous server's models.
      await qc.invalidateQueries({ queryKey: ["ai-models"] });
    },
    [localEndpoint, qc, saveSettings],
  );
  const setKey = (provider: string, value: string) => setKeys((previous) => ({ ...previous, [provider]: value }));
  return { keys, setKey, saveKey, saveEndpoint };
}

/** Removes a stored key and reports a failure where the driver pressed the button. */
export async function clearStoredKey({ qc, saveApiKey }: Omit<Savers, "saveSettings">, providerKeyId: string, setError: (message: string | null) => void) {
  setError(null);
  try {
    await saveApiKey.mutateAsync({ provider: providerKeyId, apiKey: "" });
    updateKeyStatusInSettingsCache(qc, providerKeyId, false);
    qc.invalidateQueries({ queryKey: ["settings"] });
  } catch (err) {
    setError(err instanceof Error ? err.message : m.ai_clear_key_failed());
  }
}

function hasChanges<T extends object>(current: T, saved: T): boolean {
  return (Object.keys(current) as (keyof T)[]).some((key) => current[key] !== saved[key]);
}

function isSelectable({ provider, model }: { provider: string; model: string }, offered: { id: string }[]) {
  return provider !== "chatgpt-subscription" || offered.some((entry) => entry.id === model);
}

/** Saves a feature's settings with its typed key. `onSaved` runs in the same tick as the key reset, so React renders both at once. */
async function saveFeature({ qc, saveSettings, saveApiKey }: Savers, draft: FeatureDraft, { updates, onSaved, onFailed, failureText }: FeatureSave) {
  draft.setSaveError(null);
  try {
    const providerKeyId = PROVIDER_KEY_MAP[draft.provider];
    const typedKey = draft.apiKeyRef.current;
    const keyPromise = typedKey && providerKeyId ? saveApiKey.mutateAsync({ provider: providerKeyId, apiKey: typedKey }) : null;
    await Promise.all([saveSettings.mutateAsync(updates), keyPromise]);
    if (keyPromise) {
      updateKeyStatusInSettingsCache(qc, providerKeyId, true);
      if (draft.apiKeyRef.current === typedKey) draft.setApiKey("");
    }
    onSaved();
  } catch (err) {
    onFailed?.(err);
    draft.setSaveError(err instanceof Error ? err.message : failureText());
  }
}

function startSaveLog(feature: string) {
  const startedAt = performance.now();
  const elapsed = () => Math.round(performance.now() - startedAt);
  return {
    completed: () => console.info(`[AI Settings] ${feature} save completed in ${elapsed()}ms`),
    failed: (err: unknown) => console.error(`[AI Settings] ${feature} save failed in ${elapsed()}ms`, err instanceof Error ? err.message : String(err)),
  };
}

/**
 * Saves after a pause without changes, or at once when the settings close during the pause.
 * Saves run one after another, and a failed one is not repeated until the driver changes something.
 * Returns the save for callers that do not wait for the pause.
 */
function useAutoSave(ready: boolean, values: Record<string, unknown>, apiKey: string, save: () => Promise<void>) {
  const latestSave = useRef(save);
  latestSave.current = save;
  const lastSave = useRef(Promise.resolve());
  const pending = useRef(false);
  const mounted = useRef(false);
  const saveNext = useCallback(() => {
    pending.current = false;
    lastSave.current = lastSave.current.then(() => latestSave.current());
    return lastSave.current;
  }, []);
  const edited = JSON.stringify([values, apiKey]);
  useEffect(() => {
    pending.current = ready;
    if (!ready) return;
    const timeout = setTimeout(() => void saveNext(), 500);
    return () => clearTimeout(timeout);
  }, [ready, edited, saveNext]);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      // StrictMode mounts again in the same tick; only a real unmount is still unmounted afterwards.
      queueMicrotask(() => {
        if (!mounted.current && pending.current) void saveNext();
      });
    };
  }, [saveNext]);
  return saveNext;
}

/** What a feature with a local thinking choice adds to its save: the changed choice, and the saved one to return to when the server refuses it. */
function reasoningSave(draft: ReturnType<typeof useAnalysisDraft> | ReturnType<typeof useChatDraft>, settingsChanged: boolean, models: { id: string }[], localEndpoint: string) {
  const { model, localReasoning, apiKey, baseline } = draft;
  const reasoningChanged = !isSameSelection(localReasoning, baseline.localReasoning);
  return {
    reasoningChanged,
    canSave: (settingsChanged || reasoningChanged || apiKey.trim().length > 0) && isSelectable(draft, models),
    restoreReasoning: (error: unknown) => {
      if (!(error instanceof Error && "code" in error && error.code === "reasoning_not_verified")) return;
      const lastSaved = selectionApplies(baseline.localReasoning, localEndpoint, model) ? baseline.localReasoning : null;
      draft.setLocalReasoning((latest) => isSameSelection(latest, localReasoning) ? lastSaved : latest);
    },
  };
}

export function useAnalysisSave(draft: ReturnType<typeof useAnalysisDraft>, { settingsLoaded, models, qc, saveSettings, saveApiKey, localEndpoint }: ReasoningSaveContext) {
  const { provider, model, reasoningLevel, localReasoning, apiKey, baseline } = draft;
  const current = { provider, model, thinkingBudget: geminiBudget(provider, draft.thinkingBudget), reasoningLevel };
  const { reasoningChanged, canSave, restoreReasoning } = reasoningSave(draft, hasChanges(current, baseline), models, localEndpoint);
  const save = useAutoSave(settingsLoaded && canSave, { ...current, localReasoning }, apiKey, async () => {
    const log = startSaveLog("analysis");
    const updates: Record<string, unknown> = { aiProvider: provider, aiModel: model, aiThinkingBudget: current.thinkingBudget };
    if (reasoningLevel !== baseline.reasoningLevel) updates.aiReasoningLevel = reasoningLevel;
    if (reasoningChanged) updates.aiLocalReasoning = localReasoning;
    const onSaved = () => {
      log.completed();
      qc.invalidateQueries({ queryKey: ["settings"] });
      draft.setBaseline({ ...current, localReasoning });
    };
    const onFailed = (err: unknown) => {
      log.failed(err);
      restoreReasoning(err);
    };
    await saveFeature({ qc, saveSettings, saveApiKey }, draft, { updates, onSaved, onFailed, failureText: m.ai_save_settings_failed });
  });
  return { canSave, save };
}

export function useChatSave(draft: ReturnType<typeof useChatDraft>, { settingsLoaded, models, qc, saveSettings, saveApiKey, localEndpoint }: ReasoningSaveContext) {
  const { provider, model, reasoningLevel, subscriptionReasoningLevel, localReasoning, apiKey, baseline } = draft;
  const current = { provider, model, thinkingBudget: geminiBudget(provider, draft.thinkingBudget), reasoningLevel, subscriptionReasoningLevel };
  const { reasoningChanged, canSave, restoreReasoning } = reasoningSave(draft, hasChanges(current, baseline), models, localEndpoint);
  const save = useAutoSave(settingsLoaded && canSave, { ...current, localReasoning }, apiKey, async () => {
    const updates: Record<string, unknown> = { chatProvider: provider, chatModel: model, chatThinkingBudget: current.thinkingBudget };
    if (reasoningLevel !== baseline.reasoningLevel) updates.chatReasoningLevel = reasoningLevel;
    if (subscriptionReasoningLevel !== baseline.subscriptionReasoningLevel) updates.chatSubscriptionReasoningLevel = subscriptionReasoningLevel;
    if (reasoningChanged) updates.chatLocalReasoning = localReasoning;
    const undoSubmit = draft.submit({ ...current, localReasoning });
    const onSaved = () => {
      qc.invalidateQueries({ queryKey: ["settings"] });
      draft.setBaseline({ ...current, localReasoning });
    };
    const onFailed = (err: unknown) => {
      undoSubmit();
      restoreReasoning(err);
    };
    await saveFeature({ qc, saveSettings, saveApiKey }, draft, { updates, onSaved, onFailed, failureText: m.ai_save_chat_settings_failed });
  });
  return { canSave, save };
}

export function useAutoTuneSave(draft: ReturnType<typeof useAutoTuneDraft>, { settingsLoaded, models, qc, saveSettings, saveApiKey }: SaveContext) {
  const { provider, model, apiKey, baseline } = draft;
  const current = { provider, model };
  const canSave = (hasChanges(current, baseline) || apiKey.trim().length > 0) && isSelectable(draft, models);
  const save = useAutoSave(settingsLoaded && canSave, current, apiKey, async () => {
    const onSaved = () => {
      qc.invalidateQueries({ queryKey: ["settings"] });
      draft.setBaseline(current);
    };
    await saveFeature({ qc, saveSettings, saveApiKey }, draft, { updates: { autoTuneProvider: provider, autoTuneModel: model }, onSaved, failureText: m.ai_save_chat_settings_failed });
  });
  return { canSave, save };
}

export function useDriverProfileSave(draft: ReturnType<typeof useDriverProfileDraft>, { settingsLoaded, models, qc, saveSettings, saveApiKey }: SaveContext) {
  const { backgroundEnabled, provider, model, maxOutputTokens, apiKey, baseline } = draft;
  const current = { backgroundEnabled, provider, model, thinkingBudget: geminiBudget(provider, draft.thinkingBudget), maxOutputTokens };
  const disabling = !backgroundEnabled && baseline.backgroundEnabled && provider === baseline.provider && model === baseline.model;
  const canSave = (hasChanges(current, baseline) || apiKey.trim().length > 0) && (disabling || isSelectable(draft, models));
  const save = useAutoSave(settingsLoaded && canSave, current, apiKey, async () => {
    const log = startSaveLog("driver profile");
    const updates = {
      driverProfileBackgroundEnabled: backgroundEnabled,
      driverProfileProvider: provider,
      driverProfileModel: model,
      driverProfileThinkingBudget: current.thinkingBudget,
      driverProfileMaxOutputTokens: maxOutputTokens,
    };
    const onSaved = () => {
      qc.invalidateQueries({ queryKey: ["settings"] });
      draft.setBaseline(current);
      log.completed();
    };
    await saveFeature({ qc, saveSettings, saveApiKey }, draft, { updates, onSaved, onFailed: log.failed, failureText: m.ai_save_settings_failed });
  });
  return { canSave, save };
}
