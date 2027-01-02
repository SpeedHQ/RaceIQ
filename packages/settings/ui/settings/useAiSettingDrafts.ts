import { useEffect, useRef, useState } from "react";
import type { useSettings } from "@raceiq/client-platform/hooks/settings";
import { isSameSelection, type LocalReasoningSelection } from "@raceiq/shared/integrations/ai/local-reasoning";
import type { OpenAiReasoningLevel } from "@raceiq/shared/integrations/ai/openai-reasoning";

type DisplaySettings = ReturnType<typeof useSettings>["displaySettings"];
type SavedModel = { provider: string; model: string };
type SavedAnalysis = SavedModel & { thinkingBudget: number | null; reasoningLevel: OpenAiReasoningLevel; localReasoning: LocalReasoningSelection | null };
type SavedChat = SavedAnalysis & { subscriptionReasoningLevel: OpenAiReasoningLevel | null };
type SavedDriverProfile = SavedModel & { backgroundEnabled: boolean; thinkingBudget: number | null; maxOutputTokens: number };
type DriverProfileSettings = {
  driverProfileBackgroundEnabled?: boolean;
  driverProfileProvider?: string;
  driverProfileModel?: string;
  driverProfileThinkingBudget?: number | null;
  driverProfileMaxOutputTokens?: number;
};

/** Kept for Gemini models that cannot think, so the budget is still there when the driver goes back to one that can. */
export const geminiBudget = (provider: string, budget: number | null | undefined) => provider === "gemini" ? (budget ?? null) : null;

function savedAnalysis(settings: DisplaySettings): SavedAnalysis {
  const provider = settings.aiProvider ?? "";
  return {
    provider,
    model: settings.aiModel ?? "",
    thinkingBudget: geminiBudget(provider, settings.aiThinkingBudget),
    reasoningLevel: settings.aiReasoningLevel ?? "medium",
    localReasoning: settings.aiLocalReasoning,
  };
}

function savedChat(settings: DisplaySettings): SavedChat {
  const provider = settings.chatProvider ?? "";
  return {
    provider,
    model: settings.chatModel ?? "",
    thinkingBudget: geminiBudget(provider, settings.chatThinkingBudget),
    reasoningLevel: settings.chatReasoningLevel ?? "medium",
    localReasoning: settings.chatLocalReasoning,
    subscriptionReasoningLevel: settings.chatSubscriptionReasoningLevel ?? null,
  };
}

function savedAutoTune(settings: DisplaySettings): SavedModel {
  return { provider: settings.autoTuneProvider ?? "", model: settings.autoTuneModel ?? "" };
}

function savedDriverProfile(settings: DriverProfileSettings): SavedDriverProfile {
  const provider = settings.driverProfileProvider ?? "";
  return {
    backgroundEnabled: Boolean(settings.driverProfileBackgroundEnabled ?? false),
    provider,
    model: settings.driverProfileModel ?? "",
    thinkingBudget: geminiBudget(provider, settings.driverProfileThinkingBudget),
    maxOutputTokens: settings.driverProfileMaxOutputTokens ?? 5_000,
  };
}

/** The fields every AI feature has: provider, model, a typed key, the last save error and the values saved last. */
function useModelDraft<Saved extends SavedModel>(saved: Saved) {
  const [provider, setProvider] = useState<string>(saved.provider);
  const [model, setModel] = useState<string>(saved.model);
  const [apiKey, setApiKeyText] = useState("");
  const apiKeyRef = useRef("");
  const setApiKey = (value: string) => {
    apiKeyRef.current = value;
    setApiKeyText(value);
  };
  const [saveError, setSaveError] = useState<string | null>(null);
  const [baseline, setBaseline] = useState(saved);
  const restored = useRef(false);
  /** Takes over the loaded settings the first time only, so later refetches keep what the driver is editing. */
  const restoreOnce = (loaded: Saved): boolean => {
    if (restored.current) return false;
    restored.current = true;
    setProvider(loaded.provider);
    setModel(loaded.model);
    setBaseline(loaded);
    return true;
  };
  return { provider, setProvider, model, setModel, apiKey, apiKeyRef, setApiKey, saveError, setSaveError, baseline, setBaseline, restoreOnce };
}

/** A model draft with thinking settings. The checked local choice belongs to one model on one server. */
function useThinkingDraft<Saved extends SavedAnalysis>(saved: Saved, savedBudget: number | null | undefined) {
  const draft = useModelDraft(saved);
  const [thinkingBudget, setThinkingBudget] = useState<number | null>(savedBudget ?? null);
  const [reasoningLevel, setReasoningLevel] = useState<OpenAiReasoningLevel>(saved.reasoningLevel);
  const [localReasoning, setLocalReasoning] = useState<LocalReasoningSelection | null>(saved.localReasoning);
  const setModel = (value: string) => {
    draft.setModel(value);
    if (value !== draft.model) setLocalReasoning(null);
  };
  const dropLocalReasoning = () => {
    setLocalReasoning(null);
    draft.setBaseline((previous) => ({ ...previous, localReasoning: null }));
  };
  const restoreOnce = (loaded: Saved): boolean => {
    if (!draft.restoreOnce(loaded)) return false;
    setThinkingBudget(loaded.thinkingBudget);
    setReasoningLevel(loaded.reasoningLevel);
    setLocalReasoning(loaded.localReasoning);
    return true;
  };
  return { ...draft, setModel, restoreOnce, thinkingBudget, setThinkingBudget, reasoningLevel, setReasoningLevel, localReasoning, setLocalReasoning, dropLocalReasoning };
}

export function useAnalysisDraft(settings: DisplaySettings, settingsLoaded: boolean) {
  const saved = savedAnalysis(settings);
  const draft = useThinkingDraft(saved, settings.aiThinkingBudget);
  useEffect(() => {
    if (settingsLoaded) draft.restoreOnce(saved);
  }, [settingsLoaded, settings.aiProvider, settings.aiModel, settings.aiThinkingBudget, settings.aiReasoningLevel, settings.aiLocalReasoning]);
  return draft;
}

function differingFields(a: SavedChat, b: SavedChat): Set<keyof SavedChat> {
  const fields = Object.keys(a) as (keyof SavedChat)[];
  return new Set(fields.filter((field) => field === "localReasoning" ? !isSameSelection(a.localReasoning, b.localReasoning) : a[field] !== b[field]));
}

function withFields(target: SavedChat, source: SavedChat, fields: Set<keyof SavedChat>): SavedChat {
  return { ...target, ...Object.fromEntries([...fields].map((field) => [field, source[field]])) };
}

/** The chat model can also be changed in the chat itself, so this draft takes over later changes to everything the driver is not editing. */
export function useChatDraft(settings: DisplaySettings, settingsLoaded: boolean) {
  const saved = savedChat(settings);
  const draft = useThinkingDraft(saved, settings.chatThinkingBudget);
  const [subscriptionReasoningLevel, setSubscriptionReasoningLevel] = useState(saved.subscriptionReasoningLevel);
  const lastLoaded = useRef(saved);
  /** What counts as unedited. Includes a save in flight, so its own result never replaces a newer edit. */
  const submitted = useRef(saved);
  const submit = (values: SavedChat) => {
    const previous = submitted.current;
    submitted.current = values;
    return () => {
      submitted.current = withFields(previous, submitted.current, differingFields(submitted.current, values));
    };
  };
  const followModelChoice = (loaded: SavedChat, edited: Set<keyof SavedChat>, adopted: Set<keyof SavedChat>) => {
    if (edited.has("provider") || edited.has("model")) return;
    const choiceChanged = adopted.has("provider") || adopted.has("model");
    if (choiceChanged) {
      draft.setProvider(loaded.provider);
      draft.setModel(loaded.model);
    }
    if (adopted.has("thinkingBudget")) draft.setThinkingBudget(loaded.thinkingBudget);
    if (choiceChanged || adopted.has("localReasoning")) draft.setLocalReasoning(loaded.localReasoning);
  };
  const follow = (loaded: SavedChat) => {
    const changed = differingFields(loaded, lastLoaded.current);
    lastLoaded.current = loaded;
    if (changed.size === 0) return;
    const current: SavedChat = {
      provider: draft.provider,
      model: draft.model,
      thinkingBudget: geminiBudget(draft.provider, draft.thinkingBudget),
      reasoningLevel: draft.reasoningLevel,
      localReasoning: draft.localReasoning,
      subscriptionReasoningLevel,
    };
    const edited = differingFields(current, submitted.current);
    const adopted = new Set([...changed].filter((field) => !edited.has(field)));
    followModelChoice(loaded, edited, adopted);
    if (adopted.has("reasoningLevel")) draft.setReasoningLevel(loaded.reasoningLevel);
    if (adopted.has("subscriptionReasoningLevel")) setSubscriptionReasoningLevel(loaded.subscriptionReasoningLevel);
    submitted.current = withFields(submitted.current, loaded, changed);
    draft.setBaseline((previous) => withFields(previous, loaded, changed));
  };
  useEffect(() => {
    if (!settingsLoaded) return;
    if (!draft.restoreOnce(saved)) {
      follow(saved);
      return;
    }
    setSubscriptionReasoningLevel(saved.subscriptionReasoningLevel);
    lastLoaded.current = saved;
    submitted.current = saved;
  }, [settingsLoaded, settings.chatProvider, settings.chatModel, settings.chatThinkingBudget, settings.chatReasoningLevel, settings.chatSubscriptionReasoningLevel, settings.chatLocalReasoning]);
  return { ...draft, subscriptionReasoningLevel, setSubscriptionReasoningLevel, submit };
}

export function useAutoTuneDraft(settings: DisplaySettings, settingsLoaded: boolean) {
  const saved = savedAutoTune(settings);
  const draft = useModelDraft(saved);
  useEffect(() => {
    if (settingsLoaded) draft.restoreOnce(saved);
  }, [settingsLoaded, settings.autoTuneProvider, settings.autoTuneModel]);
  return draft;
}

export function useDriverProfileDraft(displaySettings: DisplaySettings, settingsLoaded: boolean) {
  const settings = displaySettings as DisplaySettings & DriverProfileSettings;
  const saved = savedDriverProfile(settings);
  const draft = useModelDraft(saved);
  const [backgroundEnabled, setBackgroundEnabled] = useState(saved.backgroundEnabled);
  const [maxOutputTokens, setMaxOutputTokens] = useState(saved.maxOutputTokens);
  const [thinkingBudget, setThinkingBudget] = useState<number | null>(settings.driverProfileThinkingBudget ?? null);
  useEffect(() => {
    if (!settingsLoaded || !draft.restoreOnce(saved)) return;
    setBackgroundEnabled(saved.backgroundEnabled);
    setThinkingBudget(saved.thinkingBudget);
    setMaxOutputTokens(saved.maxOutputTokens);
  }, [
    settingsLoaded,
    settings.driverProfileBackgroundEnabled,
    settings.driverProfileProvider,
    settings.driverProfileModel,
    settings.driverProfileThinkingBudget,
    settings.driverProfileMaxOutputTokens,
  ]);
  return { ...draft, backgroundEnabled, setBackgroundEnabled, maxOutputTokens, setMaxOutputTokens, thinkingBudget, setThinkingBudget };
}
