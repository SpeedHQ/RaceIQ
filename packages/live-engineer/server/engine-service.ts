import { existsSync } from "node:fs";
import { loadSettings } from "@raceiq/runtime-config/settings";
import {
  POCKET_TTS_ENGINE_RELEASE_BASE,
  POCKET_TTS_ENGINE_VERSION,
  installPocketTtsEngine,
  pocketTtsEngineAsset,
  pocketTtsEngineExecutablePath,
  pocketTtsEngineUrl,
  type PocketTtsEngineAsset,
} from "@raceiq/live-engineer-core/engine-package";
import type { LiveEngineerEngineStatus } from "../contracts/engine";
import { USER_POCKET_TTS_DIR } from "@raceiq/shared/platform/runtime/data-paths";
import { resolvePocketTtsExecutable } from "./pocket-tts-executable";
import { withVerifiedVoicePackArchive, type VoicePackFetch } from "./voice-pack-download";

export interface LiveEngineerEngineServiceOptions {
  installRoot?: string;
  fetchImpl?: VoicePackFetch;
  platform?: string;
  arch?: string;
  releaseBase?: string;
  asset?: PocketTtsEngineAsset | null;
  loadSettings?: () => { pocketTtsPath: string };
  resolveOnPath?: (name: string) => string | null;
}

export interface LiveEngineerEngineService {
  getStatus(): LiveEngineerEngineStatus;
  install(): Promise<LiveEngineerEngineStatus>;
  installedExecutable(): string | null;
}

export function createLiveEngineerEngineService(options: LiveEngineerEngineServiceOptions = {}): LiveEngineerEngineService {
  const installRoot = options.installRoot ?? USER_POCKET_TTS_DIR;
  const fetchImpl = options.fetchImpl ?? fetch;
  const platform = options.platform ?? process.platform;
  const asset = options.asset !== undefined ? options.asset : pocketTtsEngineAsset(platform, options.arch ?? process.arch);
  const releaseBase = options.releaseBase ?? POCKET_TTS_ENGINE_RELEASE_BASE;
  const readSettings = options.loadSettings ?? loadSettings;
  const resolveOnPath = options.resolveOnPath ?? ((name: string) => Bun.which(name));
  let installing: Promise<void> | null = null;
  let lastError: string | undefined;

  function installedExecutable(): string | null {
    if (!asset) return null;
    const path = pocketTtsEngineExecutablePath(installRoot, asset);
    return existsSync(path) ? path : null;
  }

  function getStatus(): LiveEngineerEngineStatus {
    const version = POCKET_TTS_ENGINE_VERSION;
    if (installing) return { state: "installing", version };
    const resolved = resolvePocketTtsExecutable(readSettings().pocketTtsPath, resolveOnPath, installedExecutable);
    if ("path" in resolved) return { state: "installed", version, source: resolved.source };
    if (!asset) return { state: "unsupported", version };
    const error = lastError ?? (readSettings().pocketTtsPath.trim() ? resolved.detail : undefined);
    return error ? { state: "missing", version, error } : { state: "missing", version };
  }

  return {
    getStatus,
    installedExecutable,
    async install() {
      if (installing) throw new Error("install-in-progress");
      if (!asset) return getStatus();
      lastError = undefined;
      installing = withVerifiedVoicePackArchive(pocketTtsEngineUrl(asset, releaseBase), fetchImpl, asset.sha256, (archive) => installPocketTtsEngine(archive, asset, installRoot, platform))
        .then(() => undefined)
        .catch((error: unknown) => { lastError = error instanceof Error ? error.message : String(error); })
        .finally(() => { installing = null; });
      await installing;
      return getStatus();
    },
  };
}
