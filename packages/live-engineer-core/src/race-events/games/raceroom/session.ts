import {
  lapTimeSkippingPitRoad, paceUpdateSkippingPitRoad, positionOverall,
} from "../../detectors/session";
import { notBuilt, supported, type AreaCallouts } from "../../types";

export const raceroomSession: AreaCallouts<"raceroom", "session"> = {
  "position-changed": supported(positionOverall),
  "race-start": notBuilt("no-game-branch", "RaceRoom does not expose a verified race-start phase."),
  "final-lap": notBuilt("no-game-branch", "RaceRoom does not expose verified laps-remaining data."),
  "lap-count": notBuilt("no-game-branch", "The lap-time callout covers completed RaceRoom laps."),
  "lap-time": supported(lapTimeSkippingPitRoad),
  "pace-update": supported(paceUpdateSkippingPitRoad),
  "race-time-remaining": notBuilt("no-game-branch", "RaceRoom does not expose a verified race countdown."),
  "race-finished": notBuilt("no-game-branch", "RaceRoom does not expose a verified finish flag."),
  "session-ended": notBuilt("no-game-branch", "RaceRoom does not expose a verified session-end state."),
};
