import {
  accRaceStart, accRaceTime, accSessionOver, finalLapByCountInRace, lapTimeSkippingPitStatus, paceUpdateSkippingPitStatus,
  positionSingleClassField, raceFinishedOnCheckeredFlagStatusGatedBySessionState, type AccPhases,
} from "../../detectors/session";
import { notBuilt, supported, type AreaCallouts } from "../../types";

const phases: AccPhases = { maxPhase: 8, preFormation: 2, formation: 3, running: 5, sessionOver: 6 };

export const accSession: AreaCallouts<"acc", "session"> = {
  "position-changed": supported(positionSingleClassField),
  "race-start": supported(accRaceStart(phases)),
  "final-lap": supported(finalLapByCountInRace),
  "lap-count": notBuilt("no-game-branch", "ACC counts laps only toward the final lap; no lap-completed callout"),
  "lap-time": supported(lapTimeSkippingPitStatus),
  "pace-update": supported(paceUpdateSkippingPitStatus),
  "race-time-remaining": supported(accRaceTime({ running: phases.running })),
  "race-finished": supported(raceFinishedOnCheckeredFlagStatusGatedBySessionState),
  "session-ended": supported(accSessionOver(phases)),
};
