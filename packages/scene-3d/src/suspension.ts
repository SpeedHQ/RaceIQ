import type { SemanticAnalysisFrame } from "./semantic-frame";

/**
 * Convert absolute suspension travel in metres to the normalized 0–1 range
 * used by load-transfer visualizations.
 */
export interface SuspensionTravelRangeMm {
  min: number;
  max: number;
  /** Native travel grows as the wheel extends; normalization flips it so 1 always means compressed. */
  extensionPositive?: true;
}

export const DEFAULT_SUSPENSION_TRAVEL_RANGE_MM: SuspensionTravelRangeMm = { min: 20, max: 80 };

type TravelFrames = readonly Pick<SemanticAnalysisFrame, "values">[];

const observedRanges = new WeakMap<TravelFrames, { length: number; range: SuspensionTravelRangeMm }>();
const heaveProfiles = new WeakMap<TravelFrames, { length: number; profile: SuspensionHeaveProfile | null }>();
const ACC_RANGE_MM = { min: 0, max: 50 };
const IRACING_RANGE_MM = { min: 0, max: 100 };

// AMS2 mSuspensionTravel falls at the front under braking and with speed (downforce).
const travelCompression = (gameId: string): 1 | -1 => gameId === "ams2" ? -1 : 1;

function travelQuad(values: unknown): values is readonly [number, number, number, number] {
  return Array.isArray(values) && values.length >= 4 && Number.isFinite(values[0]) && Number.isFinite(values[1])
    && Number.isFinite(values[2]) && Number.isFinite(values[3]);
}

/** Nearest-rank percentile of an ascending array. */
const percentile = (sorted: Float64Array, fraction: number) => sorted[Math.round(fraction * (sorted.length - 1))]!;

/**
 * Display-only scale shared by every wheel; the lap's 2nd–98th percentile, so one kerb strike
 * does not squeeze ordinary travel into a sliver of the range. Not physical suspension limits.
 */
export function sceneSuspensionRange(frames: TravelFrames, gameId: string): SuspensionTravelRangeMm {
  if (gameId === "acc") return ACC_RANGE_MM;
  if (gameId === "iracing") return IRACING_RANGE_MM;
  const cached = observedRanges.get(frames);
  if (cached?.length === frames.length) return cached.range;
  const travel = new Float64Array(frames.length * 4);
  let count = 0;
  for (const frame of frames) {
    const values = frame.values["suspension.suspension-travel-m"];
    if (!Array.isArray(values)) continue;
    for (let index = 0; index < 4; index++) {
      const value = values[index];
      if (typeof value === "number" && Number.isFinite(value)) travel[count++] = value * 1000;
    }
  }
  const sorted = travel.subarray(0, count).sort();
  const min = count ? percentile(sorted, 0.02) : 0, max = count ? percentile(sorted, 0.98) : 0;
  // Constant recordings stay centered without dividing by zero.
  const range: SuspensionTravelRangeMm = max > min ? { min, max } : { min: min - 0.5, max: max + 0.5 };
  if (travelCompression(gameId) < 0) range.extensionPositive = true;
  observedRanges.set(frames, { length: frames.length, range });
  return range;
}

/** Per-lap travel reference per wheel, in compression-signed metres. */
export interface SuspensionHeaveProfile {
  readonly compression: 1 | -1;
  /** Median compression: the car's usual height, the zero of metric body bounce. */
  readonly medians: readonly [number, number, number, number];
  /** 2nd-percentile compression: the lap's usual full extension. */
  readonly lows: readonly [number, number, number, number];
}

/** Median and 2nd percentile per wheel over the lap's complete four-wheel readings; null when the lap has none. */
export function sceneSuspensionHeaveProfile(frames: TravelFrames, gameId: string): SuspensionHeaveProfile | null {
  const cached = heaveProfiles.get(frames);
  if (cached?.length === frames.length) return cached.profile;
  const compression = travelCompression(gameId);
  const wheels = [0, 1, 2, 3].map(() => new Float64Array(frames.length));
  let count = 0;
  for (const frame of frames) {
    const values = frame.values["suspension.suspension-travel-m"];
    if (!travelQuad(values)) continue;
    for (let index = 0; index < 4; index++) wheels[index]![count] = values[index] * compression;
    count++;
  }
  const sorted = wheels.map(wheel => wheel.subarray(0, count).sort());
  const middle = count >> 1;
  const profile = count ? {
    compression,
    medians: sorted.map(wheel => count % 2 ? wheel[middle]! : (wheel[middle - 1]! + wheel[middle]!) / 2) as [number, number, number, number],
    lows: sorted.map(wheel => percentile(wheel, 0.02)) as [number, number, number, number],
  } : null;
  heaveProfiles.set(frames, { length: frames.length, profile });
  return profile;
}

/**
 * Travel scaled per wheel from the lap's usual full extension to where its bumpstop
 * engages, so 1 means "on the bumpstop". `bumpstopM` is measured on the game's own
 * travel axis. Null when the reading is incomplete or a bumpstop sits at or below
 * that extension, which leaves no range to scale into.
 */
export function normalizeTravelToStops(values: unknown, profile: SuspensionHeaveProfile | null, bumpstopM: readonly number[]): [number, number, number, number] | null {
  if (!profile || !travelQuad(values)) return null;
  const out: number[] = [];
  for (let index = 0; index < 4; index++) {
    const low = profile.lows[index]!, span = bumpstopM[index]! - low;
    if (!(span > 0)) return null;
    out.push(Math.max(0, Math.min(1, (values[index] * profile.compression - low) / span)));
  }
  return out as [number, number, number, number];
}

/**
 * Writes each wheel's compression past its lap median, in metres (positive = more compressed),
 * into `out`. Returns false, leaving `out` untouched, when the reading lacks four finite wheels.
 */
export function suspensionHeave(values: unknown, profile: SuspensionHeaveProfile | null, out: number[]): boolean {
  if (!profile || !travelQuad(values)) return false;
  for (let index = 0; index < 4; index++) out[index] = values[index] * profile.compression - profile.medians[index]!;
  return true;
}

export function normalizeSuspensionTravel(values: readonly unknown[] | null | undefined, range: SuspensionTravelRangeMm = DEFAULT_SUSPENSION_TRAVEL_RANGE_MM): [number, number, number, number] {
  const span = range.max - range.min;
  if (span <= 0 || !values) return [0, 0, 0, 0];
  return [0, 1, 2, 3].map((index) => {
    const value = values[index];
    if (typeof value !== "number" || !Number.isFinite(value)) return 0;
    const travel = Math.max(0, Math.min(1, (value * 1000 - range.min) / span));
    return range.extensionPositive ? 1 - travel : travel;
  }) as [number, number, number, number];
}

/** Display-only suspension-travel balance, not a measurement of wheel load.
 * Positive lateral values point right; positive longitudinal values point rearward.
 */
export function suspensionTravelBias(values: readonly unknown[] | null | undefined): { lateral: number; longitudinal: number } | null {
  if (!values || values.length < 4 || !values.slice(0, 4).every(value => typeof value === "number" && Number.isFinite(value))) return null;
  const [fl, fr, rl, rr] = (values as readonly number[]).slice(0, 4).map(Math.abs);
  const total = fl + fr + rl + rr;
  if (total <= 1e-6) return { lateral: 0, longitudinal: 0 };
  return { lateral: (fr - fl + rr - rl) / total, longitudinal: (rl + rr - fl - fr) / total };
}
