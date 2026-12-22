import {
  iracingRaceStart, lapTimeSkippingPitRoad, positionSingleClassField,
  raceFinishedOnCheckeredSessionFlag, sessionFlagWhite,
} from "../../detectors/session";
import { notBuilt, supported, type AreaCallouts } from "../../types";

const WHITE_FLAG = 0x2;
const CHECKERED_FLAG = 0x1;

export const iracingSession: AreaCallouts<"iracing", "session"> = {
  "position-changed": supported(positionSingleClassField),
  "race-start": supported(iracingRaceStart({ preFormation: 2, formation: 3, green: 4 })),
  "final-lap": supported(sessionFlagWhite({ whiteBit: WHITE_FLAG })),
  "lap-count": notBuilt("no-game-branch", "iRacing has no lap-completed callout"),
  "lap-time": supported(lapTimeSkippingPitRoad),
  "pace-update": notBuilt("not-applicable", "the current lap time is not part of the live callout telemetry"),
  "race-time-remaining": notBuilt("no-game-branch", "no race clock branch for iRacing"),
  "race-finished": supported(raceFinishedOnCheckeredSessionFlag({ checkeredBit: CHECKERED_FLAG })),
  "session-ended": notBuilt("no-game-branch", "iRacing has no session-over branch"),
};
