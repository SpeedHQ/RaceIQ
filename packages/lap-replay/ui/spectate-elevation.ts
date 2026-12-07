import type { SpectateLap, SpectateSample } from "../contracts/spectate";
import { hasTelemetryGap } from "./telemetry-gap";

type TrackPoint = { x: number; z: number };
export type TrackPoint3 = TrackPoint & { y: number };
type ElevationAt = (x: number, z: number) => number | undefined;
const cellSize = 32;

function sampleY(sample: SpectateSample) {
  const y = sample.values["motion.position-y"];
  return typeof y === "number" && Number.isFinite(y) ? y : undefined;
}

/** Sample recorded elevation only near the calibrated path in replay display coordinates. */
export function recordedTrackElevation(laps: readonly SpectateLap[], flipX: boolean): ElevationAt {
  type Segment = { ax: number; az: number; ay: number; dx: number; dz: number; dy: number; length2: number };
  const grid = new Map<string, Segment[]>();
  const put = (a: TrackPoint3, b: TrackPoint3) => {
    const dx = b.x - a.x, dz = b.z - a.z, length2 = dx * dx + dz * dz;
    const segment = { ax: a.x, az: a.z, ay: a.y, dx, dz, dy: b.y - a.y, length2 };
    // Index the segment's XZ bounds, including any adjacent cells it crosses.
    for (let x = Math.floor(Math.min(a.x, b.x) / cellSize); x <= Math.floor(Math.max(a.x, b.x) / cellSize); x++) {
      for (let z = Math.floor(Math.min(a.z, b.z) / cellSize); z <= Math.floor(Math.max(a.z, b.z) / cellSize); z++) {
        const key = `${x},${z}`;
        const bucket = grid.get(key);
        if (bucket) bucket.push(segment);
        else grid.set(key, [segment]);
      }
    }
  };
  for (const lap of laps) {
    let previous: (TrackPoint3 & { run: number; time: number }) | undefined;
    for (const sample of lap.motionSamples ?? lap.samples) {
      const rawX = sample.values["motion.position-x"], z = sample.values["motion.position-z"], y = sampleY(sample);
      if (typeof rawX !== "number" || !Number.isFinite(rawX) || typeof z !== "number" || !Number.isFinite(z)) {
        previous = undefined;
        continue;
      }
      if (y === undefined) continue;
      const x = flipX ? -rawX : rawX;
      if (!Number.isSafeInteger(Math.floor(x / cellSize)) || !Number.isSafeInteger(Math.floor(z / cellSize))) {
        previous = undefined;
        continue;
      }
      const point = { x, y, z, run: sample.run, time: sample.time };
      // Do not build synthetic elevation segments across teleports or missing telemetry.
      if (previous && previous.run === point.run && point.time >= previous.time
        && !hasTelemetryGap(previous.time, point.time, lap.maximumGapSeconds)
        && Math.hypot(previous.x - x, previous.z - z) <= cellSize) put(previous, point);
      else put(point, point);
      previous = point;
    }
  }
  return (x, z) => {
    const cx = Math.floor(x / cellSize), cz = Math.floor(z / cellSize);
    if (!Number.isSafeInteger(cx) || !Number.isSafeInteger(cz)) return undefined;
    let nearest = cellSize ** 2, elevation: number | undefined;
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) {
      const bucket = grid.get(`${cx + i},${cz + j}`);
      if (!bucket) continue;
      for (const { ax, az, ay, dx, dz, dy, length2 } of bucket) {
        const t = length2 ? Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / length2)) : 0;
        const distance = (x - ax - dx * t) ** 2 + (z - az - dz * t) ** 2;
        if (distance < nearest) { nearest = distance; elevation = ay + dy * t; }
      }
    }
    return elevation;
  };
}

function fillElevations<T>(elevations: (number | undefined)[], coordinates: readonly T[], coordinate: (point: T) => number, start: number, end: number, fallback: number) {
  let left = -1;
  for (let right = start; right < end; right++) {
    const y = elevations[right];
    if (y === undefined) continue;
    if (left === -1) elevations.fill(y, start, right);
    else if (right > left + 1) {
      const from = elevations[left]!, startAt = coordinate(coordinates[left]!);
      const span = coordinate(coordinates[right]!) - startAt;
      for (let i = left + 1; i < right; i++) {
        const offset = coordinate(coordinates[i]!) - startAt;
        const t = Number.isFinite(offset) && Number.isFinite(span) && span > 0
          ? Math.max(0, Math.min(1, offset / span)) : (i - left) / (right - left);
        elevations[i] = from + (y - from) * t;
      }
    }
    left = right;
  }
  elevations.fill(left < 0 ? fallback : elevations[left], left < 0 ? start : left + 1, end);
}

/** Lift XZ overlays after alignment; extend known elevations across unsupported stretches. */
export function liftTrackLine(points: readonly (TrackPoint & { y?: number })[], elevationAt: ElevationAt | undefined, fallback: number): TrackPoint3[] {
  let distance = 0;
  const distances = new Array<number>(points.length), elevations = new Array<number | undefined>(points.length);
  for (let i = 0; i < points.length; i++) {
    const { x, y, z } = points[i]!;
    if (i) distance += Math.hypot(x - points[i - 1]!.x, z - points[i - 1]!.z);
    distances[i] = distance;
    elevations[i] = y !== undefined && Number.isFinite(y) ? y : elevationAt?.(x, z);
  }
  fillElevations(elevations, distances, value => value, 0, points.length, fallback);
  return points.map(({ x, z }, i) => ({ x, y: elevations[i]!, z }));
}

/**
 * Resolve missing elevations for replay motion and paths. Laps without their own recorded height
 * (`elevated` false, e.g. opponents) sit on the recorded track when `elevationAt` is known, else at 0.
 */
export function replayElevations(samples: readonly SpectateSample[], elevated: boolean, fallback = 0, elevationAt?: ElevationAt, flipX = false): number[] {
  if (!elevated && !elevationAt) return new Array<number>(samples.length).fill(0);
  const elevations = samples.map(sample => {
    const known = elevated ? sampleY(sample) : undefined;
    if (known !== undefined || !elevationAt) return known;
    const x = sample.values["motion.position-x"], z = sample.values["motion.position-z"];
    return typeof x === "number" && typeof z === "number" ? elevationAt(flipX ? -x : x, z) : undefined;
  });
  let start = 0;
  for (let i = 1; i <= samples.length; i++) {
    if (i < samples.length && samples[i]!.run === samples[i - 1]!.run) continue;
    fillElevations(elevations, samples, sample => sample.time, start, i, fallback);
    start = i;
  }
  return elevations as number[];
}

/** Sample resolved heights at the same timestamps as the rendered motion. */
export function replayElevationAtTime(samples: readonly SpectateSample[], elevations: readonly number[], time: number): number | undefined {
  let lo = 0, hi = samples.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (samples[mid]!.time < time) lo = mid + 1;
    else hi = mid;
  }
  const right = samples[lo], left = samples[lo - 1];
  if (!right) return elevations[lo - 1];
  if (right.time === time || !left) return elevations[lo];
  if (left.run !== right.run) return undefined;
  const from = elevations[lo - 1]!, to = elevations[lo]!;
  return from + (to - from) * ((time - left.time) / (right.time - left.time));
}
