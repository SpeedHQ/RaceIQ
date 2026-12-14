import type { DerivationContext, TelemetryDerivation } from "@raceiq/shared/telemetry/derivations/contracts";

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

export const TELEMETRY_DERIVATION_VERSION = DERIVATION_VERSION;


const RELATIVE_GAP_VERSION = "1.0.0";
const RELATIVE_GAP_ACCEPTED = ["direct", "normalized", "derived"] as const;

interface CompetitorTimingArrays {
  estimated: ArrayLike<unknown>;
  fraction: ArrayLike<unknown>;
  location: ArrayLike<unknown>;
  paceCar: ArrayLike<unknown>;
  classLap: ArrayLike<unknown>;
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
  return { estimated, fraction, location, paceCar, classLap };
}

function isCompetitorOnTrack(arrays: CompetitorTimingArrays, index: number): boolean {
  const surface = arrays.location[index];
  return isFiniteNumber(surface) && surface > 0 && arrays.paceCar[index] !== true
    && isFiniteNumber(arrays.estimated[index]) && isFiniteNumber(arrays.fraction[index]) && (arrays.fraction[index] as number) >= 0;
}

function playerClassLapTime(arrays: CompetitorTimingArrays, player: number | undefined): number | undefined {
  if (player === undefined || !Number.isInteger(player) || player < 0 || player >= arrays.estimated.length) return undefined;
  const lapTime = arrays.classLap[player];
  return isFiniteNumber(lapTime) && lapTime > 0 && isCompetitorOnTrack(arrays, player) ? lapTime : undefined;
}

function fillRelativeGaps(gaps: Array<number | null>, arrays: CompetitorTimingArrays, player: number, lapTime: number): void {
  const playerTime = arrays.estimated[player] as number;
  const playerFraction = arrays.fraction[player] as number;
  for (let index = 0; index < gaps.length; index += 1) {
    if (!isCompetitorOnTrack(arrays, index)) continue;
    let delta = (arrays.estimated[index] as number) - playerTime;
    const lapDelta = (arrays.fraction[index] as number) - playerFraction;
    if (lapDelta > 0.5) delta -= lapTime;
    else if (lapDelta < -0.5) delta += lapTime;
    gaps[index] = delta === 0 ? 0 : -delta;
  }
}

/**
 * Signed seconds from the player to each car along the track, aligned with the
 * other competitor arrays.
 *
 *   delta[i] = estTime[i] - estTime[player]
 *   delta[i] -= classEstLapTime[player]  when lapFraction[i] - lapFraction[player] >  0.5
 *   delta[i] += classEstLapTime[player]  when lapFraction[i] - lapFraction[player] < -0.5
 *   relativeGap[i] = -delta[i]            (negative = car is ahead on track)
 *
 * Entries are null for the pace car, cars not in the world or off track
 * (track-location <= 0), and cars with non-finite inputs. Every entry is null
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
    { semanticId: "race.competitor.is-pace-car", acceptedMappings: RELATIVE_GAP_ACCEPTED, required: true },
    { semanticId: "timing.competitor.class-estimated-lap-time", acceptedMappings: RELATIVE_GAP_ACCEPTED, required: true },
    { semanticId: "identity.player-car-index", acceptedMappings: RELATIVE_GAP_ACCEPTED, required: true },
  ],
  missingDataPolicy: "unavailable",
  deterministic: true,
  codeHash:
    "sha256:140c76bb5e023bae3c7f8fa8103193daa963340fe7d77cb63aabddd708a615d9",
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
  return semanticId === LAP_FRACTION_DERIVATION.output.semanticId
    ? LAP_FRACTION_DERIVATION
    : undefined;
}
