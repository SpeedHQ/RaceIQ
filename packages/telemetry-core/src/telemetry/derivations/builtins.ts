import type { DerivationContext, TelemetryDerivation } from "@raceiq/shared/telemetry/derivations/contracts";
import { isLapTimeOutlier } from "@raceiq/shared/racing/live/clean-lap-average";

const FUEL_PERCENT_DERIVATION_ID = "raceiq.fuel.percent";
const DERIVATION_VERSION = "1.0.1";

const FUEL_PERCENT_DERIVATION: TelemetryDerivation = {
  id: FUEL_PERCENT_DERIVATION_ID,
  version: DERIVATION_VERSION,
  output: {
    semanticId: "fuel.fuel-percent",
    unit: "%",
    valueType: "number",
  },
  inputs: [
    {
      semanticId: "fuel.fuel",
      acceptedMappings: ["direct", "normalized", "derived"],
      required: true,
    },
    {
      semanticId: "fuel.fuel-capacity",
      acceptedMappings: ["direct", "normalized", "derived"],
      required: false,
    },
  ],
  missingDataPolicy: "unavailable",
  deterministic: true,
  codeHash:
    "sha256:1dd0d346102061451ba8e3d0329cfc70561ce97b20c245540dda65647830660b",
  evaluate(context) {
    const fuel = context.number("fuel.fuel");
    if (fuel === undefined || !Number.isFinite(fuel)) {
      return context.unavailable("fuel.fuel unavailable");
    }

    const capacity = context.number("fuel.fuel-capacity");
    if (capacity === undefined || !Number.isFinite(capacity) || capacity === 0) {
      return context.unavailable("fuel.fuel-capacity unavailable");
    }

    return context.value((fuel / capacity) * 100);
  },
};

const LAP_FRACTION_DERIVATION: TelemetryDerivation = {
  id: "raceiq.timing.lap-fraction",
  version: DERIVATION_VERSION,
  output: {
    semanticId: "timing.lap-fraction",
    unit: "fraction",
    valueType: "number",
  },
  inputs: [
    {
      semanticId: "timing.distance-traveled",
      acceptedMappings: ["direct", "normalized", "derived"],
      required: true,
    },
    {
      semanticId: "timing.track-length",
      acceptedMappings: ["direct", "normalized", "derived"],
      required: true,
    },
  ],
  missingDataPolicy: "unavailable",
  deterministic: true,
  codeHash:
    "sha256:b87b5facb5baa314354c3a05f841ded88a95bb22e6e0746a9dbe7ce3e1c62065",
  evaluate(context) {
    const distance = context.number("timing.distance-traveled");
    const trackLength = context.number("timing.track-length");
    if (
      distance === undefined ||
      trackLength === undefined ||
      trackLength <= 0
    ) {
      return context.unavailable("Lap distance or track length unavailable");
    }
    const ratio = distance / trackLength;
    return context.value(
      Math.max(0, Math.min(1, ratio <= 1 ? ratio : ratio % 1)),
    );
  },
};

const FUEL_PER_LAP_ACCEPTED = ["direct", "normalized", "derived"] as const;
const FUEL_PER_LAP_WINDOW = 5;

function appendCapped(values: number[], value: number, cap: number): void {
  values.push(value);
  if (values.length > cap) values.shift();
}

/**
 * Litres used per lap: mean of the last five clean laps, measured as the drop
 * in remaining fuel between lap-number crossings. Laps that gained fuel
 * (refuelled) or ran over twice the typical lap time (formation, safety car,
 * pit) are excluded. Unavailable until one clean lap completes.
 *
 * Stateful across frames, so every compiled resolver gets its own instance.
 */
function createFuelUsageTracker(): (fuel: number, lap: number, currentLap: number | undefined) => number | undefined {
  const fuelUsed: number[] = [];
  const lapTimes: number[] = [];
  let lastLap: number | undefined;
  let fuelAtLapStart: number | undefined;
  let lastCurrentLap: number | undefined;
  const recordCompletedLap = (used: number): void => {
    const lapTime = lastCurrentLap;
    const slowLap = lapTime !== undefined && isLapTimeOutlier(lapTimes, lapTime);
    if (used > 0 && !slowLap) appendCapped(fuelUsed, used, 50);
    if (lapTime !== undefined && lapTime > 10) appendCapped(lapTimes, lapTime, 20);
  };
  return (fuel, lap, currentLap) => {
    if (lastLap !== undefined && lap < lastLap) {
      fuelUsed.length = 0;
      lapTimes.length = 0;
    }
    if (lastLap !== undefined && fuelAtLapStart !== undefined && lap === lastLap + 1) recordCompletedLap(fuelAtLapStart - fuel);
    if (lap !== lastLap) {
      lastLap = lap;
      fuelAtLapStart = fuel;
    }
    lastCurrentLap = currentLap !== undefined && Number.isFinite(currentLap) ? currentLap : undefined;
    if (fuelUsed.length === 0) return undefined;
    const recent = fuelUsed.slice(-FUEL_PER_LAP_WINDOW);
    return recent.reduce((sum, value) => sum + value, 0) / recent.length;
  };
}

function createFuelPerLapDerivation(): TelemetryDerivation {
  const usagePerLap = createFuelUsageTracker();
  return {
    id: "raceiq.fuel.fuel-per-lap",
    version: "1.0.0",
    output: { semanticId: "fuel.fuel-per-lap", unit: "L", valueType: "number" },
    inputs: [
      { semanticId: "fuel.remaining-volume", acceptedMappings: FUEL_PER_LAP_ACCEPTED, required: true },
      { semanticId: "timing.lap-number", acceptedMappings: FUEL_PER_LAP_ACCEPTED, required: true },
      { semanticId: "timing.current-lap", acceptedMappings: FUEL_PER_LAP_ACCEPTED, required: false },
    ],
    window: { samples: FUEL_PER_LAP_WINDOW, alignment: "event-time" },
    missingDataPolicy: "unavailable",
    deterministic: true,
    codeHash: "sha256:04dbf9bd0915281c94c9890e3bacfeaa5409c117f2b11b79cbda5a2677f017af",
    evaluate(context) {
      const fuel = context.number("fuel.remaining-volume");
      const lap = context.number("timing.lap-number");
      if (fuel === undefined || lap === undefined || !Number.isFinite(fuel) || !Number.isFinite(lap)) {
        return context.unavailable("Fuel volume or lap number unavailable");
      }
      const perLap = usagePerLap(fuel, lap, context.number("timing.current-lap"));
      return perLap === undefined ? context.unavailable("No clean lap completed") : context.value(perLap);
    },
  };
}

/**
 * Laps of fuel left for sims that report only a fuel fraction: current fuel
 * percentage divided by the mean percentage used across the last five clean
 * laps (same lap filtering as fuel per lap). Unavailable until one clean lap
 * completes.
 */
function createFuelLapsRemainingDerivation(): TelemetryDerivation {
  const usagePerLap = createFuelUsageTracker();
  return {
    id: "raceiq.fuel.laps-remaining",
    version: "1.0.0",
    output: { semanticId: "fuel.laps-remaining", unit: "count", valueType: "number" },
    inputs: [
      { semanticId: "fuel.fuel-percent", acceptedMappings: FUEL_PER_LAP_ACCEPTED, required: true },
      { semanticId: "timing.lap-number", acceptedMappings: FUEL_PER_LAP_ACCEPTED, required: true },
      { semanticId: "timing.current-lap", acceptedMappings: FUEL_PER_LAP_ACCEPTED, required: false },
    ],
    window: { samples: FUEL_PER_LAP_WINDOW, alignment: "event-time" },
    missingDataPolicy: "unavailable",
    deterministic: true,
    codeHash: "sha256:3bae6177748e9213c06545168cbfb0f3dff5b8780b0ea5cb8d73830e34584f4f",
    evaluate(context) {
      const percent = context.number("fuel.fuel-percent");
      const lap = context.number("timing.lap-number");
      if (percent === undefined || lap === undefined || !Number.isFinite(percent) || !Number.isFinite(lap)) {
        return context.unavailable("Fuel percentage or lap number unavailable");
      }
      const perLap = usagePerLap(percent, lap, context.number("timing.current-lap"));
      return perLap === undefined ? context.unavailable("No clean lap completed") : context.value(Math.max(0, percent) / perLap);
    },
  };
}

export const TELEMETRY_DERIVATION_VERSION = DERIVATION_VERSION;


const RELATIVE_GAP_VERSION = "1.1.0";
const RELATIVE_GAP_ACCEPTED = ["direct", "normalized", "derived"] as const;

interface CompetitorTimingArrays {
  estimated: ArrayLike<unknown>;
  fraction: ArrayLike<unknown>;
  location: ArrayLike<unknown>;
  paceCar: ArrayLike<unknown>;
  classLap: ArrayLike<unknown>;
  rosterCars: ArrayLike<unknown> | undefined;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function readCompetitorTimingArrays(context: DerivationContext): CompetitorTimingArrays | null {
  const estimated = context.array("timing.competitor.estimated-time");
  const fraction = context.array("timing.competitor.lap-fraction");
  const location = context.array("race.competitor.track-location");
  const paceCar = context.array("race.competitor.is-pace-car");
  const classLap = context.array("timing.competitor.class-estimated-lap-time");
  if (!estimated || !fraction || !location || !paceCar || !classLap) return null;
  // Named locations follow the driver roster; numeric ones, like every other array here, are indexed by car.
  const rosterCars = typeof location[0] === "string" ? context.array("race.competitor.car-index") : undefined;
  if (typeof location[0] === "string" && !rosterCars) return null;
  return { estimated, fraction, location, paceCar, classLap, rosterCars };
}

function isOnTrackSurface(location: unknown): boolean {
  return typeof location === "string" ? location !== "not-in-world" && location !== "off-track" : isFiniteNumber(location) && location > 0;
}

function rowOfCar(arrays: CompetitorTimingArrays, car: number): number {
  if (!arrays.rosterCars) return car;
  for (let row = 0; row < arrays.rosterCars.length; row += 1) if (arrays.rosterCars[row] === car) return row;
  return -1;
}

function isCompetitorOnTrack(arrays: CompetitorTimingArrays, car: number, row: number): boolean {
  return isOnTrackSurface(arrays.location[row]) && arrays.paceCar[car] !== true
    && isFiniteNumber(arrays.estimated[car]) && isFiniteNumber(arrays.fraction[car]) && (arrays.fraction[car] as number) >= 0;
}

function playerClassLapTime(arrays: CompetitorTimingArrays, player: number | undefined): number | undefined {
  if (player === undefined || !Number.isInteger(player) || player < 0 || player >= arrays.estimated.length) return undefined;
  const lapTime = arrays.classLap[player];
  return isFiniteNumber(lapTime) && lapTime > 0 && isCompetitorOnTrack(arrays, player, rowOfCar(arrays, player)) ? lapTime : undefined;
}

function fillRelativeGaps(gaps: Array<number | null>, arrays: CompetitorTimingArrays, player: number, lapTime: number): void {
  const playerTime = arrays.estimated[player] as number;
  const playerFraction = arrays.fraction[player] as number;
  for (let row = 0; row < arrays.location.length; row += 1) {
    const car = (arrays.rosterCars ? arrays.rosterCars[row] : row) as number;
    if (!isCompetitorOnTrack(arrays, car, row)) continue;
    let delta = (arrays.estimated[car] as number) - playerTime;
    const lapDelta = (arrays.fraction[car] as number) - playerFraction;
    if (lapDelta > 0.5) delta -= lapTime;
    else if (lapDelta < -0.5) delta += lapTime;
    gaps[car] = delta === 0 ? 0 : -delta;
  }
}

/**
 * Signed seconds from the player to each car along the track, indexed by car.
 *
 *   delta[i] = estTime[i] - estTime[player]
 *   delta[i] -= classEstLapTime[player]  when lapFraction[i] - lapFraction[player] >  0.5
 *   delta[i] += classEstLapTime[player]  when lapFraction[i] - lapFraction[player] < -0.5
 *   relativeGap[i] = -delta[i]            (negative = car is ahead on track)
 *
 * Entries are null for the pace car, cars not in the world or off track, and
 * cars with non-finite inputs. Every entry is null
 * when the player entry cannot be resolved. Other-class est times are taken as
 * the sim reports them; only the player's class lap time wraps the lap boundary.
 */
const RELATIVE_GAP_DERIVATION: TelemetryDerivation = {
  id: "raceiq.timing.competitor.relative-gap",
  version: RELATIVE_GAP_VERSION,
  output: {
    semanticId: "timing.competitor.relative-gap",
    unit: "s",
    valueType: "number",
  },
  inputs: [
    { semanticId: "timing.competitor.estimated-time", acceptedMappings: RELATIVE_GAP_ACCEPTED, required: true },
    { semanticId: "timing.competitor.lap-fraction", acceptedMappings: RELATIVE_GAP_ACCEPTED, required: true },
    { semanticId: "race.competitor.track-location", acceptedMappings: RELATIVE_GAP_ACCEPTED, required: true },
    { semanticId: "race.competitor.car-index", acceptedMappings: RELATIVE_GAP_ACCEPTED, required: false },
    { semanticId: "race.competitor.is-pace-car", acceptedMappings: RELATIVE_GAP_ACCEPTED, required: true },
    { semanticId: "timing.competitor.class-estimated-lap-time", acceptedMappings: RELATIVE_GAP_ACCEPTED, required: true },
    { semanticId: "identity.player-car-index", acceptedMappings: RELATIVE_GAP_ACCEPTED, required: true },
  ],
  missingDataPolicy: "unavailable",
  deterministic: true,
  codeHash:
    "sha256:c98e2b8307430165740a538926603af39133c3099d0f87201ef0cdc6af163ba0",
  evaluate(context) {
    const arrays = readCompetitorTimingArrays(context);
    const player = context.number("identity.player-car-index");
    if (!arrays) return context.unavailable("Competitor arrays unavailable");

    const gaps: Array<number | null> = new Array(arrays.estimated.length).fill(null);
    const lapTime = playerClassLapTime(arrays, player);
    if (player !== undefined && lapTime !== undefined) fillRelativeGaps(gaps, arrays, player, lapTime);
    return context.value(gaps);
  },
};

export function getBuiltinTelemetryDerivation(
  semanticId: string,
): TelemetryDerivation | undefined {
  if (semanticId === FUEL_PERCENT_DERIVATION.output.semanticId) {
    return FUEL_PERCENT_DERIVATION;
  }
  if (semanticId === RELATIVE_GAP_DERIVATION.output.semanticId) {
    return RELATIVE_GAP_DERIVATION;
  }
  if (semanticId === "fuel.fuel-per-lap") return createFuelPerLapDerivation();
  if (semanticId === "fuel.laps-remaining") return createFuelLapsRemainingDerivation();
  return semanticId === LAP_FRACTION_DERIVATION.output.semanticId
    ? LAP_FRACTION_DERIVATION
    : undefined;
}
