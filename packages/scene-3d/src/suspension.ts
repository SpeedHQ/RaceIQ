import type { GameId } from "@raceiq/shared/games/ids";
import { getGame } from "@raceiq/shared/games/registry";
import type { SuspensionTravelRangeMm } from "@raceiq/shared/games/types";
import type { SuspensionCorners } from "@raceiq/shared/telemetry/suspension-idle";
import type { SemanticAnalysisFrame } from "./semantic-frame";

type TravelFrames = readonly Pick<SemanticAnalysisFrame, "values">[];

const heaveProfiles = new WeakMap<TravelFrames, { length: number; profile: SuspensionHeaveProfile | null }>();

export function isTravelQuad(values: unknown): values is readonly [number, number, number, number] {
  return Array.isArray(values) && values.length >= 4 && Number.isFinite(values[0]) && Number.isFinite(values[1])
    && Number.isFinite(values[2]) && Number.isFinite(values[3]);
}

/** Mean of the four wheels' heave, (FL+FR+RL+RR)/4. */
export const meanHeave = (heave: readonly number[]): number => (heave[0]! + heave[1]! + heave[2]! + heave[3]!) / 4;

/** Front-minus-rear heave, (FL+FR−RL−RR)/2. */
export const frontRearHeave = (heave: readonly number[]): number => (heave[0]! + heave[1]! - heave[2]! - heave[3]!) / 2;

/** Left-minus-right heave, (FL+RL−FR−RR)/2. */
export const leftRightHeave = (heave: readonly number[]): number => (heave[0]! + heave[2]! - heave[1]! - heave[3]!) / 2;

/** Nearest-rank percentile of an ascending array. */
const percentile = (sorted: Float64Array, fraction: number) => sorted[Math.round(fraction * (sorted.length - 1))]!;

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
  // Extension-positive games (AMS2) report travel that shrinks as the wheel compresses.
  const compression: 1 | -1 = getGame(gameId as GameId).suspensionTravelRangeMm.extensionPositive ? -1 : 1;
  const wheels = [0, 1, 2, 3].map(() => new Float64Array(frames.length));
  let count = 0;
  for (const frame of frames) {
    const values = frame.values["suspension.suspension-travel-m"];
    if (!isTravelQuad(values)) continue;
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
  if (!profile || !isTravelQuad(values)) return null;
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
  if (!profile || !isTravelQuad(values)) return false;
  for (let index = 0; index < 4; index++) out[index] = values[index] * profile.compression - profile.medians[index]!;
  return true;
}

/** Color thresholds in percent of travel, one set per corner: FL, FR, RL, RR. */
export type SuspensionThresholds = readonly [readonly number[], readonly number[], readonly number[], readonly number[]];

/** Travel in percent that a car parked at mid-scale has; the static thresholds are placed around it. */
const STATIC_REST = 50;
/** A parked corner stays green for at least this much travel, in percent, to either side. */
const REST_TOLERANCE = 5;

/** Moves the thresholds to a corner's own parked height, squeezing them where the scale ends close to it. */
function thresholdsAroundRest(thresholds: readonly number[], restNorm: number): readonly number[] {
  const rest = restNorm * 100;
  const compressionRoom = Math.min(1, (100 - rest) / (100 - STATIC_REST));
  const extensionRoom = Math.min(1, rest / STATIC_REST);
  let previous = -Infinity;
  return thresholds.map((threshold) => {
    const offset = threshold - STATIC_REST;
    const moved = offset < 0
      ? Math.min(rest + offset * extensionRoom, rest - REST_TOLERANCE)
      : Math.max(rest + offset * compressionRoom, rest + REST_TOLERANCE);
    previous = Math.max(previous, moved);
    return previous;
  });
}

/** Per-corner color thresholds. Without a parked height every corner keeps the game's static thresholds. */
export function suspensionCornerThresholds(thresholds: readonly number[], restNorm: SuspensionCorners | null | undefined): SuspensionThresholds {
  if (!restNorm) return [thresholds, thresholds, thresholds, thresholds];
  const [fl, fr, rl, rr] = restNorm;
  return [thresholdsAroundRest(thresholds, fl), thresholdsAroundRest(thresholds, fr), thresholdsAroundRest(thresholds, rl), thresholdsAroundRest(thresholds, rr)];
}

export function normalizeSuspensionTravel(values: readonly unknown[] | null | undefined, range: SuspensionTravelRangeMm): [number, number, number, number] {
  const span = range.max - range.min;
  if (span <= 0 || !values) return [0, 0, 0, 0];
  return [0, 1, 2, 3].map((index) => {
    const value = values[index];
    if (typeof value !== "number" || !Number.isFinite(value)) return 0;
    const travel = Math.max(0, Math.min(1, (value * 1000 - range.min) / span));
    return range.extensionPositive ? 1 - travel : travel;
  }) as [number, number, number, number];
}

/** Display-only balance from extension-positive travel (AMS2), not a measurement of wheel load.
 * Compressed corners carry the load, so the bias points at the side with less travel.
 * Positive lateral values point right; positive longitudinal values point rearward.
 */
export function suspensionTravelBias(values: readonly unknown[] | null | undefined): { lateral: number; longitudinal: number } | null {
  if (!values || values.length < 4 || !values.slice(0, 4).every(value => typeof value === "number" && Number.isFinite(value))) return null;
  const [fl, fr, rl, rr] = (values as readonly number[]).slice(0, 4).map(Math.abs);
  const total = fl + fr + rl + rr;
  if (total <= 1e-6) return { lateral: 0, longitudinal: 0 };
  return { lateral: (fl - fr + rl - rr) / total, longitudinal: (fl + fr - rl - rr) / total };
}
