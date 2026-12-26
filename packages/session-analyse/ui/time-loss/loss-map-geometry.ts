import { makeTrackProjection } from "@raceiq/shared/racing/tracks/projection";
import type { AlignedLapSet } from "@raceiq/analysis-core/racing/laps/alignment/types";
import type { CornerLoss, LapLoss, LossLevel } from "@raceiq/analysis-core/racing/laps/corner-loss";
import type { Pt } from "../review/track-map-geometry";

export interface ScreenPoint { x: number; y: number }

type Projection = NonNullable<ReturnType<typeof makeTrackProjection>>;

function levelRuns(pts: ScreenPoint[], levels: LapLoss["levels"]) {
  const runs: { d: string; level: LossLevel }[] = [];
  let start = 0;
  for (let i = 1; i <= pts.length; i++) {
    if (i < pts.length && levels[i] === levels[start]) continue;
    const end = Math.min(i, pts.length - 1);
    runs.push({ level: levels[start], d: linePath(pts.slice(start, end + 1)) });
    start = i;
  }
  return runs;
}

const labelsOverlap = (a: ScreenPoint, b: ScreenPoint) => Math.abs(a.x - b.x) < 28 && Math.abs(a.y - b.y) < 22;

/** Places each corner's label outside the track, moved outwards until it clears the earlier labels. */
function cornerLabels(pts: ScreenPoint[], corners: readonly CornerLoss[]): ScreenPoint[] {
  const cx = pts.reduce((sum, p) => sum + p.x, 0) / pts.length;
  const cy = pts.reduce((sum, p) => sum + p.y, 0) / pts.length;
  const labels: ScreenPoint[] = [];
  for (const zone of corners) {
    const apex = pts[zone.apexIdx];
    const length = Math.hypot(apex.x - cx, apex.y - cy) || 1;
    const at = (out: number) => ({ x: apex.x + ((apex.x - cx) / length) * out, y: apex.y + ((apex.y - cy) / length) * out });
    let label = at(24);
    for (let out = 34; out <= 74 && labels.some((other) => labelsOverlap(other, label)); out += 10) label = at(out);
    labels.push(label);
  }
  return labels;
}

type Lap = AlignedLapSet["laps"][number];

const lapPath = ({ positionX, positionZ }: Lap): Pt[] => Array.from({ length: positionX.length }, (_, i) => ({ x: positionX[i], z: positionZ[i] }));

const linePath = (pts: readonly ScreenPoint[]) => `M${pts.map((p) => `${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join("L")}`;

function edgePoints(projection: Projection, points: Pt[]): string {
  return points.map((point) => { const p = projection.project(point); return `${p.x.toFixed(1)},${p.y.toFixed(1)}`; }).join(" ");
}

/** Longest stretch without a recorded sample that still counts as driven. */
const MAX_UNRECORDED_M = 30;

/** A lap's driven line on the map, broken where the recording has a hole. */
export function lapLine(projection: Projection, lap: Lap, stepMeters: number): string {
  const pts = lapPath(lap).map((point) => projection.project(point));
  const pieces: ScreenPoint[][] = [[]];
  for (let start = 0, end = 1; start < pts.length; start = end++) {
    while (end < pts.length && lap.sourceIndices[end] === lap.sourceIndices[start]) end++;
    if ((end - start) * stepMeters <= MAX_UNRECORDED_M) pieces.at(-1)!.push(...pts.slice(start, end));
    else pieces.push([]);
  }
  return pieces.filter((piece) => piece.length > 1).map(linePath).join("");
}

export function lossMapGeometry(lap: Lap, loss: LapLoss, edges: { left: Pt[]; right: Pt[] } | null, width: number, height: number) {
  const raw = lapPath(lap);
  const projection = makeTrackProjection(raw, { width, height, padPx: 50 });
  if (!projection) return null;
  const pts = raw.map((point) => projection.project(point));
  return {
    projection,
    pts,
    runs: levelRuns(pts, loss.levels),
    left: edges ? edgePoints(projection, edges.left) : null,
    right: edges ? edgePoints(projection, edges.right) : null,
    labels: cornerLabels(pts, loss.corners),
  };
}

/** World rectangle the map shows, centred on `focus` or on the whole track. */
export function visibleWorld({ scale: pxPerMetre, bounds, project }: Projection, focus: ScreenPoint | null, zoom: number, width: number, height: number) {
  const origin = project({ x: bounds.minX, z: bounds.minZ });
  const center = focus ?? { x: width / 2, y: height / 2 };
  return {
    x: bounds.minX + (center.x - origin.x) / pxPerMetre,
    z: bounds.minZ + (center.y - origin.y) / pxPerMetre,
    width: width / pxPerMetre / zoom,
    height: height / pxPerMetre / zoom,
  };
}

/** Close enough to tell racing lines a metre apart. */
const TURN_PX_PER_M = 6;

/** Zoom that shows a turn's racing lines. */
export const turnZoom = ({ scale: pxPerMetre }: Projection) => Math.max(1, TURN_PX_PER_M / pxPerMetre);

/** Index of the point closest to `target` within `reach`, or null. */
export function nearestPoint(pts: readonly ScreenPoint[], target: ScreenPoint, reach: number): number | null {
  let best = -1;
  let bestD = reach ** 2;
  pts.forEach((point, i) => {
    const d = (point.x - target.x) ** 2 + (point.y - target.y) ** 2;
    if (d < bestD) { bestD = d; best = i; }
  });
  return best < 0 ? null : best;
}
