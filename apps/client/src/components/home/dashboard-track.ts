import type { TrackOutlineData } from "@/components/SessionRecap";

interface TrackShape {
  /** Points scaled so the longer side is 1000 units. */
  points: (readonly [number, number])[];
  width: number;
  height: number;
  /** False for a point-to-point route, whose ends must not be joined. */
  closed: boolean;
}

const LONG_SIDE = 1000;
/** Recorded circuits can stop just short of their first point. */
const LARGEST_CLOSING_GAP = 60;

/** Scale an outline for drawing; one taller than `landscapeAbove` times its width is turned on its side. */
export function trackShape(outline: TrackOutlineData | undefined, landscapeAbove = 1.4): TrackShape | null {
  const source = (Array.isArray(outline) ? outline : outline?.points ?? []).filter(
    (point) => Number.isFinite(point.x) && Number.isFinite(point.z),
  );
  if (source.length < 3) return null;
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const point of source) {
    minX = Math.min(minX, point.x);
    maxX = Math.max(maxX, point.x);
    minZ = Math.min(minZ, point.z);
    maxZ = Math.max(maxZ, point.z);
  }
  const width = maxX - minX;
  const height = maxZ - minZ;
  if (width <= 0 || height <= 0) return null;
  const scale = LONG_SIDE / Math.max(width, height);
  const first = source[0]!, last = source[source.length - 1]!;
  const turn = height > width * landscapeAbove;
  return {
    points: source.map((point) => turn
      ? [(point.z - minZ) * scale, (maxX - point.x) * scale] as const
      : [(point.x - minX) * scale, (point.z - minZ) * scale] as const),
    width: (turn ? height : width) * scale,
    height: (turn ? width : height) * scale,
    closed: Math.hypot(last.x - first.x, last.z - first.z) * scale <= LARGEST_CLOSING_GAP,
  };
}

export function trackPath(points: TrackShape["points"], closed: boolean): string {
  return `M${points.map(([x, y]) => `${x.toFixed(1)} ${y.toFixed(1)}`).join("L")}${closed ? "Z" : ""}`;
}

/** Points between two lap fractions, measured by distance along the outline. */
export function trackSection(points: TrackShape["points"], start: number, end: number): TrackShape["points"] {
  const travelled = [0];
  for (let index = 1; index <= points.length; index++) {
    const [ax, ay] = points[index - 1]!;
    const [bx, by] = points[index % points.length]!;
    travelled.push(travelled[index - 1]! + Math.hypot(bx - ax, by - ay));
  }
  const total = travelled[points.length]!;
  const inside = (fraction: number) => start <= end
    ? fraction >= start && fraction <= end
    : fraction >= start || fraction <= end;
  const section = points
    .map((point, index) => ({ point, fraction: travelled[index]! / total }))
    .filter(({ fraction }) => inside(fraction));
  // A section across the finish line continues from the end of the outline to its start.
  if (start > end) section.sort((a, b) => Number(a.fraction <= end) - Number(b.fraction <= end));
  return section.map(({ point }) => point);
}

type Point = TrackShape["points"][number];

const POINT_SPACING = 12;
const SMOOTHING_PASSES = 3;

/** An even, slightly rounded line through the outline, with points close enough for a sector to start anywhere. */
export function smoothTrack({ points, closed }: TrackShape): Point[] {
  let line = points.flatMap(([x, y], index): Point[] => {
    const next = points[index + 1] ?? (closed ? points[0]! : null);
    if (!next) return [[x, y]];
    const steps = Math.max(1, Math.ceil(Math.hypot(next[0] - x, next[1] - y) / POINT_SPACING));
    return Array.from({ length: steps }, (_, step): Point => [x + (next[0] - x) * step / steps, y + (next[1] - y) * step / steps]);
  });
  for (let pass = 0; pass < SMOOTHING_PASSES; pass++) {
    const source = line;
    line = source.map((point, index): Point => {
      const before = source[index - 1] ?? (closed ? source[source.length - 1]! : point);
      const after = source[index + 1] ?? (closed ? source[0]! : point);
      return [(before[0] + 2 * point[0] + after[0]) / 4, (before[1] + 2 * point[1] + after[1]) / 4];
    });
  }
  return line;
}

/** Ends of a line of `reach` to each side, square to the track where `section` starts. */
export function trackCrossing(section: readonly Point[], reach: number): [Point, Point] {
  const [[x, y], [nextX, nextY]] = [section[0]!, section[Math.min(3, section.length - 1)]!];
  const length = Math.hypot(nextX - x, nextY - y) || 1;
  const [across, up] = [(nextY - y) / length * reach, (x - nextX) / length * reach];
  return [[x + across, y + up], [x - across, y - up]];
}

/** Where a section's label fits: beside its middle, on the side with more room. */
export function trackLabelPoint(section: readonly Point[], line: readonly Point[], offset: number): Point {
  const room = ([x, y]: Point) => Math.min(...line.map(([lineX, lineY]) => Math.hypot(lineX - x, lineY - y)));
  const [one, other] = trackCrossing(section.slice(Math.floor(section.length / 2)), offset);
  return room(one) >= room(other) ? one : other;
}
