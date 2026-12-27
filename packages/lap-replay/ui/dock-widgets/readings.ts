import type { AnalysisTelemetryMetric } from "@raceiq/shared/games/types";
import type { TireState } from "@raceiq/scene-3d/vehicle-dynamics";
import type { GameId } from "@raceiq/shared/games/ids";
import { getGame } from "@raceiq/shared/games/registry";
import { resolveAnalysisTelemetry } from "@raceiq/shared/racing/analysis/telemetry-capabilities";
import { resolveBalance } from "@raceiq/analysis-core/racing/analysis/metric-values";
import type { SpectateLap, SpectateSample, SpectateSegment } from "@raceiq/lap-replay-contracts";
import {
  AMS2_BALANCE_METRIC, analyticsWindows, apexBand, buildLapAnalytics, COAST_MIN_SPEED, combinedG, contains, CORNERING_G, ENVELOPE_PERCENTILE, G, lapDistanceOrigin, PEDAL_OFF, PEDAL_SCALE, scalar, slowestIndex, wheels, windowStats,
  type AnalyticsWindow, type LapAnalytics, type WindowStats,
} from "../spectate-analytics";

/** Lap analytics plus what the live and running readings need: ordered section samples and the lap-wide references. */
export interface LapReadings extends LapAnalytics {
  /** Per-window samples ordered from the section start; the lap's samples for an unsectioned lap. */
  ordered: readonly (readonly SpectateSample[])[];
  samples: readonly SpectateSample[];
  lapPeakG: number | null;
  maxRpm: number | null;
  balanceMetric: AnalysisTelemetryMetric;
  origin: number;
}

/** Each window's samples ordered from the section start; the whole lap for an unsectioned window. */
export function orderedWindowSamples(lap: SpectateLap, windows: readonly AnalyticsWindow[], origin: number): (readonly SpectateSample[])[] {
  return windows.map((window) => {
    if (!Number.isFinite(window.start)) return lap.samples;
    const inside = lap.samples.filter((sample) => Number.isFinite(sample.distance) && contains(window, sample.distance + origin));
    // A wrapping section starts late in the lap; order its samples from the section start.
    return window.end < window.start ? [...inside.filter((sample) => sample.distance + origin >= window.start), ...inside.filter((sample) => sample.distance + origin < window.start)] : inside;
  });
}

export function buildLapReadings(lap: SpectateLap, windows: readonly AnalyticsWindow[], gameId: GameId): LapReadings {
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
  const ordered = orderedWindowSamples(lap, windows, origin);
  return { ...buildLapAnalytics(lap, windows, gameId), ordered, samples: lap.samples, lapPeakG, maxRpm, balanceMetric, origin };
}

// Several docked widgets and their catalog previews read the same lap; build its readings once.
const windowsBySegments = new WeakMap<readonly SpectateSegment[], Map<number | null | undefined, AnalyticsWindow[]>>();
const readingsByLap = new WeakMap<SpectateLap, WeakMap<AnalyticsWindow[], LapReadings>>();
export function sharedWindows(length: number | null | undefined, segments: readonly SpectateSegment[]): AnalyticsWindow[] {
  let byLength = windowsBySegments.get(segments);
  if (!byLength) windowsBySegments.set(segments, byLength = new Map());
  let windows = byLength.get(length);
  if (!windows) byLength.set(length, windows = analyticsWindows(length, segments));
  return windows;
}
export function sharedReadings(lap: SpectateLap, windows: AnalyticsWindow[], gameId: GameId): LapReadings {
  let byWindows = readingsByLap.get(lap);
  if (!byWindows) readingsByLap.set(lap, byWindows = new WeakMap());
  let readings = byWindows.get(windows);
  if (!readings) byWindows.set(windows, readings = buildLapReadings(lap, windows, gameId));
  return readings;
}

type LivePhase = "entry" | "mid" | "exit";
export type LiveBalance = "understeer" | "neutral" | "oversteer";
export interface LiveReading {
  combinedG: number | null;
  gripUsage: number | null;
  brake: number | null;
  throttle: number | null;
  speed: number | null;
  gear: number | null;
  rpmFraction: number | null;
  coasting: boolean | null;
  phase: LivePhase | null;
  balance: LiveBalance | null;
  slip: readonly [number, number, number, number] | null;
  ersStore: number | null;
  ersMode: "deploy" | "harvest" | "idle" | null;
  tireFront: number | null;
  tireRear: number | null;
  toBrakePoint: number | null;
  toApex: number | null;
}

const RUNNING_CACHE_LIMIT = 48;
const runningCache = new WeakMap<LapReadings, Map<string, WindowStats>>();
const phaseCache = new WeakMap<LapReadings, Map<number, { start: number; end: number } | null>>();

/** Section-relative position of a circuit distance, matching windowStats' `relative`. */
function sectionStart(analytics: LapReadings, index: number): number {
  const window = analytics.windows[index]!;
  if (Number.isFinite(window.start)) return window.start;
  const first = analytics.ordered[index]![0];
  return first ? first.distance + analytics.origin : 0;
}

function sectionOffset(analytics: LapReadings, index: number, distance: number): number {
  const window = analytics.windows[index]!;
  const offset = distance - sectionStart(analytics, index);
  return offset < 0 && Number.isFinite(window.length) ? offset + window.length : offset;
}

/** Section stats from the section start up to the cursor; `distance` is cursor + lapDistanceOrigin. */
export function runningWindowStats(analytics: LapReadings, index: number, distance: number | null): WindowStats | undefined {
  if (index < 0 || index >= analytics.windows.length) return undefined;
  const samples = analytics.ordered[index]!;
  const cursor = distance !== null && Number.isFinite(distance) ? sectionOffset(analytics, index, distance) : -Infinity;
  const offsetOf = (sample: SpectateSample) => sectionOffset(analytics, index, sample.distance + analytics.origin);
  let lo = 0, hi = samples.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (offsetOf(samples[mid]!) <= cursor) lo = mid + 1;
    else hi = mid;
  }
  const key = `${index}:${lo}`;
  let cache = runningCache.get(analytics);
  if (!cache) runningCache.set(analytics, cache = new Map());
  const hit = cache.get(key);
  if (hit) return hit;
  const stats = lo === samples.length ? analytics.stats[index]! : windowStats(samples.slice(0, lo), analytics.windows[index]!, analytics.lapPeakG, analytics.maxRpm, analytics.balanceMetric, analytics.origin);
  if (cache.size >= RUNNING_CACHE_LIMIT) cache.delete(cache.keys().next().value!);
  cache.set(key, stats);
  return stats;
}

function midBand(analytics: LapReadings, index: number): { start: number; end: number } | null {
  let cache = phaseCache.get(analytics);
  if (!cache) phaseCache.set(analytics, cache = new Map());
  if (cache.has(index)) return cache.get(index)!;
  const samples = analytics.ordered[index]!;
  const speeds = samples.map((sample) => scalar(sample, "motion.speed"));
  const apexIndex = slowestIndex(speeds);
  const band = apexIndex >= 0 && samples.length > 1 ? apexBand(speeds, apexIndex) : null;
  cache.set(index, band);
  return band;
}

const EMPTY_READING: LiveReading = { combinedG: null, gripUsage: null, brake: null, throttle: null, speed: null, gear: null, rpmFraction: null, coasting: null, phase: null, balance: null, slip: null, ersStore: null, ersMode: null, tireFront: null, tireRear: null, toBrakePoint: null, toApex: null };

function nearest(samples: readonly SpectateSample[], origin: number, distance: number): number {
  let best = -1, gap = Infinity;
  for (let at = 0; at < samples.length; at++) {
    const d = samples[at]!.distance;
    if (!Number.isFinite(d)) continue;
    const delta = Math.abs(d + origin - distance);
    if (delta < gap) { gap = delta; best = at; }
  }
  return best;
}

function balanceAt(sample: SpectateSample, g: number | null, metric: AnalysisTelemetryMetric): LiveBalance | null {
  if (g === null || Math.abs(scalar(sample, "motion.acceleration-x") ?? 0) / G < CORNERING_G) return null;
  return resolveBalance({ values: sample.values }, metric)?.state ?? null;
}

function counterRose(before: SpectateSample, after: SpectateSample, id: string): boolean | null {
  const from = scalar(before, id), to = scalar(after, id);
  return from === null || to === null ? null : to > from;
}
function ersModeBetween(before: SpectateSample, after: SpectateSample): LiveReading["ersMode"] {
  const deploy = counterRose(before, after, "fuel.ers-deployed"), harvest = counterRose(before, after, "fuel.ers-harvested");
  if (deploy === null && harvest === null) return null;
  if (deploy) return "deploy";
  return harvest ? "harvest" : "idle";
}
/** Energy flow across the step into sample `at`, or out of it when the step before crosses a recording gap. */
function ersModeAt(samples: readonly SpectateSample[], at: number): LiveReading["ersMode"] {
  const sample = samples[at]!, previous = samples[at - 1], next = samples[at + 1];
  if (previous?.run === sample.run) return ersModeBetween(previous!, sample);
  return next?.run === sample.run ? ersModeBetween(sample, next!) : null;
}

function phaseAt(analytics: LapReadings, index: number, distance: number): LivePhase | null {
  const band = Number.isFinite(analytics.windows[index]!.start) ? midBand(analytics, index) : null;
  if (!band) return null;
  const position = nearest(analytics.ordered[index]!, analytics.origin, distance);
  if (position < band.start) return "entry";
  return position < band.end ? "mid" : "exit";
}
function sectionReading(analytics: LapReadings, index: number, distance: number): Pick<LiveReading, "phase" | "toBrakePoint" | "toApex"> {
  if (index < 0 || index >= analytics.windows.length) return { phase: null, toBrakePoint: null, toApex: null };
  const { braking, apex } = analytics.stats[index]!;
  const offset = sectionOffset(analytics, index, distance);
  return {
    phase: phaseAt(analytics, index, distance),
    toBrakePoint: braking ? braking.point - offset : null,
    toApex: apex ? apex.at - offset : null,
  };
}

function isCoasting(throttle: number | null, brake: number | null, speed: number | null): boolean | null {
  if (throttle === null || brake === null) return null;
  return throttle < PEDAL_OFF && brake < PEDAL_OFF && (speed ?? 0) > COAST_MIN_SPEED;
}
const share = (value: number | null, whole: number | null) => value !== null && whole ? value / whole : null;

/** Values at the lap sample nearest `distance` (cursor + lapDistanceOrigin); unrecorded channels stay null. */
export function liveReading(analytics: LapReadings, index: number, distance: number | null): LiveReading {
  if (distance === null || !Number.isFinite(distance)) return EMPTY_READING;
  const at = nearest(analytics.samples, analytics.origin, distance);
  if (at < 0) return EMPTY_READING;
  const sample = analytics.samples[at]!;
  const g = combinedG(sample);
  const brake = scalar(sample, "inputs.brake"), throttle = scalar(sample, "inputs.accel"), speed = scalar(sample, "motion.speed");
  const rpm = scalar(sample, "engine.current-engine-rpm") ?? scalar(sample, "engine.rpm");
  const tires = wheels(sample, "tire.temperature.surface.representative");
  return {
    combinedG: g,
    gripUsage: share(g, analytics.lapPeakG),
    brake: share(brake, PEDAL_SCALE),
    throttle: share(throttle, PEDAL_SCALE),
    speed,
    gear: scalar(sample, "inputs.gear"),
    rpmFraction: share(rpm, analytics.maxRpm),
    coasting: isCoasting(throttle, brake, speed),
    balance: balanceAt(sample, g, analytics.balanceMetric),
    slip: wheels(sample, "tires.tire-slip-ratio"),
    ersStore: scalar(sample, "fuel.ers-store-energy"),
    ersMode: ersModeAt(analytics.samples, at),
    tireFront: tires ? (tires[0] + tires[1]) / 2 : null,
    tireRear: tires ? (tires[2] + tires[3]) / 2 : null,
    ...sectionReading(analytics, index, distance),
  };
}

const SLIDING_STATES: Partial<Record<TireState["label"], true>> = { LOCK: true, SPIN: true, SLIDE: true };
/** A wheel whose recorded slip is past its grip: locked, spinning or sliding sideways. */
export const isSliding = (state: TireState | null | undefined): boolean => !!state && SLIDING_STATES[state.label] === true;

/** Energy in joules as kJ, or MJ from one million. */
export const formatEnergy = (value: number): string => Math.abs(value) >= 1_000_000 ? `${(value / 1_000_000).toFixed(2)} MJ` : `${Math.round(value / 1000)} kJ`;
