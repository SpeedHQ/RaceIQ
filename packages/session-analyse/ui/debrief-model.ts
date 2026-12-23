import type { LapInsight } from "@raceiq/analysis-core/racing/analysis/laps/insights/types";
import type { AlignedLapSet } from "@raceiq/analysis-core/racing/laps/alignment/types";

export interface Point {
  x: number;
  z: number;
}

const MAX_PRIORITIES = 3;
const SEVERITY_RANK: Record<LapInsight["severity"], number> = { critical: 2, warning: 1, info: 0 };

/**
 * Quantified losses first, then unquantified faults by severity. Unquantified info findings are observations, not work items.
 * Detectors report the same fault once per wheel, so only the worst finding of each label is kept.
 */
export function selectPriorities(insights: readonly LapInsight[]): LapInsight[] {
  const ranked = insights
    .filter((insight) => (insight.timeLossS ?? 0) > 0 || insight.severity !== "info")
    .sort((a, b) => (b.timeLossS ?? 0) - (a.timeLossS ?? 0) || SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity]);
  const labels = new Set<string>();
  return ranked.filter(({ label }) => !labels.has(label) && labels.add(label)).slice(0, MAX_PRIORITIES);
}

export function insightFrames(insight: LapInsight): number[] {
  return insight.occurrencePackets.length > 0 ? insight.occurrencePackets : insight.frameIndices;
}

/** Lap-distance fraction of a recorded packet, or null when the lap is not in the aligned set. */
export function lapFractionOfFrame(set: AlignedLapSet | undefined, lapId: number, frame: number): number | null {
  const indices = set?.laps.find((lap) => lap.lapId === lapId)?.sourceIndices;
  if (!set || !indices) return null;
  const gridIndex = indices.findIndex((source) => source >= frame);
  return set.distanceFractions[gridIndex] ?? null;
}

export function cornerLabelsAt(corners: readonly { label: string; distanceStart: number; distanceEnd: number }[], fractions: readonly number[]): string[] {
  const labels = fractions.flatMap((fraction) => corners.find((corner) => fraction >= corner.distanceStart && fraction <= corner.distanceEnd)?.label ?? []);
  return [...new Set(labels)];
}

export interface TrackPath {
  viewBox: string;
  /** Longest side of the drawing, for sizing markers in track units. */
  span: number;
  /** Polyline points for a lap-distance range. */
  section: (start: number, end: number) => string;
  at: (fraction: number) => Point;
}

const MAX_CLOSING_GAP = 0.05;

export function buildTrackPath(outline: readonly Point[]): TrackPath | null {
  const points = outline.filter((point) => Number.isFinite(point.x) && Number.isFinite(point.z));
  if (points.length < 3) return null;
  const distances = [0];
  for (let i = 1; i < points.length; i++) distances.push(distances[i - 1]! + Math.hypot(points[i]!.x - points[i - 1]!.x, points[i]!.z - points[i - 1]!.z));
  const first = points[0]!;
  const last = points[points.length - 1]!;
  const gap = Math.hypot(first.x - last.x, first.z - last.z);
  if (gap > 0 && gap < distances[distances.length - 1]! * MAX_CLOSING_GAP) {
    points.push(first);
    distances.push(distances[distances.length - 1]! + gap);
  }
  const total = distances[distances.length - 1]!;
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const { x, z } of points) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  const span = Math.max(maxX - minX, maxZ - minZ);
  if (!(total > 0) || !(span > 0)) return null;
  const at = (fraction: number): Point => {
    const target = Math.min(1, Math.max(0, fraction)) * total;
    const upper = Math.max(1, distances.findIndex((distance) => distance >= target));
    const from = points[upper - 1]!;
    const to = points[upper]!;
    const length = distances[upper]! - distances[upper - 1]!;
    const t = length > 0 ? (target - distances[upper - 1]!) / length : 0;
    return { x: from.x + (to.x - from.x) * t, z: from.z + (to.z - from.z) * t };
  };
  const pad = span * 0.07;
  return {
    viewBox: `${minX - pad} ${minZ - pad} ${maxX - minX + pad * 2} ${maxZ - minZ + pad * 2}`,
    span,
    at,
    section: (start, end) =>
      [at(start), ...points.filter((_, i) => distances[i]! > start * total && distances[i]! < end * total), at(end)].map((point) => `${point.x},${point.z}`).join(" "),
  };
}
