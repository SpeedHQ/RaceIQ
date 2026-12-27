import type { PitStopMeasurement } from "@raceiq/shared/racing/strategy/race-time-strategy";

export interface MeasurePitStopInput {
  inLapSeconds: number | null | undefined;
  outLapSeconds: number | null | undefined;
  cleanStintLapSeconds: readonly number[];
  paceModelLapSeconds?: number | null;
  stationarySeconds?: number;
  stationaryIn?: "in-lap" | "out-lap";
}

export function median(values: readonly number[]): number | null {
  const sorted = values.filter((value) => Number.isFinite(value)).sort((a, b) => a - b);
  if (sorted.length === 0) return null;
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}

function positive(value: number | null | undefined): value is number {
  return value != null && Number.isFinite(value) && value > 0;
}

export function measurePitStop(input: MeasurePitStopInput): PitStopMeasurement | null {
  if (!positive(input.inLapSeconds) || !positive(input.outLapSeconds)) return null;
  const clean = input.cleanStintLapSeconds.filter(positive);
  const pace = positive(input.paceModelLapSeconds) ? input.paceModelLapSeconds : null;
  const reference = clean.length >= 3 ? median(clean) : pace;
  if (reference == null) return null;
  const referenceSource: PitStopMeasurement["referenceSource"] = clean.length >= 3 ? "stint-median" : "pace-model";
  const stationarySeconds = Number.isFinite(input.stationarySeconds) ? Math.max(0, input.stationarySeconds ?? 0) : 0;
  const inLapLossSeconds = input.inLapSeconds - reference;
  const outLapLossSeconds = input.outLapSeconds - reference;
  return {
    referenceLapSeconds: reference,
    referenceSource,
    inLapSeconds: input.inLapSeconds,
    outLapSeconds: input.outLapSeconds,
    inLapLossSeconds,
    outLapLossSeconds,
    stationarySeconds,
    stationaryIn: input.stationaryIn ?? "in-lap",
    totalLossSeconds: inLapLossSeconds + outLapLossSeconds,
  };
}
