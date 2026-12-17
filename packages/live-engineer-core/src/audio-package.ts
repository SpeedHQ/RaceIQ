import descriptor from "../audio-package.json";

export function liveEngineerVoicePackageUrl(version = descriptor.packageVersion, language = descriptor.language): string {
  return `https://github.com/SpeedHQ/RaceIQ/releases/download/voice-pack-${language}-v${version}/live-engineer-voices-${language}-${version}.zip`;
}

export function compareVoicePackageVersions(left: string, right: string): number | undefined {
  if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(left) || !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(right)) return undefined;
  const a = left.split(".").map(Number);
  const b = right.split(".").map(Number);
  if (!a.every(Number.isSafeInteger) || !b.every(Number.isSafeInteger)) return undefined;
  return a[0]! - b[0]! || a[1]! - b[1]! || a[2]! - b[2]!;
}

export const LIVE_ENGINEER_AUDIO_PACKAGE = {
  ...descriptor,
  downloadUrl: liveEngineerVoicePackageUrl(),
} as const;

export type LiveEngineerVoicePackStatus = {
  state: "download-required" | "update-required" | "ready";
  requiredVersion: string;
  installedVersion: string | null;
  requiredEngineVersion: number;
  installedEngineVersion: number | null;
  language: string;
  downloadUrl: string;
  installedLanguage: string | null;
  latestVersion: string | null;
  updateAvailable: boolean;
  lastChecked: string | null;
  updateError: string | null;
  installing: boolean;
};

export interface LiveEngineerVoicePackageIdentity {
  engineVersion: number;
  packageVersion: string;
  language: string;
}

export interface LiveEngineerVoicePackageRelease extends LiveEngineerVoicePackageIdentity {
  sha256: string;
}

export interface LiveEngineerVoiceEntry {
  voiceId: string;
  displayName: string;
  path: string;
  sha256: string;
  bytes: number;
}

export interface LiveEngineerVoicePackManifest extends LiveEngineerVoicePackageIdentity {
  defaultVoiceId: string;
  voices: LiveEngineerVoiceEntry[];
}

export function isSupportedLiveEngineerVoicePackage(value: unknown): value is LiveEngineerVoicePackageIdentity {
  if (!value || typeof value !== "object") return false;
  const identity = value as Record<string, unknown>;
  const order = typeof identity.packageVersion === "string" ? compareVoicePackageVersions(identity.packageVersion, descriptor.packageVersion) : undefined;
  return order !== undefined && order >= 0 && identity.engineVersion === descriptor.engineVersion && identity.language === descriptor.language;
}

const VOICE_ID = /^[a-z0-9][a-z0-9-]*$/;

function isVoiceEntry(entry: unknown): entry is LiveEngineerVoiceEntry {
  if (!entry || typeof entry !== "object") return false;
  const { voiceId, displayName, path, sha256, bytes } = entry as Record<string, unknown>;
  return typeof voiceId === "string" && VOICE_ID.test(voiceId) && typeof displayName === "string" && displayName.length > 0 &&
    path === `${voiceId}.safetensors` && typeof sha256 === "string" && /^[a-f0-9]{64}$/.test(sha256) &&
    typeof bytes === "number" && Number.isSafeInteger(bytes) && bytes > 0;
}

export function isCompatibleLiveEngineerVoicePackManifest(value: unknown): value is LiveEngineerVoicePackManifest {
  if (!isSupportedLiveEngineerVoicePackage(value)) return false;
  const { defaultVoiceId, voices } = value as unknown as Record<string, unknown>;
  if (typeof defaultVoiceId !== "string" || !Array.isArray(voices) || voices.length === 0 || !voices.every(isVoiceEntry)) return false;
  const ids = new Set(voices.map((voice) => voice.voiceId));
  return ids.size === voices.length && ids.has(defaultVoiceId);
}
