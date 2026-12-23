import {
  completedLapUntimedOnPitRoad, positionOverall, raceFinishedOnFinishStatus,
} from "../../detectors/session";
import { notBuilt, supported, type AreaCallouts } from "../../types";

export const ams2Session: AreaCallouts<"ams2", "session"> = {
  "position-changed": supported(positionOverall),
  "race-start": notBuilt("no-game-branch", "AMS2 has no race-start branch"),
  "final-lap": notBuilt("no-game-branch", "AMS2 has no final-lap branch"),
  "lap-count": notBuilt("no-game-branch", "the lap-time callout announces every completed lap, timed or untimed"),
  "lap-time": supported(completedLapUntimedOnPitRoad),
  "pace-update": notBuilt("not-applicable", "timing.lap-fraction is not published"),
  "race-time-remaining": notBuilt("no-game-branch", "no race clock branch for AMS2"),
  "race-finished": supported(raceFinishedOnFinishStatus({ finishedCode: 1 })),
  "session-ended": notBuilt("no-game-branch", "AMS2 has no session-over branch"),
};
