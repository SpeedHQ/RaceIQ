export const LIVE_ENGINEER_CALLOUT_LANGUAGES = ["en", "de", "fr", "it", "es", "pt", "nl"] as const;
export type LiveEngineerCalloutLanguage = (typeof LIVE_ENGINEER_CALLOUT_LANGUAGES)[number];
export const POCKET_TTS_LANGUAGE: Record<LiveEngineerCalloutLanguage, string> = { en: "english", de: "german", fr: "french", it: "italian", es: "spanish", pt: "portuguese", nl: "dutch" };
export const LIVE_ENGINEER_CALLOUT_LANGUAGE_SETTINGS = ["default", ...LIVE_ENGINEER_CALLOUT_LANGUAGES] as const;
export type LiveEngineerCalloutLanguageSetting = (typeof LIVE_ENGINEER_CALLOUT_LANGUAGE_SETTINGS)[number];

export function resolveCalloutLanguage(setting: LiveEngineerCalloutLanguageSetting, uiLocale: string): LiveEngineerCalloutLanguage {
  if (setting !== "default") return setting;
  const base = uiLocale.split("-")[0];
  return LIVE_ENGINEER_CALLOUT_LANGUAGES.find((language) => language === base) ?? "en";
}

export function isLiveEngineerCalloutLanguage(value: unknown): value is LiveEngineerCalloutLanguage {
  return LIVE_ENGINEER_CALLOUT_LANGUAGES.some((language) => language === value);
}
