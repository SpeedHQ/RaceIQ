import { m } from "@raceiq/client-platform/messages";
import { useSaveSettings, useSettings } from "@raceiq/client-platform/hooks/settings";
import { useQueryClient } from "@tanstack/react-query";
import type { AiAnalysisState, AiAutoTuneState, AiChatState, AiDriverProfileState, ProviderSetupState } from "./ai-state";
import { PROVIDER_KEY_LABELS, providerKeyStatus } from "./ai-state";
import { type AiModelData, isAiProvider, useAiModelData } from "./useAiModelData";
import { useAnalysisDraft, useAutoTuneDraft, useChatDraft, useDriverProfileDraft } from "./useAiSettingDrafts";
import { clearStoredKey, useAnalysisSave, useAutoTuneSave, useChatSave, useDriverProfileSave, useProviderSetup, useSaveApiKey } from "./useAiSettingSaves";
import { modelsOrFallback } from "./recommended-model";
import { useLocalReasoning, type LocalModelList } from "./useLocalReasoning";

interface AiSettingsState {
  settingsLoaded: boolean;
  providerSetup: ProviderSetupState;
  analysis: AiAnalysisState;
  chat: AiChatState;
  autoTune: AiAutoTuneState;
  driverProfile: AiDriverProfileState;
}

type SubscriptionModel = NonNullable<NonNullable<AiModelData["aiModels"]>["chatgpt-subscription"]>[number];
type ModelSource = { aiModels: AiModelData["aiModels"]; subscriptionModels: SubscriptionModel[]; keyStatus: Record<string, boolean> };

function supportsGeminiThinkingBudget(modelId: string): boolean {
  const model = modelId.trim().toLowerCase();
  if (!model) return true;
  return !model.startsWith("gemma-") && !model.includes("/gemma-");
}

function thinkingSupport({ provider, model, thinkingBudget }: { provider: string; model: string; thinkingBudget: number | null }) {
  const supported = provider === "gemini" && supportsGeminiThinkingBudget(model || "gemini-flash-latest");
  return { supported, budget: supported ? thinkingBudget : null };
}

function offeredModels(provider: string, feature: SubscriptionModel["features"][number], { aiModels, subscriptionModels }: ModelSource) {
  if (provider === "chatgpt-subscription") return subscriptionModels.filter((entry) => entry.features.includes(feature));
  return modelsOrFallback(provider, isAiProvider(provider) ? (aiModels?.[provider] ?? []) : []);
}

function modelLoadError(provider: string, aiModels: AiModelData["aiModels"]): string | null {
  const error = isAiProvider(provider) ? (aiModels?._errors?.[provider] ?? null) : null;
  return error && provider === "chatgpt-subscription" ? m.ai_load_models_failed() : error;
}

function modelChoice(provider: string, feature: SubscriptionModel["features"][number], source: ModelSource) {
  const models = offeredModels(provider, feature, source);
  const hasProviderKey = provider === "openai-compatible" || (source.keyStatus[provider] ?? false);
  return {
    models,
    hasProviderKey,
    canShowPicker: provider !== "" && hasProviderKey && models.length > 0,
    error: modelLoadError(provider, source.aiModels),
  };
}

export function useAiSettings(): AiSettingsState {
  const { displaySettings, settingsLoaded } = useSettings();
  const saveSettings = useSaveSettings();
  const qc = useQueryClient();
  const analysis = useAnalysisDraft(displaySettings, settingsLoaded);
  const chat = useChatDraft(displaySettings, settingsLoaded);
  const autoTune = useAutoTuneDraft(displaySettings, settingsLoaded);
  const profile = useDriverProfileDraft(displaySettings, settingsLoaded);

  const selectedProviders = Array.from(new Set([analysis, chat, autoTune, profile].map((draft) => draft.provider).filter(isAiProvider)));
  const keyStatus = providerKeyStatus(displaySettings);
  const { aiProviders, aiModels, aiModelsFetching, aiModelsError, modelsRefreshing, refreshModels } = useAiModelData(selectedProviders, keyStatus);
  const subscriptionReady = aiProviders?.some((entry) => entry.id === "chatgpt-subscription" && entry.ready) ?? false;
  keyStatus["chatgpt-subscription"] = subscriptionReady;
  const subscriptionModels = subscriptionReady && !aiModelsFetching && !modelsRefreshing && !aiModelsError
    ? aiModels?.["chatgpt-subscription"] ?? []
    : [];

  const modelSource = { aiModels, subscriptionModels, keyStatus };
  const analysisModels = modelChoice(analysis.provider, "analysis", modelSource);
  const chatModels = modelChoice(chat.provider, "chat", modelSource);
  const autoTuneModels = modelChoice(autoTune.provider, "autoTune", modelSource);
  const profileModels = modelChoice(profile.provider, "driverProfile", modelSource);
  const analysisThinking = thinkingSupport(analysis);
  const chatThinking = thinkingSupport(chat);
  const profileThinking = thinkingSupport(profile);

  const localEndpoint = displaySettings.localEndpoint;
  const localList: LocalModelList = {
    models: aiModels?.["openai-compatible"],
    endpoint: aiModels?._localEndpoint,
    pending: aiModelsFetching || modelsRefreshing,
    failed: aiModelsError || Boolean(aiModels?._errors?.["openai-compatible"]),
  };
  const analysisReasoning = useLocalReasoning({ provider: analysis.provider, model: analysis.model, endpoint: localEndpoint, list: localList, selection: analysis.localReasoning, onSelect: analysis.setLocalReasoning });
  const chatReasoning = useLocalReasoning({ provider: chat.provider, model: chat.model, endpoint: localEndpoint, list: localList, selection: chat.localReasoning, onSelect: chat.setLocalReasoning });

  const { saveEndpoint, ...providerKeys } = useProviderSetup(qc, saveSettings, localEndpoint, () => {
    analysis.dropLocalReasoning();
    chat.dropLocalReasoning();
  });
  const saveApiKey = useSaveApiKey();
  const saving = { settingsLoaded, qc, saveSettings, saveApiKey, localEndpoint };
  const analysisSave = useAnalysisSave(analysis, analysisThinking.budget, { ...saving, models: analysisModels.models });
  const chatSave = useChatSave(chat, chatThinking.budget, { ...saving, models: chatModels.models });
  const autoTuneSave = useAutoTuneSave(autoTune, { ...saving, models: autoTuneModels.models });
  const profileSave = useDriverProfileSave(profile, profileThinking.budget, { ...saving, models: profileModels.models });

  const clearKey = (providerKeyId: string) => clearStoredKey(saving, providerKeyId, analysis.setSaveError);
  const shared = { keyStatus, aiProviders, aiModelsFetching, modelsRefreshing, refreshModels, isSaving: saveSettings.isPending, aiModelsError };

  return {
    settingsLoaded,
    providerSetup: {
      ...providerKeys,
      localEndpoint: displaySettings.localEndpoint ?? "http://localhost:1234/v1",
      saveEndpoint,
      keyStatus,
    },
    analysis: {
      ...shared,
      provider: analysis.provider,
      setProvider: analysis.setProvider,
      model: analysis.model,
      setModel: analysis.setModel,
      thinkingBudget: analysis.thinkingBudget,
      setThinkingBudget: analysis.setThinkingBudget,
      reasoningLevel: analysis.reasoningLevel,
      setReasoningLevel: analysis.setReasoningLevel,
      localReasoning: analysisReasoning,
      apiKey: analysis.apiKey,
      setApiKey: analysis.setApiKey,
      keyInfo: PROVIDER_KEY_LABELS[analysis.provider],
      hasProviderKey: analysisModels.hasProviderKey,
      canShowModelPicker: analysisModels.canShowPicker,
      models: analysisModels.models,
      modelSupportsThinking: analysisThinking.supported,
      effectiveThinkingBudget: analysisThinking.budget,
      canSaveAnalysis: analysisSave.canSave,
      providerModelError: analysisModels.error,
      handleSave: analysisSave.save,
      clearKey,
      saveError: analysis.saveError,
    },
    chat: {
      ...shared,
      chatProvider: chat.provider,
      setChatProvider: chat.setProvider,
      chatModel: chat.model,
      setChatModel: chat.setModel,
      chatThinkingBudget: chat.thinkingBudget,
      setChatThinkingBudget: chat.setThinkingBudget,
      chatReasoningLevel: chat.reasoningLevel,
      setChatReasoningLevel: chat.setReasoningLevel,
      localReasoning: chatReasoning,
      chatSubscriptionReasoningLevel: chat.subscriptionReasoningLevel,
      setChatSubscriptionReasoningLevel: chat.setSubscriptionReasoningLevel,
      chatApiKey: chat.apiKey,
      setChatApiKey: chat.setApiKey,
      hasChatProviderKey: chatModels.hasProviderKey,
      chatModels: chatModels.models,
      canShowChatModelPicker: chatModels.canShowPicker,
      chatModelSupportsThinking: chatThinking.supported,
      effectiveChatThinkingBudget: chatThinking.budget,
      canSaveChat: chatSave.canSave,
      chatProviderModelError: chatModels.error,
      clearKey,
      handleChatSave: chatSave.save,
      chatSaveError: chat.saveError,
    },
    autoTune: {
      ...shared,
      autoTuneProvider: autoTune.provider,
      setAutoTuneProvider: autoTune.setProvider,
      autoTuneModel: autoTune.model,
      setAutoTuneModel: autoTune.setModel,
      autoTuneApiKey: autoTune.apiKey,
      setAutoTuneApiKey: autoTune.setApiKey,
      hasAutoTuneProviderKey: autoTuneModels.hasProviderKey,
      autoTuneModels: autoTuneModels.models,
      canShowAutoTuneModelPicker: autoTuneModels.canShowPicker,
      autoTuneProviderModelError: autoTuneModels.error,
      canSaveAutoTune: autoTuneSave.canSave,
      handleAutoTuneSave: autoTuneSave.save,
      autoTuneSaveError: autoTune.saveError,
    },
    driverProfile: {
      ...shared,
      driverProfileBackgroundEnabled: profile.backgroundEnabled,
      setDriverProfileBackgroundEnabled: profile.setBackgroundEnabled,
      driverProfileProvider: profile.provider,
      setDriverProfileProvider: profile.setProvider,
      driverProfileModel: profile.model,
      setDriverProfileModel: profile.setModel,
      driverProfileThinkingBudget: profile.thinkingBudget,
      setDriverProfileThinkingBudget: profile.setThinkingBudget,
      driverProfileMaxOutputTokens: profile.maxOutputTokens,
      setDriverProfileMaxOutputTokens: profile.setMaxOutputTokens,
      driverProfileModelContextLength: profileModels.models.find((entry) => entry.id === profile.model)?.contextLength,
      driverProfileApiKey: profile.apiKey,
      setDriverProfileApiKey: profile.setApiKey,
      hasDriverProfileProviderKey: profileModels.hasProviderKey,
      driverProfileKeyInfo: PROVIDER_KEY_LABELS[profile.provider],
      driverProfileModels: profileModels.models,
      canShowDriverProfileModelPicker: profileModels.canShowPicker,
      driverProfileModelSupportsThinking: profileThinking.supported,
      effectiveDriverProfileThinkingBudget: profileThinking.budget,
      driverProfileProviderModelError: profileModels.error,
      canSaveDriverProfile: profileSave.canSave,
      clearDriverProfileKey: (providerKeyId: string) => clearStoredKey(saving, providerKeyId, profile.setSaveError),
      handleDriverProfileSave: profileSave.save,
      driverProfileSaveError: profile.saveError,
    },
  };
}
