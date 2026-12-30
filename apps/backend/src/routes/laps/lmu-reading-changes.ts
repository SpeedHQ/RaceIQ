import { isDeepStrictEqual } from "node:util";
import { encodeLmuObservation, type LmuObservationWire } from "@raceiq/shared/telemetry/lmu-context";
import type { LmuSupplementalObservation } from "@raceiq/shared/telemetry/lmu-supplemental";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";

/** A reading holds from `packetIndex` until its next entry. `reading` is null once LMU stops reporting it. */
interface LmuReadingChange {
  packetIndex: number;
  semanticId: string;
  reading: LmuObservationWire | null;
}

/** LMU is polled repeatedly, so acquisition times and provenance move while the reading itself stays the same. */
function sameReading(a: LmuSupplementalObservation, b: LmuSupplementalObservation): boolean {
  if (a === b) return true;
  const { provenance: _a, ...before } = a.observation;
  const { provenance: _b, ...after } = b.observation;
  return a.sessionKey === b.sessionKey && a.vehicleId === b.vehicleId && isDeepStrictEqual(before, after);
}

export function lmuReadingChanges(telemetry: readonly Pick<TelemetryPacket, "lmuContext">[]): LmuReadingChange[] {
  const changes: LmuReadingChange[] = [];
  const current = new Map<string, LmuSupplementalObservation>();
  let previous: readonly LmuSupplementalObservation[] | undefined;
  for (const [packetIndex, { lmuContext }] of telemetry.entries()) {
    const readings = lmuContext?.supplemental ?? [];
    if (readings === previous) continue;
    previous = readings;
    const reported = new Set(readings.map(({ semanticId }) => semanticId));
    for (const semanticId of current.keys()) {
      if (reported.has(semanticId)) continue;
      current.delete(semanticId);
      changes.push({ packetIndex, semanticId, reading: null });
    }
    for (const reading of readings) {
      const known = current.get(reading.semanticId);
      if (known && sameReading(known, reading)) continue;
      current.set(reading.semanticId, reading);
      changes.push({ packetIndex, semanticId: reading.semanticId, reading: encodeLmuObservation(reading) });
    }
  }
  return changes;
}
