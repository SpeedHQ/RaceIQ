import type { LiveEngineerCalloutLanguage } from "@raceiq/shared/platform/i18n/callout-languages";

export type LiveEngineerTtsStatus =
  | { state: "ready" | "starting" }
  | { state: "unavailable"; reason: string; detail?: string };

export interface LiveEngineerVoice {
  voiceId: string;
  displayName: string;
  source: "pack" | "custom";
  gender?: "female" | "male";
}

export interface LiveEngineerVoiceList {
  language: LiveEngineerCalloutLanguage;
  selectedVoiceId: string;
  voices: LiveEngineerVoice[];
}

export type LiveEngineerVoiceErrorCode = "invalid-audio" | "invalid-name" | "too-large" | "unavailable" | "export-failed" | "failed";
