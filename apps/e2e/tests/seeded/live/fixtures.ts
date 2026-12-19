import type { SEEDED_GAME_CASES } from "@raceiq/e2e-support/support/seeded/cases";

type GameId = (typeof SEEDED_GAME_CASES)[number]["gameId"];

export type LiveChannel =
  | { kind: "dynamic"; label: string; /** Heading of the dashboard section owning the label when it repeats elsewhere. */ section?: string }
  | { kind: "static"; label: string }
  | { kind: "event"; label: string; states: readonly string[] };

/**
 * Browser-visible channel contract. Dynamic values must move; event channels
 * must expose at least two fixture states; static values only prove presence.
 */
export const LIVE_CHANNELS_BY_GAME = {
  "fm-2023": [
    { kind: "dynamic", label: "Current" },
    { kind: "static", label: "Lap" },
  ],
  "f1-2025": [
    { kind: "dynamic", label: "Current" },
    // The damage diagram also labels its ERS part; read the Electronics gauge.
    { kind: "dynamic", label: "ERS", section: "Electronics" },
    { kind: "static", label: "Weather" },
    { kind: "static", label: "DRS" },
  ],
  acc: [
    { kind: "dynamic", label: "Current" },
    { kind: "static", label: "Lap" },
    { kind: "static", label: "Fuel remaining" },
  ],
  "ac-evo": [
    { kind: "dynamic", label: "Current" },
    { kind: "static", label: "Lap" },
  ],
  iracing: [
    { kind: "dynamic", label: "Current" },
    { kind: "static", label: "Lap" },
  ],
} as const satisfies Record<GameId, readonly LiveChannel[]>;
