import { SceneBuilder } from "./scene";
import { drawPitLines, fillWithBorder, traceLine } from "@raceiq/client-platform/canvas/draw-track";
import { SECTOR_COLOR_VARS } from "@raceiq/scene-3d/colors";
import { syncCanvasSize } from "@raceiq/client-platform/canvas/canvas-size";
import { getSemanticCanvasContext } from "@raceiq/scene-3d/rendering/css-canvas";
import { projectPointOntoPath } from "./path";
import { semanticNumber } from "@raceiq/scene-3d/semantic-frame";
import {
  type Point,
  type TrackHighlight,
  type TrackMapSource,
  type TrackTransform,
  type TrackZoomBehavior,
} from "./types";

const HIGHLIGHT_COLORS: Record<TrackHighlight["color"], { stroke: string; width: number }> = {
  good: { stroke: "color-mix(in srgb, var(--severity-nominal) 70%, transparent)", width: 6 },
  warning: { stroke: "color-mix(in srgb, var(--severity-caution) 70%, transparent)", width: 6 },
  critical: { stroke: "color-mix(in srgb, var(--severity-critical) 70%, transparent)", width: 6 },
};

interface StaticTrackOptions extends TrackMapSource {
  canvas: HTMLCanvasElement;
  previousScene?: SceneBuilder | null;
  resolvedPositions: Point[];
  highlights?: TrackHighlight[] | null;
  showInputs?: boolean;
  showRaceLine?: boolean;
  showTrace: boolean;
  rotateWithCar: boolean;
  zoom: number;
  zoomBehavior?: TrackZoomBehavior;
}

type ToCanvas = (x: number, z: number) => [number, number];
interface TrackLayout {
  closed: boolean;
  /** The mapped track, when it has points. */
  reference: Point[] | null;
  /** The driven line, when it is long enough to draw. */
  trace: Point[] | null;
  /** Whichever of the two the map shows. */
  displayOutline: Point[];
  /** The line that sectors, segments and labels follow. */
  overlayOutline: Point[];
  mapLabels: TrackMapSource["mapLabels"];
  sections: { leftEdge: Point[]; rightEdge: Point[] }[];
}
/** The overlay line with the distance travelled at each point. */
interface OverlayPath { points: Point[]; cumulative: number[]; totalDistance: number }

function clearCanvas(canvas: HTMLCanvasElement): void {
  const context = getSemanticCanvasContext(canvas);
  if (!context) return;
  context.save();
  context.setTransform(1, 0, 0, 1, 0, 0);
  context.clearRect(0, 0, canvas.width, canvas.height);
  context.restore();
}

function trackSections(boundaries: TrackMapSource["boundaries"]): TrackLayout["sections"] {
  const hasEdges = boundaries?.coordSystem && boundaries.leftEdge?.length > 2 && boundaries.rightEdge?.length > 2;
  return hasEdges ? [boundaries, ...(boundaries.additionalSections ?? [])] : [];
}

function anchorLabels(labels: TrackMapSource["mapLabels"], path: Point[]): TrackMapSource["mapLabels"] {
  return labels?.map((label) => {
    const anchored = projectPointOntoPath(label, path);
    return anchored ? { ...label, ...anchored } : label;
  });
}

function chooseOutline(reference: Point[] | null, trace: Point[] | null, showTrace: boolean): Point[] | null {
  return showTrace ? trace ?? reference : reference ?? trace;
}

function layoutTrack({ outline, closed = true, showTrace, boundaries, mapLabels }: StaticTrackOptions, drivenPoints: Point[]): TrackLayout | null {
  const reference = outline?.length ? outline : null;
  const trace = drivenPoints.length > 2 ? drivenPoints : null;
  const displayOutline = chooseOutline(reference, trace, showTrace);
  if (!displayOutline) return null;
  const centerLine = boundaries?.centerLine;
  const overlayOutline = closed && centerLine && centerLine.length > 1 ? centerLine : displayOutline;
  return { closed, reference, trace, displayOutline, overlayOutline, mapLabels: anchorLabels(mapLabels, overlayOutline), sections: trackSections(boundaries) };
}

/** The zoomed map shows the track at three times its fitted size. */
function zoomFactor({ zoomBehavior = "default", rotateWithCar }: StaticTrackOptions): number {
  return zoomBehavior === "zoomed" || (zoomBehavior === "default" && rotateWithCar) ? 3 : 1;
}

function fitTrack(w: number, h: number, zoom: number, factor: number, layout: TrackLayout): TrackTransform {
  const { displayOutline, overlayOutline, mapLabels, sections } = layout;
  const pointGroups = [displayOutline, overlayOutline, ...sections.flatMap(({ leftEdge, rightEdge }) => [leftEdge, rightEdge]), mapLabels ?? []];
  let minX = Infinity,
    maxX = -Infinity,
    minZ = Infinity,
    maxZ = -Infinity;
  for (const points of pointGroups)
    for (const p of points) {
      if (!Number.isFinite(p.x) || !Number.isFinite(p.z)) continue;
      minX = Math.min(minX, p.x);
      maxX = Math.max(maxX, p.x);
      minZ = Math.min(minZ, p.z);
      maxZ = Math.max(maxZ, p.z);
    }
  const rangeX = maxX - minX || 1;
  const rangeZ = maxZ - minZ || 1;
  const padding = 40;
  const scale = Math.min((w - padding * 2) / rangeX, (h - padding * 2) / rangeZ) * zoom * factor;
  const offW = Math.max(w, rangeX * scale + padding * 2);
  const offH = Math.max(h, rangeZ * scale + padding * 2);
  return { w, h, offsetX: (offW - rangeX * scale) / 2, offsetZ: (offH - rangeZ * scale) / 2, scale, minX, minZ, displayOutline, offW, offH };
}

function measurePath(points: Point[]): OverlayPath {
  const cumulative = [0];
  for (let i = 1; i < points.length; i++) cumulative.push(cumulative[i - 1] + Math.hypot(points[i].x - points[i - 1].x, points[i].z - points[i - 1].z));
  return { points, cumulative, totalDistance: cumulative[points.length - 1] || 1 };
}

function overlayIndex({ points, cumulative, totalDistance }: OverlayPath, fraction: number): number {
  const target = fraction * totalDistance;
  let lo = 0,
    hi = points.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (cumulative[mid] < target) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function strokeRange(ctx: SceneBuilder, overlay: OverlayPath, toCanvas: ToCanvas, startIdx: number, endIdx: number, color: string, width: number): void {
  if (startIdx >= endIdx) return;
  ctx.beginPath();
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = "round";
  traceLine(ctx, overlay.points, toCanvas, startIdx, endIdx);
  ctx.stroke();
}

function drawSurface(ctx: SceneBuilder, left: Point[], right: Point[], toCanvas: ToCanvas): void {
  if (left.length < 2 || right.length < 2) return;
  ctx.beginPath();
  traceLine(ctx, left, toCanvas);
  for (let i = right.length - 1; i >= 0; i--) ctx.lineTo(...toCanvas(right[i].x, right[i].z));
  ctx.closePath();
  ctx.fillStyle = "color-mix(in srgb, var(--track-surface) 25%, transparent)";
  ctx.fill();
  ctx.strokeStyle = "color-mix(in srgb, var(--track-edge) 35%, transparent)";
  ctx.lineWidth = 1;
  for (const edge of [left, right]) {
    ctx.beginPath();
    traceLine(ctx, edge, toCanvas);
    ctx.stroke();
  }
}

/** Strokes the line, leaving a gap at every point without a position. */
function strokeKnownPoints(ctx: SceneBuilder, points: Point[], toCanvas: ToCanvas, close: boolean): void {
  let penDown = false;
  for (const point of points) {
    if (!Number.isFinite(point.x) || !Number.isFinite(point.z)) {
      penDown = false;
      continue;
    }
    const [x, y] = toCanvas(point.x, point.z);
    if (penDown) ctx.lineTo(x, y);
    else ctx.moveTo(x, y);
    penDown = true;
  }
  if (close) ctx.closePath();
  ctx.stroke();
}

function drawOutline(ctx: SceneBuilder, outline: Point[], toCanvas: ToCanvas, showInputs: boolean, close: boolean): void {
  ctx.beginPath();
  ctx.strokeStyle = showInputs ? "var(--track-outline-strong)" : "var(--track-outline)";
  ctx.lineWidth = showInputs ? 0.75 : 4;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  strokeKnownPoints(ctx, outline, toCanvas, close);
}

/** The reference map, faint under the driven line. */
function drawReferenceUnderlay(ctx: SceneBuilder, reference: Point[], toCanvas: ToCanvas, closed: boolean): void {
  ctx.beginPath();
  ctx.strokeStyle = "var(--track-outline)";
  ctx.globalAlpha = 0.45;
  ctx.lineWidth = 2;
  traceLine(ctx, reference, toCanvas);
  if (closed) ctx.closePath();
  ctx.stroke();
  ctx.globalAlpha = 1;
}

function drawRaceLine(ctx: SceneBuilder, raceLine: Point[] | null | undefined, toCanvas: ToCanvas): void {
  if (!raceLine || raceLine.length < 2) return;
  ctx.beginPath();
  traceLine(ctx, raceLine, toCanvas);
  ctx.closePath();
  ctx.globalAlpha = 1;
  ctx.strokeStyle = "var(--track-racing-line)";
  ctx.lineWidth = 2.5;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.stroke();
}

function drawSectorBands(ctx: SceneBuilder, overlay: OverlayPath, toCanvas: ToCanvas, sectors: NonNullable<TrackMapSource["sectors"]>): void {
  const bounds = [...sectors.sectorStarts, 1];
  for (let si = 0; si < sectors.sectorCount; si++)
    strokeRange(ctx, overlay, toCanvas, overlayIndex(overlay, bounds[si]), overlayIndex(overlay, bounds[si + 1]), SECTOR_COLOR_VARS[si % SECTOR_COLOR_VARS.length], 2.5);
}

function setLabelFont(ctx: SceneBuilder): void {
  ctx.font = "var(--font-weight-bold) var(--text-app-micro) var(--font-mono)";
  ctx.textAlign = "center";
}

function drawLabel(ctx: SceneBuilder, text: string, x: number, y: number, left: number, width: number, height: number, background: string): void {
  ctx.fillStyle = background;
  ctx.beginPath();
  ctx.roundRect(left, y - 10, width, height, 3);
  ctx.fill();
  ctx.fillStyle = "var(--track-label-text)";
  ctx.fillText(text, x, y);
}

interface SegmentLabel { text: string; x: number; y: number; priority: number }

/** A label beside the middle of the segment, moved along the normal of the line there. */
function segmentLabel({ points }: OverlayPath, segment: NonNullable<TrackMapSource["segments"]>[number], startIdx: number, endIdx: number, toCanvas: ToCanvas): SegmentLabel {
  const last = points.length - 1;
  const midIdx = Math.round((startIdx + endIdx) / 2);
  const point = points[Math.min(midIdx, last)];
  const previous = points[Math.max(0, midIdx - 2)],
    next = points[Math.min(last, midIdx + 2)];
  const dx = next.x - previous.x,
    dz = next.z - previous.z,
    length = Math.hypot(dx, dz) || 1;
  const [x, y] = toCanvas(point.x, point.z);
  return { text: segment.name, x: x + (-dz / length) * 14, y: y + (dx / length) * 14, priority: segment.type === "corner" ? 1 : 0 };
}

/** Bands for every segment; returns one label per distinct name. */
function drawSegmentBands(ctx: SceneBuilder, overlay: OverlayPath, toCanvas: ToCanvas, segments: NonNullable<TrackMapSource["segments"]>): SegmentLabel[] {
  const labels: SegmentLabel[] = [];
  const labelledNames = new Set<string>();
  for (const segment of segments) {
    const startIdx = overlayIndex(overlay, segment.startFrac),
      endIdx = overlayIndex(overlay, segment.endFrac);
    if (startIdx >= endIdx) continue;
    strokeRange(ctx, overlay, toCanvas, startIdx, endIdx, segment.type === "corner" ? "var(--track-corner-marker)" : "var(--track-straight-marker)", 2.5);
    if (!segment.name || labelledNames.has(segment.name)) continue;
    labelledNames.add(segment.name);
    labels.push(segmentLabel(overlay, segment, startIdx, endIdx, toCanvas));
  }
  return labels;
}

interface LabelBox { x: number; y: number; w: number; h: number }
const overlaps = (a: LabelBox, b: LabelBox) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
const fitsInside = (box: LabelBox, width: number, height: number) => !(box.x < 0 || box.y < 0 || box.x + box.w > width || box.y + box.h > height);

/** Corners claim their space first; a label that leaves the map or touches an earlier one is dropped. */
function placeSegmentLabels(ctx: SceneBuilder, labels: SegmentLabel[], mapWidth: number, mapHeight: number): void {
  setLabelFont(ctx);
  const occupied: LabelBox[] = [];
  for (const label of labels.sort((a, b) => b.priority - a.priority)) {
    const width = ctx.measureText(label.text).width + 8;
    const box = { x: label.x - width / 2, y: label.y - 10, w: width, h: 14 };
    if (!fitsInside(box, mapWidth, mapHeight) || occupied.some((other) => overlaps(box, other))) continue;
    occupied.push(box);
    drawLabel(ctx, label.text, label.x, label.y, box.x, box.w, box.h, "color-mix(in srgb, var(--track-label-background) 88%, transparent)");
  }
}

function drawCenterLine(ctx: SceneBuilder, outline: Point[], toCanvas: ToCanvas, close: boolean): void {
  ctx.beginPath();
  ctx.strokeStyle = "var(--track-edge)";
  ctx.lineWidth = 2;
  strokeKnownPoints(ctx, outline, toCanvas, close);
}

function drawMapLabels(ctx: SceneBuilder, labels: NonNullable<TrackMapSource["mapLabels"]>, toCanvas: ToCanvas): void {
  setLabelFont(ctx);
  for (const label of labels) {
    const [x, y] = toCanvas(label.x, label.z);
    const width = ctx.measureText(label.text).width + 6;
    drawLabel(ctx, label.text, x, y, x - width / 2, width, 13, "color-mix(in srgb, var(--track-label-background) 82%, transparent)");
  }
}

function drawDot(ctx: SceneBuilder, x: number, y: number, radius: number, color: string, borderWidth: number): void {
  ctx.beginPath();
  ctx.arc(x, y, radius, 0, Math.PI * 2);
  fillWithBorder(ctx, color, borderWidth);
}

/** A closed track marks its start; an open route marks and names both ends. */
function drawEndpoints(ctx: SceneBuilder, outline: Point[], toCanvas: ToCanvas, closed: boolean): void {
  const [startX, startY] = toCanvas(outline[0].x, outline[0].z);
  drawDot(ctx, startX, startY, 5, "var(--track-start)", 1.5);
  if (closed) return;
  const [finishX, finishY] = toCanvas(outline.at(-1)!.x, outline.at(-1)!.z);
  drawDot(ctx, finishX, finishY, 5, "var(--status-danger)", 1.5);
  setLabelFont(ctx);
  ctx.fillStyle = "var(--track-label-text)";
  ctx.fillText("Start", startX, startY - 9);
  ctx.fillText("Finish", finishX, finishY - 9);
}

/** A tick across the track and a dot at each sector boundary after the start line. */
function drawSectorMarkers(ctx: SceneBuilder, overlay: OverlayPath, toCanvas: ToCanvas, sectorStarts: readonly number[]): void {
  const { points } = overlay;
  for (let sector = 1; sector < sectorStarts.length; sector++) {
    const markerIdx = overlayIndex(overlay, sectorStarts[sector]);
    const color = SECTOR_COLOR_VARS[(sector - 1) % SECTOR_COLOR_VARS.length];
    const [mx, my] = toCanvas(points[markerIdx].x, points[markerIdx].z);
    const prev = points[Math.max(0, markerIdx - 3)],
      next = points[Math.min(points.length - 1, markerIdx + 3)];
    const dx = next.x - prev.x,
      dz = next.z - prev.z,
      len = Math.hypot(dx, dz);
    if (len > 0) {
      const nx = dz / len,
        nz = -dx / len;
      ctx.beginPath();
      ctx.moveTo(mx - nx * 8, my + nz * 8);
      ctx.lineTo(mx + nx * 8, my - nz * 8);
      ctx.strokeStyle = color;
      ctx.lineWidth = 2;
      ctx.stroke();
    }
    drawDot(ctx, mx, my, 3, color, 1);
  }
}

function strokePedal(ctx: SceneBuilder, x0: number, y0: number, x1: number, y1: number, alpha: number, color: string): void {
  ctx.beginPath();
  ctx.moveTo(x0, y0);
  ctx.lineTo(x1, y1);
  ctx.globalAlpha = alpha;
  ctx.strokeStyle = color;
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.globalAlpha = 1;
}

/** Throttle on one side of the driven line and brake on the other, stronger for more pedal. */
function drawInputs(ctx: SceneBuilder, points: (Point & { idx: number })[], telemetry: StaticTrackOptions["telemetry"], toCanvas: ToCanvas): void {
  for (let i = 1; i < points.length; i++) {
    const [x0, y0] = toCanvas(points[i - 1].x, points[i - 1].z),
      [x1, y1] = toCanvas(points[i].x, points[i].z);
    const dx = x1 - x0,
      dy = y1 - y0,
      len = Math.hypot(dx, dy);
    if (len < 0.01) continue;
    const sideX = (-dy / len) * 1.5,
      sideY = (dx / len) * 1.5,
      frame = telemetry[points[i].idx];
    if (!frame) continue;
    const throttle = (semanticNumber(frame, "inputs.accel") ?? 0) / 255;
    const brake = (semanticNumber(frame, "inputs.brake") ?? 0) / 255;
    if (throttle > 0) strokePedal(ctx, x0 + sideX, y0 + sideY, x1 + sideX, y1 + sideY, 0.35 + throttle * 0.65, "var(--ch-throttle)");
    if (brake > 0) strokePedal(ctx, x0 - sideX, y0 - sideY, x1 - sideX, y1 - sideY, brake, "var(--ch-brake)");
  }
}

function paintScene(canvas: HTMLCanvasElement, scene: SceneBuilder, { w, h, offW, offH }: TrackTransform): void {
  const ctx = getSemanticCanvasContext(canvas);
  if (!ctx) return;
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.setTransform(canvas.width / w, 0, 0, canvas.height / h, 0, 0);
  ctx.scale(w / offW, h / offH);
  scene.render(ctx, 0, 0, w, h, w / offW, h / offH);
  ctx.restore();
}

/** The lines and surfaces of the track itself, under every overlay. */
function drawTrackBase(ctx: SceneBuilder, options: StaticTrackOptions, layout: TrackLayout, toCanvas: ToCanvas): void {
  const { gameId, boundaries, pitLines, showInputs, showRaceLine } = options;
  const { closed, displayOutline, reference, trace, sections } = layout;
  for (const section of sections) drawSurface(ctx, section.leftEdge, section.rightEdge, toCanvas);
  drawOutline(ctx, displayOutline, toCanvas, !!showInputs, closed && displayOutline === reference);
  if (gameId === "iracing" && reference && displayOutline === trace) drawReferenceUnderlay(ctx, reference, toCanvas, closed);
  drawPitLines(ctx, pitLines, toCanvas);
  if (closed && showRaceLine) drawRaceLine(ctx, boundaries?.raceLine, toCanvas);
}

/** Sectors, segments and names; a plain centre line when the track has neither sectors nor segments. */
function drawDivisions(ctx: SceneBuilder, { sectors, segments }: StaticTrackOptions, layout: TrackLayout, overlay: OverlayPath, transform: TrackTransform, toCanvas: ToCanvas): void {
  if (sectors && overlay.points.length > 10) drawSectorBands(ctx, overlay, toCanvas, sectors);
  if (segments?.length) {
    placeSegmentLabels(ctx, drawSegmentBands(ctx, overlay, toCanvas, segments), transform.offW, transform.offH);
    return;
  }
  if (!sectors) drawCenterLine(ctx, layout.displayOutline, toCanvas, layout.closed && layout.displayOutline === layout.reference);
  if (layout.mapLabels?.length) drawMapLabels(ctx, layout.mapLabels, toCanvas);
}

function drawMarkers(ctx: SceneBuilder, { highlights, outline, sectors }: StaticTrackOptions, layout: TrackLayout, overlay: OverlayPath, toCanvas: ToCanvas): void {
  for (const { color, startFrac, endFrac } of highlights ?? []) {
    const { stroke, width } = HIGHLIGHT_COLORS[color];
    strokeRange(ctx, overlay, toCanvas, overlayIndex(overlay, startFrac), overlayIndex(overlay, endFrac), stroke, width);
  }
  if (outline || !layout.closed) drawEndpoints(ctx, layout.displayOutline, toCanvas, layout.closed);
  if (sectors && overlay.points.length > 10) drawSectorMarkers(ctx, overlay, toCanvas, sectors.sectorStarts);
}

export function drawStaticTrack(options: StaticTrackOptions): { scene: SceneBuilder | null; transform: TrackTransform | null } {
  const { canvas, telemetry, resolvedPositions, showInputs, rotateWithCar } = options;
  const { width: w, height: h } = canvas.getBoundingClientRect();
  if (w <= 0 || h <= 0) return { scene: null, transform: null };
  syncCanvasSize(canvas, w, h, window.devicePixelRatio || 1, false);
  clearCanvas(canvas);

  const drivenPoints = resolvedPositions.map((point, idx) => ({ ...point, idx })).filter((point, index) => index === 0 || point.x !== 0 || point.z !== 0);
  const layout = layoutTrack(options, drivenPoints);
  if (!layout) return { scene: null, transform: null };
  const transform = fitTrack(w, h, options.zoom, zoomFactor(options), layout);
  const { offsetX, offsetZ, scale, minX, minZ, offW, offH } = transform;
  const toCanvas: ToCanvas = (x, z) => [offsetX + (x - minX) * scale, offsetZ + (z - minZ) * scale];
  const metrics = getSemanticCanvasContext(canvas);
  if (!metrics) return { scene: null, transform };

  const scene = new SceneBuilder(metrics, rotateWithCar ? options.previousScene : null);
  const overlay = measurePath(layout.overlayOutline);
  drawTrackBase(scene, options, layout, toCanvas);
  drawDivisions(scene, options, layout, overlay, transform, toCanvas);
  drawMarkers(scene, options, layout, overlay, toCanvas);
  if (showInputs && layout.trace) drawInputs(scene, drivenPoints, telemetry, toCanvas);

  if (rotateWithCar) scene.cacheNativeRaster(offW, offH, Math.min(window.devicePixelRatio || 1, 2));
  else paintScene(canvas, scene, transform);
  return { scene, transform };
}
