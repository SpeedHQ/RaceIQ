import type { LiveTelemetryFrameMessageV1 } from "@raceiq/shared/telemetry/live/contracts";
import type { LiveTelemetryView } from "@raceiq/frontend-pure/live-telemetry-view";
import { isFiniteNumber, isPositiveInteger } from "./timing-common";

export type PitProjection =
  | { state: "waiting" }
  | {
    state: "live";
    pitInLaps: number | undefined;
    /** Lap on which the stop falls; omitted when the game reports no current lap. */
    pitLap: number | undefined;
    fuelLaps: number | undefined;
    tireLaps: number | undefined;
    limitedBy: "fuel" | "tires" | undefined;
  };

const nonNegative = (value: number | null | undefined): number | undefined => isFiniteNumber(value) && value >= 0 ? value : undefined;

export function projectPit(frame: LiveTelemetryFrameMessageV1, view: LiveTelemetryView | null): PitProjection {
  const pit = frame.context.pit;
  if (!pit) return { state: "waiting" };
  const pitInLaps = nonNegative(pit.pitInLaps);
  const fuelLaps = nonNegative(pit.fuelLapsRemaining);
  const tireLaps = nonNegative(pit.tireLapsToBad);
  if (pitInLaps === undefined && fuelLaps === undefined && tireLaps === undefined) return { state: "waiting" };
  const lapNumber = view?.timing.lapNumber;
  return {
    state: "live",
    pitInLaps,
    pitLap: pitInLaps !== undefined && isPositiveInteger(lapNumber) ? lapNumber + Math.ceil(pitInLaps) : undefined,
    fuelLaps,
    tireLaps,
    limitedBy: pit.limitedBy ?? undefined,
  };
}
