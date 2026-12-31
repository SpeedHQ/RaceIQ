import { readdirSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { gamePackArchiveName, GAMES_WITH_PACKS, installedPackVersions, type GamePackDescriptor, type GamePackInfo } from "@raceiq/shared/platform/runtime/asset-packs";
import type { GameId } from "@raceiq/shared/games/ids";
import { comparePackageVersions } from "@raceiq/shared/platform/runtime/package-release";
import type { AssetPacksMessage, GamePackError, GamePackStatus } from "@raceiq/shared/platform/runtime/version-info";
import { Effect } from "effect";
import { activeCatalogVersion } from "@raceiq/shared/platform/runtime/game-catalog";
import { installPack, removeTree, STAGE_PREFIX } from "./install";
import { findRelease, readPackInfo, type AssetPackFetch, type PackInstallError, type PackReleaseOptions } from "./release";

const RELEASES_URL = "https://github.com/SpeedHQ/raceiq-game-packs/releases";
const PROGRESS_BROADCAST_MS = 250;
const INTERVAL_MS = 4 * 60 * 60 * 1000;

interface AssetPackServiceOptions {
  /** Null in a bundled build, which never downloads anything. */
  manifest: GamePackDescriptor | null;
  root: string;
  /** Registered games, in the order packs are listed and downloaded. */
  games(): readonly GameId[];
  settings(): { hiddenGames: readonly string[]; gamesChosen: boolean };
  broadcast(message: AssetPacksMessage): void;
  onInstalled(gameId: GameId): void;
  /** Replaces the releases page, for the lookup of the newest release and for the downloads. */
  baseUrl?: string;
  fetchImpl?: AssetPackFetch;
  firstRetryDelayMs?: number;
}

export interface AssetPackService {
  statuses(): GamePackStatus[];
  /** Looks for a newer release, then downloads what the shown games miss. Resolves when nothing is left to download. */
  reconcile(): Promise<void>;
  /** Like `reconcile`, but keeps the release that was already found. */
  settingsChanged(): Promise<void>;
  start(): void;
  stop(): Promise<void>;
}

/** The request or install that runs now. */
interface Step {
  /** Null while looking for the newest release. */
  gameId: GameId | null;
  /** Null until the zip is requested. */
  receivedBytes: number | null;
  controller: AbortController;
}

export function createAssetPackService(options: AssetPackServiceOptions): AssetPackService {
  const { manifest, root } = options;
  const release: PackReleaseOptions = {
    releasesUrl: options.baseUrl ?? RELEASES_URL,
    fetchImpl: options.fetchImpl ?? fetch,
    firstRetryDelayMs: options.firstRetryDelayMs,
  };
  const errors = new Map<GameId, GamePackError>();
  /** What the last release that was read offers. Kept while a newer one is read, so a status never goes back to unknown. */
  const infos = new Map<GameId, GamePackInfo>();
  /** Games whose entry in `infos` belongs to `releaseVersion`. */
  const checked = new Set<GameId>();
  let releaseVersion = manifest?.packageVersion ?? "";
  let lookupDue = true;
  let lookupFailed = false;
  let supersededRemoved = false;
  let step: Step | null = null;
  let running = false;
  let finished = Promise.resolve();
  let stopped = false;
  let interval: ReturnType<typeof setInterval> | null = null;
  let progressTimer: ReturnType<typeof setTimeout> | null = null;
  let lastBroadcast = "";

  function installedVersions(gameId: GameId): string[] {
    if (!manifest) return [];
    try {
      return installedPackVersions(readdirSync(join(root, gameId)), manifest);
    } catch {
      return [];
    }
  }

  /** A newer installed version also counts: after a failed lookup the descriptor names an older release. */
  function isCurrent(gameId: GameId, installed = installedVersions(gameId)[0]): boolean {
    const info = infos.get(gameId);
    return installed !== undefined && (!info || (comparePackageVersions(installed, info.contentVersion) ?? -1) >= 0);
  }

  function wantedGames(): GameId[] {
    if (!manifest || stopped) return [];
    const { hiddenGames, gamesChosen } = options.settings();
    if (!gamesChosen) return [];
    return options.games().filter((gameId) => GAMES_WITH_PACKS.includes(gameId) && !hiddenGames.includes(gameId));
  }

  const isWanted = (gameId: GameId) => wantedGames().includes(gameId);

  function status(gameId: GameId): GamePackStatus {
    const [installed] = installedVersions(gameId);
    if (isCurrent(gameId, installed)) return { gameId, state: "ready", progress: null, error: null, usingOlderVersion: false };
    const base = { gameId, usingOlderVersion: installed !== undefined };
    const info = infos.get(gameId);
    if (info && step?.gameId === gameId && step.receivedBytes !== null) {
      return { ...base, state: "downloading", progress: { receivedBytes: step.receivedBytes, totalBytes: info.bytes }, error: null };
    }
    const error = errors.get(gameId);
    return error ? { ...base, state: "failed", progress: null, error } : { ...base, state: "queued", progress: null, error: null };
  }

  function publish(): void {
    if (!manifest || stopped) return;
    if (progressTimer) clearTimeout(progressTimer);
    progressTimer = null;
    const packs = wantedGames().map(status);
    const content = JSON.stringify(packs);
    if (content === lastBroadcast) return;
    lastBroadcast = content;
    options.broadcast({ type: "asset-packs", packs });
  }

  /** Runs one effect that hiding its game or stopping the service interrupts. */
  async function runStep(gameId: GameId | null, create: (current: Step) => Effect.Effect<void, PackInstallError>, onError: (error: PackInstallError) => void): Promise<void> {
    const current: Step = { gameId, receivedBytes: null, controller: new AbortController() };
    step = current;
    try {
      await Effect.runPromise(create(current).pipe(Effect.catch((error) => Effect.sync(() => onError(error)))), { signal: current.controller.signal });
    } catch (error) {
      if (!current.controller.signal.aborted) throw error;
    } finally {
      step = null;
      publish();
    }
  }

  function lookUpRelease({ packageVersion }: GamePackDescriptor): Promise<void> {
    lookupDue = false;
    lookupFailed = false;
    checked.clear();
    return runStep(null, () => findRelease(packageVersion, release).pipe(Effect.map((version) => { releaseVersion = version; })), ({ cause }) => {
      console.warn("[Asset packs] The newest release is unknown:", cause);
      releaseVersion = packageVersion;
      lookupFailed = true;
    });
  }

  const check = (gameId: GameId, { packageVersion }: GamePackDescriptor) => runStep(gameId, () => readPackInfo(gameId, releaseVersion, packageVersion, release).pipe(
    Effect.map((info) => {
      infos.set(gameId, info);
      checked.add(gameId);
    }),
  ), ({ reason, cause }) => {
    console.error(`[Asset packs] The pack of ${gameId} could not be checked:`, cause);
    errors.set(gameId, reason);
  });

  async function install(pack: GamePackInfo): Promise<void> {
    const { gameId } = pack;
    await runStep(gameId, (current) => installPack(pack, {
      ...release,
      root,
      isWanted: () => isWanted(gameId),
      onInstalled: () => options.onInstalled(gameId),
      onProgress(receivedBytes) {
        const started = current.receivedBytes === null;
        current.receivedBytes = receivedBytes;
        if (started) publish();
        else progressTimer ??= setTimeout(publish, PROGRESS_BROADCAST_MS);
      },
    }), ({ reason, cause }) => {
      console.error(`[Asset packs] ${gamePackArchiveName(gameId, pack.packageVersion)} was not installed:`, cause);
      errors.set(gameId, reason);
    });
    await keepNewest(gameId, 2);
  }

  /** Windows refuses to delete a file that is open, so what stays behind waits for the next start. */
  const remove = (path: string) => removeTree(path).catch((error) => console.warn(`[Asset packs] ${path} was not removed:`, error));

  /** A process that was killed during an install leaves its stage folder behind. */
  async function removeLeftoverStages(): Promise<void> {
    const entries = await readdir(root).catch(() => []);
    await Promise.all(entries.filter((entry) => entry.startsWith(STAGE_PREFIX)).map((entry) => remove(join(root, entry))));
  }

  /** The version this run reads its catalog from also stays, however many newer ones arrive. */
  async function keepNewest(gameId: GameId, count: number): Promise<void> {
    const superseded = installedVersions(gameId).slice(count).filter((version) => version !== activeCatalogVersion(gameId));
    await Promise.all(superseded.map((version) => remove(join(root, gameId, version))));
  }

  /** Until the next start an open page can still ask for a file that only the version before has. */
  async function removeSupersededVersions(): Promise<void> {
    if (supersededRemoved) return;
    supersededRemoved = true;
    await Promise.all(GAMES_WITH_PACKS.map((gameId) => keepNewest(gameId, 1)));
  }

  async function run(descriptor: GamePackDescriptor): Promise<void> {
    try {
      await removeLeftoverStages();
      await removeSupersededVersions();
      for (;;) {
        const wanted = wantedGames();
        if (wanted.length === 0) break;
        if (lookupDue) {
          await lookUpRelease(descriptor);
          continue;
        }
        const next = wanted.find((gameId) => !errors.has(gameId) && !(checked.has(gameId) && isCurrent(gameId)));
        if (!next) break;
        const info = checked.has(next) ? infos.get(next) : undefined;
        await (info ? install(info) : check(next, descriptor));
      }
    } finally {
      running = false;
      publish();
    }
  }

  function settingsChanged(): Promise<void> {
    if (!manifest || stopped) return Promise.resolve();
    if (lookupFailed) lookupDue = true;
    errors.clear();
    if (step?.gameId && !isWanted(step.gameId)) step.controller.abort();
    if (!running) {
      running = true;
      finished = run(manifest).catch((error) => console.error("[Asset packs] Comparison failed:", error));
    }
    publish();
    return finished;
  }

  function reconcile(): Promise<void> {
    lookupDue = true;
    return settingsChanged();
  }

  return {
    statuses: () => wantedGames().map(status),
    reconcile,
    settingsChanged,
    start() {
      if (!manifest) return;
      interval = setInterval(() => void reconcile(), INTERVAL_MS);
      interval.unref();
      void reconcile();
    },
    async stop() {
      stopped = true;
      if (interval) clearInterval(interval);
      if (progressTimer) clearTimeout(progressTimer);
      step?.controller.abort();
      await finished;
    },
  };
}
