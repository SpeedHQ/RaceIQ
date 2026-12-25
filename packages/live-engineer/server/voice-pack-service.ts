import { readFileSync, statSync } from "node:fs";
import { isRadioEnabledForAnyGame } from "@raceiq/shared/racing/radio-callouts";
import { readFile, rm, stat } from "node:fs/promises";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { setTimeout, setInterval, clearTimeout, clearInterval } from "node:timers";
import {
  compareVoicePackageVersions,
  isCompatibleVoicePackageVersion,
  isCompatibleLiveEngineerVoicePackManifest,
  isSupportedLiveEngineerVoicePackage,
  LIVE_ENGINEER_AUDIO_PACKAGE,
  LIVE_ENGINEER_VOICE_PACK_RELEASE_BASE,
  LIVE_ENGINEER_VOICE_PACK_LATEST_RELEASE_URL,
  liveEngineerVoicePackageUrl,
  type LiveEngineerVoicePackageRelease,
  type LiveEngineerVoicePackCollection,
  type LiveEngineerVoicePackDownload,
  type LiveEngineerVoicePackStatus,
} from "@raceiq/live-engineer-core/audio-package";
import { INSTALLED_VOICE_PACK_ROOT, installPack } from "@raceiq/live-engineer-core/audio-installation";
import { voicePackFetchSignal, withVerifiedVoicePackArchive, type VoicePackFetch } from "./voice-pack-download";
import { getLiveEngineerCalloutLanguage, loadSettings } from "@raceiq/runtime-config/settings";
import { featureFlags } from "@raceiq/shared/platform/runtime/feature-flags";
import { LIVE_ENGINEER_CALLOUT_LANGUAGES, type LiveEngineerCalloutLanguage } from "@raceiq/shared/platform/i18n/callout-languages";
import type { PackVoice } from "./voice-library";

const LATEST_RELEASE_URL = LIVE_ENGINEER_VOICE_PACK_LATEST_RELEASE_URL;
const RELEASE_BASE = LIVE_ENGINEER_VOICE_PACK_RELEASE_BASE;
const SHA = /^[a-f0-9]{64}$/;
const START_DELAY_MS = 10_000;
const INTERVAL_MS = 4 * 60 * 60 * 1000;
const PROGRESS_BROADCAST_MS = 250;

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
  getStatuses(): Promise<LiveEngineerVoicePackCollection>;
  updateAll(): Promise<LiveEngineerVoicePackCollection>;
  check(): Promise<LiveEngineerVoicePackStatus>;
  checkAll(automatic?: boolean): Promise<LiveEngineerVoicePackCollection>;
  checkAutomatic(): Promise<LiveEngineerVoicePackStatus>;
  install(language?: LiveEngineerCalloutLanguage): Promise<LiveEngineerVoicePackStatus>;
  remove(language: LiveEngineerCalloutLanguage): Promise<LiveEngineerVoicePackCollection>;
  isInstalling(): boolean;
  defaultVoicePath(language: LiveEngineerCalloutLanguage): string | null;
  packVoices(language: LiveEngineerCalloutLanguage): PackVoice[];
  startAutomaticChecks(): () => void;
}

function defaultFeatureEnabled(): boolean {
  return featureFlags().liveSpotterEngineer;
}
function defaultAutomaticEnabled(): boolean {
  return isRadioEnabledForAnyGame(loadSettings());
}
function parseLatestTag(location: string | null, locale: LiveEngineerCalloutLanguage): Candidate | null {
  const tag = location?.split("/").pop() ?? "";
  const match = /^voice-packs-v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.exec(tag);
  if (!match) return null;
  const version = `${match[1]}.${match[2]}.${match[3]}`;
  if (!isCompatibleVoicePackageVersion(version)) return null;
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
  type Discovery = { latest: Candidate | null; lastChecked: string | null; updateError: string | null; downloadBytes: number | null };
  const discoveries = new Map<LiveEngineerCalloutLanguage, Discovery>();
  const discovery = (language: LiveEngineerCalloutLanguage): Discovery => {
    let entry = discoveries.get(language);
    if (!entry) { entry = { latest: null, lastChecked: null, updateError: null, downloadBytes: null }; discoveries.set(language, entry); }
    return entry;
  };
  let checkFlight: Promise<void> | null = null;
  let checkKey: string | null = null;
  let installFlight: Promise<LiveEngineerVoicePackStatus> | null = null;
  let installing = false;
  let download: LiveEngineerVoicePackDownload | null = null;
  const verified = new Map<string, { ino: bigint; ctimeNs: bigint; sha256: string }>();

  type InstalledPack = { version: string | null; engine: number | null; language: string | null; ready: boolean; present: boolean; bytes: number | null };

  async function installed(language: LiveEngineerCalloutLanguage): Promise<InstalledPack> {
    const packRoot = join(root, language);
    let raw: string;
    try { raw = await readFile(join(packRoot, "manifest.json"), "utf8"); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return { version: null, engine: null, language: null, ready: false, present: false, bytes: null };
      throw error;
    }
    let value: unknown;
    try { value = JSON.parse(raw); } catch { return { version: null, engine: null, language: null, ready: false, present: true, bytes: null }; }
    const identity = value && typeof value === "object" ? value as Record<string, unknown> : {};
    let valid = false;
    let bytes: number | null = null;
    if (isCompatibleLiveEngineerVoicePackManifest(value, language)) {
      valid = true;
      bytes = value.voices.reduce((total, voice) => total + voice.bytes, 0);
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
      bytes,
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
      installedBytes: pack.bytes,
    };
  }

  async function archiveBytes(url: string): Promise<number | null> {
    try {
      const response = await fetchImpl(url, { method: "HEAD", signal: voicePackFetchSignal() });
      const bytes = Number(response.headers.get("content-length") ?? Number.NaN);
      return response.ok && Number.isFinite(bytes) && bytes > 0 ? bytes : null;
    } catch {
      return null;
    }
  }

  async function listedLanguages(): Promise<LiveEngineerCalloutLanguage[]> {
    const active = activeLanguage();
    const others: LiveEngineerCalloutLanguage[] = [];
    for (const language of LIVE_ENGINEER_CALLOUT_LANGUAGES) {
      if (language !== active && (await installed(language)).present) others.push(language);
    }
    return [active, ...others];
  }

  async function discoverAll(languages: LiveEngineerCalloutLanguage[], automatic: boolean): Promise<void> {
    let location: string | null = null;
    let tagError: string | null = null;
    try {
      if (!featureEnabled() || (automatic && !automaticEnabled())) throw new Error("automatic-check-disabled");
      const response = await fetchImpl(LATEST_RELEASE_URL, { redirect: "manual", signal: voicePackFetchSignal() });
      if (response.status < 300 || response.status >= 400) throw new Error(`GitHub latest release request failed (${response.status})`);
      location = response.headers.get("location");
    } catch (error) {
      tagError = error instanceof Error ? error.message : String(error);
    }
    try {
      for (const language of languages) await discover(language, automatic, location, tagError);
    } finally {
      broadcast({ type: "live-engineer-package-update" });
    }
  }

  async function discover(language: LiveEngineerCalloutLanguage, automatic: boolean, location: string | null, tagError: string | null): Promise<void> {
    const state = discovery(language);
    try {
      if (tagError !== null) throw new Error(tagError);
      const candidate = parseLatestTag(location, language);
      if (!candidate) {
        state.latest = null;
        state.updateError = null;
        state.downloadBytes = null;
        return;
      }
      if (!featureEnabled() || (automatic && !automaticEnabled())) throw new Error("automatic-check-disabled");
      const metadataResponse = await fetchImpl(candidate.metadataUrl, { headers: { Accept: "application/json" }, signal: voicePackFetchSignal() });
      if (metadataResponse.status === 404) {
        state.latest = null;
        state.updateError = null;
        state.downloadBytes = null;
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
      state.downloadBytes = await archiveBytes(candidate.archiveUrl);
    } catch (error) {
      state.latest = null;
      state.downloadBytes = null;
      state.updateError = error instanceof Error ? error.message : String(error);
    } finally {
      state.lastChecked = now().toISOString();
    }
  }

  async function runCheck(languages: LiveEngineerCalloutLanguage[], automatic: boolean): Promise<void> {
    if (!featureEnabled()) throw new Error("feature-disabled");
    if (automatic && !automaticEnabled()) throw new Error("automatic-check-disabled");
    const key = languages.join(",");
    if (checkFlight && checkKey === key) await checkFlight;
    else {
      if (checkFlight) await checkFlight;
      checkKey = key;
      checkFlight = discoverAll(languages, automatic);
      try { await checkFlight; } finally { checkFlight = null; checkKey = null; }
    }
  }

  async function check(automatic = false): Promise<LiveEngineerVoicePackStatus> {
    const language = activeLanguage();
    await runCheck([language], automatic);
    return status(language);
  }

  async function getStatuses(): Promise<LiveEngineerVoicePackCollection> {
    const packs: LiveEngineerVoicePackStatus[] = [];
    for (const language of await listedLanguages()) packs.push(await status(language));
    let latestVersion: string | null = null;
    let lastChecked: string | null = null;
    let updateError: string | null = null;
    for (const pack of packs) {
      if (pack.latestVersion && (latestVersion === null || (compareVoicePackageVersions(pack.latestVersion, latestVersion) ?? 0) > 0)) latestVersion = pack.latestVersion;
      if (pack.lastChecked && (lastChecked === null || pack.lastChecked > lastChecked)) lastChecked = pack.lastChecked;
      updateError ??= pack.updateError;
    }
    const downloadSizes: LiveEngineerVoicePackCollection["downloadSizes"] = {};
    for (const [language, { downloadBytes }] of discoveries) if (downloadBytes !== null) downloadSizes[language] = downloadBytes;
    return { latestVersion, lastChecked, updateError, packs, downloadSizes, download };
  }

  async function checkAll(automatic = false): Promise<LiveEngineerVoicePackCollection> {
    await runCheck([...LIVE_ENGINEER_CALLOUT_LANGUAGES], automatic);
    return getStatuses();
  }

  async function remove(language: LiveEngineerCalloutLanguage): Promise<LiveEngineerVoicePackCollection> {
    if (language === activeLanguage()) throw new Error("active-language");
    if (installing) throw new Error("install-in-progress");
    if (!(await installed(language)).present) throw new Error("not-installed");
    await rm(join(root, language), { recursive: true, force: true });
    discovery(language).updateError = null;
    for (const key of verified.keys()) if (key.startsWith(`${language}/`)) verified.delete(key);
    broadcast({ type: "live-engineer-package-update" });
    return getStatuses();
  }

  async function install(requested?: LiveEngineerCalloutLanguage): Promise<LiveEngineerVoicePackStatus> {
    if (!featureEnabled()) throw new Error("feature-disabled");
    if (installing) throw new Error("install-in-progress");
    installing = true;
    const language = requested ?? activeLanguage();
    const state = discovery(language);
    installFlight = (async () => {
      try {
        if (!state.latest && !(await installed(language)).present) await discoverAll([language], false);
        const current = await status(language);
        const latest = state.latest;
        const shouldInstallCandidate = current.updateAvailable && latest;
        if (current.state === "ready" && !shouldInstallCandidate) return current;
        const expectedVersion = shouldInstallCandidate ? latest.packageVersion : LIVE_ENGINEER_AUDIO_PACKAGE.packageVersion;
        const url = shouldInstallCandidate ? latest.archiveUrl : liveEngineerVoicePackageUrl(language);
        if (!featureEnabled()) throw new Error("feature-disabled");
        download = { language, receivedBytes: 0, totalBytes: shouldInstallCandidate ? state.downloadBytes : null };
        broadcast({ type: "live-engineer-package-update" });
        let lastBroadcast = Date.now();
        await withVerifiedVoicePackArchive(url, fetchImpl, shouldInstallCandidate ? latest.sha256 : undefined, (archive, sha256) =>
          installPack(archive, language, dirname(dirname(root)), expectedVersion, sha256), (receivedBytes, totalBytes) => {
          download = { language, receivedBytes, totalBytes: totalBytes ?? download?.totalBytes ?? null };
          if (Date.now() - lastBroadcast < PROGRESS_BROADCAST_MS) return;
          lastBroadcast = Date.now();
          broadcast({ type: "live-engineer-package-update" });
        });
        const installedStatus = await status(language);
        if (installedStatus.state !== "ready" || installedStatus.installedVersion !== expectedVersion) throw new Error("Installed voice pack failed verification");
        state.updateError = null;
        return installedStatus;
      } catch (error) {
        state.updateError = error instanceof Error ? error.message : String(error);
        throw error;
      } finally {
        installing = false;
        download = null;
        broadcast({ type: "live-engineer-package-update" });
      }
    })();
    try { await installFlight; } finally { installFlight = null; }
    return status(language);
  }

  async function updateAll(): Promise<LiveEngineerVoicePackCollection> {
    for (const pack of (await getStatuses()).packs) {
      if (pack.installedVersion && (pack.updateAvailable || pack.state === "update-required")) await install(pack.language);
    }
    return getStatuses();
  }

  return {
    getStatus: () => status(),
    getStatuses,
    updateAll,
    check: () => check(false),
    checkAll,
    checkAutomatic: () => check(true),
    install,
    remove,
    isInstalling: () => installing,
    defaultVoicePath,
    packVoices,
    startAutomaticChecks(): () => void {
      let stopped = false;
      const run = async () => {
        if (stopped || !featureEnabled() || !automaticEnabled()) return;
        try { await checkAll(true); } catch { /* gated automatic check has no remote side effect */ }
      };
      const startup = timers.setTimeout(() => { void run(); }, START_DELAY_MS);
      const interval = timers.setInterval(() => { void run(); }, INTERVAL_MS);
      if (typeof startup === "object" && startup !== null && "unref" in startup && typeof startup.unref === "function") startup.unref();
      if (typeof interval === "object" && interval !== null && "unref" in interval && typeof interval.unref === "function") interval.unref();
      return () => { stopped = true; timers.clearTimeout(startup); timers.clearInterval(interval); };
    },
  };
}
