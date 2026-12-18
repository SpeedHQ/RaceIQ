import { readFileSync, statSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { setTimeout, setInterval, clearTimeout, clearInterval } from "node:timers";
import {
  compareVoicePackageVersions,
  isCompatibleLiveEngineerVoicePackManifest,
  isSupportedLiveEngineerVoicePackage,
  LIVE_ENGINEER_AUDIO_PACKAGE,
  LIVE_ENGINEER_VOICE_PACK_RELEASE_BASE,
  LIVE_ENGINEER_VOICE_PACK_LATEST_RELEASE_URL,
  liveEngineerVoicePackageUrl,
  type LiveEngineerVoicePackageRelease,
  type LiveEngineerVoicePackStatus,
} from "@raceiq/live-engineer-core/audio-package";
import { INSTALLED_VOICE_PACK_ROOT, installPack } from "@raceiq/live-engineer-core/audio-installation";
import { voicePackFetchSignal, withVerifiedVoicePackArchive, type VoicePackFetch } from "./voice-pack-download";
import { getLiveEngineerCalloutLanguage, loadSettings } from "@raceiq/runtime-config/settings";
import { featureFlags } from "@raceiq/runtime-config/feature-flags";
import type { LiveEngineerCalloutLanguage } from "@raceiq/shared/platform/i18n/callout-languages";
import type { PackVoice } from "./voice-library";

const LATEST_RELEASE_URL = LIVE_ENGINEER_VOICE_PACK_LATEST_RELEASE_URL;
const RELEASE_BASE = LIVE_ENGINEER_VOICE_PACK_RELEASE_BASE;
const SHA = /^[a-f0-9]{64}$/;
const START_DELAY_MS = 10_000;
const INTERVAL_MS = 4 * 60 * 60 * 1000;

type Candidate = LiveEngineerVoicePackageRelease & { metadataUrl: string; archiveUrl: string };
export interface LiveEngineerVoicePackServiceOptions {
  fetchImpl?: VoicePackFetch;
  now?: () => Date;
  root?: string;
  language?: () => LiveEngineerCalloutLanguage;
  isFeatureEnabled?: () => boolean;
  isAutomaticCheckEnabled?: () => boolean;
  broadcast: (event: { type: "live-engineer-package-update" }) => void;
  timers?: {
    setTimeout(callback: () => void, delay: number): ReturnType<typeof setTimeout> | number;
    setInterval(callback: () => void, delay: number): ReturnType<typeof setInterval> | number;
    clearTimeout(timer: ReturnType<typeof setTimeout> | number): void;
    clearInterval(timer: ReturnType<typeof setInterval> | number): void;
  };
}
export interface LiveEngineerVoicePackService {
  getStatus(): Promise<LiveEngineerVoicePackStatus>;
  check(): Promise<LiveEngineerVoicePackStatus>;
  checkAutomatic(): Promise<LiveEngineerVoicePackStatus>;
  install(): Promise<LiveEngineerVoicePackStatus>;
  isInstalling(): boolean;
  defaultVoicePath(language: LiveEngineerCalloutLanguage): string | null;
  packVoices(language: LiveEngineerCalloutLanguage): PackVoice[];
  startAutomaticChecks(): () => void;
}

function defaultFeatureEnabled(): boolean {
  return featureFlags().liveSpotterEngineer;
}
function defaultAutomaticEnabled(): boolean {
  const settings = loadSettings();
  return settings.radioSpotterEnabled || settings.radioRaceEngineerEnabled;
}
function parseLatestTag(location: string | null, locale: LiveEngineerCalloutLanguage): Candidate | null {
  const tag = location?.split("/").pop() ?? "";
  const match = /^voice-packs-v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.exec(tag);
  if (!match) return null;
  const version = `${match[1]}.${match[2]}.${match[3]}`;
  const order = compareVoicePackageVersions(version, LIVE_ENGINEER_AUDIO_PACKAGE.packageVersion);
  if (order === undefined || order < 0) return null;
  return {
    engineVersion: LIVE_ENGINEER_AUDIO_PACKAGE.engineVersion,
    language: locale,
    packageVersion: version,
    sha256: "",
    metadataUrl: `${RELEASE_BASE}/${tag}/live-engineer-voices-${locale}-${version}.json`,
    archiveUrl: `${RELEASE_BASE}/${tag}/live-engineer-voices-${locale}-${version}.zip`,
  };
}

export function createLiveEngineerVoicePackService(options: LiveEngineerVoicePackServiceOptions): LiveEngineerVoicePackService {
  const fetchImpl = options.fetchImpl ?? fetch;
  const now = options.now ?? (() => new Date());
  const root = options.root ?? INSTALLED_VOICE_PACK_ROOT;
  const featureEnabled = options.isFeatureEnabled ?? defaultFeatureEnabled;
  const automaticEnabled = options.isAutomaticCheckEnabled ?? defaultAutomaticEnabled;
  const activeLanguage = options.language ?? getLiveEngineerCalloutLanguage;
  const broadcast = options.broadcast;
  const timers = options.timers ?? { setTimeout, setInterval, clearTimeout, clearInterval };
  type Discovery = { latest: Candidate | null; lastChecked: string | null; updateError: string | null };
  const discoveries = new Map<LiveEngineerCalloutLanguage, Discovery>();
  const discovery = (language: LiveEngineerCalloutLanguage): Discovery => {
    let entry = discoveries.get(language);
    if (!entry) { entry = { latest: null, lastChecked: null, updateError: null }; discoveries.set(language, entry); }
    return entry;
  };
  let checkFlight: Promise<void> | null = null;
  let checkLanguage: LiveEngineerCalloutLanguage | null = null;
  let installFlight: Promise<LiveEngineerVoicePackStatus> | null = null;
  let installing = false;
  const verified = new Map<string, { ino: bigint; ctimeNs: bigint; sha256: string }>();

  type InstalledPack = { version: string | null; engine: number | null; language: string | null; ready: boolean; present: boolean };

  async function installed(language: LiveEngineerCalloutLanguage): Promise<InstalledPack> {
    const packRoot = join(root, language);
    let raw: string;
    try { raw = await readFile(join(packRoot, "manifest.json"), "utf8"); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return { version: null, engine: null, language: null, ready: false, present: false };
      throw error;
    }
    let value: unknown;
    try { value = JSON.parse(raw); } catch { return { version: null, engine: null, language: null, ready: false, present: true }; }
    const identity = value && typeof value === "object" ? value as Record<string, unknown> : {};
    let valid = false;
    if (isCompatibleLiveEngineerVoicePackManifest(value, language)) {
      valid = true;
      for (const { path, sha256, bytes } of value.voices) {
        const file = join(packRoot, path);
        const cacheKey = `${language}/${path}`;
        try {
          const details = await stat(file, { bigint: true });
          const cached = verified.get(cacheKey);
          if (!details.isFile() || details.size !== BigInt(bytes)) { valid = false; break; }
          if (cached?.ino === details.ino && cached.ctimeNs === details.ctimeNs && cached.sha256 === sha256) continue;
          if (new Bun.CryptoHasher("sha256").update(await readFile(file)).digest("hex") !== sha256) { valid = false; break; }
          verified.set(cacheKey, { ino: details.ino, ctimeNs: details.ctimeNs, sha256 });
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
          valid = false;
          break;
        }
      }
    }
    return {
      version: typeof identity.packageVersion === "string" ? identity.packageVersion : null,
      engine: typeof identity.engineVersion === "number" ? identity.engineVersion : null,
      language: typeof identity.language === "string" ? identity.language : null,
      ready: valid,
      present: true,
    };
  }

  function defaultVoicePath(language: LiveEngineerCalloutLanguage): string | null {
    try {
      const packRoot = join(root, language);
      const manifest: unknown = JSON.parse(readFileSync(join(packRoot, "manifest.json"), "utf8"));
      if (!isCompatibleLiveEngineerVoicePackManifest(manifest, language)) return null;
      const voice = manifest.voices.find((entry) => entry.voiceId === manifest.defaultVoiceId);
      if (!voice) return null;
      const file = join(packRoot, voice.path);
      const details = statSync(file, { bigint: true });
      if (!details.isFile() || details.size !== BigInt(voice.bytes)) return null;
      if (createHash("sha256").update(readFileSync(file)).digest("hex") !== voice.sha256) return null;
      return file;
    } catch {
      return null;
    }
  }

  function packVoices(language: LiveEngineerCalloutLanguage): PackVoice[] {
    try {
      const packRoot = join(root, language);
      const manifest: unknown = JSON.parse(readFileSync(join(packRoot, "manifest.json"), "utf8"));
      if (!isCompatibleLiveEngineerVoicePackManifest(manifest, language)) return [];
      return manifest.voices.flatMap((voice) => {
        const file = join(packRoot, voice.path);
        try {
          const details = statSync(file, { bigint: true });
          if (!details.isFile() || details.size !== BigInt(voice.bytes)) return [];
        } catch {
          return [];
        }
        return [{ voiceId: voice.voiceId, displayName: voice.displayName, language: voice.language, gender: voice.gender, path: file, isDefault: manifest.defaultVoiceId === voice.voiceId }];
      });
    } catch {
      return [];
    }
  }

  async function status(language = activeLanguage()): Promise<LiveEngineerVoicePackStatus> {
    const pack = await installed(language);
    const { latest, lastChecked, updateError } = discovery(language);
    const supported = pack.ready && isSupportedLiveEngineerVoicePackage({ packageVersion: pack.version, engineVersion: pack.engine, language: pack.language }, language);
    const updateAvailable = latest !== null && (!supported || !pack.version || (compareVoicePackageVersions(latest.packageVersion, pack.version) ?? -1) > 0);
    return {
      state: supported ? "ready" : pack.present ? "update-required" : "download-required",
      requiredVersion: LIVE_ENGINEER_AUDIO_PACKAGE.packageVersion,
      installedVersion: pack.version,
      requiredEngineVersion: LIVE_ENGINEER_AUDIO_PACKAGE.engineVersion,
      installedEngineVersion: pack.engine,
      language,
      downloadUrl: liveEngineerVoicePackageUrl(language),
      installedLanguage: pack.language,
      latestVersion: latest?.packageVersion ?? null,
      updateAvailable,
      lastChecked,
      updateError,
      installing,
    };
  }

  async function discover(language: LiveEngineerCalloutLanguage, automatic: boolean): Promise<void> {
    const state = discovery(language);
    try {
      if (!featureEnabled() || (automatic && !automaticEnabled())) throw new Error("automatic-check-disabled");
      const response = await fetchImpl(LATEST_RELEASE_URL, { redirect: "manual", signal: voicePackFetchSignal() });
      if (response.status < 300 || response.status >= 400) throw new Error(`GitHub latest release request failed (${response.status})`);
      const candidate = parseLatestTag(response.headers.get("location"), language);
      if (!candidate) {
        state.latest = null;
        state.updateError = null;
        return;
      }
      if (!featureEnabled() || (automatic && !automaticEnabled())) throw new Error("automatic-check-disabled");
      const metadataResponse = await fetchImpl(candidate.metadataUrl, { headers: { Accept: "application/json" }, signal: voicePackFetchSignal() });
      if (metadataResponse.status === 404) {
        state.latest = null;
        state.updateError = null;
        return;
      }
      if (!metadataResponse.ok) throw new Error(`Voice-package release metadata request failed (${metadataResponse.status})`);
      const metadata: unknown = await metadataResponse.json().catch(() => null);
      const item = metadata && typeof metadata === "object" ? metadata as Record<string, unknown> : null;
      if (!item || item.packageVersion !== candidate.packageVersion || item.language !== candidate.language ||
          item.engineVersion !== candidate.engineVersion || typeof item.sha256 !== "string" || !SHA.test(item.sha256)) {
        throw new Error("No valid voice-package release metadata was found");
      }
      state.latest = { ...candidate, sha256: item.sha256 };
      state.updateError = null;
    } catch (error) {
      state.latest = null;
      state.updateError = error instanceof Error ? error.message : String(error);
    } finally {
      state.lastChecked = now().toISOString();
      broadcast({ type: "live-engineer-package-update" });
    }
  }

  async function check(automatic = false): Promise<LiveEngineerVoicePackStatus> {
    if (!featureEnabled()) throw new Error("feature-disabled");
    if (automatic && !automaticEnabled()) throw new Error("automatic-check-disabled");
    const language = activeLanguage();
    if (checkFlight && checkLanguage === language) await checkFlight;
    else {
      if (checkFlight) await checkFlight;
      checkLanguage = language;
      checkFlight = discover(language, automatic);
      try { await checkFlight; } finally { checkFlight = null; checkLanguage = null; }
    }
    return status(language);
  }

  async function install(): Promise<LiveEngineerVoicePackStatus> {
    if (!featureEnabled()) throw new Error("feature-disabled");
    if (installing) throw new Error("install-in-progress");
    installing = true;
    const language = activeLanguage();
    const state = discovery(language);
    installFlight = (async () => {
      try {
        const current = await status(language);
        const latest = state.latest;
        const shouldInstallCandidate = current.updateAvailable && latest;
        if (current.state === "ready" && !shouldInstallCandidate) return current;
        const expectedVersion = shouldInstallCandidate ? latest.packageVersion : LIVE_ENGINEER_AUDIO_PACKAGE.packageVersion;
        const url = shouldInstallCandidate ? latest.archiveUrl : liveEngineerVoicePackageUrl(language);
        if (!featureEnabled()) throw new Error("feature-disabled");
        await withVerifiedVoicePackArchive(url, fetchImpl, shouldInstallCandidate ? latest.sha256 : undefined, (archive, sha256) =>
          installPack(archive, language, dirname(dirname(root)), expectedVersion, sha256));
        const installedStatus = await status(language);
        if (installedStatus.state !== "ready" || installedStatus.installedVersion !== expectedVersion) throw new Error("Installed voice pack failed verification");
        state.updateError = null;
        return installedStatus;
      } catch (error) {
        state.updateError = error instanceof Error ? error.message : String(error);
        throw error;
      } finally {
        installing = false;
        broadcast({ type: "live-engineer-package-update" });
      }
    })();
    try { await installFlight; } finally { installFlight = null; }
    return status(language);
  }

  return {
    getStatus: () => status(),
    check: () => check(false),
    checkAutomatic: () => check(true),
    install,
    isInstalling: () => installing,
    defaultVoicePath,
    packVoices,
    startAutomaticChecks(): () => void {
      let stopped = false;
      const run = async () => {
        if (stopped || !featureEnabled() || !automaticEnabled()) return;
        try { await check(true); } catch { /* gated automatic check has no remote side effect */ }
      };
      const startup = timers.setTimeout(() => { void run(); }, START_DELAY_MS);
      const interval = timers.setInterval(() => { void run(); }, INTERVAL_MS);
      if (typeof startup === "object" && startup !== null && "unref" in startup && typeof startup.unref === "function") startup.unref();
      if (typeof interval === "object" && interval !== null && "unref" in interval && typeof interval.unref === "function") interval.unref();
      return () => { stopped = true; timers.clearTimeout(startup); timers.clearInterval(interval); };
    },
  };
}
