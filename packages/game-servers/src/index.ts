import { registerServerGame } from "@raceiq/game-sdk/games/registry";
import type { ServerGameAdapter } from "@raceiq/game-sdk/games/types";
import { registerGame } from "@raceiq/shared/games/registry";
import { forzaServerAdapter } from "@raceiq/game-fm-2023";
import { f1ServerAdapter } from "@raceiq/game-f1-2025";
import { accServerAdapter } from "@raceiq/game-acc";
import { acEvoServerAdapter } from "@raceiq/game-ac-evo";
import { iracingServerAdapter } from "@raceiq/game-iracing";
import { ams2ServerAdapter } from "@raceiq/game-ams2";
import { lmuServerAdapter } from "@raceiq/game-lmu";
import { raceRoomServerAdapter } from "@raceiq/game-raceroom";

export function nativeTelemetryGameIds() {
  return ["acc", "ac-evo", "iracing", "lmu", "ams2", "raceroom"] as const;
}

export function serverGameAdapters(): ServerGameAdapter[] {
  return [
    f1ServerAdapter,
    forzaServerAdapter,
    accServerAdapter,
    acEvoServerAdapter,
    iracingServerAdapter,
    lmuServerAdapter,
    ams2ServerAdapter,
    raceRoomServerAdapter,
  ];
}

export function initServerGameAdapters(): void {
  for (const adapter of serverGameAdapters()) {
    registerServerGame(adapter);
    // Server adapters override shared stub name-resolution methods.
    registerGame(adapter);
  }
}
