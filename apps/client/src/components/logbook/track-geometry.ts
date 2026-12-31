import { formatTurnNumbers, turnNumbers } from "@raceiq/shared/racing/tracks/segment-label";
import type { Point, TrackSegment } from "@raceiq/shared/racing/tracks/track-info";

/** Longest side of a normalised outline, in SVG units. */
const OUTLINE_SIZE = 2000;
/** Points closer than this add nothing at any drawn size. */
const MIN_POINT_GAP = 4;

export interface OutlineGeometry {
  width: number;
  height: number;
  /** World position of the top left corner, and units per metre. */
  origin: Point;
  scale: number;
  /** Open path from start to finish; the last point does not repeat the first. */
  path: string;
  /** Full-resolution outline in the same units as `path`. */
  points: { x: number; y: number }[];
  /** Start line position and driving direction in radians. */
  start: { x: number; y: number; heading: number };
}

interface TrackCorner {
  label: string;
  startFrac: number;
  endFrac: number;
  right: boolean;
  x: number;
  y: number;
  /** Unit vector to the outside of the turn, where the label goes. */
  outX: number;
  outY: number;
}

/** Same projection as `drawTrack`: x runs right and z runs down for every game's `coordSystem`. */
export function outlineGeometry(outline: readonly Point[]): OutlineGeometry | null {
  if (outline.length < 2) return null;
  const xs = outline.map(({ x }) => x);
  const zs = outline.map(({ z }) => z);
  const minX = Math.min(...xs);
  const minZ = Math.min(...zs);
  const spanX = Math.max(...xs) - minX;
  const spanZ = Math.max(...zs) - minZ;
  const range = Math.max(spanX, spanZ);
  if (!(range > 0)) return null;
  const scale = OUTLINE_SIZE / range;
  const points = outline.map(({ x, z }) => ({ x: (x - minX) * scale, y: (z - minZ) * scale }));
  const drawn = [points[0]];
  for (const point of points) {
    const last = drawn[drawn.length - 1];
    if (Math.hypot(point.x - last.x, point.y - last.y) >= MIN_POINT_GAP) drawn.push(point);
  }
  const [start, next] = drawn;
  return {
    width: spanX * scale,
    height: spanZ * scale,
    origin: { x: minX, z: minZ },
    scale,
    path: drawn.map(({ x, y }, index) => `${index === 0 ? "M" : "L"}${x.toFixed(1)} ${y.toFixed(1)}`).join(""),
    points,
    start: { ...start, heading: Math.atan2(next.y - start.y, next.x - start.x) },
  };
}

/** Signed turn from one heading to the next, within half a turn. */
function headingChange(from: number, to: number): number {
  const change = (to - from) % (2 * Math.PI);
  if (change > Math.PI) return change - 2 * Math.PI;
  return change < -Math.PI ? change + 2 * Math.PI : change;
}

export function trackCorners({ points }: OutlineGeometry, segments: readonly TrackSegment[]): TrackCorner[] {
  const edges: { start: number; end: number; heading: number; x: number; y: number }[] = [];
  let length = 0;
  for (let i = 1; i < points.length; i++) {
    const dx = points[i].x - points[i - 1].x;
    const dy = points[i].y - points[i - 1].y;
    const step = Math.hypot(dx, dy);
    if (step === 0) continue;
    edges.push({ start: length, end: length + step, heading: Math.atan2(dy, dx), x: points[i - 1].x, y: points[i - 1].y });
    length += step;
  }
  if (edges.length === 0) return [];

  return segments
    .filter((segment) => segment.type === "corner" && segment.endFrac > segment.startFrac)
    .map((segment, index) => {
      const from = segment.startFrac * length;
      const to = segment.endFrac * length;
      const inside = edges.filter((edge) => edge.end >= from && edge.start <= to);
      let turn = 0;
      for (let i = 1; i < inside.length; i++) turn += headingChange(inside[i - 1].heading, inside[i].heading);
      const outerSide = turn >= 0 ? 1 : -1;
      const middle = (from + to) / 2;
      const edge = edges.find((candidate) => candidate.end >= middle) ?? edges[edges.length - 1];
      const alongX = Math.cos(edge.heading);
      const alongY = Math.sin(edge.heading);
      return {
        label: formatTurnNumbers(turnNumbers(segment)) || String(index + 1),
        startFrac: segment.startFrac,
        endFrac: segment.endFrac,
        right: segment.direction ? segment.direction === "right" : turn >= 0,
        x: edge.x + alongX * (middle - edge.start),
        y: edge.y + alongY * (middle - edge.start),
        outX: alongY * outerSide,
        outY: -alongX * outerSide,
      };
    });
}
