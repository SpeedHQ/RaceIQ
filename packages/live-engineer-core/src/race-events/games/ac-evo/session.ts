import {
  lapTimeCountingInvalidRaceLaps, lastLapFlagRaised, paceUpdateCountingInvalidLaps, pitExitFormation, positionOverallWhileRacing,
  raceFinishedOnCheckeredFlagStatus, timedRaceMillisecondClock,
} from "../../detectors/session";
import { notBuilt, supported, type AreaCallouts } from "../../types";

export const acEvoSession: AreaCallouts<"ac-evo", "session"> = {
  "position-changed": supported(positionOverallWhileRacing),
  "race-start": supported(pitExitFormation, { "green-flag": notBuilt("no-game-branch", "only the grid teleport is detected; the session phase is not used yet") }),
  "final-lap": supported(lastLapFlagRaised),
  "lap-count": notBuilt("no-game-branch", "AC Evo has no lap-completed callout"),
  "lap-time": supported(lapTimeCountingInvalidRaceLaps),
  "pace-update": supported(paceUpdateCountingInvalidLaps),
  "race-time-remaining": supported(timedRaceMillisecondClock),
  "race-finished": supported(raceFinishedOnCheckeredFlagStatus),
  "session-ended": notBuilt("no-game-branch", "AC Evo has no session-over branch"),
};
