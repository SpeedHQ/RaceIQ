import type { LiveTelemetryFrameMessageV1, LiveTelemetrySchemaMessageV1 } from "@raceiq/shared/telemetry/live/contracts";
import { isFiniteNumber, readSemantic } from "./timing-common";

/** Seconds at which the bar reaches either end. */
export const DELTA_BAR_RANGE_S = 2;

export type DeltaProjection =
  | { state: "waiting" }
  | {
    state: "live";
    /** Server reference-lap delta; negative = ahead. Undefined when the reference is not valid (same gate as `deltaToBestS`). */
    deltaS: number | undefined;
    estimatedLapS: number | undefined;
    bestLapS: number | undefined;
    currentLapS: number | undefined;
    /** Reference lap kind: best clean lap, or the previous lap until a clean lap exists. */
    reference: "best" | "last";
    /** -1..1, 0 at centre; slower (positive delta) is positive. */
    barFraction: number;
    tone: "ahead" | "behind" | "even" | "none";
  };

export function deltaBarFraction(deltaS: number | undefined): number {
  if (deltaS === undefined) return 0;
  return Math.max(-1, Math.min(1, deltaS / DELTA_BAR_RANGE_S));
}

export function projectDelta(schema: LiveTelemetrySchemaMessageV1, frame: LiveTelemetryFrameMessageV1): DeltaProjection {
  const sectors = frame.context.sectors;
  if (!sectors) return { state: "waiting" };
  const estimated = sectors.estimatedLap;
  const best = sectors.bestLapTime;
  const reference = sectors.deltaReference ?? "best";
  const referenceValid = isFiniteNumber(estimated) && estimated > 0 && isFiniteNumber(best) && best > 0 && isFiniteNumber(sectors.deltaToBest);
  const deltaS = referenceValid ? sectors.deltaToBest : undefined;
  const current = readSemantic(schema, frame, "timing.current-lap");
  return {
    state: "live",
    deltaS,
    estimatedLapS: referenceValid ? estimated : undefined,
    bestLapS: isFiniteNumber(best) && best > 0 ? best : undefined,
    currentLapS: isFiniteNumber(current) && current >= 0 ? current : undefined,
    reference,
    barFraction: deltaBarFraction(deltaS),
    tone: deltaS === undefined ? "none" : Math.round(deltaS * 1000) === 0 ? "even" : deltaS < 0 ? "ahead" : "behind",
  };
}
