import type { ServerGameAdapter } from "./types";

const adapters: ServerGameAdapter[] = [];
const adapterMap = new Map<string, ServerGameAdapter>();

export function registerServerGame(adapter: ServerGameAdapter): void {
  const existing = adapterMap.get(adapter.id);
  if (existing) adapters[adapters.indexOf(existing)] = adapter;
  else adapters.push(adapter);
  adapterMap.set(adapter.id, adapter);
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
