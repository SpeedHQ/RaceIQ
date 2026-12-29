import { useEffect, useRef, useState } from "react";
import type { useSettings } from "@raceiq/client-platform/hooks/settings";
import type { LocalReasoningSelection } from "@raceiq/shared/integrations/ai/local-reasoning";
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

const geminiBudget = (provider: string, budget: number | null | undefined) => provider === "gemini" ? (budget ?? null) : null;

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

/** The checked thinking choice, which belongs to one model on one server. */
function useLocalReasoningDraft<Saved extends SavedAnalysis>(saved: Saved, { model, setModel: setModelText, setBaseline }: ReturnType<typeof useModelDraft<Saved>>) {
  const [localReasoning, setLocalReasoning] = useState<LocalReasoningSelection | null>(saved.localReasoning);
  const setModel = (value: string) => {
    setModelText(value);
    if (value !== model) setLocalReasoning(null);
  };
  const dropLocalReasoning = () => {
    setLocalReasoning(null);
    setBaseline((previous) => ({ ...previous, localReasoning: null }));
  };
  return { localReasoning, setLocalReasoning, setModel, dropLocalReasoning };
}

export function useAnalysisDraft(settings: DisplaySettings, settingsLoaded: boolean) {
  const saved = savedAnalysis(settings);
  const draft = useModelDraft(saved);
  const [thinkingBudget, setThinkingBudget] = useState<number | null>(settings.aiThinkingBudget ?? null);
  const [reasoningLevel, setReasoningLevel] = useState(saved.reasoningLevel);
  const reasoning = useLocalReasoningDraft(saved, draft);
  useEffect(() => {
    if (!settingsLoaded || !draft.restoreOnce(saved)) return;
    setThinkingBudget(saved.thinkingBudget);
    setReasoningLevel(saved.reasoningLevel);
    reasoning.setLocalReasoning(saved.localReasoning);
  }, [settingsLoaded, settings.aiProvider, settings.aiModel, settings.aiThinkingBudget, settings.aiReasoningLevel, settings.aiLocalReasoning]);
  return { ...draft, ...reasoning, thinkingBudget, setThinkingBudget, reasoningLevel, setReasoningLevel };
}

export function useChatDraft(settings: DisplaySettings, settingsLoaded: boolean) {
  const saved = savedChat(settings);
  const draft = useModelDraft(saved);
  const [thinkingBudget, setThinkingBudget] = useState<number | null>(settings.chatThinkingBudget ?? null);
  const [reasoningLevel, setReasoningLevel] = useState(saved.reasoningLevel);
  const [subscriptionReasoningLevel, setSubscriptionReasoningLevel] = useState(saved.subscriptionReasoningLevel);
  const reasoning = useLocalReasoningDraft(saved, draft);
  useEffect(() => {
    if (!settingsLoaded || !draft.restoreOnce(saved)) return;
    setThinkingBudget(saved.thinkingBudget);
    setReasoningLevel(saved.reasoningLevel);
    setSubscriptionReasoningLevel(saved.subscriptionReasoningLevel);
    reasoning.setLocalReasoning(saved.localReasoning);
  }, [settingsLoaded, settings.chatProvider, settings.chatModel, settings.chatThinkingBudget, settings.chatReasoningLevel, settings.chatSubscriptionReasoningLevel, settings.chatLocalReasoning]);
  return { ...draft, ...reasoning, thinkingBudget, setThinkingBudget, reasoningLevel, setReasoningLevel, subscriptionReasoningLevel, setSubscriptionReasoningLevel };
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
