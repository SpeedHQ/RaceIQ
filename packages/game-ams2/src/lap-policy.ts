import type { LapDetectorPolicy } from "@raceiq/telemetry-core/processor/lap-policy";
import { classifyPitCycleLap } from "@raceiq/analysis-core/racing/laps/pit-cycle";
import { resolveAMS2LapReset } from "./lap-reset";
import { resolveAMS2Sectors } from "./lap-sectors";
import { isAMS2RunningStart, resolveAMS2IncompleteLapTime } from "./lap-timing";
import { classifyAMS2PitCycle, resolveAMS2InvalidReason } from "./lap-validity";

export const AMS2_LAP_DETECTOR_POLICY: LapDetectorPolicy = {
  resolveLapReset: resolveAMS2LapReset,
  resolveLapTime: (_packets, next) => next.LastLap > 0 ? next.LastLap : 0,
  classifyPitCycle: classifyAMS2PitCycle,
  invalidReason: resolveAMS2InvalidReason,
  isRunningStart: isAMS2RunningStart,
  resolveIncompleteLapTime: resolveAMS2IncompleteLapTime,
  classifyIncompletePitCycle: classifyPitCycleLap,
  resolveSectors: resolveAMS2Sectors,
};
