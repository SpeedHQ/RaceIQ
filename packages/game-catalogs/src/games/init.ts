import { registerGame } from "@raceiq/shared/games/registry";
import { forzaAdapter } from "@raceiq/game-fm-2023-metadata/index";
import { f1Adapter } from "@raceiq/game-f1-2025-metadata/index";
import { accAdapter } from "@raceiq/game-acc-metadata/index";
import { acEvoAdapter } from "@raceiq/game-ac-evo-metadata/index";
import { iracingAdapter } from "@raceiq/game-iracing-metadata/index";
import { raceRoomAdapter } from "@raceiq/game-raceroom-metadata/index";
import { ams2Adapter } from "@raceiq/game-ams2-metadata/index";
import { gt7Adapter } from "@raceiq/game-gt7-metadata/index";
import { lmuAdapter } from "@raceiq/game-lmu-metadata/index";

interface GameSelection {
  readonly gt7?: boolean;
  readonly raceRoom?: boolean;
}

export function gameAdapters({ gt7 = false, raceRoom = true }: GameSelection = {}) {
  return [forzaAdapter, f1Adapter, accAdapter, acEvoAdapter, iracingAdapter, lmuAdapter, ams2Adapter, ...(raceRoom ? [raceRoomAdapter] : []), ...(gt7 ? [gt7Adapter] : [])];
}

/** Register game adapters. Call once at app startup. */
export function initGameAdapters(selection: GameSelection = {}): void {
  for (const adapter of gameAdapters(selection)) registerGame(adapter);
}
