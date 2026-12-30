import { useMemo } from "react";
import type { SpectateLap, SpectateSegment } from "@raceiq/lap-replay-contracts";
import { buildSegmentData } from "./AnalyseSegmentList";
import type { AnalyticsWindow } from "./spectate-analytics";
import { isLapComplete } from "./spectate-frames";

/** What the segment list needs of a lap, empty until the whole lap has loaded. */
export function useSegmentInput(lap: SpectateLap, segments: readonly SpectateSegment[]) {
  const complete = isLapComplete(lap);
  const telemetry = useMemo(() => !complete ? [] : lap.samples.map((sample) => ({
    values: {
      "motion.position-x": sample.values["motion.position-x"],
      "motion.position-z": sample.values["motion.position-z"],
      "timing.distance-traveled": lap.trackLengthM ? sample.values["timing.distance-traveled"] : Number.isFinite(sample.distance) ? sample.distance : null,
      "timing.current-lap": sample.time,
    },
    states: {},
    run: sample.run,
    freshness: {},
  })), [lap, complete]);
  const segmentList = useMemo(() => "opponentLapId" in lap.replay && !(typeof lap.trackLengthM === "number" && Number.isFinite(lap.trackLengthM) && lap.trackLengthM > 0) ? null : Array.from(segments), [lap, segments]);
  return { complete, telemetry, segmentList };
}

/** The lap's time in the section of `window`, as the segment list shows it. */
export function useSegmentTime(lap: SpectateLap, segments: readonly SpectateSegment[], window: AnalyticsWindow | undefined): number | null {
  const { telemetry, segmentList } = useSegmentInput(lap, segments);
  const times = useMemo(() => segmentList ? buildSegmentData(telemetry, segmentList, lap.trackLengthM) : null, [telemetry, segmentList, lap.trackLengthM]);
  if (!times || !window) return null;
  const segment = times.staticSegments.find(({ ranges }) => ranges.some(({ startFrac }) => startFrac * window.length === window.start));
  return segment?.time || null;
}
