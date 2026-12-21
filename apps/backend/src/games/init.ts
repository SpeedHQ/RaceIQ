import { registerServerGame } from "@raceiq/game-sdk/games/registry";
import { registerGame } from "@raceiq/shared/games/registry";
import { forzaServerAdapter } from "@raceiq/game-fm-2023";
import { f1ServerAdapter } from "@raceiq/game-f1-2025";
import { accServerAdapter } from "@raceiq/game-acc";
import { acEvoServerAdapter } from "@raceiq/game-ac-evo";
import { iracingServerAdapter } from "@raceiq/game-iracing";
import { ams2ServerAdapter } from "@raceiq/game-ams2";
import { lmuServerAdapter } from "@raceiq/game-lmu";
import { registerRaceStrategyFeature } from "@raceiq/race-strategy-core/server";

export function nativeTelemetryGameIds() {
  return ["acc", "ac-evo", "iracing", "lmu", "ams2"] as const;
}

export function serverGameAdapters() {
  return [
    f1ServerAdapter,
    forzaServerAdapter,
    accServerAdapter,
    acEvoServerAdapter,
    iracingServerAdapter,
    lmuServerAdapter,
    ams2ServerAdapter,
  ];
}

/** Register server game adapters. Call once at server startup. */
export function initServerGameAdapters(): void {
  registerRaceStrategyFeature();
  for (const adapter of serverGameAdapters()) {
    registerServerGame(adapter);
    // Server adapters override shared stub name-resolution methods.
    registerGame(adapter);
  }
}
