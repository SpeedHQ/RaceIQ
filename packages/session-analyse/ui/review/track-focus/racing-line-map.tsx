import type { GeneratedLine, RacingLinePhase } from "@raceiq/shared/racing/tracks/racing-line-contract";
import { m } from "@raceiq/client-platform/messages";
import type { Pt } from "../track-map-geometry";

export interface TrackEdges { left: Pt[]; right: Pt[] }

/** Line point at lap distance `distance` (meters from points[0]), wrapping past the lap length. */
export function pointAtDistance(line: GeneratedLine, distance: number): Pt | null {
  const count = line.points.length;
  if (count === 0 || line.distance.length !== count) return null;
  const at = line.length > 0 ? ((distance % line.length) + line.length) % line.length : distance;
  let low = 0;
  let high = count - 1;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    if (line.distance[mid]! <= at) low = mid;
    else high = mid - 1;
  }
  const [startX, startZ] = line.points[low]!;
  const [nextX, nextZ] = line.points[(low + 1) % count]!;
  const span = (low === count - 1 ? line.length : line.distance[low + 1]!) - line.distance[low]!;
  const t = span > 0 ? Math.min(1, Math.max(0, (at - line.distance[low]!) / span)) : 0;
  return { x: startX + (nextX - startX) * t, z: startZ + (nextZ - startZ) * t };
}

const PHASE_COLOR: Record<RacingLinePhase, string> = {
  brake: "var(--status-danger)",
  corner: "var(--status-warning)",
  throttle: "var(--status-success)",
  full: "var(--status-success)",
};

export const svgPoints = (points: readonly Pt[]) => points.map(({ x, z }) => `${x.toFixed(2)},${z.toFixed(2)}`).join(" ");

/** Consecutive stretches of the suggested line in one color, closed over the start line. */
export function phaseRuns(line: GeneratedLine): { color: string; points: string }[] {
  const runs: { color: string; points: Pt[] }[] = [];
  const at = (index: number): Pt => {
    const [x, z] = line.points[index % line.points.length]!;
    return { x, z };
  };
  for (let index = 0; index < line.points.length; index++) {
    const color = PHASE_COLOR[line.phase[index]!];
    const current = runs[runs.length - 1];
    if (current?.color === color) current.points.push(at(index + 1));
    else runs.push({ color, points: [at(index), at(index + 1)] });
  }
  return runs.map(({ color, points }) => ({ color, points: svgPoints(points) }));
}

const nearest = (points: readonly Pt[], to: Pt) =>
  points.reduce((best, point) => (Math.hypot(point.x - to.x, point.z - to.z) < Math.hypot(best.x - to.x, best.z - to.z) ? point : best));

const FLAG_ROWS = 2;
/** Half the road width where the track has no recorded edges, meters. */
const DEFAULT_HALF_WIDTH = 6;

/** The checkered start line across the road. `far` widens it so it still reads with the whole lap in view. */
export function startFlag(line: GeneratedLine, edges: TrackEdges | null, far: boolean): { points: string; dark: boolean }[] {
  const start = pointAtDistance(line, 0);
  const ahead = pointAtDistance(line, 5);
  if (!start || !ahead) return [];
  const length = Math.hypot(ahead.x - start.x, ahead.z - start.z);
  if (length === 0) return [];
  const along = { x: (ahead.x - start.x) / length, z: (ahead.z - start.z) / length };
  const left = edges && nearest(edges.left, start);
  const right = edges && nearest(edges.right, start);
  const center = left && right ? { x: (left.x + right.x) / 2, z: (left.z + right.z) / 2 } : start;
  const roadHalf = left && right ? Math.abs((right.z - left.z) * along.x - (right.x - left.x) * along.z) / 2 : DEFAULT_HALF_WIDTH;
  const half = roadHalf * (far ? 5 : 1.15);
  const columns = far ? 6 : 5;
  const side = (half * 2) / columns;
  const corner = (u: number, v: number): Pt => ({ x: center.x + along.x * u - along.z * v, z: center.z + along.z * u + along.x * v });
  return Array.from({ length: FLAG_ROWS * columns }, (_, index) => {
    const row = Math.floor(index / columns);
    const column = index % columns;
    const u = (row - FLAG_ROWS / 2) * side;
    const v = column * side - half;
    return { points: svgPoints([corner(u, v), corner(u + side, v), corner(u + side, v + side), corner(u, v + side)]), dark: (row + column) % 2 === 1 };
  });
}

export type MarkerKind = "brake" | "apex" | "full-throttle" | "lap-brake" | "lap-full-throttle";

const MARKER_COLOR: Record<MarkerKind, string> = {
  brake: "var(--status-danger)",
  apex: "var(--status-warning)",
  "full-throttle": "var(--status-success)",
  "lap-brake": "var(--status-danger)",
  "lap-full-throttle": "var(--status-success)",
};

/** `size` is half the marker in map units; the driver's own points are hollow. */
export function MapMarker({ kind, corner, at: { x, z }, size, opacity }: { kind: MarkerKind; corner: number; at: Pt; size: number; opacity: number }) {
  const color = MARKER_COLOR[kind];
  const own = kind === "lap-brake" || kind === "lap-full-throttle";
  const common = {
    "data-testid": "racing-line-map-marker",
    "data-corner": corner,
    "data-kind": kind,
    fill: own ? "var(--app-bg)" : color,
    fillOpacity: own ? 0.35 : 1,
    stroke: own ? color : "var(--app-bg)",
    strokeWidth: size * (own ? 0.34 : 0.28),
    opacity,
  };
  if (kind === "apex") return <circle cx={x} cy={z} r={size} {...common} />;
  const tip = kind === "brake" || kind === "lap-brake" ? size : -size;
  return <polygon points={`${x - size},${z - tip} ${x + size},${z - tip} ${x},${z + tip}`} {...common} />;
}

const TRIANGLE_SIDES = "size-0 border-x-4 border-x-transparent";

export function RacingLineLegend() {
  return (
    <div className="pointer-events-none absolute top-3.5 left-3.5 z-10 flex rounded-2xl bg-app-card/85 px-2.5 py-1.5 max-w-[calc(100%-9rem)] flex-wrap gap-x-3 gap-y-0.5 text-app-caption text-app-text-muted" data-testid="racing-line-map-legend">
      <span className="inline-flex items-center gap-1.5"><span className="h-1.5 w-3 rounded-sm bg-app-accent" />{m.racing_line_map_your_lap()}</span>
      <span className="inline-flex items-center gap-1.5"><span className="h-1 w-3 rounded-sm bg-linear-to-r from-status-danger via-status-warning to-status-success" />{m.racing_line_map_suggested_line()}</span>
      <span className="inline-flex items-center gap-1.5"><span className={`${TRIANGLE_SIDES} border-t-[7px] border-t-status-danger`} />{m.racing_line_map_brake()}</span>
      <span className="inline-flex items-center gap-1.5"><span className="size-2 rounded-full bg-status-warning" />{m.racing_line_map_apex()}</span>
      <span className="inline-flex items-center gap-1.5"><span className={`${TRIANGLE_SIDES} border-b-[7px] border-b-status-success`} />{m.racing_line_map_full_throttle()}</span>
    </div>
  );
}
