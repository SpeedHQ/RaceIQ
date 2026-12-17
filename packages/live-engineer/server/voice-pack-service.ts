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
  liveEngineerVoicePackageUrl,
  type LiveEngineerVoicePackageRelease,
  type LiveEngineerVoicePackStatus,
} from "@raceiq/live-engineer-core/audio-package";
import { INSTALLED_VOICE_PACK_ROOT, installPack } from "@raceiq/live-engineer-core/audio-installation";
import { voicePackFetchSignal, withVerifiedVoicePackArchive, type VoicePackFetch } from "./voice-pack-download";
import { loadSettings } from "@raceiq/runtime-config/settings";
import { featureFlags } from "@raceiq/runtime-config/feature-flags";

const API_URL = "https://api.github.com/repos/SpeedHQ/RaceIQ/releases?per_page=100";
const RELEASE_BASE = "https://github.com/SpeedHQ/RaceIQ/releases/download";
const SHA = /^[a-f0-9]{64}$/;
const START_DELAY_MS = 10_000;
const INTERVAL_MS = 4 * 60 * 60 * 1000;

type Candidate = LiveEngineerVoicePackageRelease & { metadataUrl: string; archiveUrl: string };
export interface LiveEngineerVoicePackServiceOptions {
  fetchImpl?: VoicePackFetch;
  now?: () => Date;
  root?: string;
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
  defaultVoicePath(): string | null;
  packVoices(): Array<{ voiceId: string; displayName: string; path: string; isDefault: boolean }>;
  startAutomaticChecks(): () => void;
}

function defaultFeatureEnabled(): boolean {
  return featureFlags().liveSpotterEngineer;
}
function defaultAutomaticEnabled(): boolean {
  const settings = loadSettings();
  return settings.radioSpotterEnabled || settings.radioRaceEngineerEnabled;
}
function parseRelease(value: unknown, locale: string): Candidate | null {
  if (!value || typeof value !== "object") return null;
  const release = value as Record<string, unknown>;
  if (release.draft !== false || release.prerelease !== false || typeof release.tag_name !== "string") return null;
  const match = /^voice-pack-([a-z]{2})-v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.exec(release.tag_name);
  if (!match || match[1] !== locale) return null;
  const version = `${match[2]}.${match[3]}.${match[4]}`;
  const order = compareVoicePackageVersions(version, LIVE_ENGINEER_AUDIO_PACKAGE.packageVersion);
  if (order === undefined || order < 0) return null;
  return {
    engineVersion: LIVE_ENGINEER_AUDIO_PACKAGE.engineVersion,
    language: locale,
    packageVersion: version,
    sha256: "",
    metadataUrl: `${RELEASE_BASE}/${release.tag_name}/live-engineer-voices-${locale}-${version}.json`,
    archiveUrl: `${RELEASE_BASE}/${release.tag_name}/live-engineer-voices-${locale}-${version}.zip`,
  };
}

export function createLiveEngineerVoicePackService(options: LiveEngineerVoicePackServiceOptions): LiveEngineerVoicePackService {
  const fetchImpl = options.fetchImpl ?? fetch;
  const now = options.now ?? (() => new Date());
  const root = options.root ?? INSTALLED_VOICE_PACK_ROOT;
  const featureEnabled = options.isFeatureEnabled ?? defaultFeatureEnabled;
  const automaticEnabled = options.isAutomaticCheckEnabled ?? defaultAutomaticEnabled;
  const broadcast = options.broadcast;
  const timers = options.timers ?? { setTimeout, setInterval, clearTimeout, clearInterval };
  let latest: Candidate | null = null;
  let lastChecked: string | null = null;
  let updateError: string | null = null;
  let checkFlight: Promise<void> | null = null;
  let installFlight: Promise<LiveEngineerVoicePackStatus> | null = null;
  let installing = false;
  const verified = new Map<string, { ino: bigint; ctimeNs: bigint; sha256: string }>();

  type InstalledPack = { version: string | null; engine: number | null; language: string | null; ready: boolean; present: boolean };

  async function installed(): Promise<InstalledPack> {
    let raw: string;
    try { raw = await readFile(join(root, "manifest.json"), "utf8"); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return { version: null, engine: null, language: null, ready: false, present: false };
      throw error;
    }
    let value: unknown;
    try { value = JSON.parse(raw); } catch { return { version: null, engine: null, language: null, ready: false, present: true }; }
    const identity = value && typeof value === "object" ? value as Record<string, unknown> : {};
    let valid = false;
    if (isCompatibleLiveEngineerVoicePackManifest(value)) {
      valid = true;
      for (const { path, sha256, bytes } of value.voices) {
        const file = join(root, path);
        try {
          const details = await stat(file, { bigint: true });
          const cached = verified.get(path);
          if (!details.isFile() || details.size !== BigInt(bytes)) { valid = false; break; }
          if (cached?.ino === details.ino && cached.ctimeNs === details.ctimeNs && cached.sha256 === sha256) continue;
          if (new Bun.CryptoHasher("sha256").update(await readFile(file)).digest("hex") !== sha256) { valid = false; break; }
          verified.set(path, { ino: details.ino, ctimeNs: details.ctimeNs, sha256 });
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

  function defaultVoicePath(): string | null {
    try {
      const manifest: unknown = JSON.parse(readFileSync(join(root, "manifest.json"), "utf8"));
      if (!isCompatibleLiveEngineerVoicePackManifest(manifest)) return null;
      const voice = manifest.voices.find((entry) => entry.voiceId === manifest.defaultVoiceId)!;
      const file = join(root, voice.path);
      const details = statSync(file, { bigint: true });
      if (!details.isFile() || details.size !== BigInt(voice.bytes)) return null;
      if (createHash("sha256").update(readFileSync(file)).digest("hex") !== voice.sha256) return null;
      return file;
    } catch {
      return null;
    }
  }

  function packVoices(): Array<{ voiceId: string; displayName: string; path: string; isDefault: boolean }> {
    try {
      const manifest: unknown = JSON.parse(readFileSync(join(root, "manifest.json"), "utf8"));
      if (!isCompatibleLiveEngineerVoicePackManifest(manifest)) return [];
      return manifest.voices.flatMap((voice) => {
        const file = join(root, voice.path);
        try {
          const details = statSync(file, { bigint: true });
          if (!details.isFile() || details.size !== BigInt(voice.bytes)) return [];
        } catch {
          return [];
        }
        return [{ voiceId: voice.voiceId, displayName: voice.displayName, path: file, isDefault: voice.voiceId === manifest.defaultVoiceId }];
      });
    } catch {
      return [];
    }
  }

  async function status(): Promise<LiveEngineerVoicePackStatus> {
    const pack = await installed();
    const supported = pack.ready && isSupportedLiveEngineerVoicePackage({ packageVersion: pack.version, engineVersion: pack.engine, language: pack.language });
    const updateAvailable = latest !== null && (!supported || !pack.version || (compareVoicePackageVersions(latest.packageVersion, pack.version) ?? -1) > 0);
    return {
      state: supported ? "ready" : pack.present ? "update-required" : "download-required",
      requiredVersion: LIVE_ENGINEER_AUDIO_PACKAGE.packageVersion,
      installedVersion: pack.version,
      requiredEngineVersion: LIVE_ENGINEER_AUDIO_PACKAGE.engineVersion,
      installedEngineVersion: pack.engine,
      language: LIVE_ENGINEER_AUDIO_PACKAGE.language,
      downloadUrl: liveEngineerVoicePackageUrl(),
      installedLanguage: pack.language,
      latestVersion: latest?.packageVersion ?? null,
      updateAvailable,
      lastChecked,
      updateError,
      installing,
    };
  }

  async function discover(automatic: boolean): Promise<void> {
    try {
      if (!featureEnabled() || (automatic && !automaticEnabled())) throw new Error("automatic-check-disabled");
      const possible: Candidate[] = [];
      for (let page = 1; ; page++) {
        if (!featureEnabled() || (automatic && !automaticEnabled())) throw new Error("automatic-check-disabled");
        const response = await fetchImpl(page === 1 ? API_URL : `${API_URL}&page=${page}`, { headers: { Accept: "application/vnd.github+json" }, signal: voicePackFetchSignal() });
        if (!response.ok) throw new Error(`GitHub releases request failed (${response.status})`);
        const releases: unknown = await response.json();
        if (!Array.isArray(releases)) throw new Error("Invalid GitHub releases response");
        for (const release of releases) {
          const candidate = parseRelease(release, LIVE_ENGINEER_AUDIO_PACKAGE.language);
          if (candidate) possible.push(candidate);
        }
        if (!response.headers.get("link")?.includes('rel="next"')) break;
      }
      const candidates: Candidate[] = [];
      let metadataFailures = 0;
      for (const candidate of possible) {
        if (!featureEnabled() || (automatic && !automaticEnabled())) throw new Error("automatic-check-disabled");
        let response: Response;
        try { response = await fetchImpl(candidate.metadataUrl, { headers: { Accept: "application/json" }, signal: voicePackFetchSignal() }); }
        catch { metadataFailures += 1; continue; }
        if (!response.ok) { metadataFailures += 1; continue; }
        let metadata: unknown;
        try { metadata = await response.json(); } catch { metadataFailures += 1; continue; }
        if (!metadata || typeof metadata !== "object") { metadataFailures += 1; continue; }
        const item = metadata as Record<string, unknown>;
        if (typeof item.packageVersion !== "string" || typeof item.language !== "string" ||
            typeof item.engineVersion !== "number" || !Number.isInteger(item.engineVersion) ||
            typeof item.sha256 !== "string" || !SHA.test(item.sha256)) {
          metadataFailures += 1;
          continue;
        }
        if (item.packageVersion !== candidate.packageVersion || item.language !== candidate.language ||
            item.engineVersion !== candidate.engineVersion) continue;
        candidates.push({ ...candidate, sha256: item.sha256 });
      }
      candidates.sort((a, b) => (compareVoicePackageVersions(b.packageVersion, a.packageVersion) ?? 0));
      latest = candidates[0] ?? null;
      updateError = candidates.length === 0 && metadataFailures > 0 ? "No valid voice-package release metadata was found" : null;
    } catch (error) {
      latest = null;
      updateError = error instanceof Error ? error.message : String(error);
    } finally {
      lastChecked = now().toISOString();
      broadcast({ type: "live-engineer-package-update" });
    }
  }

  async function check(automatic = false): Promise<LiveEngineerVoicePackStatus> {
    if (!featureEnabled()) throw new Error("feature-disabled");
    if (automatic && !automaticEnabled()) throw new Error("automatic-check-disabled");
    if (checkFlight) await checkFlight;
    else {
      checkFlight = discover(automatic);
      try { await checkFlight; } finally { checkFlight = null; }
    }
    return status();
  }

  async function install(): Promise<LiveEngineerVoicePackStatus> {
    if (!featureEnabled()) throw new Error("feature-disabled");
    if (installing) throw new Error("install-in-progress");
    installing = true;
    installFlight = (async () => {
      try {
        const current = await status();
        const shouldInstallCandidate = current.updateAvailable && latest;
        if (current.state === "ready" && !shouldInstallCandidate) return current;
        const expectedVersion = shouldInstallCandidate ? latest!.packageVersion : LIVE_ENGINEER_AUDIO_PACKAGE.packageVersion;
        const url = shouldInstallCandidate ? latest!.archiveUrl : LIVE_ENGINEER_AUDIO_PACKAGE.downloadUrl;
        if (!featureEnabled()) throw new Error("feature-disabled");
        await withVerifiedVoicePackArchive(url, fetchImpl, shouldInstallCandidate ? latest!.sha256 : undefined, (archive, sha256) =>
          installPack(archive, dirname(dirname(root)), expectedVersion, sha256));
        const installedStatus = await status();
        if (installedStatus.state !== "ready" || installedStatus.installedVersion !== expectedVersion) throw new Error("Installed voice pack failed verification");
        updateError = null;
        return installedStatus;
      } catch (error) {
        updateError = error instanceof Error ? error.message : String(error);
        throw error;
      } finally {
        installing = false;
        broadcast({ type: "live-engineer-package-update" });
      }
    })();
    try { await installFlight; } finally { installFlight = null; }
    return status();
  }

  return {
    getStatus: status,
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
