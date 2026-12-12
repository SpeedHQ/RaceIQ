import type { Point } from "@raceiq/shared/racing/tracks/geometry/types";

export interface Transform {
  scale: number;
  rotation: number; // radians
  tx: number;
  tz: number;
}

export interface AlignmentPair {
  source: Point;
  target: Point;
  targetProgress: number;
}

const FIT_RETAIN_FRACTION = 0.8;

export const MIN_POINT_SEPARATION_SQ = 25; // 5m squared
export const MIN_CALIBRATION_POINTS = 50;

export const STATIC_ALIGNMENT_OFFSET_STEPS = 36;

/**
 * Keep points that are at least `minSeparationSq` away from the previous kept point.
 */
function pushIfFarEnough(points: Point[], point: Point, minSeparationSq: number): void {
  const last = points[points.length - 1];
  if (!last) {
    points.push(point);
    return;
  }

  const dx = point.x - last.x;
  const dz = point.z - last.z;
  if (dx * dx + dz * dz > minSeparationSq) points.push(point);
}

/**
 * Filter zero points and downsample by fixed spatial spacing.
 */
export function collectSpatiallyDistinct(points: Point[], minSeparationSq: number): Point[] {
  const filtered: Point[] = [];
  for (const p of points) {
    if (p.x === 0 && p.z === 0) continue;
    pushIfFarEnough(filtered, p, minSeparationSq);
  }
  return filtered;
}

export function squaredDistance(a: Point, b: Point): number {
  const dx = a.x - b.x;
  const dz = a.z - b.z;
  return dx * dx + dz * dz;
}

export function fitPairs(pairs: AlignmentPair[]): { transform: Transform; active: AlignmentPair[] } {
  let active = pairs;
  for (let pass = 0; pass < 2; pass++) {
    const transform = procrustes(active.map(pair => pair.source), active.map(pair => pair.target));
    if (active.length < 3) return { transform, active };
    active = active
      .map(pair => ({
        pair,
        error: squaredDistance(applyTransform(pair.source, transform), pair.target),
      }))
      .sort((a, b) => a.error - b.error)
      .slice(0, Math.max(3, Math.ceil(active.length * FIT_RETAIN_FRACTION)))
      .map(item => item.pair);
  }
  return {
    transform: procrustes(active.map(pair => pair.source), active.map(pair => pair.target)),
    active,
  };
}

/**
 * Compute centroid of a set of points.
 */
function centroid(points: Point[]): Point {
  let sx = 0, sz = 0;
  for (const p of points) { sx += p.x; sz += p.z; }
  return { x: sx / points.length, z: sz / points.length };
}


/**
 * Procrustes alignment: find best scale + rotation + translation
 * to map `source` points onto `target` points (both same length).
 * Returns the transform to apply to ALL source-space points.
 */
export function procrustes(source: Point[], target: Point[]): Transform {
  const n = source.length;
  const cSrc = centroid(source);
  const cTgt = centroid(target);

  // Center values inline: avoids allocating two point arrays for every fit.
  // Each accumulator retains the same point order as the expanded formulation.
  let num = 0, den = 0;
  let srcNorm = 0, tgtNorm = 0;
  for (let i = 0; i < n; i++) {
    const srcX = source[i].x - cSrc.x;
    const srcZ = source[i].z - cSrc.z;
    const tgtX = target[i].x - cTgt.x;
    const tgtZ = target[i].z - cTgt.z;
    num += srcX * tgtZ - srcZ * tgtX;
    den += srcX * tgtX + srcZ * tgtZ;
    srcNorm += srcX * srcX + srcZ * srcZ;
    tgtNorm += tgtX * tgtX + tgtZ * tgtZ;
  }
  const rotation = Math.atan2(num, den);
  const scale = srcNorm > 0 ? Math.sqrt(tgtNorm / srcNorm) : 1;

  // Translation: apply rotation + scale to source centroid, then offset to target centroid
  const cos = Math.cos(rotation);
  const sin = Math.sin(rotation);
  const tx = cTgt.x - scale * (cos * cSrc.x - sin * cSrc.z);
  const tz = cTgt.z - scale * (sin * cSrc.x + cos * cSrc.z);

  return { scale, rotation, tx, tz };
}

/**
 * Apply transform to a point (from source space to outline space).
 */
export function applyTransform(p: Point, t: Transform): Point {
  const cos = Math.cos(t.rotation);
  const sin = Math.sin(t.rotation);
  return {
    x: t.scale * (cos * p.x - sin * p.z) + t.tx,
    z: t.scale * (sin * p.x + cos * p.z) + t.tz,
  };
}

/**
 * Sample points on a closed polygon by normalized arc-length fraction.
 */
export function sampleByArc(points: Point[], arcLens: number[], sampleCount: number, fractionOffset = 0): Point[] {
  const out: Point[] = new Array(sampleCount);
  for (let i = 0; i < sampleCount; i++) {
    out[i] = interpolateAtFrac(points, arcLens, i / sampleCount + fractionOffset);
  }
  return out;
}

export function hasUsableOutline(outline: Point[]): boolean {
  if (outline.length < 2 || outline.some(point => !Number.isFinite(point.x) || !Number.isFinite(point.z))) {
    return false;
  }
  return normalizedArcLengths(outline).some((value, index, values) => index > 0 && value > values[index - 1]!);
}

export interface LapFitResult {
  transform: Transform;
  rmse: number;
  points: number;
}

/**
 * Fit an ordered lap to a closed track outline.
 *
 * Unlike live calibration, the lap may begin anywhere on the circuit. The
 * source is sampled by its own driven arc length and the target is searched
 * across cyclic outline offsets before robust Procrustes fitting.
 */
export function fitLapToTrack(
  positions: Point[],
  outline: Point[],
): LapFitResult | null {
  if (!hasUsableOutline(outline)) return null;
  const source = collectSpatiallyDistinct(positions.filter(point =>
    Number.isFinite(point.x) && Number.isFinite(point.z) &&
    !(point.x === 0 && point.z === 0)
  ), MIN_POINT_SEPARATION_SQ);
  if (source.length < MIN_CALIBRATION_POINTS) return null;

  const sampleCount = Math.min(300, source.length, outline.length);
  const sourceArc = normalizedArcLengths(source);
  const targetArc = normalizedArcLengths(outline);
  const sourceSamples = sampleByArc(source, sourceArc, sampleCount);
  let best: LapFitResult | null = null;
  const offsetSteps = STATIC_ALIGNMENT_OFFSET_STEPS * 4;
  for (let offsetIndex = 0; offsetIndex < offsetSteps; offsetIndex++) {
    const offset = offsetIndex / offsetSteps;
    const targetSamples = sampleByArc(outline, targetArc, sampleCount, offset);
    const pairs = sourceSamples.map((point, index) => ({
      source: point,
      target: targetSamples[index]!,
      targetProgress: index / sampleCount + offset,
    }));
    const fitted = fitPairs(pairs);
    const squaredError = fitted.active.reduce((sum, pair) =>
      sum + squaredDistance(applyTransform(pair.source, fitted.transform), pair.target), 0);
    const rmse = Math.sqrt(squaredError / fitted.active.length);
    if (!best || rmse < best.rmse) {
      best = { transform: fitted.transform, rmse, points: fitted.active.length };
    }
  }
  return best;
}

/**
 * Compute cumulative arc length for a closed polygon, normalized to [0, 1].
 */
export function normalizedArcLengths(pts: Point[]): number[] {
  const dists = [0];
  for (let i = 1; i < pts.length; i++) {
    const dx = pts[i].x - pts[i - 1].x;
    const dz = pts[i].z - pts[i - 1].z;
    dists.push(dists[i - 1] + Math.sqrt(dx * dx + dz * dz));
  }
  const total = dists[dists.length - 1];
  if (total === 0) return dists;
  for (let i = 0; i < dists.length; i++) dists[i] /= total;
  return dists;
}

/**
 * Interpolate a point on a polyline at a given normalized arc length fraction.
 */
export function interpolateAtFrac(pts: Point[], arcLens: number[], frac: number): Point {
  // Wrap fraction to [0, 1)
  const f = ((frac % 1) + 1) % 1;
  // Binary search for the segment
  let lo = 0, hi = arcLens.length - 1;
  while (lo < hi - 1) {
    const mid = (lo + hi) >> 1;
    if (arcLens[mid] <= f) lo = mid; else hi = mid;
  }
  const segLen = arcLens[hi] - arcLens[lo];
  const t = segLen > 0 ? (f - arcLens[lo]) / segLen : 0;
  return {
    x: pts[lo].x + (pts[hi].x - pts[lo].x) * t,
    z: pts[lo].z + (pts[hi].z - pts[lo].z) * t,
  };
}

