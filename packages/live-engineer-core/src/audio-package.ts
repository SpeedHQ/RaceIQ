import { isLiveEngineerCalloutLanguage, type LiveEngineerCalloutLanguage } from "@raceiq/shared/platform/i18n/callout-languages";
import { isCompatiblePackageVersion } from "@raceiq/shared/platform/runtime/package-release";
import descriptor from "../audio-package.json";

export const LIVE_ENGINEER_VOICE_PACK_RELEASE_BASE = "https://github.com/SpeedHQ/raceiq-voices/releases/download";
// The web redirect names the latest tag without spending GitHub's 60-requests-per-hour anonymous API quota.
export const LIVE_ENGINEER_VOICE_PACK_LATEST_RELEASE_URL = "https://github.com/SpeedHQ/raceiq-voices/releases/latest";

export function liveEngineerVoicePackageUrl(language: LiveEngineerCalloutLanguage, version = descriptor.packageVersion): string {
  return `${LIVE_ENGINEER_VOICE_PACK_RELEASE_BASE}/voice-packs-v${version}/live-engineer-voices-${language}-${version}.zip`;
}

export const LIVE_ENGINEER_AUDIO_PACKAGE = descriptor;

export function isCompatibleVoicePackageVersion(version: string): boolean {
  return isCompatiblePackageVersion(version, descriptor.packageVersion);
}

export type LiveEngineerVoicePackStatus = {
  state: "download-required" | "update-required" | "ready";
  requiredVersion: string;
  installedVersion: string | null;
  requiredEngineVersion: number;
  installedEngineVersion: number | null;
  language: LiveEngineerCalloutLanguage;
  downloadUrl: string;
  installedLanguage: string | null;
  latestVersion: string | null;
  updateAvailable: boolean;
  lastChecked: string | null;
  updateError: string | null;
  installing: boolean;
  installedBytes: number | null;
};

export type LiveEngineerVoicePackDownload = {
  language: LiveEngineerCalloutLanguage;
  receivedBytes: number;
  totalBytes: number | null;
};

export type LiveEngineerVoicePackCollection = {
  latestVersion: string | null;
  lastChecked: string | null;
  updateError: string | null;
  packs: LiveEngineerVoicePackStatus[];
  downloadSizes: Partial<Record<LiveEngineerCalloutLanguage, number>>;
  download: LiveEngineerVoicePackDownload | null;
};

interface LiveEngineerVoicePackageIdentity {
  engineVersion: number;
  packageVersion: string;
  language: string;
}

export interface LiveEngineerVoicePackageRelease extends LiveEngineerVoicePackageIdentity {
  sha256: string;
}

export type LiveEngineerVoiceGender = "female" | "male";

interface LiveEngineerVoiceEntry {
  voiceId: string;
  displayName: string;
  language: LiveEngineerCalloutLanguage;
  gender: LiveEngineerVoiceGender;
  path: string;
  sha256: string;
  bytes: number;
  attribution?: string;
}

export interface LiveEngineerVoicePackManifest extends LiveEngineerVoicePackageIdentity {
  language: LiveEngineerCalloutLanguage;
  defaultVoiceId: string;
  voices: LiveEngineerVoiceEntry[];
}

export function isSupportedLiveEngineerVoicePackage(value: unknown, language: LiveEngineerCalloutLanguage): value is LiveEngineerVoicePackageIdentity {
  if (!value || typeof value !== "object") return false;
  const identity = value as Record<string, unknown>;
  return typeof identity.packageVersion === "string" && isCompatibleVoicePackageVersion(identity.packageVersion) && identity.engineVersion === descriptor.engineVersion && identity.language === language;
}

const VOICE_ID = /^[a-z0-9][a-z0-9-]*$/;

function isVoiceEntry(entry: unknown): entry is LiveEngineerVoiceEntry {
  if (!entry || typeof entry !== "object") return false;
  const { voiceId, displayName, language, gender, path, sha256, bytes, attribution } = entry as Record<string, unknown>;
  return typeof voiceId === "string" && VOICE_ID.test(voiceId) && typeof displayName === "string" && displayName.length > 0 &&
    isLiveEngineerCalloutLanguage(language) && (gender === "female" || gender === "male") &&
    path === `${voiceId}.safetensors` && (attribution === undefined || typeof attribution === "string") && typeof sha256 === "string" && /^[a-f0-9]{64}$/.test(sha256) &&
    typeof bytes === "number" && Number.isSafeInteger(bytes) && bytes > 0;
}

export function isCompatibleLiveEngineerVoicePackManifest(value: unknown, language: LiveEngineerCalloutLanguage): value is LiveEngineerVoicePackManifest {
  if (!isSupportedLiveEngineerVoicePackage(value, language)) return false;
  const { defaultVoiceId, voices } = value as unknown as Record<string, unknown>;
  if (typeof defaultVoiceId !== "string") return false;
  if (!Array.isArray(voices) || voices.length === 0 || !voices.every(isVoiceEntry) || !voices.every((voice) => voice.language === language)) return false;
  const ids = new Set(voices.map((voice) => voice.voiceId));
  return ids.size === voices.length && ids.has(defaultVoiceId);
}
