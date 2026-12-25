import type { ReplaySession, SpectateLap, SpectateSample, SpectateSegment } from "@raceiq/lap-replay-contracts";
import { G, PEDAL_SCALE, lapDistanceOrigin, windowIndexAt, type AnalyticsWindow } from "../spectate-analytics";
import { orderedWindowSamples, sharedWindows } from "./readings";
import { RPM_CHANNELS, type SegmentPlot } from "./catalog";

export type Values = Readonly<Record<string, unknown>>;
export const readNumber = (values: Values, id: string): number | null => {
  const value = values[id];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
};
const fourWheels = (values: Values, id: string): readonly number[] | null => {
  const value = values[id];
  return Array.isArray(value) && value.length >= 4 && value.slice(0, 4).every((item) => typeof item === "number" && Number.isFinite(item)) ? value as number[] : null;
};
export const rpmOf = (values: Values) => readNumber(values, RPM_CHANNELS[0]) ?? readNumber(values, RPM_CHANNELS[1]);

type Emit = (x: number, y: number, series: number) => void;
/** Native channels only: no axle or wheel averaging; slip angle draws one series per wheel. */
const PLOT_POINTS: Record<SegmentPlot, (values: Values, emit: Emit) => void> = {
  gg: (values, emit) => {
    const lateral = readNumber(values, "motion.acceleration-x"), longitudinal = readNumber(values, "motion.acceleration-z");
    if (lateral !== null && longitudinal !== null) emit(lateral / G, longitudinal / G, 0);
  },
  "steer-lateral": (values, emit) => {
    const steer = readNumber(values, "inputs.steer"), lateral = readNumber(values, "motion.acceleration-x");
    if (steer !== null && lateral !== null) emit(steer, lateral / G, 0);
  },
  "rpm-speed": (values, emit) => {
    const speed = readNumber(values, "motion.speed"), rpm = rpmOf(values);
    if (speed !== null && rpm !== null) emit(speed, rpm, 0);
  },
  "brake-longitudinal": (values, emit) => {
    const brake = readNumber(values, "inputs.brake"), longitudinal = readNumber(values, "motion.acceleration-z");
    if (brake !== null && longitudinal !== null) emit(brake / PEDAL_SCALE, longitudinal / G, 0);
  },
  "slip-lateral": (values, emit) => {
    const angles = fourWheels(values, "tires.tire-slip-angle"), lateral = readNumber(values, "motion.acceleration-x");
    if (angles && lateral !== null) for (let wheel = 0; wheel < 4; wheel++) emit(angles[wheel]!, lateral / G, wheel);
  },
};
export const PLOT_SERIES: Record<SegmentPlot, number> = { gg: 1, "steer-lateral": 1, "rpm-speed": 1, "brake-longitudinal": 1, "slip-lateral": 4 };

export interface PlotPoints { x: Float32Array; y: Float32Array; series: Uint8Array; length: number }
export interface Extent { min: number; max: number }

const pointsBySamples = new WeakMap<readonly SpectateSample[], Map<SegmentPlot, PlotPoints>>();
export function plotPoints(samples: readonly SpectateSample[], plot: SegmentPlot): PlotPoints {
  let byPlot = pointsBySamples.get(samples);
  if (!byPlot) pointsBySamples.set(samples, byPlot = new Map());
  const cached = byPlot.get(plot);
  if (cached) return cached;
  const capacity = samples.length * PLOT_SERIES[plot];
  const points: PlotPoints = { x: new Float32Array(capacity), y: new Float32Array(capacity), series: new Uint8Array(capacity), length: 0 };
  const emit: Emit = (x, y, series) => { points.x[points.length] = x; points.y[points.length] = y; points.series[points.length++] = series; };
  for (const sample of samples) PLOT_POINTS[plot](sample.values, emit);
  byPlot.set(plot, points);
  return points;
}
export function plotPointsAt(values: Values, plot: SegmentPlot): { x: number; y: number; series: number }[] {
  const points: { x: number; y: number; series: number }[] = [];
  PLOT_POINTS[plot](values, (x, y, series) => points.push({ x, y, series }));
  return points;
}
export function extentOf(values: ArrayLike<number>, length = values.length, initial: Extent | null = null): Extent | null {
  let min = initial?.min ?? Infinity, max = initial?.max ?? -Infinity;
  for (let index = 0; index < length; index++) {
    const value = values[index]!;
    if (value < min) min = value;
    if (value > max) max = value;
  }
  return min <= max ? { min, max } : null;
}

const orderedByLap = new WeakMap<SpectateLap, WeakMap<readonly AnalyticsWindow[], (readonly SpectateSample[])[]>>();
export function segmentSamples(lap: SpectateLap, windows: readonly AnalyticsWindow[]): (readonly SpectateSample[])[] {
  let byWindows = orderedByLap.get(lap);
  if (!byWindows) orderedByLap.set(lap, byWindows = new WeakMap());
  let ordered = byWindows.get(windows);
  if (!ordered) byWindows.set(windows, ordered = orderedWindowSamples(lap, windows, lapDistanceOrigin(lap)));
  return ordered;
}
export function segmentIndexAt(lap: SpectateLap, windows: readonly AnalyticsWindow[], cursor: number | null | undefined): number {
  return windowIndexAt(windows, cursor === null || cursor === undefined ? null : cursor + lapDistanceOrigin(lap));
}

/** Distance from the window start, wrapping across the lap line; the lap distance for an unsectioned window. */
export function segmentOffset(window: AnalyticsWindow, origin: number, distance: number): number {
  if (!Number.isFinite(window.start)) return distance;
  const offset = distance + origin - window.start;
  return offset < 0 && Number.isFinite(window.length) ? offset + window.length : offset;
}
export function segmentSpan(window: AnalyticsWindow, samples: readonly SpectateSample[]): number {
  if (Number.isFinite(window.start)) {
    const span = window.end - window.start;
    return span > 0 ? span : span + window.length;
  }
  return samples.at(-1)?.distance ?? 0;
}

// A recording gap must not count as time spent in a bin.
const MAX_SAMPLE_STEP = 0.5;
/** Share of segment time per bin, weighting each sample by the step to the next sample of the same run. */
export function timeHistogram(samples: readonly SpectateSample[], read: (values: Values) => number | null, edges: readonly number[]): number[] {
  const bins = new Array<number>(edges.length - 1).fill(0);
  let total = 0;
  for (let index = 0; index < samples.length - 1; index++) {
    const sample = samples[index]!, next = samples[index + 1]!;
    const step = next.time - sample.time;
    if (next.run !== sample.run || !(step > 0) || step > MAX_SAMPLE_STEP) continue;
    const value = read(sample.values);
    if (value === null) continue;
    let bin = edges.findIndex((edge, at) => at > 0 && value <= edge) - 1;
    if (bin < 0) bin = value < edges[0]! ? 0 : bins.length - 1;
    bins[bin]! += step;
    total += step;
  }
  return total > 0 ? bins.map((time) => time / total) : bins;
}
export function evenEdges(min: number, max: number, count: number): number[] {
  return Array.from({ length: count + 1 }, (_, index) => min + (max - min) * index / count);
}

/** The same windows the section stats widgets use, so every widget agrees on the cursor's segment. */
export function replayWindows(pair: ReplaySession, segments: readonly SpectateSegment[]): AnalyticsWindow[] {
  return sharedWindows(pair.a.trackLengthM ?? pair.comparison.traces?.distance.at(-1) ?? pair.a.distance, segments);
}

export const RAD_TO_DEG = 180 / Math.PI;
