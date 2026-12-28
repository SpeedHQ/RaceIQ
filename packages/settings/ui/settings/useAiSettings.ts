import { m } from "@raceiq/client-platform/messages";
import { authenticatedFetch } from "@raceiq/client-platform/rpc/client";
import { useSaveSettings, useSettings } from "@raceiq/client-platform/hooks/settings";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import type { AiAnalysisState, AiAutoTuneState, AiChatState, AiDriverProfileState, ProviderSetupState } from "./ai-state";
import { PROVIDER_KEY_LABELS, PROVIDER_KEY_MAP, providerKeyStatus } from "./ai-state";
import { isAiProvider, useAiModelData } from "./useAiModelData";
import { modelsOrFallback } from "./recommended-model";
import type { OpenAiReasoningLevel } from "@raceiq/shared/integrations/ai/openai-reasoning";
import { isSameSelection, normalizeLocalEndpoint, selectionApplies, type LocalReasoningSelection } from "@raceiq/shared/integrations/ai/local-reasoning";
import { useLocalReasoning, type LocalModelList } from "./useLocalReasoning";

type SavedChatBaseline = { provider: string; model: string; thinkingBudget: number | null; reasoningLevel: OpenAiReasoningLevel; localReasoning: LocalReasoningSelection | null };
type SavedSubscriptionChatBaseline = SavedChatBaseline & { subscriptionReasoningLevel: OpenAiReasoningLevel | null };
type DriverProfileSettings = {
  driverProfileBackgroundEnabled?: boolean;
  driverProfileProvider?: string;
  driverProfileModel?: string;
  driverProfileThinkingBudget?: number | null;
  driverProfileMaxOutputTokens?: number;
};

interface AiSettingsState {
  settingsLoaded: boolean;
  providerSetup: ProviderSetupState;
  analysis: AiAnalysisState;
  chat: AiChatState;
  autoTune: AiAutoTuneState;
  driverProfile: AiDriverProfileState;
}

/** A choice the server refused falls back to the saved one; any other failed save keeps the driver's choice. */
function reasoningAfterFailedSave(error: unknown, { chosen, saved, endpoint, model }: {
  chosen: LocalReasoningSelection | null;
  saved: LocalReasoningSelection | null;
  endpoint: string;
  model: string;
}): LocalReasoningSelection | null {
  if (!(error instanceof Error && "code" in error && error.code === "reasoning_not_verified")) return chosen;
  return selectionApplies(saved, endpoint, model) ? saved : null;
}

function changedReasoning(
  setting: "aiLocalReasoning" | "chatLocalReasoning",
  chosen: LocalReasoningSelection | null,
  saved: LocalReasoningSelection | null,
): Record<string, LocalReasoningSelection | null> {
  return isSameSelection(chosen, saved) ? {} : { [setting]: chosen };
}

function supportsGeminiThinkingBudget(modelId: string): boolean {
  const model = modelId.trim().toLowerCase();
  if (!model) return true;
  return !model.startsWith("gemma-") && !model.includes("/gemma-");
}

export function useAiSettings(): AiSettingsState {
  const { displaySettings, settingsLoaded } = useSettings();
  const saveSettings = useSaveSettings();
  const qc = useQueryClient();
  const driverProfileSettings = displaySettings as typeof displaySettings & DriverProfileSettings;
  const [provider, setProvider] = useState<string>(displaySettings.aiProvider ?? "");
  const [model, setModel] = useState(displaySettings.aiModel ?? "");
  const [thinkingBudget, setThinkingBudget] = useState<number | null>(displaySettings.aiThinkingBudget ?? null);
  const [reasoningLevel, setReasoningLevel] = useState(displaySettings.aiReasoningLevel ?? "medium");
  const [localReasoning, setLocalReasoning] = useState(displaySettings.aiLocalReasoning);
  const [apiKey, setApiKey] = useState("");
  const apiKeyRef = useRef("");
  const setApiKeyValue = (value: string) => {
    apiKeyRef.current = value;
    setApiKey(value);
  };
  const [saveError, setSaveError] = useState<string | null>(null);
  const [analysisBaseline, setAnalysisBaseline] = useState<SavedChatBaseline>(() => ({
    provider: displaySettings.aiProvider ?? "",
    model: displaySettings.aiModel ?? "",
    thinkingBudget: (displaySettings.aiProvider ?? "") === "gemini" ? (displaySettings.aiThinkingBudget ?? null) : null,
    reasoningLevel: displaySettings.aiReasoningLevel ?? "medium",
    localReasoning: displaySettings.aiLocalReasoning,
  }));

  const synced = useRef(false);
  useEffect(() => {
    if (synced.current || !settingsLoaded) return;
    synced.current = true;
    const nextProvider = displaySettings.aiProvider ?? "";
    const nextModel = displaySettings.aiModel ?? "";
    const nextThinkingBudget = nextProvider === "gemini" ? (displaySettings.aiThinkingBudget ?? null) : null;
    const nextReasoningLevel = displaySettings.aiReasoningLevel ?? "medium";
    setProvider(nextProvider);
    setModel(nextModel);
    setThinkingBudget(nextThinkingBudget);
    setReasoningLevel(nextReasoningLevel);
    const nextLocalReasoning = displaySettings.aiLocalReasoning;
    setLocalReasoning(nextLocalReasoning);
    setAnalysisBaseline({ provider: nextProvider, model: nextModel, thinkingBudget: nextThinkingBudget, reasoningLevel: nextReasoningLevel, localReasoning: nextLocalReasoning });
  }, [settingsLoaded, displaySettings.aiProvider, displaySettings.aiModel, displaySettings.aiThinkingBudget, displaySettings.aiReasoningLevel, displaySettings.aiLocalReasoning]);

  const [chatProvider, setChatProvider] = useState<string>(displaySettings.chatProvider ?? "");
  const [chatModel, setChatModel] = useState(displaySettings.chatModel ?? "");
  const [chatApiKey, setChatApiKey] = useState("");
  const [chatThinkingBudget, setChatThinkingBudget] = useState<number | null>(displaySettings.chatThinkingBudget ?? null);
  const [chatReasoningLevel, setChatReasoningLevel] = useState(displaySettings.chatReasoningLevel ?? "medium");
  const [chatLocalReasoning, setChatLocalReasoning] = useState(displaySettings.chatLocalReasoning);
  const [chatSubscriptionReasoningLevel, setChatSubscriptionReasoningLevel] = useState(displaySettings.chatSubscriptionReasoningLevel ?? null);
  const chatApiKeyRef = useRef("");
  const setChatApiKeyValue = (value: string) => {
    chatApiKeyRef.current = value;
    setChatApiKey(value);
  };
  const [chatSaveError, setChatSaveError] = useState<string | null>(null);
  const [chatBaseline, setChatBaseline] = useState<SavedSubscriptionChatBaseline>(() => ({
    provider: displaySettings.chatProvider ?? "",
    model: displaySettings.chatModel ?? "",
    thinkingBudget: (displaySettings.chatProvider ?? "") === "gemini" ? (displaySettings.chatThinkingBudget ?? null) : null,
    reasoningLevel: displaySettings.chatReasoningLevel ?? "medium",
    subscriptionReasoningLevel: displaySettings.chatSubscriptionReasoningLevel ?? null,
    localReasoning: displaySettings.chatLocalReasoning,
  }));
  const chatSynced = useRef(false);
  useEffect(() => {
    if (chatSynced.current || !settingsLoaded) return;
    chatSynced.current = true;
    const nextProvider = displaySettings.chatProvider ?? "";
    const nextModel = displaySettings.chatModel ?? "";
    const nextThinkingBudget = nextProvider === "gemini" ? (displaySettings.chatThinkingBudget ?? null) : null;
    const nextReasoningLevel = displaySettings.chatReasoningLevel ?? "medium";
    const nextSubscriptionReasoningLevel = displaySettings.chatSubscriptionReasoningLevel ?? null;
    setChatProvider(nextProvider);
    setChatModel(nextModel);
    setChatThinkingBudget(nextThinkingBudget);
    setChatReasoningLevel(nextReasoningLevel);
    setChatSubscriptionReasoningLevel(nextSubscriptionReasoningLevel);
    const nextLocalReasoning = displaySettings.chatLocalReasoning;
    setChatLocalReasoning(nextLocalReasoning);
    setChatBaseline({ provider: nextProvider, model: nextModel, thinkingBudget: nextThinkingBudget, reasoningLevel: nextReasoningLevel, subscriptionReasoningLevel: nextSubscriptionReasoningLevel, localReasoning: nextLocalReasoning });
  }, [settingsLoaded, displaySettings.chatProvider, displaySettings.chatModel, displaySettings.chatThinkingBudget, displaySettings.chatReasoningLevel, displaySettings.chatSubscriptionReasoningLevel, displaySettings.chatLocalReasoning]);

  const [autoTuneProvider, setAutoTuneProvider] = useState<string>(displaySettings.autoTuneProvider ?? "");
  const [autoTuneModel, setAutoTuneModel] = useState(displaySettings.autoTuneModel ?? "");
  const [autoTuneApiKey, setAutoTuneApiKey] = useState("");
  const [autoTuneSaveError, setAutoTuneSaveError] = useState<string | null>(null);
  const autoTuneApiKeyRef = useRef("");
  const setAutoTuneApiKeyValue = (value: string) => {
    autoTuneApiKeyRef.current = value;
    setAutoTuneApiKey(value);
  };
  const [autoTuneBaseline, setAutoTuneBaseline] = useState<{ provider: string; model: string }>(() => ({
    provider: displaySettings.autoTuneProvider ?? "",
    model: displaySettings.autoTuneModel ?? "",
  }));
  const autoTuneSynced = useRef(false);
  useEffect(() => {
    if (autoTuneSynced.current || !settingsLoaded) return;
    autoTuneSynced.current = true;
    const nextProvider = displaySettings.autoTuneProvider ?? "";
    const nextModel = displaySettings.autoTuneModel ?? "";
    setAutoTuneProvider(nextProvider);
    setAutoTuneModel(nextModel);
    setAutoTuneBaseline({ provider: nextProvider, model: nextModel });
  }, [settingsLoaded, displaySettings.autoTuneProvider, displaySettings.autoTuneModel]);

  const [driverProfileBackgroundEnabled, setDriverProfileBackgroundEnabled] = useState(Boolean(driverProfileSettings.driverProfileBackgroundEnabled ?? false));
  const [driverProfileProvider, setDriverProfileProvider] = useState<string>(driverProfileSettings.driverProfileProvider ?? "");
  const [driverProfileModel, setDriverProfileModel] = useState(driverProfileSettings.driverProfileModel ?? "");
  const [driverProfileMaxOutputTokens, setDriverProfileMaxOutputTokens] = useState<number>(driverProfileSettings.driverProfileMaxOutputTokens ?? 5_000);
  const [driverProfileThinkingBudget, setDriverProfileThinkingBudget] = useState<number | null>(driverProfileSettings.driverProfileThinkingBudget ?? null);
  const [driverProfileApiKey, setDriverProfileApiKey] = useState("");
  const [driverProfileSaveError, setDriverProfileSaveError] = useState<string | null>(null);
  const driverProfileApiKeyRef = useRef("");
  const setDriverProfileApiKeyValue = (value: string) => {
    driverProfileApiKeyRef.current = value;
    setDriverProfileApiKey(value);
  };
  const [driverProfileBaseline, setDriverProfileBaseline] = useState(() => ({
    backgroundEnabled: Boolean(driverProfileSettings.driverProfileBackgroundEnabled ?? false),
    provider: driverProfileSettings.driverProfileProvider ?? "",
    model: driverProfileSettings.driverProfileModel ?? "",
    thinkingBudget: (driverProfileSettings.driverProfileProvider ?? "") === "gemini" ? (driverProfileSettings.driverProfileThinkingBudget ?? null) : null,
    maxOutputTokens: driverProfileSettings.driverProfileMaxOutputTokens ?? 5_000,
  }));
  const driverProfileSynced = useRef(false);
  useEffect(() => {
    if (driverProfileSynced.current || !settingsLoaded) return;
    driverProfileSynced.current = true;
    const nextBackgroundEnabled = Boolean(driverProfileSettings.driverProfileBackgroundEnabled ?? false);
    const nextProvider = driverProfileSettings.driverProfileProvider ?? "";
    const nextModel = driverProfileSettings.driverProfileModel ?? "";
    const nextThinkingBudget = nextProvider === "gemini" ? (driverProfileSettings.driverProfileThinkingBudget ?? null) : null;
    const nextMaxOutputTokens = driverProfileSettings.driverProfileMaxOutputTokens ?? 5_000;
    setDriverProfileBackgroundEnabled(nextBackgroundEnabled);
    setDriverProfileProvider(nextProvider);
    setDriverProfileModel(nextModel);
    setDriverProfileThinkingBudget(nextThinkingBudget);
    setDriverProfileMaxOutputTokens(nextMaxOutputTokens);
    setDriverProfileBaseline({
      backgroundEnabled: nextBackgroundEnabled,
      provider: nextProvider,
      model: nextModel,
      thinkingBudget: nextThinkingBudget,
      maxOutputTokens: nextMaxOutputTokens,
    });
  }, [
    settingsLoaded,
    driverProfileSettings.driverProfileBackgroundEnabled,
    driverProfileSettings.driverProfileProvider,
    driverProfileSettings.driverProfileModel,
    driverProfileSettings.driverProfileThinkingBudget,
    driverProfileSettings.driverProfileMaxOutputTokens,
  ]);

  const selectedProviders = Array.from(new Set([provider, chatProvider, autoTuneProvider, driverProfileProvider].filter(isAiProvider)));
  const keyStatus = providerKeyStatus(displaySettings);
  const updateKeyStatusInSettingsCache = (providerKeyId: string, isSet: boolean) => {
    qc.setQueryData(["settings"], (prev: unknown) => {
      if (!prev || typeof prev !== "object") return prev;
      if (providerKeyId === "gemini") return { ...(prev as Record<string, unknown>), geminiApiKeySet: isSet };
      if (providerKeyId === "openai") return { ...(prev as Record<string, unknown>), openaiApiKeySet: isSet };
      if (providerKeyId === "anthropic") return { ...(prev as Record<string, unknown>), anthropicApiKeySet: isSet };
      if (providerKeyId === "deepseek") return { ...(prev as Record<string, unknown>), deepseekApiKeySet: isSet };
      if (providerKeyId === "openai-compatible") return { ...(prev as Record<string, unknown>), openaiCompatibleApiKeySet: isSet };
      return prev;
    });
  };
  const updateSettingsInCache = (updates: Record<string, unknown>) => {
    qc.setQueryData(["settings"], (prev: unknown) => {
      if (!prev || typeof prev !== "object") return prev;
      return { ...(prev as Record<string, unknown>), ...updates };
    });
  };
  const { aiProviders, aiModels, aiModelsFetching, aiModelsError, modelsRefreshing, refreshModels: refreshModelsAction } = useAiModelData(selectedProviders, keyStatus);
  const subscriptionReady = aiProviders?.some((entry) => entry.id === "chatgpt-subscription" && entry.ready) ?? false;
  keyStatus["chatgpt-subscription"] = subscriptionReady;
  const subscriptionModels = subscriptionReady && !aiModelsFetching && !modelsRefreshing && !aiModelsError
    ? aiModels?.["chatgpt-subscription"] ?? []
    : [];
  const models = provider === "chatgpt-subscription"
    ? subscriptionModels.filter((entry) => entry.features.includes("analysis"))
    : modelsOrFallback(provider, isAiProvider(provider) ? (aiModels?.[provider] ?? []) : []);
  const hasProviderKey = provider === "openai-compatible" || (keyStatus[provider] ?? false);
  const canShowModelPicker = provider !== "" && hasProviderKey && models.length > 0;
  const modelSupportsThinking = provider === "gemini" && supportsGeminiThinkingBudget(model || "gemini-flash-latest");
  const effectiveThinkingBudget = modelSupportsThinking ? thinkingBudget : null;
  const chatModels = chatProvider === "chatgpt-subscription"
    ? subscriptionModels.filter((entry) => entry.features.includes("chat"))
    : modelsOrFallback(chatProvider, isAiProvider(chatProvider) ? (aiModels?.[chatProvider] ?? []) : []);
  const hasChatProviderKey = chatProvider === "openai-compatible" || (keyStatus[chatProvider] ?? false);
  const canShowChatModelPicker = chatProvider !== "" && hasChatProviderKey && chatModels.length > 0;
  const chatModelSupportsThinking = chatProvider === "gemini" && supportsGeminiThinkingBudget(chatModel || "gemini-flash-latest");
  const effectiveChatThinkingBudget = chatModelSupportsThinking ? chatThinkingBudget : null;
  const modelErrors = aiModels?._errors ?? {};
  const modelErrorFor = (value: string) => {
    const error = isAiProvider(value) ? (modelErrors[value] ?? null) : null;
    return error && value === "chatgpt-subscription" ? m.ai_load_models_failed() : error;
  };
  const localEndpoint = displaySettings.localEndpoint;
  const localList: LocalModelList = {
    models: aiModels?.["openai-compatible"],
    endpoint: aiModels?._localEndpoint,
    pending: aiModelsFetching || modelsRefreshing,
    failed: aiModelsError || Boolean(modelErrors["openai-compatible"]),
  };
  const analysisReasoning = useLocalReasoning({ provider, model, endpoint: localEndpoint, list: localList, selection: localReasoning, onSelect: setLocalReasoning });
  const chatReasoning = useLocalReasoning({ provider: chatProvider, model: chatModel, endpoint: localEndpoint, list: localList, selection: chatLocalReasoning, onSelect: setChatLocalReasoning });
  const providerModelError = modelErrorFor(provider);
  const chatProviderModelError = modelErrorFor(chatProvider);
  const autoTuneModels = autoTuneProvider === "chatgpt-subscription"
    ? subscriptionModels.filter((entry) => entry.features.includes("autoTune"))
    : modelsOrFallback(autoTuneProvider, isAiProvider(autoTuneProvider) ? (aiModels?.[autoTuneProvider] ?? []) : []);
  const hasAutoTuneProviderKey = autoTuneProvider === "openai-compatible" || (keyStatus[autoTuneProvider] ?? false);
  const canShowAutoTuneModelPicker = autoTuneProvider !== "" && hasAutoTuneProviderKey && autoTuneModels.length > 0;
  const autoTuneProviderModelError = modelErrorFor(autoTuneProvider);
  const driverProfileModels = driverProfileProvider === "chatgpt-subscription"
    ? subscriptionModels.filter((entry) => entry.features.includes("driverProfile"))
    : modelsOrFallback(driverProfileProvider, isAiProvider(driverProfileProvider) ? (aiModels?.[driverProfileProvider] ?? []) : []);
  const hasDriverProfileProviderKey = driverProfileProvider === "openai-compatible" || (keyStatus[driverProfileProvider] ?? false);
  const canShowDriverProfileModelPicker = driverProfileProvider !== "" && hasDriverProfileProviderKey && driverProfileModels.length > 0;
  const driverProfileModelSupportsThinking = driverProfileProvider === "gemini" && supportsGeminiThinkingBudget(driverProfileModel || "gemini-flash-latest");
  const selectedDriverProfileModel = driverProfileModels.find((mm) => mm.id === driverProfileModel);
  const driverProfileModelContextLength = selectedDriverProfileModel?.contextLength;
  const effectiveDriverProfileThinkingBudget = driverProfileModelSupportsThinking ? driverProfileThinkingBudget : null;
  const driverProfileProviderModelError = modelErrorFor(driverProfileProvider);
  const isSelectable = (providerId: string, modelId: string, offered: { id: string }[]) =>
    providerId !== "chatgpt-subscription" || offered.some((entry) => entry.id === modelId);

  const nextThinkingBudget = provider === "gemini" ? effectiveThinkingBudget : null;
  const analysisConfigDirty =
    provider !== analysisBaseline.provider ||
    model !== analysisBaseline.model ||
    nextThinkingBudget !== analysisBaseline.thinkingBudget ||
    reasoningLevel !== analysisBaseline.reasoningLevel ||
    !isSameSelection(localReasoning, analysisBaseline.localReasoning);
  const canSaveAnalysis = (analysisConfigDirty || apiKey.trim().length > 0) && isSelectable(provider, model, models);
  const nextChatThinkingBudget = chatProvider === "gemini" ? effectiveChatThinkingBudget : null;
  const chatConfigDirty = chatProvider !== chatBaseline.provider || chatModel !== chatBaseline.model
    || nextChatThinkingBudget !== chatBaseline.thinkingBudget || chatReasoningLevel !== chatBaseline.reasoningLevel
    || chatSubscriptionReasoningLevel !== chatBaseline.subscriptionReasoningLevel
    || !isSameSelection(chatLocalReasoning, chatBaseline.localReasoning);
  const [providerSetupKeys, setProviderSetupKeys] = useState<Record<string, string>>({});
  const saveProviderKey = useCallback(
    async (providerKeyId: string, apiKey: string) => {
      const res = await authenticatedFetch("/api/ai-key", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ provider: providerKeyId, apiKey }),
      });
      if (!res.ok) throw new Error(m.ai_save_key_failed());
      updateKeyStatusInSettingsCache(providerKeyId, apiKey.trim().length > 0);
      setProviderSetupKeys((previous) => ({ ...previous, [providerKeyId]: "" }));
      qc.invalidateQueries({ queryKey: ["settings"] });
    },
    [qc],
  );
  const saveProviderEndpoint = useCallback(
    async (endpoint: string) => {
      updateSettingsInCache({ localEndpoint: endpoint });
      await saveSettings.mutateAsync({ localEndpoint: endpoint });
      if (normalizeLocalEndpoint(endpoint) !== normalizeLocalEndpoint(localEndpoint)) {
        // The server dropped both thinking choices with the endpoint they were checked on.
        setLocalReasoning(null);
        setChatLocalReasoning(null);
        setAnalysisBaseline((saved) => ({ ...saved, localReasoning: null }));
        setChatBaseline((saved) => ({ ...saved, localReasoning: null }));
      }
      // The model list belongs to the endpoint; drop the previous server's models.
      await qc.invalidateQueries({ queryKey: ["ai-models"] });
    },
    [localEndpoint, qc, saveSettings],
  );
  const canSaveChat = (chatConfigDirty || chatApiKey.trim().length > 0) && isSelectable(chatProvider, chatModel, chatModels);
  const autoTuneConfigDirty = autoTuneProvider !== autoTuneBaseline.provider || autoTuneModel !== autoTuneBaseline.model;
  const canSaveAutoTune = (autoTuneConfigDirty || autoTuneApiKey.trim().length > 0) && isSelectable(autoTuneProvider, autoTuneModel, autoTuneModels);
  const nextDriverProfileThinkingBudget = driverProfileProvider === "gemini" ? effectiveDriverProfileThinkingBudget : null;
  const driverProfileConfigDirty =
    driverProfileBackgroundEnabled !== driverProfileBaseline.backgroundEnabled ||
    driverProfileProvider !== driverProfileBaseline.provider ||
    driverProfileModel !== driverProfileBaseline.model ||
    nextDriverProfileThinkingBudget !== driverProfileBaseline.thinkingBudget ||
    driverProfileMaxOutputTokens !== driverProfileBaseline.maxOutputTokens;
  const disablingProfile = !driverProfileBackgroundEnabled && driverProfileBaseline.backgroundEnabled
    && driverProfileProvider === driverProfileBaseline.provider && driverProfileModel === driverProfileBaseline.model;
  const canSaveDriverProfile = (driverProfileConfigDirty || driverProfileApiKey.trim().length > 0)
    && (disablingProfile || isSelectable(driverProfileProvider, driverProfileModel, driverProfileModels));

  const saveApiKey = useMutation({
    mutationFn: async (payload: { provider: string; apiKey: string }) => {
      const res = await authenticatedFetch("/api/ai-key", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
      if (!res.ok) throw new Error(m.ai_save_key_failed());
    },
  });
  const isSaving = saveSettings.isPending;

  const handleSave = useCallback(async () => {
    setSaveError(null);
    const startedAt = performance.now();
    try {
      const providerKeyId = PROVIDER_KEY_MAP[provider];
      const keyPromise = apiKeyRef.current && providerKeyId ? saveApiKey.mutateAsync({ provider: providerKeyId, apiKey: apiKeyRef.current }) : null;
      const updates: Record<string, unknown> = { aiProvider: provider, aiModel: model, aiThinkingBudget: nextThinkingBudget,
        ...changedReasoning("aiLocalReasoning", localReasoning, analysisBaseline.localReasoning) };
      if (reasoningLevel !== analysisBaseline.reasoningLevel) updates.aiReasoningLevel = reasoningLevel;
      await Promise.all([saveSettings.mutateAsync(updates), keyPromise]);
      if (keyPromise) {
        updateKeyStatusInSettingsCache(providerKeyId, true);
        apiKeyRef.current = "";
        setApiKey("");
      }
      console.info(`[AI Settings] analysis save completed in ${Math.round(performance.now() - startedAt)}ms`);
      qc.invalidateQueries({ queryKey: ["settings"] });
      setAnalysisBaseline({ provider, model, thinkingBudget: nextThinkingBudget, reasoningLevel, localReasoning });
    } catch (err) {
      console.error(`[AI Settings] analysis save failed in ${Math.round(performance.now() - startedAt)}ms`, err instanceof Error ? err.message : String(err));
      setSaveError(err instanceof Error ? err.message : m.ai_save_settings_failed());
      setLocalReasoning(reasoningAfterFailedSave(err, { chosen: localReasoning, saved: analysisBaseline.localReasoning, endpoint: localEndpoint, model }));
    }
  }, [analysisBaseline.localReasoning, analysisBaseline.reasoningLevel, apiKey, localEndpoint, localReasoning, model, nextThinkingBudget, provider, qc, reasoningLevel, saveApiKey, saveSettings]);
  useEffect(() => {
    if (!settingsLoaded || !canSaveAnalysis) return;
    const timeout = setTimeout(() => void handleSave(), 500);
    return () => clearTimeout(timeout);
  }, [apiKey, canSaveAnalysis, handleSave, model, provider, settingsLoaded, thinkingBudget]);
  const handleChatSave = useCallback(async () => {
    setChatSaveError(null);
    try {
      const providerKeyId = PROVIDER_KEY_MAP[chatProvider];
      const keyPromise = chatApiKeyRef.current && providerKeyId ? saveApiKey.mutateAsync({ provider: providerKeyId, apiKey: chatApiKeyRef.current }) : null;
      const updates = { chatProvider, chatModel, chatThinkingBudget: nextChatThinkingBudget,
        ...(chatReasoningLevel !== chatBaseline.reasoningLevel ? { chatReasoningLevel } : {}),
        ...(chatSubscriptionReasoningLevel !== chatBaseline.subscriptionReasoningLevel ? { chatSubscriptionReasoningLevel } : {}),
        ...changedReasoning("chatLocalReasoning", chatLocalReasoning, chatBaseline.localReasoning),
      };
      await Promise.all([saveSettings.mutateAsync(updates), keyPromise]);
      if (keyPromise) {
        updateKeyStatusInSettingsCache(providerKeyId, true);
        chatApiKeyRef.current = "";
        setChatApiKey("");
      }
      qc.invalidateQueries({ queryKey: ["settings"] });
      setChatBaseline({ provider: chatProvider, model: chatModel, thinkingBudget: nextChatThinkingBudget, reasoningLevel: chatReasoningLevel, subscriptionReasoningLevel: chatSubscriptionReasoningLevel, localReasoning: chatLocalReasoning });
    } catch (err) {
      setChatSaveError(err instanceof Error ? err.message : m.ai_save_chat_settings_failed());
      setChatLocalReasoning(reasoningAfterFailedSave(err, { chosen: chatLocalReasoning, saved: chatBaseline.localReasoning, endpoint: localEndpoint, model: chatModel }));
    }
  }, [chatApiKey, chatBaseline.localReasoning, chatBaseline.reasoningLevel, chatBaseline.subscriptionReasoningLevel, chatModel, chatLocalReasoning, chatProvider, chatReasoningLevel, chatSubscriptionReasoningLevel, localEndpoint, nextChatThinkingBudget, qc, saveApiKey, saveSettings]);
  useEffect(() => {
    if (!settingsLoaded || !canSaveChat) return;
    const timeout = setTimeout(() => void handleChatSave(), 500);
    return () => clearTimeout(timeout);
  }, [canSaveChat, chatApiKey, chatModel, chatProvider, chatThinkingBudget, handleChatSave, settingsLoaded]);
  const handleAutoTuneSave = useCallback(async () => {
    setAutoTuneSaveError(null);
    try {
      const providerKeyId = PROVIDER_KEY_MAP[autoTuneProvider];
      const keyPromise = autoTuneApiKeyRef.current && providerKeyId ? saveApiKey.mutateAsync({ provider: providerKeyId, apiKey: autoTuneApiKeyRef.current }) : null;
      const updates = { autoTuneProvider, autoTuneModel };
      await Promise.all([saveSettings.mutateAsync(updates), keyPromise]);
      if (keyPromise) {
        updateKeyStatusInSettingsCache(providerKeyId, true);
        autoTuneApiKeyRef.current = "";
        setAutoTuneApiKey("");
      }
      qc.invalidateQueries({ queryKey: ["settings"] });
      setAutoTuneBaseline({ provider: autoTuneProvider, model: autoTuneModel });
    } catch (err) {
      setAutoTuneSaveError(err instanceof Error ? err.message : m.ai_save_chat_settings_failed());
    }
  }, [autoTuneApiKey, autoTuneModel, autoTuneProvider, qc, saveApiKey, saveSettings]);
  useEffect(() => {
    if (!settingsLoaded || !canSaveAutoTune) return;
    const timeout = setTimeout(() => void handleAutoTuneSave(), 500);
    return () => clearTimeout(timeout);
  }, [autoTuneApiKey, autoTuneModel, autoTuneProvider, canSaveAutoTune, handleAutoTuneSave, settingsLoaded]);
  const handleDriverProfileSave = useCallback(async () => {
    setDriverProfileSaveError(null);
    const startedAt = performance.now();
    try {
      const providerKeyId = PROVIDER_KEY_MAP[driverProfileProvider];
      const keyPromise = driverProfileApiKeyRef.current && providerKeyId ? saveApiKey.mutateAsync({ provider: providerKeyId, apiKey: driverProfileApiKeyRef.current }) : null;
      const updates: Record<string, unknown> = {
        driverProfileBackgroundEnabled,
        driverProfileProvider,
        driverProfileModel,
        driverProfileThinkingBudget: nextDriverProfileThinkingBudget,
        driverProfileMaxOutputTokens,
      };
      await Promise.all([saveSettings.mutateAsync(updates), keyPromise]);
      if (keyPromise) {
        updateKeyStatusInSettingsCache(providerKeyId, true);
        driverProfileApiKeyRef.current = "";
        setDriverProfileApiKey("");
      }
      qc.invalidateQueries({ queryKey: ["settings"] });
      setDriverProfileBaseline({
        backgroundEnabled: driverProfileBackgroundEnabled,
        provider: driverProfileProvider,
        model: driverProfileModel,
        thinkingBudget: nextDriverProfileThinkingBudget,
        maxOutputTokens: driverProfileMaxOutputTokens,
      });
      console.info(`[AI Settings] driver profile save completed in ${Math.round(performance.now() - startedAt)}ms`);
    } catch (err) {
      console.error(`[AI Settings] driver profile save failed in ${Math.round(performance.now() - startedAt)}ms`, err instanceof Error ? err.message : String(err));
      setDriverProfileSaveError(err instanceof Error ? err.message : m.ai_save_settings_failed());
    }
  }, [driverProfileApiKey, driverProfileBackgroundEnabled, driverProfileMaxOutputTokens, driverProfileModel, driverProfileProvider, nextDriverProfileThinkingBudget, qc, saveApiKey, saveSettings]);
  useEffect(() => {
    if (!settingsLoaded || !canSaveDriverProfile) return;
    const timeout = setTimeout(() => void handleDriverProfileSave(), 500);
    return () => clearTimeout(timeout);
  }, [
    canSaveDriverProfile,
    driverProfileApiKey,
    driverProfileBackgroundEnabled,
    driverProfileMaxOutputTokens,
    driverProfileModel,
    driverProfileProvider,
    driverProfileThinkingBudget,
    handleDriverProfileSave,
  ]);
  const clearKey = async (providerKeyId: string) => {
    setSaveError(null);
    try {
      await saveApiKey.mutateAsync({ provider: providerKeyId, apiKey: "" });
      updateKeyStatusInSettingsCache(providerKeyId, false);
      qc.invalidateQueries({ queryKey: ["settings"] });
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : m.ai_clear_key_failed());
    }
  };
  const clearDriverProfileKey = async (providerKeyId: string) => {
    setDriverProfileSaveError(null);
    try {
      await saveApiKey.mutateAsync({ provider: providerKeyId, apiKey: "" });
      updateKeyStatusInSettingsCache(providerKeyId, false);
      qc.invalidateQueries({ queryKey: ["settings"] });
    } catch (err) {
      setDriverProfileSaveError(err instanceof Error ? err.message : m.ai_clear_key_failed());
    }
  };

  return {
    settingsLoaded,
    providerSetup: {
      keys: providerSetupKeys,
      setKey: (provider: string, value: string) => setProviderSetupKeys((previous) => ({ ...previous, [provider]: value })),
      saveKey: saveProviderKey,
      localEndpoint: displaySettings.localEndpoint ?? "http://localhost:1234/v1",
      saveEndpoint: saveProviderEndpoint,
      keyStatus,
    },
    analysis: {
      provider,
      setProvider,
      model,
      setModel: (value) => {
        setModel(value);
        if (value !== model) setLocalReasoning(null);
      },
      thinkingBudget,
      setThinkingBudget,
      reasoningLevel,
      setReasoningLevel,
      localReasoning: analysisReasoning,
      apiKey,
      setApiKey: setApiKeyValue,
      keyInfo: PROVIDER_KEY_LABELS[provider],
      keyStatus,
      hasProviderKey,
      canShowModelPicker,
      models,
      modelSupportsThinking,
      effectiveThinkingBudget,
      canSaveAnalysis,
      aiProviders,
      aiModelsFetching,
      modelsRefreshing,
      refreshModels: refreshModelsAction,
      isSaving,
      providerModelError,
      aiModelsError,
      handleSave,
      clearKey,
      saveError,
    },
    chat: {
      chatProvider,
      setChatProvider,
      chatModel,
      setChatModel: (value) => {
        setChatModel(value);
        if (value !== chatModel) setChatLocalReasoning(null);
      },
      chatThinkingBudget,
      setChatThinkingBudget,
      chatReasoningLevel,
      setChatReasoningLevel,
      localReasoning: chatReasoning,
      chatSubscriptionReasoningLevel,
      setChatSubscriptionReasoningLevel,
      chatApiKey,
      setChatApiKey: setChatApiKeyValue,
      keyStatus,
      hasChatProviderKey,
      chatModels,
      canShowChatModelPicker,
      chatModelSupportsThinking,
      effectiveChatThinkingBudget,
      canSaveChat,
      aiProviders,
      aiModelsFetching,
      modelsRefreshing,
      refreshModels: refreshModelsAction,
      isSaving,
      chatProviderModelError,
      aiModelsError,
      clearKey,
      handleChatSave,
      chatSaveError,
    },
    autoTune: {
      autoTuneProvider,
      setAutoTuneProvider,
      autoTuneModel,
      setAutoTuneModel,
      autoTuneApiKey,
      setAutoTuneApiKey: setAutoTuneApiKeyValue,
      keyStatus,
      hasAutoTuneProviderKey,
      autoTuneModels,
      canShowAutoTuneModelPicker,
      aiProviders,
      aiModelsFetching,
      modelsRefreshing,
      refreshModels: refreshModelsAction,
      isSaving,
      autoTuneProviderModelError,
      aiModelsError,
      canSaveAutoTune,
      handleAutoTuneSave,
      autoTuneSaveError,
    },
    driverProfile: {
      driverProfileBackgroundEnabled,
      setDriverProfileBackgroundEnabled,
      driverProfileProvider,
      setDriverProfileProvider,
      driverProfileModel,
      setDriverProfileModel,
      driverProfileThinkingBudget,
      setDriverProfileThinkingBudget,
      driverProfileMaxOutputTokens,
      setDriverProfileMaxOutputTokens,
      driverProfileModelContextLength,
      driverProfileApiKey,
      setDriverProfileApiKey: setDriverProfileApiKeyValue,
      keyStatus,
      hasDriverProfileProviderKey,
      driverProfileKeyInfo: PROVIDER_KEY_LABELS[driverProfileProvider],
      driverProfileModels,
      canShowDriverProfileModelPicker,
      driverProfileModelSupportsThinking,
      effectiveDriverProfileThinkingBudget,
      aiProviders,
      aiModelsFetching,
      modelsRefreshing,
      refreshModels: refreshModelsAction,
      isSaving,
      driverProfileProviderModelError,
      aiModelsError,
      canSaveDriverProfile,
      clearDriverProfileKey,
      handleDriverProfileSave,
      driverProfileSaveError,
    },
  };
}
