import {
  finalLapOnWhiteFlagCrossing, iracingRaceStart, lapTimeSkippingPitRoad, paceUpdateSkippingPitRoad, positionInClass,
  raceFinishedInClassOnCheckeredSessionFlag, sessionClockInTimeLimitedRace,
} from "../../detectors/session";
import { IRSDK_FLAGS } from "../../status";
import { notBuilt, supported, type AreaCallouts } from "../../types";

const RACING_STATE = 4;

export const iracingSession: AreaCallouts<"iracing", "session"> = {
  "position-changed": supported(positionInClass),
  "race-start": supported(iracingRaceStart({ preFormation: 2, formation: 3, green: RACING_STATE })),
  "final-lap": supported(finalLapOnWhiteFlagCrossing({ whiteBit: IRSDK_FLAGS.white, checkeredBit: IRSDK_FLAGS.checkered })),
  "lap-count": notBuilt("no-game-branch", "iRacing has no lap-completed callout"),
  "lap-time": supported(lapTimeSkippingPitRoad),
  "pace-update": supported(paceUpdateSkippingPitRoad),
  "race-time-remaining": supported(sessionClockInTimeLimitedRace({ racing: RACING_STATE })),
  "race-finished": supported(raceFinishedInClassOnCheckeredSessionFlag({ checkeredBit: IRSDK_FLAGS.checkered })),
  "session-ended": notBuilt("no-game-branch", "iRacing has no session-over branch"),
};
