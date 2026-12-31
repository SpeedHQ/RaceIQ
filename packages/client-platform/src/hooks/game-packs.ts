import { useState } from "react";
import type { QueryClient } from "@tanstack/react-query";
import type { GameId } from "@raceiq/shared/games/ids";
import type { GamePackStatus } from "@raceiq/shared/platform/runtime/version-info";
import { queryKeys } from "../query/query-keys";
import { telemetryStore, useTelemetryStore, type TelemetryState } from "../stores/telemetry";

const findPack = (state: TelemetryState, gameId: GameId | null | undefined) => state.versionInfo?.packs.find((pack) => pack.gameId === gameId);

/** The game's download status; `null` when the build is bundled, the game has no pack, or the game is hidden. */
export function useGamePack(gameId: GameId | null | undefined): GamePackStatus | null {
  return useTelemetryStore((state) => findPack(state, gameId) ?? null);
}

/** Queries whose answers depend on a game's track files. */
const TRACK_FILE_QUERIES = new Set<unknown>([
  queryKeys.tracks[0], "track-name", "track-outline", "track-sectors", "track-sector-boundaries", "track-corners", "track-boundaries",
  "logbook-outline", "logbook-corners", "racing-line", "lap-racing-line", "f125-tracks",
]);

/** Reloads track queries whenever a pack becomes ready. Returns the function that stops watching. */
export function watchGamePacks(queryClient: QueryClient): () => void {
  let packs = telemetryStore.get().versionInfo?.packs;
  const subscription = telemetryStore.subscribe(({ versionInfo }) => {
    if (versionInfo?.packs === packs) return;
    const previous = packs;
    packs = versionInfo?.packs;
    const newlyReady = previous && packs?.some((pack) => pack.state === "ready" && previous.find(({ gameId }) => gameId === pack.gameId)?.state !== "ready");
    if (newlyReady) void queryClient.invalidateQueries({ predicate: ({ queryKey }) => TRACK_FILE_QUERIES.has(queryKey[0]) });
  });
  return () => subscription.unsubscribe();
}

/**
 * What to render for a car image: no `src` when the car has none or it failed to load. Once the game's pack is ready
 * the `key` changes, so a failed image loads without a page reload.
 */
export function useCarImageSource(gameId: GameId | null | undefined, url: string | null | undefined): { key: string; src: string | undefined; onError: () => void } {
  const ready = useTelemetryStore((state) => findPack(state, gameId)?.state === "ready");
  const [failedKey, setFailedKey] = useState<string>();
  const key = `${url ?? ""}${ready ? "#ready" : ""}`;
  return { key, src: url && failedKey !== key ? url : undefined, onError: () => setFailedKey(key) };
}
