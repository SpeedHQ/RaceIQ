import {
  lapTimeSkippingPitStatus, lastLapFlagRaised, paceUpdateSkippingPitStatus, pitExitFormation, positionSingleClassField,
  raceFinishedOnCheckeredFlagStatus, timedRaceMillisecondClock,
} from "../../detectors/session";
import { noData, notBuilt, supported, type AreaCallouts } from "../../types";

export const acEvoSession: AreaCallouts<"ac-evo", "session"> = {
  "position-changed": noData(positionSingleClassField),
  "race-start": supported(pitExitFormation, { "green-flag": notBuilt("no-game-branch", "AC Evo has no session phase; only the grid teleport is detected") }),
  "final-lap": supported(lastLapFlagRaised),
  "lap-count": notBuilt("no-game-branch", "AC Evo has no lap-completed callout"),
  "lap-time": supported(lapTimeSkippingPitStatus),
  "pace-update": supported(paceUpdateSkippingPitStatus),
  "race-time-remaining": supported(timedRaceMillisecondClock),
  "race-finished": supported(raceFinishedOnCheckeredFlagStatus),
  "session-ended": notBuilt("no-game-branch", "AC Evo has no session-over branch"),
};
