import {
  completedLapUntimedOnPitRoad, gamePhaseRaceStart, paceUpdateSkippingPitRoad, positionAgreeingClassLists,
  raceFinishedOnFinishStatus,
} from "../../detectors/session";
import { notBuilt, supported, type AreaCallouts } from "../../types";

export const lmuSession: AreaCallouts<"lmu", "session"> = {
  "position-changed": supported(positionAgreeingClassLists),
  "race-start": supported(gamePhaseRaceStart({ formation: 3, green: 5 })),
  "final-lap": notBuilt("no-game-branch", "LMU has no final-lap branch"),
  "lap-count": notBuilt("no-game-branch", "the lap-time callout announces every completed lap, timed or untimed"),
  "lap-time": supported(completedLapUntimedOnPitRoad),
  "pace-update": supported(paceUpdateSkippingPitRoad),
  "race-time-remaining": notBuilt("no-game-branch", "no race clock branch for LMU"),
  "race-finished": supported(raceFinishedOnFinishStatus({ finishedCode: 1 })),
  "session-ended": notBuilt("no-game-branch", "LMU has no session-over branch"),
};
