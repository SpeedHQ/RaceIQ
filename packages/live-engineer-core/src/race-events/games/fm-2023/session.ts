import { completedLapIgnoringPit, positionOverall } from "../../detectors/session";
import { notBuilt, supported, type AreaCallouts } from "../../types";

export const fm2023Session: AreaCallouts<"fm-2023", "session"> = {
  "position-changed": supported(positionOverall),
  "race-start": notBuilt("no-game-branch", "Forza has no race-start branch"),
  "final-lap": notBuilt("no-game-branch", "Forza has no final-lap branch"),
  "lap-count": notBuilt("no-game-branch", "the lap-time callout announces every completed lap, timed or untimed"),
  "lap-time": supported(completedLapIgnoringPit(1)),
  "pace-update": notBuilt("not-applicable", "timing.lap-fraction is not published"),
  "race-time-remaining": notBuilt("no-game-branch", "no race clock branch for Forza"),
  "race-finished": notBuilt("no-game-branch", "Forza has no race-finished branch"),
  "session-ended": notBuilt("no-game-branch", "Forza has no session-over branch"),
};
