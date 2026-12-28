export type FuelCalculatorRecorded = {
  fuelPerLap: number;
  avgLapTimeMs: number;
  sampleLaps: number;
};

export type FuelCalculatorBaseline = {
  live: boolean;
  carOrdinal: number | null;
  trackOrdinal: number | null;
  recorded: FuelCalculatorRecorded | null;
  unit: "L" | "%" | null;
};

export type FuelCalcInput = {
  mode: "laps" | "time";
  raceLaps: number;
  raceMinutes: number;
  marginLaps: number;
  fuelPerLap: number;
  avgLapTimeMs?: number;
  currentFuel?: number;
  capacity?: number;
};

export type FuelCalcResult = {
  lapsToCover: number;
  fuelNeeded: number;
  fuelToAdd?: number;
  stopsNeeded?: number;
} | null;

function positiveFinite(value: number | undefined): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

export function computeFuelCalc(input: FuelCalcInput): FuelCalcResult {
  if (!positiveFinite(input.fuelPerLap)) return null;
  const margin = Number.isFinite(input.marginLaps) ? Math.max(0, input.marginLaps) : 0;

  let lapsToCover: number;
  if (input.mode === "laps") {
    if (!Number.isFinite(input.raceLaps) || input.raceLaps < 1) return null;
    lapsToCover = input.raceLaps;
  } else {
    if (!Number.isFinite(input.raceMinutes) || input.raceMinutes < 1 || !positiveFinite(input.avgLapTimeMs)) return null;
    lapsToCover = Math.ceil((input.raceMinutes * 60_000) / input.avgLapTimeMs) + 1;
  }

  const fuelNeeded = (lapsToCover + margin) * input.fuelPerLap;
  const result: NonNullable<FuelCalcResult> = { lapsToCover, fuelNeeded };
  if (typeof input.currentFuel === "number" && Number.isFinite(input.currentFuel)) {
    result.fuelToAdd = Math.max(0, fuelNeeded - input.currentFuel);
  }
  if (positiveFinite(input.capacity)) {
    result.stopsNeeded = Math.max(0, Math.ceil(fuelNeeded / input.capacity) - 1);
  }
  return result;
}
