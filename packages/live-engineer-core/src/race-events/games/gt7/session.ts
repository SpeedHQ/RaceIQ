import { lapTimeSkippingPitStatus, paceUpdateSkippingPitStatus, positionSingleClassField } from "../../detectors/session";
import { noData, notBuilt, type AreaCallouts } from "../../types";

const noBranch = (what: string) => notBuilt("no-game-branch", `Gran Turismo 7 has no ${what} branch`);

export const gt7Session: AreaCallouts<"gt7", "session"> = {
  "position-changed": noData(positionSingleClassField),
  "race-start": noBranch("race-start"),
  "final-lap": noBranch("final-lap"),
  "lap-count": noBranch("lap-count"),
  "lap-time": noData(lapTimeSkippingPitStatus),
  "pace-update": noData(paceUpdateSkippingPitStatus),
  "race-time-remaining": noBranch("race clock"),
  "race-finished": noBranch("race-finished"),
  "session-ended": noBranch("session-over"),
};
