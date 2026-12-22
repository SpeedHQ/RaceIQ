import {
  finalLapByCountInF1Race, lapTimeSkippingPitStatus, positionSingleClassField,
  raceFinishedOnResultStatus, raceStartAtLightsOut,
} from "../../detectors/session";
import { notBuilt, supported, type AreaCallouts } from "../../types";

export const f12025Session: AreaCallouts<"f1-2025", "session"> = {
  "position-changed": supported(positionSingleClassField),
  "race-start": supported(raceStartAtLightsOut, { "pre-lights": notBuilt("no-game-branch", "F1 25 stamps the race start at lights out; no formation callout") }),
  "final-lap": supported(finalLapByCountInF1Race),
  "lap-count": notBuilt("no-game-branch", "F1 25 counts laps only toward the final lap; no lap-completed callout"),
  "lap-time": supported(lapTimeSkippingPitStatus),
  "pace-update": notBuilt("not-applicable", "the current lap time is not part of the live callout telemetry"),
  "race-time-remaining": notBuilt("no-game-branch", "no race clock branch for F1 25"),
  "race-finished": supported(raceFinishedOnResultStatus({ finishedCode: 3 })),
  "session-ended": notBuilt("no-game-branch", "F1 25 has no session-over branch"),
};
