import type { GameId } from "@raceiq/shared/games/ids";
import type { TelemetryAvailableId } from "@raceiq/shared/telemetry/catalog/generated/telemetry-catalog.types";
import type { CalloutSource } from "./types";

export const SOURCE_IDS = {
  "gap-trend": {
    /** From the board on the screen, see `screen-standings`. */
    "fm-2023": [],
    "f1-2025": ["race.competitor.position", "timing.competitor.gap-to-ahead"],
    acc: ["timing.gap-ahead-ms", "timing.gap-behind-ms"],
    "ac-evo": ["motion.competitor.position-x", "motion.competitor.position-z", "identity.player-car-index"],
    iracing: ["timing.competitor.relative-gap"],
    lmu: ["timing.gap.car-ahead", "timing.gap.car-behind"],
    ams2: null,
    gt7: null,
    raceroom: null,
  },
  /** The board is read from the screen, so no telemetry channel provides it. */
  "screen-standings": {
    "fm-2023": [],
    "f1-2025": null,
    acc: null,
    "ac-evo": [],
    iracing: null,
    lmu: null,
    ams2: null,
    gt7: null,
    raceroom: null,
  },
  radar: {
    "fm-2023": null,
    "f1-2025": [
      "identity.player-car-index", "motion.speed", "race.pit-status", "race.competitor.car-index", "race.competitor.pit-status",
      "motion.position-y", "motion.competitor.position-x", "motion.competitor.position-y", "motion.competitor.position-z", "motion.competitor.yaw", "motion.competitor.speed",
      "race.safety-car-status", "race.flag-status", "timing.last-lap", "race.race-position", "race.competitor.position",
      "timing.competitor.gap-to-ahead", "identity.player-car-class-id", "timing.best-lap", "race.competitor.driver-name",
      "race.competitor.car-class-id", "timing.competitor.last-lap-time", "timing.competitor.best-lap-time",
      "timing.competitor.last-lap-valid",
    ],
    acc: [
      "identity.player-car-index", "session.session-state", "motion.speed", "race.pit-status", "race.competitor.car-index",
      "race.competitor.connected", "race.competitor.pit-status", "motion.position-y", "motion.competitor.position-x", "motion.competitor.position-z",
      "motion.competitor.yaw", "motion.competitor.speed", "race.flag-status", "timing.last-lap", "timing.gap-ahead-ms",
      "timing.gap-behind-ms", "race.competitor.position", "identity.player-car-class-id", "timing.best-lap",
      "race.competitor.driver-name", "race.competitor.car-class-id", "timing.competitor.last-lap-time",
      "timing.competitor.best-lap-time", "timing.competitor.last-lap-valid",
    ],
    "ac-evo": [
      "identity.player-car-index", "motion.speed", "race.pit-status", "race.competitor.car-index",
      "motion.position-y", "motion.competitor.position-x", "motion.competitor.position-y", "motion.competitor.position-z", "race.flag-status", "timing.last-lap",
      "timing.best-lap", "timing.lap-fraction", "timing.lap-number", "timing.session-time-left-ms", "timing.total-laps", "race.is-timed-race", "timing.gap-ahead-ms", "timing.gap-behind-ms",
      "race.competitor.car-number",
    ],
    iracing: [
      "identity.car-left-right", "session.session-state", "motion.speed", "race.on-pit-road", "session.session-flags",
      "timing.last-lap", "timing.competitor.relative-gap", "race.competitor.is-pace-car", "race.competitor.pit-status",
      "identity.player-car-index", "identity.player-car-class-id", "timing.best-lap", "race.competitor.car-index",
      "race.competitor.driver-name", "race.competitor.car-class-id", "timing.competitor.last-lap-time",
      "timing.competitor.best-lap-time",
    ],
    lmu: [
      "identity.player-car-index", "motion.speed", "race.on-pit-road", "race.competitor.car-index",
      "motion.position-y", "motion.competitor.position-x", "motion.competitor.position-y", "motion.competitor.position-z", "motion.competitor.yaw", "motion.competitor.speed",
      "timing.last-lap", "timing.gap.car-ahead", "timing.gap.car-behind", "race.competitor.position",
      "motion.position-x", "motion.position-z", "motion.yaw", "race.competitor.in-pits", "motion.competitor.path-lateral", "motion.competitor.track-edge", "timing.competitor.estimated-time", "timing.best-lap",
      "race.competitor.driver-name", "race.competitor.car-class-id", "timing.competitor.last-lap-time",
      "timing.competitor.best-lap-time",
    ],
    ams2: null,
    gt7: null,
    raceroom: null,
  },
} as const satisfies { [S in Exclude<CalloutSource, "frame">]: { [G in GameId]: readonly TelemetryAvailableId<G>[] | null } };
