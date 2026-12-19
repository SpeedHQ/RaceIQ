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

export function gameAdapters(enableGt7 = false) {
  return [forzaAdapter, f1Adapter, accAdapter, acEvoAdapter, iracingAdapter, lmuAdapter, ams2Adapter, raceRoomAdapter, ...(enableGt7 ? [gt7Adapter] : [])];
}

/** Register game adapters. Call once at app startup. */
export function initGameAdapters(enableGt7 = false): void {
  for (const adapter of gameAdapters(enableGt7)) registerGame(adapter);
}
