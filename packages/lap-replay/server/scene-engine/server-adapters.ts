import { forzaServerAdapter } from "@raceiq/game-fm-2023";
import { f1ServerAdapter } from "@raceiq/game-f1-2025";
import { accServerAdapter } from "@raceiq/game-acc";
import { acEvoServerAdapter } from "@raceiq/game-ac-evo";
import { iracingServerAdapter } from "@raceiq/game-iracing";
import { ams2ServerAdapter } from "@raceiq/game-ams2";
import { featureFlags } from "@raceiq/runtime-config/feature-flags";
import { gt7ServerAdapter } from "@raceiq/game-gt7";
import { lmuServerAdapter } from "@raceiq/game-lmu";

export const decodeWorkerServerAdapters = [
  f1ServerAdapter,
  forzaServerAdapter,
  accServerAdapter,
  acEvoServerAdapter,
  iracingServerAdapter,
  lmuServerAdapter,
  ams2ServerAdapter,
  ...(featureFlags().gt7 ? [gt7ServerAdapter] : []),
];
