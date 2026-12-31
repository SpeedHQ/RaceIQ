import { pointBounds } from "@raceiq/shared/racing/tracks/projection";
import { segmentDisplayNames, segmentGroupLabels } from "@raceiq/shared/racing/tracks/segment-label";
import type { DrawTrackOptions, PitLine, Point } from "@raceiq/shared/racing/tracks/track-info";
import { SECTOR_COLOR_VARS, TRACK_CORNER_COLOR_VARS, TRACK_STRAIGHT_COLOR_VARS } from "@raceiq/scene-3d/colors";
import { getSemanticCanvasContext } from "@raceiq/scene-3d/rendering/css-canvas";
import { resizeCanvasToRect } from "./canvas-size";
import type { WorldRect } from "../track-photo/placement";

const LARGE_MAP_PADDING = 20;

export function isPitLine(value: unknown): value is PitLine {
  if (!value || typeof value !== "object" || !("kind" in value) || !("points" in value)) return false;
  if (value.kind !== "pit-road" && value.kind !== "merge-line") return false;
  return Array.isArray(value.points) && value.points.every((point: unknown) => {
    if (!point || typeof point !== "object" || !("x" in point) || !("z" in point)) return false;
    return typeof point.x === "number" && Number.isFinite(point.x) && typeof point.z === "number" && Number.isFinite(point.z);
  });
}

type ToCanvas = (x: number, z: number) => [number, number];

/** Adds the points from `start` through `end` to the current path as one line. */
export function traceLine(ctx: Pick<CanvasRenderingContext2D, "moveTo" | "lineTo">, points: readonly { x: number; z: number }[], toCanvas: ToCanvas, start = 0, end = points.length - 1): void {
  const [startX, startY] = toCanvas(points[start].x, points[start].z);
  ctx.moveTo(startX, startY);
  for (let index = start + 1; index <= end; index++) {
    const [x, y] = toCanvas(points[index].x, points[index].z);
    ctx.lineTo(x, y);
  }
}

/** Fills the current path and gives it a border that stands out from the track. */
export function fillWithBorder(ctx: Pick<CanvasRenderingContext2D, "fillStyle" | "fill" | "strokeStyle" | "lineWidth" | "stroke">, color: string, borderWidth: number): void {
  ctx.fillStyle = color;
  ctx.fill();
  ctx.strokeStyle = "var(--track-label-background)";
  ctx.lineWidth = borderWidth;
  ctx.stroke();
}

export function drawPitLines(ctx: Pick<CanvasRenderingContext2D, "beginPath" | "strokeStyle" | "lineWidth" | "setLineDash" | "lineCap" | "lineJoin" | "moveTo" | "lineTo" | "stroke">, lines: readonly PitLine[] | null | undefined, toCanvas: ToCanvas): void {
  if (!lines) return;
  for (const line of lines) {
    if (line.points.length < 2) continue;
    ctx.beginPath();
    ctx.strokeStyle = line.kind === "pit-road" ? "var(--track-pit-road)" : "var(--track-pit-exit)";
    ctx.lineWidth = 1.5;
    ctx.setLineDash([]);
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    traceLine(ctx, line.points, toCanvas);
    ctx.stroke();
  }
}

export function drawCarMarker(ctx: CanvasRenderingContext2D, x: number, y: number, racePosition: number | undefined, fallbackLabel: string | undefined, fill: string, text: string): void {
  ctx.beginPath();
  ctx.arc(x, y, 8, 0, Math.PI * 2);
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.strokeStyle = "var(--track-position-outline)";
  ctx.lineWidth = 1.5;
  ctx.stroke();
  const label = racePosition !== undefined && Number.isFinite(racePosition) && racePosition > 0 ? String(racePosition) : fallbackLabel;
  if (label === undefined) return;
  ctx.fillStyle = text;
  ctx.font = "bold 9px var(--font-sans)";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(label, x, y + 0.5);
  ctx.textBaseline = "alphabetic";
}

interface LabelCandidate {
  text: string;
  color: string;
  /** Track-side anchor the label points at. */
  mx: number;
  my: number;
  /** Unit normal to the track, pointing to one side. */
  nx: number;
  ny: number;
  /** Higher wins the space when two labels collide. */
  priority: number;
  /** Lap fraction the section covers — tie-breaker among equal priorities. */
  size: number;
}

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

function overlaps(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

/**
 * Draw as many labels as fit without overlapping. Tight infields (Spa's
 * Campus/Les Fagnes/Piff Paff) can't show every name at once, so the most
 * significant ones claim their space first and anything still colliding is
 * dropped — an unreadable pile of overlapping names says less than a clean
 * partial set. Each label tries the outside of the track first, then the
 * inside, before giving up.
 */
function placeLabels(ctx: CanvasRenderingContext2D, labels: LabelCandidate[], large: boolean, w: number, h: number) {
  ctx.font = large ? "var(--font-weight-bold) var(--text-app-micro) var(--font-mono)" : "var(--font-weight-bold) var(--text-app-glyph) var(--font-mono)";
  ctx.textAlign = "center";
  const offDist = large ? 14 : 8;
  const padX = 3;
  const padY = 2;
  const taken: Rect[] = [];

  const ordered = [...labels].sort((a, b) => b.priority - a.priority || b.size - a.size);
  for (const label of ordered) {
    const textWidth = ctx.measureText(label.text).width;
    const rw = textWidth + padX * 2;
    const rh = 10 + padY * 2;

    let placed: { lx: number; ly: number; rect: Rect } | null = null;
    for (const side of [1, -1]) {
      const lx = label.mx + label.nx * offDist * side;
      const ly = label.my + label.ny * offDist * side;
      const rect = { x: lx - rw / 2, y: ly + 3 - 7 - padY, w: rw, h: rh };
      // Off-canvas is as unreadable as overlapping
      if (rect.x < 0 || rect.y < 0 || rect.x + rect.w > w || rect.y + rect.h > h) continue;
      if (taken.some((t) => overlaps(rect, t))) continue;
      placed = { lx, ly, rect };
      break;
    }
    if (!placed) continue;
    taken.push(placed.rect);

    ctx.globalAlpha = large ? 0.85 : 0.6;
    ctx.fillStyle = "var(--track-label-background)";
    ctx.beginPath();
    ctx.roundRect(placed.rect.x, placed.rect.y, rw, rh, 3);
    ctx.fill();
    ctx.globalAlpha = large ? 0.95 : 0.8;
    ctx.fillStyle = label.color;
    ctx.fillText(label.text, placed.lx, placed.ly + 3);
    ctx.globalAlpha = 1;
  }
}

/**
 * Distance along the outline at each point, cumulative from point 0.
 * Lets a distance fraction (e.g. a sector boundary at 0.34 of the lap) be mapped
 * to the right point, which raw indexing gets wrong when points are unevenly spaced.
 */
function cumulativeDistances(outline: Point[]): number[] {
  const cumulative = new Array<number>(outline.length);
  cumulative[0] = 0;
  for (let i = 1; i < outline.length; i++) {
    const dx = outline[i].x - outline[i - 1].x;
    const dz = outline[i].z - outline[i - 1].z;
    cumulative[i] = cumulative[i - 1] + Math.sqrt(dx * dx + dz * dz);
  }
  return cumulative;
}

/** The outline point at a fraction of LAP DISTANCE; outline points are not evenly spaced, so a raw index would be wrong. */
function indexAtFraction(cumulative: number[], fraction: number): number {
  const last = cumulative.length - 1;
  const totalLength = cumulative[last];
  if (!(totalLength > 0) || fraction <= 0) return 0;
  if (fraction >= 1) return last;
  const target = fraction * totalLength;
  let lo = 0;
  let hi = last;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (cumulative[mid] < target) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Where a label points at the track, and the unit normal that moves it beside the line instead of onto it. */
function labelAnchor(outline: Point[], startIdx: number, endIdx: number, toCanvas: ToCanvas): Pick<LabelCandidate, "mx" | "my" | "nx" | "ny"> {
  const last = outline.length - 1;
  const midIdx = Math.round((startIdx + endIdx) / 2);
  const midPt = outline[Math.min(midIdx, last)];
  const [mx, my] = toCanvas(midPt.x, midPt.z);
  const previous = outline[Math.max(0, midIdx - 2)];
  const next = outline[Math.min(last, midIdx + 2)];
  const dx = next.x - previous.x;
  const dz = next.z - previous.z;
  const len = Math.sqrt(dx * dx + dz * dz) || 1;
  return { mx, my, nx: -dz / len, ny: dx / len };
}

function drawOutlinedDot(ctx: CanvasRenderingContext2D, x: number, y: number, radius: number, color: string, borderWidth: number): void {
  ctx.beginPath();
  ctx.arc(x, y, radius, 0, Math.PI * 2);
  fillWithBorder(ctx, color, borderWidth);
}

const isWithin = (index: number | null | undefined, length: number) => index != null && index >= 0 && index < length;

/** While one part of the track is highlighted, every other part fades. */
function highlightAlpha(hasHighlight: boolean, highlighted: boolean, normal: number): number {
  if (!hasHighlight) return normal;
  return highlighted ? 1 : 0.2;
}

/** World rectangle `drawTrack` shows on a large map of this size. */
export function trackView(outline: Point[], width: number, height: number, zoom: number, pan: { x: number; z: number }): WorldRect | null {
  const bounds = pointBounds(outline);
  if (!bounds) return null;
  const toCanvas = trackProjection(bounds, width, height, LARGE_MAP_PADDING, zoom, pan);
  const [left, top] = toCanvas(0, 0);
  const scale = toCanvas(1, 0)[0] - left;
  return { x: (width / 2 - left) / scale, z: (height / 2 - top) / scale, width: width / scale, height: height / scale };
}

function trackProjection({ minX, maxX, minZ, maxZ }: NonNullable<ReturnType<typeof pointBounds>>, w: number, h: number, padding: number, zoom = 1, pan = { x: 0, z: 0 }): ToCanvas {
  const rangeX = maxX - minX || 1;
  const rangeZ = maxZ - minZ || 1;
  const scale = Math.min((w - padding * 2) / rangeX, (h - padding * 2) / rangeZ) * zoom;
  const offsetX = (w - rangeX * scale) / 2 + pan.x;
  const offsetZ = (h - rangeZ * scale) / 2 + pan.z;
  return (x, z) => [offsetX + (x - minX) * scale, offsetZ + (z - minZ) * scale];
}

function drawEdges(ctx: CanvasRenderingContext2D, edges: NonNullable<DrawTrackOptions["edges"]>, toCanvas: ToCanvas): void {
  ctx.beginPath();
  ctx.strokeStyle = "var(--track-edge)";
  ctx.lineWidth = 1;
  ctx.lineJoin = "round";
  for (const edge of [edges.leftEdge, edges.rightEdge]) if (edge.length) traceLine(ctx, edge, toCanvas);
  ctx.stroke();
}

function strokeLoop(ctx: CanvasRenderingContext2D, outline: Point[], toCanvas: ToCanvas): void {
  traceLine(ctx, outline, toCanvas);
  const [startX, startY] = toCanvas(outline[0].x, outline[0].z);
  ctx.lineTo(startX, startY);
  ctx.stroke();
}

function drawOutline(ctx: CanvasRenderingContext2D, outline: Point[], large: boolean, toCanvas: ToCanvas): void {
  ctx.beginPath();
  ctx.strokeStyle = large ? "var(--track-outline-strong)" : "var(--track-outline)";
  ctx.lineWidth = large ? 4 : 2.5;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  strokeLoop(ctx, outline, toCanvas);
}

function drawRacingLine(ctx: CanvasRenderingContext2D, racingLine: DrawTrackOptions["racingLine"], large: boolean, toCanvas: ToCanvas): void {
  if (!racingLine || racingLine.length < 2) return;
  ctx.save();
  ctx.beginPath();
  ctx.strokeStyle = "var(--track-racing-line)";
  ctx.globalAlpha = 1;
  ctx.lineWidth = large ? 2 : 1;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  traceLine(ctx, racingLine, toCanvas);
  ctx.stroke();
  ctx.restore();
}

function strokeBand(ctx: CanvasRenderingContext2D, outline: Point[], toCanvas: ToCanvas, startIdx: number, endIdx: number, color: string, alpha: number, width: number): void {
  ctx.beginPath();
  ctx.strokeStyle = color;
  ctx.globalAlpha = alpha;
  ctx.lineWidth = width;
  ctx.lineCap = "round";
  traceLine(ctx, outline, toCanvas, startIdx, endIdx);
  ctx.stroke();
  ctx.globalAlpha = 1;
}

function drawSectorLabel(ctx: CanvasRenderingContext2D, { mx, my, nx, ny }: ReturnType<typeof labelAnchor>, text: string, color: string): void {
  const offDist = 16;
  const lx = mx + nx * offDist;
  const ly = my + ny * offDist;
  ctx.font = "var(--font-weight-bold) var(--text-app-compact) var(--font-mono)";
  ctx.textAlign = "center";
  const textWidth = ctx.measureText(text).width;
  ctx.globalAlpha = 0.9;
  ctx.fillStyle = "var(--track-label-background)";
  ctx.beginPath();
  ctx.roundRect(lx - textWidth / 2 - 4, ly - 9, textWidth + 8, 13, 3);
  ctx.fill();
  ctx.globalAlpha = 1;
  ctx.fillStyle = color;
  ctx.fillText(text, lx, ly + 1);
}

/** Source-defined sector bands. The first sector gets no boundary dot: it starts at the finish line. */
function drawSectorBands(ctx: CanvasRenderingContext2D, outline: Point[], toCanvas: ToCanvas, starts: number[], palette: readonly string[], highlightedSector: DrawTrackOptions["highlightedSector"]): void {
  const hasHighlight = isWithin(highlightedSector, starts.length);
  const cumulative = cumulativeDistances(outline);
  for (let index = 0; index < starts.length; index++) {
    const startIdx = indexAtFraction(cumulative, starts[index]);
    const endIdx = indexAtFraction(cumulative, starts[index + 1] ?? 1);
    if (startIdx >= endIdx) continue;
    const color = palette[index % palette.length];
    const highlighted = hasHighlight && index === highlightedSector;
    strokeBand(ctx, outline, toCanvas, startIdx, endIdx, color, highlightAlpha(hasHighlight, highlighted, 0.9), highlighted ? 6 : 3);
    if (hasHighlight && !highlighted) continue;
    if (startIdx > 0) {
      const [x, y] = toCanvas(outline[startIdx].x, outline[startIdx].z);
      drawOutlinedDot(ctx, x, y, 5, color, 1.5);
    }
    drawSectorLabel(ctx, labelAnchor(outline, startIdx, endIdx, toCanvas), `S${index + 1}`, color);
  }
}

type TrackSegments = NonNullable<DrawTrackOptions["sectors"]>["segments"];

/**
 * One text per segment. A complex (Rivazza, Les Combes) is one section per turn so each can be edited on its own,
 * but the map names the piece once: `segmentGroupLabels` labels the first member and returns "" for the rest, the
 * same helper the prompts and lists use. `labelEverySegment` opts out.
 */
function segmentLabelTexts(segments: TrackSegments, large: boolean, labelEverySegment: boolean): string[] {
  // Corner names carry their official turn numbers ("Eau Rouge/Raidillon (2-4)");
  // thumbnails stay clean with names only.
  const forLabels = large ? segments : segments.map((s) => ({ ...s, number: undefined, covers: undefined }));
  return labelEverySegment ? segmentDisplayNames(forLabels) : segmentGroupLabels(forLabels);
}

/** One theme-owned color series per segment type, rotated so adjacent segments remain distinct. */
function segmentColors(segments: TrackSegments): string[] {
  let cornerIdx = 0;
  let straightIdx = 0;
  return segments.map(({ type }) => type === "corner" ? TRACK_CORNER_COLOR_VARS[cornerIdx++ % TRACK_CORNER_COLOR_VARS.length] : TRACK_STRAIGHT_COLOR_VARS[straightIdx++ % TRACK_STRAIGHT_COLOR_VARS.length]);
}

const segmentStart = (segment: TrackSegments[number], pointCount: number) => Math.min(Math.round(segment.startFrac * pointCount), pointCount - 1);
const segmentEnd = (segment: TrackSegments[number], pointCount: number) => Math.min(Math.round(segment.endFrac * pointCount), pointCount - 1);

function drawSegmentBands(ctx: CanvasRenderingContext2D, outline: Point[], toCanvas: ToCanvas, large: boolean, segments: TrackSegments, colors: string[], highlights: readonly number[]): void {
  const normal = large ? { alpha: 0.85, width: 3 } : { alpha: 0.5, width: 1.5 };
  const hasHighlight = highlights.length > 0;
  for (const [index, segment] of segments.entries()) {
    const highlighted = highlights.includes(index);
    const start = segmentStart(segment, outline.length);
    const color = colors[index];
    strokeBand(ctx, outline, toCanvas, start, segmentEnd(segment, outline.length), highlighted ? "var(--app-accent)" : color, highlightAlpha(hasHighlight, highlighted, normal.alpha), highlighted ? 6 : normal.width);
    if (hasHighlight && !highlighted) continue;
    if (large && start > 0) {
      const [x, y] = toCanvas(outline[start].x, outline[start].z);
      drawOutlinedDot(ctx, x, y, 3, color, 1);
    }
  }
}

/** A real name is worth more screen space than "T6" or "S3"; among equals, the longer section is the more significant one. */
function labelPriority(text: string, isCorner: boolean): number {
  return (/^[TS]\d/.test(text) ? 0 : 2) + (isCorner ? 1 : 0);
}

function segmentLabels(outline: Point[], toCanvas: ToCanvas, large: boolean, segments: TrackSegments, colors: string[], highlights: readonly number[], texts: string[]): LabelCandidate[] {
  const labels: LabelCandidate[] = [];
  for (const [index, segment] of segments.entries()) {
    const highlighted = highlights.includes(index);
    if (highlights.length > 0 && !highlighted) continue;
    const isCorner = segment.type === "corner";
    const text = texts[index];
    if (!text || !(large || isCorner)) continue;
    const { mx, my, nx, ny } = labelAnchor(outline, segmentStart(segment, outline.length), segmentEnd(segment, outline.length), toCanvas);
    labels.push({
      text,
      color: highlighted ? "var(--app-accent)" : colors[index],
      mx,
      my,
      nx,
      ny,
      priority: labelPriority(text, isCorner),
      size: segment.endFrac - segment.startFrac,
    });
  }
  return labels;
}

/** Draws the bands and returns their labels, which wait until every line is drawn so they can be tested against each other. */
function drawSegments(ctx: CanvasRenderingContext2D, outline: Point[], toCanvas: ToCanvas, large: boolean, segments: TrackSegments, options: DrawTrackOptions): LabelCandidate[] {
  const highlights = options.highlightedSegments?.filter((index) => isWithin(index, segments.length)) ?? [];
  const texts = segmentLabelTexts(segments, large, options.perSegmentLabels || highlights.length > 0);
  const colors = segmentColors(segments);
  drawSegmentBands(ctx, outline, toCanvas, large, segments, colors, highlights);
  return segmentLabels(outline, toCanvas, large, segments, colors, highlights, texts);
}

function drawPlainLine(ctx: CanvasRenderingContext2D, outline: Point[], large: boolean, toCanvas: ToCanvas): void {
  ctx.beginPath();
  ctx.strokeStyle = large ? "var(--track-muted)" : "var(--track-edge)";
  ctx.lineWidth = large ? 2 : 1.5;
  strokeLoop(ctx, outline, toCanvas);
}

function drawStartMarker(ctx: CanvasRenderingContext2D, x: number, y: number, large: boolean): void {
  ctx.beginPath();
  ctx.arc(x, y, large ? 5 : 3, 0, Math.PI * 2);
  ctx.fillStyle = "var(--track-start)";
  ctx.fill();
}

/** Arrow from the start point toward ~0.5% of the outline, just a few meters ahead. */
function drawDirectionArrow(ctx: CanvasRenderingContext2D, outline: Point[], sx: number, sy: number, large: boolean, toCanvas: ToCanvas): void {
  const arrowIdx = Math.min(Math.max(3, Math.floor(outline.length * 0.005)), outline.length - 1);
  const [ax, ay] = toCanvas(outline[arrowIdx].x, outline[arrowIdx].z);
  const dx = ax - sx;
  const dy = ay - sy;
  const len = Math.sqrt(dx * dx + dy * dy);
  if (!(len > 3)) return;
  const nx = dx / len;
  const ny = dy / len;
  const arrowLen = large ? 18 : 12;
  const wingLen = large ? 5 : 3;
  const tipX = sx + nx * arrowLen;
  const tipY = sy + ny * arrowLen;

  ctx.beginPath();
  ctx.moveTo(sx, sy);
  ctx.lineTo(tipX, tipY);
  ctx.strokeStyle = "var(--track-start)";
  ctx.lineWidth = large ? 2 : 1.5;
  ctx.stroke();

  ctx.beginPath();
  ctx.moveTo(tipX, tipY);
  ctx.lineTo(tipX - nx * wingLen * 2 + ny * wingLen, tipY - ny * wingLen * 2 - nx * wingLen);
  ctx.lineTo(tipX - nx * wingLen * 2 - ny * wingLen, tipY - ny * wingLen * 2 + nx * wingLen);
  ctx.closePath();
  ctx.fillStyle = "var(--track-start)";
  ctx.fill();
}

/**
 * drawTrack — Shared canvas rendering for both gallery thumbnails and detail views.
 * Draws a thick base outline, then overlays color-coded segments (corner/straight).
 * Segment labels are offset perpendicular to the track direction so they don't overlap the line.
 * The perpendicular offset is computed from neighboring outline points' tangent vector.
 */
export function drawTrack(canvas: HTMLCanvasElement, outline: Point[], large: boolean, options: DrawTrackOptions = {}) {
  const { sectors, sectorOverride, edges } = options;
  const ctx = getSemanticCanvasContext(canvas);
  if (!ctx || outline.length < 2) return;

  const { w, h } = resizeCanvasToRect(canvas, ctx, canvas.getBoundingClientRect());

  const bounds = pointBounds(outline);
  if (!bounds) return;
  const toCanvas = trackProjection(bounds, w, h, large ? LARGE_MAP_PADDING : 12, options.zoom, options.pan);

  if (edges) drawEdges(ctx, edges, toCanvas);
  drawOutline(ctx, outline, large, toCanvas);
  drawPitLines(ctx, options.pitLines, toCanvas);

  let labels: LabelCandidate[] | null = null;
  if (sectorOverride) drawSectorBands(ctx, outline, toCanvas, sectorOverride.starts, options.sectorColors ?? SECTOR_COLOR_VARS, options.highlightedSector);
  else if (sectors?.segments.length) labels = drawSegments(ctx, outline, toCanvas, large, sectors.segments, options);
  else drawPlainLine(ctx, outline, large, toCanvas);
  drawRacingLine(ctx, options.racingLine, large, toCanvas);
  if (labels) placeLabels(ctx, labels, large, w, h);

  const [sx, sy] = toCanvas(outline[0].x, outline[0].z);
  drawStartMarker(ctx, sx, sy, large);
  drawDirectionArrow(ctx, outline, sx, sy, large, toCanvas);
}
