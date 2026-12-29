import { accServerAdapter } from "@raceiq/game-acc";
import { acEvoServerAdapter } from "@raceiq/game-ac-evo";
import { ams2ServerAdapter } from "@raceiq/game-ams2";
import { f1ServerAdapter } from "@raceiq/game-f1-2025";
import { forzaServerAdapter } from "@raceiq/game-fm-2023";
import { iracingServerAdapter } from "@raceiq/game-iracing";
import { lmuServerAdapter } from "@raceiq/game-lmu";

export const testServerAdapters = [f1ServerAdapter, forzaServerAdapter, accServerAdapter, acEvoServerAdapter, iracingServerAdapter, lmuServerAdapter, ams2ServerAdapter];
