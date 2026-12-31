import { exec } from "node:child_process";
import { getAllServerGames } from "@raceiq/game-sdk/games/registry";
import type { ServerGameAdapter } from "@raceiq/game-sdk/games/types";
import type { GameId } from "@raceiq/shared/games/ids";

/** Normalized process names (lowercase, no extension) per adapter, cached by adapter identity. */
const processNamesByAdapter = new WeakMap<ServerGameAdapter, string[]>();

function processNamesOf(adapter: ServerGameAdapter): string[] | undefined {
  if (!adapter.processNames?.length) return undefined;
  let names = processNamesByAdapter.get(adapter);
  if (!names) {
    names = adapter.processNames.map((name) => name.replace(/\.exe$/i, "").toLowerCase());
    processNamesByAdapter.set(adapter, names);
  }
  return names;
}

/**
 * Cached set of running process names (lowercase, no extension).
 * Refreshed asynchronously by a background timer so
 * callers never block the event loop waiting on `tasklist`.
 */
let _processNames: Set<string> = new Set();
let _mirroredGameId: string | null = null;
const _mirroredExitedGames = new Set<string>();
let _refreshing = false;
let _processObservationFresh = false;
let _gamePid: number | null = null;
let _lastScanAt = 0;
/** While a known game stays alive, how often to look for other games starting. */
const RESCAN_WHILE_PLAYING_MS = 30_000;

function isAlive(pid: number): boolean {
  try { return process.kill(pid, 0); }
  catch (error) { return (error as NodeJS.ErrnoException).code === "EPERM"; }
}

export function refreshProcessCache(): void {
  if (_refreshing) return;
  // Launching a process blocks the event loop for ~25ms on Windows, long enough to lose telemetry frames.
  if (_gamePid !== null && performance.now() - _lastScanAt < RESCAN_WHILE_PLAYING_MS && isAlive(_gamePid)) return;
  _refreshing = true;
  exec(
    'tasklist /FO CSV /NH',
    { encoding: "utf-8", timeout: 3000, windowsHide: true },
    (err, stdout) => {
      _refreshing = false;
      if (err || !stdout) {
        _processObservationFresh = false;
        return; // keep stale cache on error
      }
      const gameNames = new Set(getAllServerGames().flatMap((adapter) => processNamesOf(adapter) ?? []));
      const names = new Set<string>();
      _gamePid = null;
      for (const [, image, pid] of stdout.matchAll(/^"([^"]+)","(\d+)"/gm)) {
        const name = image!.replace(/\.exe$/i, "").toLowerCase();
        names.add(name);
        if (gameNames.has(name)) _gamePid = Number(pid);
      }
      _processNames = names;
      _processObservationFresh = true;
      _lastScanAt = performance.now();
      announceRunningGame();
    }
  );
}

let _processCacheInterval: ReturnType<typeof setInterval> | null = null;

/**
 * Seed the cache immediately, then refresh every second to sync with status broadcast.
 * Only the server needs running-game detection; scripts and workers that import adapters
 * must not spawn `tasklist` every second. `.unref()` keeps `bun test` from hanging.
 */
export function startGameProcessMonitor(): void {
  if (_processCacheInterval) return;
  refreshProcessCache();
  _processCacheInterval = setInterval(refreshProcessCache, 1000);
  _processCacheInterval.unref?.();
}

/** Presence/absence is trusted only after a successful process-list refresh. */
export function getGameProcessStatus(gameId: string): "running" | "absent" | "unknown" {
  if (_mirroredExitedGames.has(gameId)) return "absent";
  if (!_processObservationFresh) return "unknown";
  const adapter = getAllServerGames().find((candidate) => candidate.id === gameId);
  const names = adapter && processNamesOf(adapter);
  if (!names?.length) return "unknown";
  return names.some((name) => _processNames.has(name)) ? "running" : "absent";
}

/** Check if a specific game's process is running. */
export function isGameRunning(gameId: string): boolean {
  const adapter = getAllServerGames().find((candidate) => candidate.id === gameId);
  return (adapter && processNamesOf(adapter)?.some((name) => _processNames.has(name))) ?? false;
}

/** Workers do not scan processes; main tells them what it detected. */
export function setMirroredRunningGame(gameId: string | null): void {
  _mirroredGameId = gameId;
  announceRunningGame();
}

/** Records in a worker that main confirmed a game's exit, or saw it start again. */
export function setMirroredGameExited(gameId: string, exited: boolean): void {
  if (exited) _mirroredExitedGames.add(gameId);
  else _mirroredExitedGames.delete(gameId);
}

/** Find which registered game is currently running. Returns null if none detected. */
export function getRunningGame(): ServerGameAdapter | null {
  if (_mirroredGameId) return getAllServerGames().find((adapter) => adapter.id === _mirroredGameId) ?? null;
  if (_processNames.size === 0) return null;
  for (const adapter of getAllServerGames()) {
    if (processNamesOf(adapter)?.some((name) => _processNames.has(name))) return adapter;
  }
  return null;
}

const _runningGameListeners = new Set<(gameId: GameId | null) => void>();
let _announcedGameId: GameId | null = null;

function announceRunningGame(): void {
  const gameId = getRunningGame()?.id ?? null;
  if (gameId === _announcedGameId) return;
  _announcedGameId = gameId;
  for (const listener of [..._runningGameListeners]) listener(gameId);
}

/** Called whenever `getRunningGame()` starts returning another game, or none. */
export function subscribeRunningGame(listener: (gameId: GameId | null) => void): () => void {
  _runningGameListeners.add(listener);
  return () => { _runningGameListeners.delete(listener); };
}
