import { makeTrackProjection } from "@raceiq/shared/racing/tracks/projection";
import type { AlignedLapTrace } from "@raceiq/analysis-core/racing/laps/alignment/types";
import type { CornerLoss, LapLoss } from "@raceiq/analysis-core/racing/laps/corner-loss";
import type { Pt } from "../review/track-map-geometry";

export interface ScreenPoint { x: number; y: number }

type Projection = NonNullable<ReturnType<typeof makeTrackProjection>>;

/** A piece of the track line in one colour. */
export interface ColorRun { d: string; color: string }

/** Cuts the line where the colour changes; `colors` has one entry per point. */
export function colorRuns(pts: readonly ScreenPoint[], colors: readonly string[]): ColorRun[] {
  const runs: ColorRun[] = [];
  let start = 0;
  for (let i = 1; i <= pts.length; i++) {
    if (i < pts.length && colors[i] === colors[start]) continue;
    const end = Math.min(i, pts.length - 1);
    runs.push({ color: colors[start], d: linePath(pts.slice(start, end + 1)) });
    start = i;
  }
  return runs;
}

const labelsOverlap = (a: ScreenPoint, b: ScreenPoint) => Math.abs(a.x - b.x) < 28 && Math.abs(a.y - b.y) < 22;

const TAG_EDGE_X = 14;
const TAG_EDGE_Y = 11;
const LABEL_TURNS = [0, 45, -45, 90, -90].map((degrees) => (degrees * Math.PI) / 180);
const LABEL_DISTANCES = [24, 34, 44, 54, 64, 74];

/** Places each corner's label outside the track, moved outwards and then sideways until it clears the earlier labels and the map's edges. */
function cornerLabels(pts: ScreenPoint[], corners: readonly CornerLoss[], mapWidth: number, mapHeight: number): ScreenPoint[] {
  const cx = pts.reduce((sum, p) => sum + p.x, 0) / pts.length;
  const cy = pts.reduce((sum, p) => sum + p.y, 0) / pts.length;
  const labels: ScreenPoint[] = [];
  const isFree = (at: ScreenPoint, turn: number) =>
    at.x >= TAG_EDGE_X && at.x <= mapWidth - TAG_EDGE_X && at.y >= TAG_EDGE_Y && at.y <= mapHeight - TAG_EDGE_Y
    && !labels.some((other) => labelsOverlap(other, at))
    && (turn === 0 || !pts.some((point, i) => i > 0 && touchesBox({ ...at, width: 28, height: 20 }, 2, pts[i - 1], point)));
  for (const zone of corners) {
    const apex = pts[zone.apexIdx];
    const outward = Math.atan2(apex.y - cy, apex.x - cx);
    const at = (turn: number, out: number) => ({ x: apex.x + Math.cos(outward + turn) * out, y: apex.y + Math.sin(outward + turn) * out });
    let label: ScreenPoint | undefined;
    for (const turn of LABEL_TURNS) {
      const out = LABEL_DISTANCES.find((distance) => isFree(at(turn, distance), turn));
      if (out === undefined) continue;
      label = at(turn, out);
      break;
    }
    const { x, y } = label ?? at(0, LABEL_DISTANCES[0]);
    labels.push({ x, y: Math.max(TAG_EDGE_Y, Math.min(mapHeight - TAG_EDGE_Y, y)) });
  }
  return labels;
}

/** A box given by its centre. */
interface Box extends ScreenPoint { width: number; height: number }

/** The box behind a corner's name, kept inside the map's sides. */
export function cornerTag(label: string, at: ScreenPoint, mapWidth: number): Box {
  const width = Math.max(26, label.length * 7 + 8);
  return { x: Math.max(width / 2 + 1, Math.min(mapWidth - width / 2 - 1, at.x)), y: at.y, width, height: 20 };
}

const boxesOverlap = (a: Box, b: Box) => Math.abs(a.x - b.x) < (a.width + b.width) / 2 && Math.abs(a.y - b.y) < (a.height + b.height) / 2;

/** Whether a line piece comes within `margin` of the box. */
function touchesBox(box: Box, margin: number, a: ScreenPoint, b: ScreenPoint): boolean {
  const halfW = box.width / 2 + margin, halfH = box.height / 2 + margin;
  const ax = a.x - box.x, ay = a.y - box.y, bx = b.x - box.x, by = b.y - box.y;
  if (Math.min(ax, bx) > halfW || Math.max(ax, bx) < -halfW || Math.min(ay, by) > halfH || Math.max(ay, by) < -halfH) return false;
  return Math.abs(ax * by - ay * bx) <= halfW * Math.abs(by - ay) + halfH * Math.abs(bx - ax);
}

const VALUE_CHAR_W = 7.4;
const VALUE_H = 14;
const VALUE_TRACK_GAP = 6;
const VALUE_EDGE_GAP = 4;
const VALUE_STEP = 8;
const VALUE_STEPS = 12;

/** Centres for the values beside their corner tags, clear of the track line, the map's edges, the tags and each other. */
export function placeCornerValues({ tags, texts, pts, width, height }: { tags: readonly Box[]; texts: readonly (string | undefined)[]; pts: readonly ScreenPoint[]; width: number; height: number }): (ScreenPoint | undefined)[] {
  const taken = [...tags];
  const isFree = (box: Box) =>
    Math.abs(box.x - width / 2) <= (width - box.width) / 2 - VALUE_EDGE_GAP
    && Math.abs(box.y - height / 2) <= (height - box.height) / 2 - VALUE_EDGE_GAP
    && !taken.some((other) => boxesOverlap(other, box))
    && !pts.some((point, i) => i > 0 && touchesBox(box, VALUE_TRACK_GAP, pts[i - 1], point));
  return texts.map((text, i) => {
    if (!text) return undefined;
    const tag = tags[i];
    const valueW = text.length * VALUE_CHAR_W;
    const out = tag.x < width / 2 ? -1 : 1;
    const directions = [[out, 0], [-out, 0], [0, 1], [0, -1], [out, 1], [out, -1], [-out, 1], [-out, -1]];
    for (let step = 0; step < VALUE_STEPS; step++) {
      for (const [dx, dy] of directions) {
        const box = {
          x: tag.x + dx * ((tag.width + valueW) / 2 + 5 + step * VALUE_STEP),
          y: tag.y + dy * ((tag.height + VALUE_H) / 2 + 2 + step * VALUE_STEP),
          width: valueW, height: VALUE_H,
        };
        if (!isFree(box)) continue;
        taken.push(box);
        return { x: box.x, y: box.y };
      }
    }
    return undefined;
  });
}

type Lap = Pick<AlignedLapTrace, "positionX" | "positionZ">;

const lapPath = ({ positionX, positionZ }: Lap): Pt[] => Array.from({ length: positionX.length }, (_, i) => ({ x: positionX[i], z: positionZ[i] }));

const linePath = (pts: readonly ScreenPoint[]) => `M${pts.map((p) => `${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join("L")}`;

function edgePoints(projection: Projection, points: Pt[]): string {
  return points.map((point) => { const p = projection.project(point); return `${p.x.toFixed(1)},${p.y.toFixed(1)}`; }).join(" ");
}

/** Longest stretch without a recorded sample that still counts as driven. */
const MAX_UNRECORDED_M = 30;

/** A lap's driven line on the map, broken where the recording has a hole. */
export function lapLine(projection: Projection, lap: Lap & Pick<AlignedLapTrace, "sourceIndices">, stepMeters: number): string {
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
    left: edges ? edgePoints(projection, edges.left) : null,
    right: edges ? edgePoints(projection, edges.right) : null,
    labels: cornerLabels(pts, loss.corners, width, height),
  };
}

/** World rectangle in metres; `x` and `z` are its centre. */
export interface WorldRect {
  x: number;
  z: number;
  width: number;
  height: number;
}

/** CSS transform that lays a picture as wide as the map over the world `view` shows. */
export function photoTransform(photo: WorldRect, view: WorldRect): string {
  const left = (photo.x - photo.width / 2 - (view.x - view.width / 2)) / view.width;
  const top = (photo.z - photo.height / 2 - (view.z - view.height / 2)) * photo.width / (view.width * photo.height);
  return `translate(${left * 100}%, ${top * 100}%) scale(${photo.width / view.width})`;
}

/** World rectangle the map shows, centred on `focus` or on the whole track. */
export function visibleWorld({ scale: pxPerMetre, bounds, project }: Projection, focus: ScreenPoint | null, zoom: number, width: number, height: number): WorldRect {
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
