export type AiFeature = "analysis" | "chat" | "autoTune" | "driverProfile" | "raceEngineer" | "paintShop" | "compaction";
export { AI_PROVIDERS, type AiProvider } from "@raceiq/shared/integrations/ai/providers";

type AiFeatureConfig = {
  providerSetting: "aiProvider" | "chatProvider" | "autoTuneProvider" | "driverProfileProvider" | "raceEngineerProvider" | "paintShopProvider";
  modelSetting: "aiModel" | "chatModel" | "autoTuneModel" | "driverProfileModel" | "raceEngineerModel" | "paintShopModel";
  thinkingBudgetSetting: "aiThinkingBudget" | "chatThinkingBudget" | "driverProfileThinkingBudget";
  /** LM Studio thinking choice; features without one keep their requests unchanged. */
  localReasoningSetting?: "aiLocalReasoning" | "chatLocalReasoning";
  fallbackFeature?: "analysis" | "chat";
};

/**
 * Single source of truth for which settings drive each AI feature.
 *
 * Auto-tune retains dedicated provider/model fields but falls back to analysis
 * when those fields are empty. Race Engineer and Paint Shop fall back to chat the same way.
 * Compaction intentionally reuses chat settings.
 */
export const AI_FEATURES: Record<AiFeature, AiFeatureConfig> = {
  analysis: {
    providerSetting: "aiProvider",
    modelSetting: "aiModel",
    thinkingBudgetSetting: "aiThinkingBudget",
    localReasoningSetting: "aiLocalReasoning",
  },
  chat: {
    providerSetting: "chatProvider",
    modelSetting: "chatModel",
    thinkingBudgetSetting: "chatThinkingBudget",
    localReasoningSetting: "chatLocalReasoning",
  },
  autoTune: {
    providerSetting: "autoTuneProvider",
    modelSetting: "autoTuneModel",
    thinkingBudgetSetting: "aiThinkingBudget",
    fallbackFeature: "analysis",
  },
  driverProfile: {
    providerSetting: "driverProfileProvider",
    modelSetting: "driverProfileModel",
    thinkingBudgetSetting: "driverProfileThinkingBudget",
  },
  raceEngineer: {
    providerSetting: "raceEngineerProvider",
    modelSetting: "raceEngineerModel",
    thinkingBudgetSetting: "chatThinkingBudget",
    fallbackFeature: "chat",
  },
  paintShop: {
    providerSetting: "paintShopProvider",
    modelSetting: "paintShopModel",
    thinkingBudgetSetting: "chatThinkingBudget",
    localReasoningSetting: "chatLocalReasoning",
    fallbackFeature: "chat",
  },
  compaction: {
    providerSetting: "chatProvider",
    modelSetting: "chatModel",
    thinkingBudgetSetting: "chatThinkingBudget",
  },
};

/** The ChatGPT catalog has no separate entry for features that run on chat models. */
export function subscriptionCatalogFeature(feature: AiFeature): Exclude<AiFeature, "raceEngineer" | "paintShop" | "compaction"> {
  return feature === "raceEngineer" || feature === "paintShop" || feature === "compaction" ? "chat" : feature;
}
