import { exec } from "node:child_process";
import type { ServerGameAdapter } from "./types";

const adapters: ServerGameAdapter[] = [];
const adapterMap = new Map<string, ServerGameAdapter>();
/** gameId → normalized process names, built at registration time */
const processNameMap = new Map<string, string[]>();

export function registerServerGame(adapter: ServerGameAdapter): void {
  const existing = adapterMap.get(adapter.id);
  if (existing) adapters[adapters.indexOf(existing)] = adapter;
  else adapters.push(adapter);
  adapterMap.set(adapter.id, adapter);
  if (adapter.processNames?.length) {
    processNameMap.set(
      adapter.id,
      adapter.processNames.map((name) => name.replace(/\.exe$/i, "").toLowerCase()),
    );
  } else {
    processNameMap.delete(adapter.id);
  }
}

export function getServerGame(gameId: string): ServerGameAdapter {
  const adapter = adapterMap.get(gameId);
  if (!adapter) throw new Error(`Unknown server game adapter: ${gameId}`);
  return adapter;
}

export function tryGetServerGame(gameId?: string): ServerGameAdapter | undefined {
  return gameId ? adapterMap.get(gameId) : undefined;
}

/** Get all server adapters in registration order (used for packet detection priority). */
export function getAllServerGames(): readonly ServerGameAdapter[] {
  return adapters;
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
  return processNameMap.get(gameId)?.some((name) => _processNames.has(name)) ?? false;
}

/** Find which registered game is currently running. Returns null if none detected. */
export function getRunningGame(): ServerGameAdapter | null {
  if (_processNames.size === 0) return null;
  for (const adapter of adapters) {
    const names = processNameMap.get(adapter.id);
    if (names?.some((name) => _processNames.has(name))) return adapter;
  }
  return null;
}
