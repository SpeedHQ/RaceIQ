import { existsSync, readdirSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { olderPackVersions, type AssetPack, type AssetPackManifest } from "@raceiq/shared/platform/runtime/asset-packs";
import type { GameId } from "@raceiq/shared/games/ids";
import type { AssetPacksMessage, GamePackError, GamePackStatus } from "@raceiq/shared/platform/runtime/version-info";
import { Effect } from "effect";
import { installPack, removeTree, STAGE_PREFIX, type AssetPackFetch } from "./install";

const RELEASE_DOWNLOADS = "https://github.com/SpeedHQ/RaceIQ/releases/download";
const PROGRESS_BROADCAST_MS = 250;
const INTERVAL_MS = 4 * 60 * 60 * 1000;

interface AssetPackServiceOptions {
  /** Null in a bundled build, which never downloads anything. */
  manifest: AssetPackManifest | null;
  root: string;
  /** Registered games, in the order packs are listed and downloaded. */
  games(): readonly GameId[];
  settings(): { hiddenGames: readonly string[]; onboardingComplete: boolean };
  broadcast(message: AssetPacksMessage): void;
  onInstalled(gameId: GameId): void;
  /** Replaces the release URL up to `/<file>`. */
  baseUrl?: string;
  fetchImpl?: AssetPackFetch;
  firstRetryDelayMs?: number;
}

export interface AssetPackService {
  statuses(): GamePackStatus[];
  /** Compares wanted and installed packs and downloads what is missing. Resolves when nothing is left to download. */
  reconcile(): Promise<void>;
  start(): void;
  stop(): Promise<void>;
}

interface ActiveDownload {
  gameId: GameId;
  receivedBytes: number;
  controller: AbortController;
}

export function createAssetPackService(options: AssetPackServiceOptions): AssetPackService {
  const { manifest, root } = options;
  const errors = new Map<GameId, GamePackError>();
  let active: ActiveDownload | null = null;
  let running = false;
  let finished = Promise.resolve();
  let stopped = false;
  let interval: ReturnType<typeof setInterval> | null = null;
  let progressTimer: ReturnType<typeof setTimeout> | null = null;
  let lastBroadcast = "";

  const isInstalled = (gameId: GameId) => manifest !== null && existsSync(join(root, gameId, manifest.version));

  function wantedPacks(): AssetPack[] {
    if (!manifest || stopped) return [];
    const { hiddenGames, onboardingComplete } = options.settings();
    if (!onboardingComplete) return [];
    return options.games().flatMap((gameId) => {
      const pack = hiddenGames.includes(gameId) ? undefined : manifest.packs.find((entry) => entry.gameId === gameId);
      return pack ? [pack] : [];
    });
  }

  function hasOlderVersion(gameId: GameId): boolean {
    if (!manifest) return false;
    try {
      return olderPackVersions(readdirSync(join(root, gameId)), manifest.version).length > 0;
    } catch {
      return false;
    }
  }

  const isWanted = (gameId: GameId) => wantedPacks().some((pack) => pack.gameId === gameId);

  function status({ gameId, bytes }: AssetPack): GamePackStatus {
    if (isInstalled(gameId)) return { gameId, state: "ready", progress: null, error: null, usingOlderVersion: false };
    const base = { gameId, usingOlderVersion: hasOlderVersion(gameId) };
    if (active?.gameId === gameId) return { ...base, state: "downloading", progress: { receivedBytes: active.receivedBytes, totalBytes: bytes }, error: null };
    const error = errors.get(gameId);
    return error ? { ...base, state: "failed", progress: null, error } : { ...base, state: "queued", progress: null, error: null };
  }

  function publish(): void {
    if (!manifest || stopped) return;
    if (progressTimer) clearTimeout(progressTimer);
    progressTimer = null;
    const packs = wantedPacks().map(status);
    const content = JSON.stringify(packs);
    if (content === lastBroadcast) return;
    lastBroadcast = content;
    options.broadcast({ type: "asset-packs", packs });
  }

  async function install(pack: AssetPack, version: string): Promise<void> {
    const download: ActiveDownload = { gameId: pack.gameId, receivedBytes: 0, controller: new AbortController() };
    active = download;
    publish();
    const program = installPack(pack, {
      root,
      version,
      baseUrl: options.baseUrl ?? `${RELEASE_DOWNLOADS}/v${version}`,
      isWanted: () => isWanted(pack.gameId),
      onInstalled: () => options.onInstalled(pack.gameId),
      onProgress(receivedBytes) {
        download.receivedBytes = receivedBytes;
        progressTimer ??= setTimeout(publish, PROGRESS_BROADCAST_MS);
      },
      fetchImpl: options.fetchImpl ?? fetch,
      firstRetryDelayMs: options.firstRetryDelayMs,
    });
    try {
      await Effect.runPromise(program.pipe(Effect.catch(({ reason, cause }) => Effect.sync(() => {
        console.error(`[Asset packs] ${pack.file} was not installed:`, cause);
        errors.set(pack.gameId, reason);
      }))), { signal: download.controller.signal });
    } catch (error) {
      if (!download.controller.signal.aborted) throw error;
    } finally {
      active = null;
      publish();
    }
  }

  /** Windows refuses to delete a file that is open, so what stays behind waits for the next comparison. */
  const remove = (path: string) => removeTree(path).catch((error) => console.warn(`[Asset packs] ${path} was not removed:`, error));

  /** A process that was killed during an install leaves its stage folder behind. */
  async function removeLeftoverStages(): Promise<void> {
    const entries = await readdir(root).catch(() => []);
    await Promise.all(entries.filter((entry) => entry.startsWith(STAGE_PREFIX)).map((entry) => remove(join(root, entry))));
  }
  async function removeOlderVersions({ packs, version }: AssetPackManifest): Promise<void> {
    for (const { gameId } of packs) {
      if (!isInstalled(gameId)) continue;
      const older = olderPackVersions(await readdir(join(root, gameId)).catch(() => []), version);
      await Promise.all(older.map((folder) => remove(join(root, gameId, folder))));
    }
  }

  async function run(packs: AssetPackManifest): Promise<void> {
    try {
      await removeLeftoverStages();
      await removeOlderVersions(packs);
      for (;;) {
        const next = wantedPacks().find(({ gameId }) => !isInstalled(gameId) && !errors.has(gameId));
        if (!next) break;
        await install(next, packs.version);
        await removeOlderVersions(packs);
      }
    } finally {
      running = false;
      publish();
    }
  }

  function reconcile(): Promise<void> {
    if (!manifest || stopped) return Promise.resolve();
    errors.clear();
    if (active && !isWanted(active.gameId)) active.controller.abort();
    if (!running) {
      running = true;
      finished = run(manifest).catch((error) => console.error("[Asset packs] Comparison failed:", error));
    }
    publish();
    return finished;
  }

  return {
    statuses: () => wantedPacks().map(status),
    reconcile,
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
      active?.controller.abort();
      await finished;
    },
  };
}
