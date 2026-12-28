import type { AnalysisTelemetryMetric } from "@raceiq/shared/games/types";
import type { GameId } from "@raceiq/shared/games/ids";
import { getGame } from "@raceiq/shared/games/registry";
import { resolveAnalysisTelemetry } from "@raceiq/shared/racing/analysis/telemetry-capabilities";
import { resolveBalance } from "@raceiq/analysis-core/racing/analysis/metric-values";
import type { SpectateLap, SpectateSample, SpectateSegment } from "@raceiq/lap-replay-contracts";
import { segmentDisplayNames } from "@raceiq/shared/racing/tracks/segment-label";

export const G = 9.80665;
export const PEDAL_SCALE = 255;
const PEDAL_ON = 0.1 * PEDAL_SCALE;
export const PEDAL_OFF = 0.05 * PEDAL_SCALE;
const FULL_THROTTLE = 0.95 * PEDAL_SCALE;
// Below walking-pace speeds the car is stopped or in the pit lane, so lifting is not coasting.
export const COAST_MIN_SPEED = 9;
export const CORNERING_G = 0.3;
const SLIP_EVENT_RATIO = 0.15;
const APEX_SPEED_BAND = 1.05;
const EARLY_SHIFT_FRACTION = 0.9;
const LIMITER_FRACTION = 0.99;
const DELTA_RATE_WINDOW_M = 100;

/** AMS2 omits tire slip angles, so replay balance uses yaw rate from native speed, lateral acceleration and yaw rate. */
export const AMS2_BALANCE_METRIC = {
  source: "derived",
  confidence: "high",
  binding: { kind: "derived", derivation: "physical-balance-v1", requires: ["motion.speed", "motion.acceleration-x", "motion.angular-velocity-y"] },
} satisfies AnalysisTelemetryMetric;

/** `start`/`end` are lap distances in metres; `end < start` wraps across the line. */
export interface AnalyticsWindow { name: string; start: number; end: number; length: number }

export interface WindowStats {
  /** Seconds spent inside the window over continuous recorded runs. */
  time: number | null;
  /** Peak combined g and mean share of the lap's peak while cornering. */
  grip: { peakG: number; usage: number } | null;
  /** Brake point in metres from window start, peak pedal (0–1), seconds from peak pedal to release. */
  braking: { point: number; peak: number; release: number } | null;
  /** Seconds from minimum speed to full throttle, and share of window time on partial throttle. */
  throttle: { pickup: number | null; partial: number } | null;
  /** Minimum speed (m/s) and its position in metres from window start. */
  apex: { speed: number; at: number } | null;
  /** Seconds before, around and after the minimum-speed band. */
  phases: { entry: number; mid: number; exit: number } | null;
  coasting: { time: number; distance: number } | null;
  /** Upshift engine speed as a share of the recorded maximum. */
  shifts: { count: number; meanFraction: number | null; early: number; limiter: number } | null;
  /** Share of cornering samples per balance state. */
  balance: { understeer: number; neutral: number; oversteer: number } | null;
  slip: { lockups: number; wheelspin: number; brakeBias: number | null } | null;
  /** Joules over the window; store is the recorded battery energy at entry and exit. */
  ers: { deployed: number | null; harvested: number | null; storeStart: number | null; storeEnd: number | null } | null;
  /** Mean surface temperature per axle and mean inner − outer spread, °C. */
  tires: { front: number | null; rear: number | null; frontSpread: number | null; rearSpread: number | null } | null;
}

export interface LapAnalytics { windows: readonly AnalyticsWindow[]; stats: readonly WindowStats[] }

const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
export const scalar = (sample: SpectateSample, id: string): number | null => {
  const value = sample.values[id];
  return finite(value) ? value : null;
};
export const wheels = (sample: SpectateSample, id: string): readonly [number, number, number, number] | null => {
  const value = sample.values[id];
  return Array.isArray(value) && value.length >= 4 && value.slice(0, 4).every(finite) ? value as unknown as [number, number, number, number] : null;
};
const mean = (values: readonly number[]) => values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;

// Envelope reference ignores the top 2% so kerb and contact spikes do not define the lap's grip limit.
const ENVELOPE_PERCENTILE = 0.98;

/** Offset from replay progress to circuit distance, matching the circuit overview's section placement. */
export function lapDistanceOrigin(lap: SpectateLap): number {
  if (!lap.trackLengthM) return 0;
  const sample = lap.samples.find((item) => Number.isFinite(item.distance) && finite(item.values["timing.distance-traveled"]));
  return sample ? Number(sample.values["timing.distance-traveled"]) - sample.distance : 0;
}

export function analyticsWindows(length: number | null | undefined, segments: readonly SpectateSegment[]): AnalyticsWindow[] {
  const valid = segments.filter(({ startFrac, endFrac }) => startFrac >= 0 && startFrac <= 1 && endFrac >= 0 && endFrac <= 1);
  if (!finite(length) || length <= 0 || !valid.length) return [{ name: "", start: -Infinity, end: Infinity, length: Infinity }];
  const names = segmentDisplayNames(valid);
  return valid.map(({ startFrac, endFrac }, index) => ({ name: names[index]!, start: startFrac * length, end: endFrac * length, length }));
}

export function contains(window: AnalyticsWindow, distance: number): boolean {
  return window.end < window.start ? distance >= window.start || distance < window.end : distance >= window.start && distance < window.end;
}


/** Per-step durations; steps crossing a recording gap contribute nothing. */
function steps(samples: readonly SpectateSample[]): number[] {
  return samples.map((sample, index) => {
    const next = samples[index + 1];
    return next && next.run === sample.run && next.time > sample.time ? next.time - sample.time : 0;
  });
}

function sumWhere(durations: readonly number[], keep: (index: number) => boolean): number {
  let total = 0;
  for (let index = 0; index < durations.length; index++) if (keep(index)) total += durations[index]!;
  return total;
}

export function combinedG(sample: SpectateSample): number | null {
  const x = scalar(sample, "motion.acceleration-x"), z = scalar(sample, "motion.acceleration-z");
  return x === null || z === null ? null : Math.hypot(x, z) / G;
}

function countRuns(flags: readonly boolean[], samples: readonly SpectateSample[]): number {
  let count = 0;
  for (let index = 0; index < flags.length; index++) {
    if (flags[index] && !(index > 0 && flags[index - 1] && samples[index - 1]!.run === samples[index]!.run)) count++;
  }
  return count;
}

/** First sample at the lowest recorded speed, or -1. */
export function slowestIndex(speeds: readonly (number | null)[]): number {
  let slowest = -1;
  for (let index = 0; index < speeds.length; index++) {
    const speed = speeds[index] ?? null;
    if (speed !== null && (slowest < 0 || speed < speeds[slowest]!)) slowest = index;
  }
  return slowest;
}

/** The run of samples around the apex within the minimum-speed band. */
export function apexBand(speeds: readonly (number | null)[], apexIndex: number): { start: number; end: number } {
  const limit = speeds[apexIndex]! * APEX_SPEED_BAND;
  const inBand = (index: number) => speeds[index] !== null && speeds[index]! <= limit;
  let start = apexIndex, end = apexIndex;
  while (start > 0 && inBand(start - 1)) start--;
  while (end < speeds.length - 1 && inBand(end + 1)) end++;
  return { start, end };
}

/** The channels several section stats share, one entry per sample. */
interface WindowChannels {
  samples: readonly SpectateSample[];
  durations: readonly number[];
  time: number | null;
  speeds: readonly (number | null)[];
  throttle: readonly (number | null)[];
  brake: readonly (number | null)[];
  gValues: readonly (number | null)[];
  apexIndex: number;
  /** Metres from the window start. */
  relative: (sample: SpectateSample) => number;
}
const recorded = (values: readonly (number | null)[]) => values.some((value) => value !== null);

function gripStats({ gValues }: WindowChannels, lapPeakG: number | null): WindowStats["grip"] {
  const cornering = gValues.filter((value): value is number => value !== null && value >= CORNERING_G);
  const peakG = gValues.reduce<number | null>((peak, value) => value === null ? peak : Math.max(peak ?? 0, value), null);
  return peakG !== null && lapPeakG ? { peakG, usage: (mean(cornering) ?? 0) / lapPeakG } : null;
}

function apexStats({ samples, speeds, apexIndex, relative }: WindowChannels): WindowStats["apex"] {
  return apexIndex >= 0 ? { speed: speeds[apexIndex]!, at: relative(samples[apexIndex]!) } : null;
}

function phaseStats({ durations, time, speeds, apexIndex }: WindowChannels): WindowStats["phases"] {
  if (apexIndex < 0 || time === null) return null;
  const { start, end } = apexBand(speeds, apexIndex);
  return {
    entry: sumWhere(durations, (index) => index < start),
    mid: sumWhere(durations, (index) => index >= start && index < end),
    exit: sumWhere(durations, (index) => index >= end),
  };
}

function brakingStats({ samples, brake, relative }: WindowChannels): WindowStats["braking"] {
  const brakeStart = brake.findIndex((value) => value !== null && value > PEDAL_ON);
  if (brakeStart < 0) return null;
  let peakIndex = brakeStart, releaseIndex = brakeStart;
  for (let index = brakeStart; index < samples.length && brake[index] !== null && brake[index]! > PEDAL_OFF; index++) {
    if (brake[index]! > brake[peakIndex]!) peakIndex = index;
    releaseIndex = index;
  }
  return { point: relative(samples[brakeStart]!), peak: brake[peakIndex]! / PEDAL_SCALE, release: samples[releaseIndex]!.time - samples[peakIndex]!.time };
}

function throttleStats({ samples, durations, time, throttle, apexIndex }: WindowChannels): WindowStats["throttle"] {
  if (!time || !recorded(throttle)) return null;
  const full = apexIndex >= 0 ? throttle.findIndex((value, index) => index >= apexIndex && value !== null && value >= FULL_THROTTLE) : -1;
  return {
    pickup: full >= 0 ? samples[full]!.time - samples[apexIndex]!.time : null,
    partial: sumWhere(durations, (index) => throttle[index] !== null && throttle[index]! > PEDAL_ON && throttle[index]! < FULL_THROTTLE) / time,
  };
}

function coastingStats({ samples, durations, speeds, throttle, brake }: WindowChannels): WindowStats["coasting"] {
  if (!recorded(throttle) || !recorded(brake)) return null;
  const coast = (index: number) => throttle[index] !== null && brake[index] !== null && throttle[index]! < PEDAL_OFF && brake[index]! < PEDAL_OFF && (speeds[index] ?? 0) > COAST_MIN_SPEED;
  let distance = 0;
  for (let index = 0; index < samples.length - 1; index++) if (durations[index]! > 0 && coast(index)) distance += samples[index + 1]!.distance - samples[index]!.distance;
  return { time: sumWhere(durations, coast), distance: Math.max(0, distance) };
}

function isUpshift(previous: SpectateSample, current: SpectateSample): boolean {
  const before = scalar(previous, "inputs.gear"), after = scalar(current, "inputs.gear");
  return previous.run === current.run && before !== null && after !== null && after > before && before >= 1;
}

function shiftStats(samples: readonly SpectateSample[], maxRpm: number | null): WindowStats["shifts"] {
  if (!samples.some((sample) => scalar(sample, "inputs.gear") !== null)) return null;
  const fractions: number[] = [];
  let count = 0;
  for (let index = 1; index < samples.length; index++) {
    const previous = samples[index - 1]!;
    if (!isUpshift(previous, samples[index]!)) continue;
    count++;
    const shiftRpm = scalar(previous, "engine.current-engine-rpm") ?? scalar(previous, "engine.rpm");
    if (shiftRpm !== null && maxRpm) fractions.push(shiftRpm / maxRpm);
  }
  return {
    count,
    meanFraction: mean(fractions),
    early: fractions.filter((fraction) => fraction < EARLY_SHIFT_FRACTION).length,
    limiter: fractions.filter((fraction) => fraction >= LIMITER_FRACTION).length,
  };
}

function balanceStats({ samples, gValues }: WindowChannels, balanceMetric: AnalysisTelemetryMetric): WindowStats["balance"] {
  const states = samples.flatMap((sample, index) => {
    if (gValues[index] === null || Math.abs(scalar(sample, "motion.acceleration-x") ?? 0) / G < CORNERING_G) return [];
    const state = resolveBalance({ values: sample.values }, balanceMetric)?.state;
    return state ? [state] : [];
  });
  if (!states.length) return null;
  const share = (kind: (typeof states)[number]) => states.filter((state) => state === kind).length / states.length;
  return { understeer: share("understeer"), neutral: share("neutral"), oversteer: share("oversteer") };
}

function slipStats({ samples, throttle, brake }: WindowChannels): WindowStats["slip"] {
  const ratios = samples.map((sample) => wheels(sample, "tires.tire-slip-ratio"));
  if (!ratios.some((value) => value !== null)) return null;
  const lockFlags = ratios.map((value, index) => value !== null && (brake[index] ?? 0) > PEDAL_ON && value.some((ratio) => ratio < -SLIP_EVENT_RATIO));
  const spinFlags = ratios.map((value, index) => value !== null && (throttle[index] ?? 0) > PEDAL_ON && value.some((ratio) => ratio > SLIP_EVENT_RATIO));
  const firstLock = lockFlags.indexOf(true);
  const biasSample = firstLock >= 0 ? samples[firstLock] : samples.find((sample) => scalar(sample, "brakes.brake-bias") !== null);
  return { lockups: countRuns(lockFlags, samples), wheelspin: countRuns(spinFlags, samples), brakeBias: biasSample ? scalar(biasSample, "brakes.brake-bias") : null };
}

/** Growth of a per-lap counter over the samples; null when it was never recorded. */
function counterGrowth(samples: readonly SpectateSample[], id: string): number | null {
  if (!samples.some((sample) => scalar(sample, id) !== null)) return null;
  let total = 0;
  for (let index = 1; index < samples.length; index++) {
    const previous = scalar(samples[index - 1]!, id), current = scalar(samples[index]!, id);
    // Per-lap counters reset at the line; only positive steps inside one run are energy used.
    if (previous !== null && current !== null && samples[index - 1]!.run === samples[index]!.run && current > previous) total += current - previous;
  }
  return total;
}
function ersStats(samples: readonly SpectateSample[]): WindowStats["ers"] {
  const stores = samples.map((sample) => scalar(sample, "fuel.ers-store-energy")).filter((value): value is number => value !== null);
  const deployed = counterGrowth(samples, "fuel.ers-deployed"), harvested = counterGrowth(samples, "fuel.ers-harvested");
  return deployed !== null || harvested !== null || stores.length
    ? { deployed, harvested, storeStart: stores[0] ?? null, storeEnd: stores.at(-1) ?? null }
    : null;
}

function tireStats(samples: readonly SpectateSample[]): WindowStats["tires"] {
  const axle = (id: string, offset: 0 | 2) => mean(samples.flatMap((sample) => {
    const values = wheels(sample, id);
    return values ? [(values[offset] + values[offset + 1]) / 2] : [];
  }));
  const spread = (offset: 0 | 2) => mean(samples.flatMap((sample) => {
    const inner = wheels(sample, "tire.temperature.surface.inner"), outer = wheels(sample, "tire.temperature.surface.outer");
    return inner && outer ? [(inner[offset] - outer[offset] + inner[offset + 1] - outer[offset + 1]) / 2] : [];
  }));
  const tireValues = { front: axle("tire.temperature.surface.representative", 0), rear: axle("tire.temperature.surface.representative", 2), frontSpread: spread(0), rearSpread: spread(2) };
  return Object.values(tireValues).some((value) => value !== null) ? tireValues : null;
}

function windowChannels(samples: readonly SpectateSample[], window: AnalyticsWindow, origin: number): WindowChannels {
  const durations = steps(samples);
  const start = Number.isFinite(window.start) ? window.start : (samples[0] ? samples[0].distance + origin : 0);
  const speeds = samples.map((sample) => scalar(sample, "motion.speed"));
  return {
    samples, durations, speeds,
    time: samples.length > 1 ? sumWhere(durations, () => true) : null,
    throttle: samples.map((sample) => scalar(sample, "inputs.accel")),
    brake: samples.map((sample) => scalar(sample, "inputs.brake")),
    gValues: samples.map(combinedG),
    apexIndex: slowestIndex(speeds),
    relative: (sample) => {
      const offset = sample.distance + origin - start;
      return offset < 0 && Number.isFinite(window.length) ? offset + window.length : offset;
    },
  };
}

export function windowStats(samples: readonly SpectateSample[], window: AnalyticsWindow, lapPeakG: number | null, maxRpm: number | null, balanceMetric: AnalysisTelemetryMetric, origin: number): WindowStats {
  const channels = windowChannels(samples, window, origin);
  return {
    time: channels.time,
    grip: gripStats(channels, lapPeakG),
    braking: brakingStats(channels),
    throttle: throttleStats(channels),
    apex: apexStats(channels),
    phases: phaseStats(channels),
    coasting: coastingStats(channels),
    shifts: shiftStats(samples, maxRpm),
    balance: balanceStats(channels, balanceMetric),
    slip: slipStats(channels),
    ers: ersStats(samples),
    tires: tireStats(samples),
  };
}

export function lapReferences(lap: SpectateLap, gameId: GameId): { balanceMetric: AnalysisTelemetryMetric; origin: number; lapPeakG: number | null; maxRpm: number | null } {
  const balanceMetric = gameId === "ams2" ? AMS2_BALANCE_METRIC : resolveAnalysisTelemetry(getGame(gameId)).balance;
  const origin = lapDistanceOrigin(lap);
  const gValues: number[] = [];
  let maxRpm: number | null = null;
  for (const sample of lap.samples) {
    const g = combinedG(sample);
    if (g !== null) gValues.push(g);
    const limit = scalar(sample, "engine.engine-max-rpm");
    if (limit !== null && limit > 0) maxRpm = Math.max(maxRpm ?? 0, limit);
  }
  gValues.sort((a, b) => a - b);
  const lapPeakG = gValues.length ? gValues[Math.min(gValues.length - 1, Math.floor(gValues.length * ENVELOPE_PERCENTILE))]! : null;
  return { balanceMetric, origin, lapPeakG, maxRpm };
}

export function buildLapAnalytics(lap: SpectateLap, windows: readonly AnalyticsWindow[], gameId: GameId): LapAnalytics {
  const { balanceMetric, origin, lapPeakG, maxRpm } = lapReferences(lap, gameId);
  const stats = windows.map((window) => {
    if (!Number.isFinite(window.start)) return windowStats(lap.samples, window, lapPeakG, maxRpm, balanceMetric, origin);
    const inside = lap.samples.filter((sample) => Number.isFinite(sample.distance) && contains(window, sample.distance + origin));
    // A wrapping section starts late in the lap; order its samples from the section start.
    const ordered = window.end < window.start ? [...inside.filter((sample) => sample.distance + origin >= window.start), ...inside.filter((sample) => sample.distance + origin < window.start)] : inside;
    return windowStats(ordered, window, lapPeakG, maxRpm, balanceMetric, origin);
  });
  return { windows, stats };
}

export function windowIndexAt(windows: readonly AnalyticsWindow[], distance: number | null): number {
  if (windows.length === 1 && !Number.isFinite(windows[0]!.start)) return 0;
  if (distance === null || !Number.isFinite(distance)) return -1;
  return windows.findIndex((window) => contains(window, distance));
}

function interpolate(grid: readonly number[], values: readonly number[], distance: number): number | null {
  if (!grid.length || distance < grid[0]! || distance > grid.at(-1)!) return null;
  let lo = 0, hi = grid.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (grid[mid]! < distance) lo = mid + 1;
    else hi = mid;
  }
  if (grid[lo] === distance) return finite(values[lo]) ? values[lo]! : null;
  const left = values[lo - 1], right = values[lo];
  if (!finite(left) || !finite(right) || grid[lo]! <= grid[lo - 1]!) return null;
  return left + ((right - left) * (distance - grid[lo - 1]!)) / (grid[lo]! - grid[lo - 1]!);
}

/** A − B time change over the last 100 m of replay progress before `distance`; negative means A gained. */
export function deltaRate(grid: readonly number[], values: readonly number[], distance: number | null): number | null {
  if (distance === null || !Number.isFinite(distance)) return null;
  const now = interpolate(grid, values, distance), before = interpolate(grid, values, distance - DELTA_RATE_WINDOW_M);
  return now !== null && before !== null ? now - before : null;
}
