import { exec } from "node:child_process";
import { getAllServerGames } from "@raceiq/game-sdk/games/registry";
import type { ServerGameAdapter } from "@raceiq/game-sdk/games/types";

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
let _refreshing = false;

function refreshProcessCache(): void {
  if (_refreshing) return;
  _refreshing = true;
  exec(
    'tasklist /FO CSV /NH',
    { encoding: "utf-8", timeout: 3000, windowsHide: true },
    (err, stdout) => {
      _refreshing = false;
      if (err || !stdout) return; // keep stale cache on error
      _processNames = new Set(
        stdout.split(/\r?\n/)
          .map((line) => line.match(/^"([^"]+)"/)?.[1]?.replace(/\.exe$/i, "").toLowerCase())
          .filter((n): n is string => !!n)
      );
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

/** Check if a specific game's process is running. */
export function isGameRunning(gameId: string): boolean {
  const adapter = getAllServerGames().find((candidate) => candidate.id === gameId);
  return (adapter && processNamesOf(adapter)?.some((name) => _processNames.has(name))) ?? false;
}

/** Find which registered game is currently running. Returns null if none detected. */
export function getRunningGame(): ServerGameAdapter | null {
  if (_processNames.size === 0) return null;
  for (const adapter of getAllServerGames()) {
    if (processNamesOf(adapter)?.some((name) => _processNames.has(name))) return adapter;
  }
  return null;
}
