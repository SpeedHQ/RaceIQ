import type { GameId } from "../../games/ids";

export const TELEMETRY_RESOLVER_VERSION = "1.1.0";

export const TELEMETRY_PARSER_VERSIONS: Readonly<Record<GameId, string>> = {
  "fm-2023": "forza-udp@2",
  "f1-2025": "f1-2025-udp@2",
  acc: "acc-shared-memory@1.9",
  "ac-evo": "ac-evo-shared-memory@0.6",
  iracing: "iracing-source-frame@3",
  lmu: "lmu-source-frame@2",
  ams2: "ams2-shared-memory@2",
  gt7: "gt7-udp@1",
  raceroom: "raceroom-shared-memory@1",
};
