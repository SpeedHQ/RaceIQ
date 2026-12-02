import type { Point, TrackBoundary } from "@raceiq/shared/racing/tracks/geometry/types";
import {
  type AlignmentPair, type Transform, MIN_CALIBRATION_POINTS, MIN_POINT_SEPARATION_SQ, STATIC_ALIGNMENT_OFFSET_STEPS,
  applyTransform, collectSpatiallyDistinct, fitPairs, hasUsableOutline, interpolateAtFrac, normalizedArcLengths,
  procrustes, sampleByArc, squaredDistance,
} from "@raceiq/backend-core/tracks/calibration";

interface CalibrationSample {
  point: Point;
  progress: number;
  lapNumber: number;
}

interface CalibrationHistoryEntry {
  sequence: number;
  lapNumber: number;
  transform: Transform;
  rmse: number | null;
  points: number;
}

interface AlignmentResult {
  transform: Transform;
  rmse: number;
  points: number;
}

interface CalibrationState {
  transform: Transform | null;
  sourcePoints: Point[];     // bounded progress-bin representatives
  samplesByBin: Array<CalibrationSample | null>;
  lastLap: number;
  collecting: boolean;
  history: CalibrationHistoryEntry[];
  nextSequence: number;
}

function recordCalibration(
  state: CalibrationState,
  samples: CalibrationSample[],
  result: AlignmentResult
): void {
  state.history.push({
    sequence: state.nextSequence++,
    lapNumber: samples.reduce((max, sample) => Math.max(max, sample.lapNumber), 0),
    transform: { ...result.transform },
    rmse: result.rmse,
    points: result.points,
  });
  if (state.history.length > 12) state.history.splice(0, state.history.length - 12);
}

const PROGRESS_BIN_COUNT = 100;
const SOURCE_ARC_MIN_PROGRESS_SPAN = 0.8;

const REFINEMENT_PROGRESS_WINDOW = 0.04;
const BOUNDARY_MARGIN_METERS = 0.5;

// One accepted live calibration per track session. Session reset clears it.
const calibrations = new Map<string, CalibrationState>();
// Cache static transforms (TUMFTM center-line → recorded source outline)
const staticTransforms = new Map<string, Transform>();

const STATIC_ALIGNMENT_SAMPLES = 500;

function hasEnoughSpatialCoverage(samples: readonly CalibrationSample[]): boolean {
  return collectSpatiallyDistinct(samples.map(sample => sample.point), MIN_POINT_SEPARATION_SQ).length >= MIN_CALIBRATION_POINTS;
}

function hasClosedLapCoverage(samples: readonly CalibrationSample[]): boolean {
  const progressByLap = new Map<number, { min: number; max: number }>();
  for (const sample of samples) {
    const coverage = progressByLap.get(sample.lapNumber);
    if (coverage) {
      coverage.min = Math.min(coverage.min, sample.progress);
      coverage.max = Math.max(coverage.max, sample.progress);
    } else {
      progressByLap.set(sample.lapNumber, { min: sample.progress, max: sample.progress });
    }
  }
  const minimumProgress = 2 / PROGRESS_BIN_COUNT;
  const maximumProgress = 1 - minimumProgress;
  return [...progressByLap.values()].some(coverage =>
    coverage.min <= minimumProgress && coverage.max >= maximumProgress);
}

/**
 * Find the closest point index on an outline for a given position.
 */
function closestPointIdx(outline: Point[], p: Point): number {
  let bestIdx = 0;
  let bestDist = Infinity;
  for (let i = 0; i < outline.length; i++) {
    const dist = squaredDistance(outline[i], p);
    if (dist < bestDist) {
      bestDist = dist;
      bestIdx = i;
    }
  }
  return bestIdx;
}

function fitAllPairs(pairs: AlignmentPair[]): { transform: Transform; active: AlignmentPair[] } {
  return {
    transform: procrustes(pairs.map(pair => pair.source), pairs.map(pair => pair.target)),
    active: pairs,
  };
}

function sourceArcPairs(
  samples: CalibrationSample[],
  outline: Point[],
  deriveSourceArc: boolean
): AlignmentPair[] {
  const sorted = [...samples].sort((a, b) => a.progress - b.progress);
  const outlineArc = normalizedArcLengths(outline);
  const progressSpan = sorted.at(-1)!.progress - sorted[0]!.progress;
  if (!deriveSourceArc || progressSpan < SOURCE_ARC_MIN_PROGRESS_SPAN) {
    return sorted.map(sample => ({
      source: sample.point,
      target: interpolateAtFrac(outline, outlineArc, sample.progress),
      targetProgress: sample.progress,
    }));
  }

  const segmentLengths = sorted.slice(1).map((sample, index) =>
    Math.sqrt(squaredDistance(sorted[index]!.point, sample.point)));
  segmentLengths.push(Math.sqrt(squaredDistance(sorted.at(-1)!.point, sorted[0]!.point)));
  const rankedLengths = [...segmentLengths].sort((a, b) => a - b);
  const medianLength = rankedLengths[Math.floor(rankedLengths.length / 2)]!;
  const maximumSegmentLength = medianLength * 4;
  const cumulative = [0];
  for (let i = 1; i < sorted.length; i++) {
    cumulative.push(cumulative[i - 1]! + Math.min(segmentLengths[i - 1]!, maximumSegmentLength));
  }
  const total = cumulative.at(-1)! + Math.min(segmentLengths.at(-1)!, maximumSegmentLength);
  const phase = sorted[0]!.progress;
  return sorted.map((_, index) => {
    const arcProgress = index / sorted.length;
    const distance = arcProgress * total;
    let segment = 0;
    while (segment + 1 < cumulative.length && cumulative[segment + 1]! <= distance) segment++;
    const start = sorted[segment]!.point;
    const end = segment + 1 < sorted.length ? sorted[segment + 1]!.point : sorted[0]!.point;
    const segmentStart = cumulative[segment]!;
    const segmentLength = segment + 1 < sorted.length
      ? Math.min(segmentLengths[segment]!, maximumSegmentLength)
      : Math.min(segmentLengths.at(-1)!, maximumSegmentLength);
    const interpolation = segmentLength > 0
      ? Math.max(0, Math.min(1, (distance - segmentStart) / segmentLength))
      : 0;
    const source = {
      x: start.x + (end.x - start.x) * interpolation,
      z: start.z + (end.z - start.z) * interpolation,
    };
    const targetProgress = phase + arcProgress;
    return {
      source,
      target: interpolateAtFrac(outline, outlineArc, targetProgress),
      targetProgress,
    };
  });
}

function nearestOutlinePair(
  source: Point,
  mapped: Point,
  expectedProgress: number,
  minimumProgress: number,
  outline: Point[],
  outlineArc: number[]
): AlignmentPair | null {
  let best: AlignmentPair | null = null;
  let bestDistance = Infinity;
  for (let i = 0; i < outline.length - 1; i++) {
    const start = outline[i]!;
    const end = outline[i + 1]!;
    const dx = end.x - start.x;
    const dz = end.z - start.z;
    const lengthSq = dx * dx + dz * dz;
    const t = lengthSq > 0
      ? Math.max(0, Math.min(1, ((mapped.x - start.x) * dx + (mapped.z - start.z) * dz) / lengthSq))
      : 0;
    const targetProgress = outlineArc[i]! + (outlineArc[i + 1]! - outlineArc[i]!) * t;
    const unwrappedProgress = targetProgress + Math.round(expectedProgress - targetProgress);
    if (Math.abs(unwrappedProgress - expectedProgress) > REFINEMENT_PROGRESS_WINDOW ||
        unwrappedProgress < minimumProgress) continue;
    const target = { x: start.x + dx * t, z: start.z + dz * t };
    const distance = squaredDistance(mapped, target);
    if (distance < bestDistance) {
      bestDistance = distance;
      best = { source, target, targetProgress: unwrappedProgress };
    }
  }
  return best;
}

function boundaryCenterline(boundary: TrackBoundary | undefined): Point[] | null {
  if (!boundary || boundary.leftEdge.length < 2 || boundary.rightEdge.length < 2) return null;
  const count = Math.min(
    500,
    Math.max(boundary.leftEdge.length, boundary.rightEdge.length)
  );
  const leftArc = normalizedArcLengths(boundary.leftEdge);
  const rightArc = normalizedArcLengths(boundary.rightEdge);
  return Array.from({ length: count }, (_, index) => {
    const progress = index / (count - 1);
    const left = interpolateAtFrac(boundary.leftEdge, leftArc, progress);
    const right = interpolateAtFrac(boundary.rightEdge, rightArc, progress);
    return { x: (left.x + right.x) / 2, z: (left.z + right.z) / 2 };
  });
}

function withinBoundary(
  mapped: Point,
  progress: number,
  boundary: TrackBoundary | undefined,
  leftArc: number[] | undefined,
  rightArc: number[] | undefined
): boolean {
  if (!boundary || !leftArc || !rightArc) return true;
  const left = interpolateAtFrac(boundary.leftEdge, leftArc, progress);
  const right = interpolateAtFrac(boundary.rightEdge, rightArc, progress);
  const center = { x: (left.x + right.x) / 2, z: (left.z + right.z) / 2 };
  const halfWidth = Math.sqrt(squaredDistance(left, right)) / 2;
  return squaredDistance(mapped, center) <= (halfWidth + BOUNDARY_MARGIN_METERS) ** 2;
}


function fitBoundarySeededPairs(
  pairs: AlignmentPair[],
  boundary: TrackBoundary,
  leftArc: number[],
  rightArc: number[]
): { transform: Transform; active: AlignmentPair[] } {
  const fullTransform = procrustes(
    pairs.map(pair => pair.source),
    pairs.map(pair => pair.target)
  );
  const fullInliers = pairs.filter(pair =>
    withinBoundary(
      applyTransform(pair.source, fullTransform),
      pair.targetProgress,
      boundary,
      leftArc,
      rightArc
    ));
  if (fullInliers.length >= pairs.length * 0.8) return fitAllPairs(pairs);
  const windowSize = Math.max(3, Math.ceil(pairs.length * 0.2));
  const stride = Math.max(1, Math.floor(windowSize / 2));
  const candidateTransforms = [fullTransform];
  for (let start = 0; start + windowSize <= pairs.length; start += stride) {
    const window = pairs.slice(start, start + windowSize);
    candidateTransforms.push(
      procrustes(window.map(pair => pair.source), window.map(pair => pair.target))
    );
  }
  let bestInliers: AlignmentPair[] = [];
  let bestError = Infinity;
  for (const transform of candidateTransforms) {
    const inliers = pairs.filter(pair =>
      withinBoundary(
        applyTransform(pair.source, transform),
        pair.targetProgress,
        boundary,
        leftArc,
        rightArc
      ));
    const error = inliers.reduce((sum, pair) =>
      sum + squaredDistance(applyTransform(pair.source, transform), pair.target), 0);
    if (inliers.length > bestInliers.length ||
        (inliers.length === bestInliers.length && error < bestError)) {
      bestInliers = inliers;
      bestError = error;
    }
  }
  return bestInliers.length >= 3 ? fitAllPairs(bestInliers) : fitPairs(pairs);
}

function buildAlignmentTransform(
  samples: CalibrationSample[],
  outline: Point[],
  boundary?: TrackBoundary,
  deriveSourceArc = true
): AlignmentResult {
  const targetOutline = boundaryCenterline(boundary) ?? outline;
  let pairs = sourceArcPairs(samples, targetOutline, deriveSourceArc);
  const outlineArc = normalizedArcLengths(targetOutline);
  const leftArc = boundary?.leftEdge.length && boundary.leftEdge.length > 1
    ? normalizedArcLengths(boundary.leftEdge)
    : undefined;
  const rightArc = boundary?.rightEdge.length && boundary.rightEdge.length > 1
    ? normalizedArcLengths(boundary.rightEdge)
    : undefined;
  let fitted = boundary && leftArc && rightArc
    ? fitBoundarySeededPairs(pairs, boundary, leftArc, rightArc)
    : fitPairs(pairs);
  for (let pass = 0; pass < (boundary ? 0 : 2); pass++) {
    let minimumProgress = -Infinity;
    const refined: AlignmentPair[] = [];
    for (const pair of pairs) {
      const mapped = applyTransform(pair.source, fitted.transform);
      const match = nearestOutlinePair(
        pair.source,
        mapped,
        pair.targetProgress,
        minimumProgress,
        targetOutline,
        outlineArc
      );
      if (!match || !withinBoundary(mapped, match.targetProgress, boundary, leftArc, rightArc)) continue;
      refined.push(match);
      minimumProgress = match.targetProgress;
    }
    if (refined.length < 3) break;
    pairs = refined;
    fitted = boundary ? fitAllPairs(pairs) : fitPairs(pairs);
  }
  const squaredError = fitted.active.reduce((sum, pair) =>
    sum + squaredDistance(applyTransform(pair.source, fitted.transform), pair.target), 0);
  return {
    transform: fitted.transform,
    rmse: Math.sqrt(squaredError / fitted.active.length),
    points: samples.length,
  };
}

/**
 * Invert a Procrustes transform (outline space → source space).
 * Used to project boundary/pit lane data from TUMFTM coords into source coords.
 */
function invertTransform(t: Transform): Transform {
  const invScale = 1 / t.scale;
  const invRotation = -t.rotation;
  const cos = Math.cos(invRotation);
  const sin = Math.sin(invRotation);
  return {
    scale: invScale,
    rotation: invRotation,
    tx: invScale * (cos * -t.tx - sin * -t.tz),
    tz: invScale * (sin * -t.tx + cos * -t.tz),
  };
}

/**
 * Compute sum of squared distance between transformed source samples and target samples.
 */
function alignmentErrorFromSamples(sourceSamples: Point[], targetSamples: Point[], transform: Transform): number {
  let error = 0;
  for (let i = 0; i < sourceSamples.length; i++) {
    const mapped = applyTransform(sourceSamples[i], transform);
    const dx = mapped.x - targetSamples[i].x;
    const dz = mapped.z - targetSamples[i].z;
    error += dx * dx + dz * dz;
  }
  return error;
}

/**
 * Feed a telemetry position. Collects points and auto-calibrates after a lap.
 */
export function feedCalibrationPosition(
  trackId: string,
  sourcePos: Point,
  lapNumber: number,
  outline: Point[],
  normalizedProgress?: number,
  boundary?: TrackBoundary
): void {
  if (!Number.isFinite(sourcePos.x) || !Number.isFinite(sourcePos.z) ||
      (sourcePos.x === 0 && sourcePos.z === 0) || !hasUsableOutline(outline)) return;

  let state = calibrations.get(trackId);
  if (state && lapNumber < state.lastLap) {
    state = { transform: null, sourcePoints: [], samplesByBin: Array(PROGRESS_BIN_COUNT).fill(null),
      lastLap: lapNumber, collecting: true, history: [], nextSequence: 1 };
    calibrations.set(trackId, state);
  }
  if (!state) {
    state = { transform: null, sourcePoints: [], samplesByBin: Array(PROGRESS_BIN_COUNT).fill(null),
      lastLap: lapNumber, collecting: true, history: [], nextSequence: 1 };
    calibrations.set(trackId, state);
  }
  if (state.transform) {
    state.lastLap = Math.max(state.lastLap, lapNumber);
    return;
  }
  const progress = Number.isFinite(normalizedProgress)
    ? Math.max(0, Math.min(1, normalizedProgress!))
    : normalizedArcLengths(outline)[closestPointIdx(outline, sourcePos)];
  if (!Number.isFinite(progress) || progress < 0 || progress > 1) return;
  const bin = Math.min(PROGRESS_BIN_COUNT - 1, Math.floor(progress * PROGRESS_BIN_COUNT));
  const previous = state.samplesByBin[bin];
  if (!previous || lapNumber > previous.lapNumber) {
    state.samplesByBin[bin] = { point: sourcePos, progress, lapNumber };
    state.sourcePoints = state.samplesByBin
      .filter((sample): sample is CalibrationSample => sample !== null)
      .map(sample => sample.point);
  }
  if (lapNumber > state.lastLap && state.sourcePoints.length > MIN_CALIBRATION_POINTS) {
    calibrate(trackId, outline, boundary);
  }
  state.lastLap = Math.max(state.lastLap, lapNumber);
}

function calibrate(trackId: string, outline: Point[], boundary?: TrackBoundary): void {
  const state = calibrations.get(trackId);
  if (!state || state.transform) return;
  const samples = state.samplesByBin.filter((sample): sample is CalibrationSample => sample !== null);
  if (samples.length < MIN_CALIBRATION_POINTS ||
      !hasEnoughSpatialCoverage(samples) ||
      !hasClosedLapCoverage(samples)) return;
  const result = buildAlignmentTransform(samples, outline, boundary);
  state.transform = result.transform;
  recordCalibration(state, samples, result);
  state.collecting = false;
}

export function calibrateFromPositions(
  trackId: string,
  positions: Point[],
  outline: Point[],
  boundary?: TrackBoundary
): boolean {
  if (!hasUsableOutline(outline)) return false;
  const filtered = collectSpatiallyDistinct(positions.filter(point =>
    Number.isFinite(point.x) && Number.isFinite(point.z) && !(point.x === 0 && point.z === 0)
  ), MIN_POINT_SEPARATION_SQ);
  if (filtered.length < MIN_CALIBRATION_POINTS) return false;
  const samplesByBin: Array<CalibrationSample | null> = Array(PROGRESS_BIN_COUNT).fill(null);
  for (let index = 0; index < filtered.length; index++) {
    const progress = index / filtered.length;
    const bin = Math.min(PROGRESS_BIN_COUNT - 1, Math.floor(progress * PROGRESS_BIN_COUNT));
    if (!samplesByBin[bin]) samplesByBin[bin] = { point: filtered[index]!, progress, lapNumber: 0 };
  }
  const samples = samplesByBin.filter((sample): sample is CalibrationSample => sample !== null);
  if (samples.length < MIN_CALIBRATION_POINTS) return false;
  const result = buildAlignmentTransform(samples, outline, boundary, false);
  const previous = calibrations.get(trackId);
  const state: CalibrationState = { transform: result.transform, sourcePoints: samples.map(sample => sample.point), samplesByBin,
    lastLap: 0, collecting: false, history: previous?.history ?? [], nextSequence: previous?.nextSequence ?? 1 };
  recordCalibration(state, samples, result);
  calibrations.set(trackId, state);
  return true;
}

/**
 * Get calibration state for API.
 */
export function getCalibrationStatus(trackId: string): {
  calibrated: boolean;
  collecting: boolean;
  pointsCollected: number;
  transform: Transform | null;
} {
  const state = calibrations.get(trackId);
  return {
    calibrated: state?.transform != null,
    collecting: state?.collecting ?? false,
    pointsCollected: state?.sourcePoints.length ?? 0,
    transform: state?.transform ?? null,
  };
}

export function getCalibrationComparison(trackId: string): {
  calibrated: boolean;
  pointsCollected: number;
  current: Transform | null;
  history: CalibrationHistoryEntry[];
} {
  const status = getCalibrationStatus(trackId);
  const state = calibrations.get(trackId);
  return { calibrated: status.calibrated, pointsCollected: status.pointsCollected, current: status.transform,
    history: state?.history.map(entry => ({ ...entry, transform: { ...entry.transform } })) ?? [] };
}

/**
 * Transform an array of points from outline/TUMFTM space to source space.
 * Uses live calibration if available, otherwise falls back to static alignment.
 * Returns null if no transform is available.
 */
export function transformToSourceSpace(
  trackId: string,
  points: Point[]
): Point[] | null {
  const liveTransform = calibrations.get(trackId)?.transform;
  const transform = liveTransform
    ? invertTransform(liveTransform)
    : staticTransforms.get(trackId);
  return transform ? points.map((point) => applyTransform(point, transform)) : null;
}
/**
 * Clear live calibration evidence for a track without evicting static alignment.
 * Call when starting an independent telemetry session/import.
 */
export function resetLiveCalibration(trackId: string): void {
  calibrations.delete(trackId);
}

/**
 * Compute and cache a static transform from TUMFTM coords to source coords
 * using arc-length correspondence. Both outlines trace the same closed track,
 * so we match points by their normalized distance around the loop. We also
 * search for the best rotational offset (where on the loop each outline starts).
 */
export function computeStaticAlignment(
  trackId: string,
  tumftmOutline: Point[],
  sourceOutline: Point[]
): void {
  if (staticTransforms.has(trackId)) return; // already computed
  if (tumftmOutline.length < 20 || sourceOutline.length < 20) return;

  const srcArc = normalizedArcLengths(tumftmOutline);
  const tgtArc = normalizedArcLengths(sourceOutline);

  // Sample N evenly spaced points from the source (TUMFTM)
  const N = Math.min(tumftmOutline.length, STATIC_ALIGNMENT_SAMPLES);
  const srcSampled = sampleByArc(tumftmOutline, srcArc, N);

  // Try different rotational offsets to find the best start-point alignment.
  // Test fixed rotational offsets and pick the one with lowest error.
  let bestTransform: Transform | null = null;
  let bestError = Infinity;

  for (let oi = 0; oi < STATIC_ALIGNMENT_OFFSET_STEPS; oi++) {
    const offset = oi / STATIC_ALIGNMENT_OFFSET_STEPS;
    const tgtSampled = sampleByArc(sourceOutline, tgtArc, N, offset);
    const transform = procrustes(srcSampled, tgtSampled);
    const error = alignmentErrorFromSamples(srcSampled, tgtSampled, transform);

    if (error < bestError) {
      bestError = error;
      bestTransform = transform;
    }
  }

  if (bestTransform) {
    staticTransforms.set(trackId, bestTransform);
    const rmse = Math.sqrt(bestError / N);
    console.log(
      `[Calibration] Static alignment for track ${trackId}: scale=${bestTransform.scale.toFixed(3)} rot=${(bestTransform.rotation * 180 / Math.PI).toFixed(1)}° RMSE=${rmse.toFixed(1)}m`
    );
  }
}
