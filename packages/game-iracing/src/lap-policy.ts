import { DEFAULT_LAP_DETECTOR_POLICY, type LapDetectorPolicy } from "@raceiq/telemetry-core/processor/lap-policy";
import { computeNativeSectorTimeline } from "@raceiq/telemetry-core/processor/sectors";

export const IRACING_LAP_DETECTOR_POLICY: LapDetectorPolicy = {
  ...DEFAULT_LAP_DETECTOR_POLICY,
  resolveSectors(packets, lapTime, { s1End, s2End }) {
    // iRacing reports lap fraction directly; it is exact where distance deltas drift across the line.
    const starts = [0, s1End, s2End];
    return computeNativeSectorTimeline(packets, lapTime, (packet) => ({ starts, lapFraction: packet.iracing?.lapDistancePct }))?.times ?? null;
  },
};
