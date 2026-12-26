import { useMemo, useSyncExternalStore } from "react";
import type { SpectateController, SpectateLap, SpectateSegment } from "@raceiq/lap-replay-contracts";
import { m } from "@raceiq/client-platform/messages";
import { AnalyseSegmentList } from "./AnalyseSegmentList";
import { isLapComplete } from "./spectate-frames";

export function ReplaySegmentsPanel({ lap, controller, segments }: {
  lap: SpectateLap;
  controller: SpectateController;
  segments: readonly SpectateSegment[];
}) {
  const snapshot = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);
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
  if (!complete) return <p className="p-3 text-app-detail text-app-text-muted">{m.spectate_whole_lap_loading()}</p>;
  let low = 0, high = lap.samples.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (lap.samples[middle]!.time <= snapshot.time) low = middle + 1;
    else high = middle;
  }
  return <div className="h-full overflow-y-auto p-3">
    <AnalyseSegmentList telemetry={telemetry} segments={segmentList} trackLengthM={lap.trackLengthM} cursorIdx={Math.max(0, low - 1)} />
  </div>;
}
