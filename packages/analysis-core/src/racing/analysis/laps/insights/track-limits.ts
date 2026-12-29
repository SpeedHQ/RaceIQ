import type { NamedSegment } from "@raceiq/shared/racing/tracks/named-segments";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { medianCarOutside, trackExcursions, wheelsOutside, type TrackExcursion } from "../track-excursions";
import type { InsightAccumulator } from "./accumulator";
import { appendInsights, INSIGHT_ORDER, type LapInsight, type OrderedInsight, type TrackBoundaryReference } from "./types";

/** Median car distance outside the corridor beyond which the boundaries cannot belong to this lap. */
const MISALIGNED_METRES = 8;

const UNAVAILABLE_REASON: Record<Extract<TrackBoundaryReference, { source: "unavailable" }>["reason"], string> = {
  "unverified-game": "Track boundaries not verified for this game",
  "missing-track-identity": "Track boundaries unavailable",
  "missing-track-data": "Track boundaries unavailable",
};

interface TrackLimitsScan extends InsightAccumulator {
  unavailableReason?: string;
}

function lapFraction(telemetry: readonly TelemetryPacket[], frame: number): number | null {
  const first = telemetry[0]?.DistanceTraveled;
  const last = telemetry[telemetry.length - 1]?.DistanceTraveled;
  const distance = telemetry[frame]?.DistanceTraveled;
  if (![first, last, distance].every(Number.isFinite) || !(last > first)) return null;
  return (distance - first) / (last - first);
}

/** Name the section a frame falls in from curated segment fractions of lap distance, preferring corners. */
function sectionAt(telemetry: readonly TelemetryPacket[], segments: readonly NamedSegment[], frame: number): string | null {
  const fraction = lapFraction(telemetry, frame);
  if (fraction === null) return null;
  const named = segments.filter((segment) => segment.name && fraction >= segment.startFrac && fraction <= segment.endFrac);
  return (named.find((segment) => segment.type === "corner") ?? named[0])?.name ?? null;
}

export function createTrackLimitsScan(
  telemetry: readonly TelemetryPacket[],
  boundaries: TrackBoundaryReference | undefined,
  segments: readonly NamedSegment[] = [],
): TrackLimitsScan {
  const dt = new Array<number>(telemetry.length).fill(0);
  if (!boundaries || boundaries.source === "unavailable") {
    return {
      unavailableReason: UNAVAILABLE_REASON[boundaries?.reason ?? "missing-track-data"],
      observe() {},
      finish: () => [],
    };
  }
  const wheels = wheelsOutside(telemetry, boundaries.corridor);
  if (medianCarOutside(wheels) > MISALIGNED_METRES) {
    return { unavailableReason: "Track boundaries do not align with this lap", observe() {}, finish: () => [] };
  }

  const describe = (excursions: readonly TrackExcursion[]) => excursions.map(({ start, end }) => {
    let seconds = 0;
    for (let i = start; i <= end; i++) seconds += dt[i];
    const section = sectionAt(telemetry, segments, Math.round((start + end) / 2));
    return `${section ?? `${Math.round((start / Math.max(1, telemetry.length - 1)) * 100)}% into the lap`} (${seconds.toFixed(1)}s)`;
  }).join(", ");

  const nativeDrop = (start: number, end: number) => {
    for (let i = Math.max(1, start); i <= end; i++) {
      if (telemetry[i].acc?.isValidLap === false && telemetry[i - 1].acc?.isValidLap === true) return true;
    }
    return false;
  };

  const insight = (id: string, label: string, severity: LapInsight["severity"], detail: string, events: readonly TrackExcursion[]): LapInsight => ({
    id, category: "driving", severity, label, detail,
    occurrencePackets: events.map(({ start }) => start),
    frameIndices: events.map(({ start, end }) => Math.round((start + end) / 2)),
    evidenceSource: events.some(({ start, end }) => nativeDrop(start, end)) ? "native" : "inferred",
  });

  return {
    observe(index, seconds) {
      dt[index] = seconds;
    },
    finish() {
      const excursions = trackExcursions(wheels, dt);
      // The game's own track-limit flag outranks the footprint estimate, which can miss a wheel.
      const fourWheels = excursions.filter((excursion) => excursion.maxWheelsOut === 4 || nativeDrop(excursion.start, excursion.end));
      const partial = excursions.filter((excursion) => !fourWheels.includes(excursion) && excursion.maxWheelsOut >= 2);
      const results: OrderedInsight[] = [];
      if (fourWheels.length) {
        appendInsights(results, INSIGHT_ORDER.wheelsOffTrack, insight("driving-wheels-off-track", "Wheels Off Track", "warning",
          `The car left the track ${fourWheels.length} time${fourWheels.length === 1 ? "" : "s"}: ${describe(fourWheels)}. Most games invalidate the lap for this.`,
          fourWheels));
      }
      if (partial.length) {
        appendInsights(results, INSIGHT_ORDER.wheelsOffTrack, insight("driving-wheels-off-track-partial", "Wheels Over The Edge", "info",
          `Two or three wheels went beyond the track edge ${partial.length} time${partial.length === 1 ? "" : "s"}: ${describe(partial)}. Legal, but grass and kerbs cost grip.`,
          partial));
      }
      return results;
    },
  };
}
