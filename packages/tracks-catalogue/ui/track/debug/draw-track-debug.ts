import { m } from "@raceiq/client-platform/messages";
import { SECTOR_COLOR_VARS, TRACK_CORNER_COLOR_VARS, TRACK_STRAIGHT_COLOR_VARS, VISUALIZATION_COLOR_VARS } from "@raceiq/scene-3d/colors";
import { pointBounds } from "@raceiq/shared/racing/tracks/projection";
import { segmentDisplayNames } from "@raceiq/shared/racing/tracks/segment-label";
import type { Point, TrackBoundaries, TrackSectors } from "@raceiq/shared/racing/tracks/track-info";

type Ctx = CanvasRenderingContext2D;
type ToCanvas = (x: number, z: number) => [number, number];
type Segments = TrackSectors["segments"];
type SectorBounds = { s1End: number; s2End: number };

type TrackDebugView = {
  outline: Point[];
  boundaries: TrackBoundaries | null;
  displaySectors?: TrackSectors | null;
  sectorBounds?: SectorBounds | null;
  overlayMode: "segments" | "sectors";
  editingSegments?: boolean;
  editingSectors?: boolean;
  zoom: number;
  pan: { x: number; z: number };
};

const PADDING = 20;
const TICK_HALF = 12;

/** Fits the outline and its boundaries into the canvas, then applies the driver's zoom and pan. */
function createProjection({ outline, boundaries, zoom, pan }: TrackDebugView, w: number, h: number): ToCanvas | null {
  const bounds = pointBounds(boundaries ? [...outline, ...boundaries.leftEdge, ...boundaries.rightEdge] : outline);
  if (!bounds) return null;
  const { minX, maxX, minZ, maxZ } = bounds;
  const rangeX = maxX - minX || 1;
  const rangeZ = maxZ - minZ || 1;
  const scale = Math.min((w - PADDING * 2) / rangeX, (h - PADDING * 2) / rangeZ) * zoom;
  const offsetX = (w - rangeX * scale) / 2 + pan.x;
  const offsetZ = (h - rangeZ * scale) / 2 + pan.z;
  return (x, z) => [offsetX + (x - minX) * scale, offsetZ + (z - minZ) * scale];
}

/** Starts a new path along `points`, from index `first` to and including index `last`. */
function tracePath(ctx: Ctx, toCanvas: ToCanvas, points: Point[], first = 0, last = points.length - 1) {
  ctx.beginPath();
  const [startX, startY] = toCanvas(points[first].x, points[first].z);
  ctx.moveTo(startX, startY);
  for (let i = first + 1; i <= last; i++) {
    const [x, y] = toCanvas(points[i].x, points[i].z);
    ctx.lineTo(x, y);
  }
}

function drawCorridorFill(ctx: Ctx, toCanvas: ToCanvas, leftEdge: Point[], rightEdge: Point[]) {
  tracePath(ctx, toCanvas, leftEdge);
  for (let i = rightEdge.length - 1; i >= 0; i--) {
    const [x, y] = toCanvas(rightEdge[i].x, rightEdge[i].z);
    ctx.lineTo(x, y);
  }
  ctx.closePath();
  ctx.fillStyle = "color-mix(in srgb, var(--app-border) 30%, transparent)";
  ctx.fill();
}

/** Colors each edge span by the segment it belongs to; without segments the edge is one plain line. */
function drawEdge(ctx: Ctx, toCanvas: ToCanvas, edge: Point[], segments: Segments | null) {
  if (!segments) {
    tracePath(ctx, toCanvas, edge);
    ctx.strokeStyle = "var(--app-text-dim)";
    ctx.lineWidth = 1.5;
    ctx.stroke();
    return;
  }
  for (const [index, segment] of segments.entries()) {
    const start = Math.max(0, Math.floor(segment.startFrac * edge.length));
    const end = Math.min(edge.length - 1, Math.ceil(segment.endFrac * edge.length));
    if (start >= end) continue;
    tracePath(ctx, toCanvas, edge, start, end);
    ctx.strokeStyle = VISUALIZATION_COLOR_VARS[index % VISUALIZATION_COLOR_VARS.length];
    ctx.lineWidth = 2;
    ctx.stroke();
  }
}

function drawPitLane(ctx: Ctx, toCanvas: ToCanvas, pitLane: Point[]) {
  tracePath(ctx, toCanvas, pitLane);
  ctx.strokeStyle = "var(--app-accent)";
  ctx.lineWidth = 2;
  ctx.setLineDash([6, 4]);
  ctx.globalAlpha = 0.6;
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.globalAlpha = 1;
}

function drawBoundaries(ctx: Ctx, toCanvas: ToCanvas, { leftEdge, rightEdge, pitLane }: TrackBoundaries, segments: Segments | null) {
  if (leftEdge.length <= 2 || rightEdge.length <= 2) return;
  drawCorridorFill(ctx, toCanvas, leftEdge, rightEdge);
  ctx.globalAlpha = 0.85;
  drawEdge(ctx, toCanvas, leftEdge, segments);
  drawEdge(ctx, toCanvas, rightEdge, segments);
  ctx.globalAlpha = 1;
  if (pitLane && pitLane.length > 1) drawPitLane(ctx, toCanvas, pitLane);
}

/** Midpoint of the left and right edge per index, or null when an edge is missing. */
function edgeMidpoints(boundaries: TrackBoundaries | null): Point[] | null {
  if (!boundaries?.leftEdge?.length || !boundaries.rightEdge?.length) return null;
  const { leftEdge, rightEdge } = boundaries;
  const count = Math.min(leftEdge.length, rightEdge.length);
  const points: Point[] = new Array(count);
  for (let i = 0; i < count; i++) {
    points[i] = { x: (leftEdge[i].x + rightEdge[i].x) / 2, z: (leftEdge[i].z + rightEdge[i].z) / 2 };
  }
  return points;
}

function drawRecordedLine(ctx: Ctx, toCanvas: ToCanvas, outline: Point[]) {
  ctx.strokeStyle = "var(--app-text)";
  ctx.lineWidth = 2.5;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  tracePath(ctx, toCanvas, outline);
  const [startX, startY] = toCanvas(outline[0].x, outline[0].z);
  ctx.lineTo(startX, startY);
  ctx.stroke();
}

function drawSegmentStroke(ctx: Ctx, toCanvas: ToCanvas, line: Point[], type: Segments[number]["type"], start: number, end: number) {
  tracePath(ctx, toCanvas, line, start, end);
  ctx.strokeStyle = type === "corner" ? "color-mix(in srgb, var(--track-corner-overlay) 70%, transparent)" : "color-mix(in srgb, var(--track-straight-overlay) 60%, transparent)";
  ctx.lineWidth = 4;
  ctx.globalAlpha = 0.8;
  ctx.stroke();
  ctx.globalAlpha = 1;
}

function drawSegmentLabel(ctx: Ctx, [x, y]: [number, number], label: string, type: Segments[number]["type"]) {
  ctx.font = "var(--font-weight-bold) var(--text-app-caption) var(--font-mono)";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillStyle = "var(--app-surface)";
  const { width } = ctx.measureText(label);
  ctx.fillRect(x - width / 2 - 2, y - 7, width + 4, 14);
  ctx.fillStyle = type === "corner" ? TRACK_CORNER_COLOR_VARS[0] : TRACK_STRAIGHT_COLOR_VARS[0];
  ctx.fillText(label, x, y);
}

/** A dashed tick across the line where each segment starts. */
function drawSegmentTicks(ctx: Ctx, toCanvas: ToCanvas, line: Point[], segments: Segments) {
  const n = line.length;
  ctx.lineWidth = 2;
  ctx.strokeStyle = "color-mix(in srgb, var(--app-text) 85%, transparent)";
  ctx.setLineDash([3, 2]);
  for (const segment of segments) {
    const index = Math.floor(segment.startFrac * n);
    const before = line[(index - 1 + n) % n];
    const after = line[(index + 1) % n];
    const [tx, ty] = toCanvas(line[index].x, line[index].z);
    const [ax, ay] = toCanvas(before.x, before.z);
    const [bx, by] = toCanvas(after.x, after.z);
    const dx = bx - ax;
    const dy = by - ay;
    const len = Math.hypot(dx, dy) || 1;
    const px = -dy / len;
    const py = dx / len;
    ctx.beginPath();
    ctx.moveTo(tx - px * TICK_HALF, ty - py * TICK_HALF);
    ctx.lineTo(tx + px * TICK_HALF, ty + py * TICK_HALF);
    ctx.stroke();
  }
  ctx.setLineDash([]);
}

function drawSegments(ctx: Ctx, toCanvas: ToCanvas, line: Point[], segments: Segments, editing: boolean) {
  const n = line.length;
  // Unnamed segments carry number, not bare type marker: "T7"/"S3".
  const labels = segmentDisplayNames(segments);
  for (const [index, segment] of segments.entries()) {
    const start = Math.floor(segment.startFrac * n);
    const end = Math.min(Math.ceil(segment.endFrac * n), n - 1);
    if (start >= end) continue;
    // Continuous colored stroke only while editing — otherwise ticks + labels alone.
    if (editing) drawSegmentStroke(ctx, toCanvas, line, segment.type, start, end);
    const middle = line[Math.floor((start + end) / 2)];
    drawSegmentLabel(ctx, toCanvas(middle.x, middle.z), labels[index], segment.type);
  }
  drawSegmentTicks(ctx, toCanvas, line, segments);
}

function drawSectors(ctx: Ctx, toCanvas: ToCanvas, line: Point[], { s1End, s2End }: SectorBounds) {
  const n = line.length;
  const limits = [0, Math.floor(s1End * n), Math.floor(s2End * n), n - 1];
  for (let sector = 0; sector < limits.length - 1; sector++) {
    const from = limits[sector];
    const to = limits[sector + 1];
    if (from >= to) continue;
    tracePath(ctx, toCanvas, line, from, to);
    ctx.strokeStyle = SECTOR_COLOR_VARS[sector];
    ctx.lineWidth = 4;
    ctx.globalAlpha = 0.65;
    ctx.stroke();
    ctx.globalAlpha = 1;
  }
}

function drawStartMarker(ctx: Ctx, [x, y]: [number, number]) {
  ctx.beginPath();
  ctx.arc(x, y, 5, 0, Math.PI * 2);
  ctx.fillStyle = "var(--track-start)";
  ctx.fill();
  ctx.strokeStyle = "var(--app-surface)";
  ctx.lineWidth = 1.5;
  ctx.stroke();
}

function drawLegend(ctx: Ctx, h: number, boundaries: TrackBoundaries | null) {
  ctx.font = "var(--text-app-compact) var(--font-mono)";
  ctx.textAlign = "left";
  const legendY = h - 10;
  const drawEntry = (color: string, x: number, label: string) => {
    ctx.fillStyle = color;
    ctx.fillRect(x, legendY - 5, 14, 2);
    ctx.fillText(label, x + 18, legendY);
  };
  drawEntry("var(--track-centerline)", 10, m.trackdebugpanel_legend_center());
  if (!boundaries) return;
  drawEntry("var(--track-boundary-left)", 82, m.trackdebugpanel_left_edge());
  drawEntry("var(--track-boundary-right)", 172, m.trackdebugpanel_right_edge());
  if (boundaries.pitLane) drawEntry("var(--track-pit-lane)", 340, m.trackdebugpanel_pit_lane());
}

export function drawTrackDebug(ctx: Ctx, w: number, h: number, view: TrackDebugView) {
  const { outline, boundaries, displaySectors, sectorBounds, overlayMode, editingSegments, editingSectors } = view;
  const toCanvas = createProjection(view, w, h);
  if (!toCanvas) return;
  const segments = overlayMode === "segments" && displaySectors?.segments.length ? displaySectors.segments : null;

  if (boundaries && !editingSegments && !editingSectors) drawBoundaries(ctx, toCanvas, boundaries, segments);
  // With both edges visible the corridor already shows the track, so only the overlays follow its middle.
  const midpoints = edgeMidpoints(boundaries);
  if (!midpoints) drawRecordedLine(ctx, toCanvas, outline);
  const line = midpoints ?? outline;
  if (segments) drawSegments(ctx, toCanvas, line, segments, Boolean(editingSegments));
  else if (overlayMode === "sectors" && sectorBounds) drawSectors(ctx, toCanvas, line, sectorBounds);

  drawStartMarker(ctx, toCanvas(line[0].x, line[0].z));
  drawLegend(ctx, h, boundaries);
}
