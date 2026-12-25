import { m } from "@raceiq/client-platform/messages";
import type { TuneIssue } from "@raceiq/shared/racing/tuning/issues";
import type { LiveRiskLevel } from "@raceiq/shared/telemetry/live/gap-trend";
import type { MutableRefObject, RefObject } from "react";
import { pointForLiveTrackSample, type LiveTrackSample } from "./live-track-sample";
import { getSemanticCanvasContext } from "@raceiq/scene-3d/rendering/css-canvas";

import { drawPitLines } from "@raceiq/client-platform/canvas/draw-track";
import type { PitLine } from "@raceiq/shared/racing/tracks/track-info";
import { advanceHeading, headingUpRotation, proximityRadiusM, trackWindowTransform, type HeadingState } from "@raceiq/overlays/track-map";
import { DEFAULT_TRACK_MAP_ZOOM_LEVEL, type TrackMapZoom } from "@raceiq/overlays/contracts";
export interface Point {
  x: number;
  z: number;
}
export interface TrackBoundaryData {
  leftEdge: Point[] | null;
  rightEdge: Point[] | null;
  centerLine: Point[];
  pitLane: Point[] | null;
  coordSystem: string;
}
const ISSUE_COLORS: Record<TuneIssue["severity"], string> = { info: "var(--status-info)", warn: "var(--status-warning)", critical: "var(--status-danger)" };
const RISK_COLORS: Record<LiveRiskLevel, string> = {
  clean: "var(--risk-clean)",
  low: "var(--risk-low)",
  medium: "var(--risk-medium)",
  high: "var(--risk-high)",
};

function drawCarMarker(ctx: CanvasRenderingContext2D, x: number, y: number, racePosition: number | undefined, fallbackLabel: string | undefined, fill: string, text: string): void {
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

function lapDistanceFraction(sample: LiveTrackSample, distance: { startDist: number; totalDist: number }): number | undefined {
  return distance.totalDist > 50 && sample.distanceM !== undefined ? Math.max(0, Math.min((sample.distanceM - distance.startDist) / distance.totalDist, 1)) : undefined;
}

type ToCanvas = (x: number, z: number) => [number, number];
type JumpCheck = (index: number) => boolean;

interface TrackBounds {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

interface DrawableOutline {
  displayOutline: Point[];
  boundaryCenter: Point[] | null;
  isLiveTrace: boolean;
}

interface PlayerProjection {
  point: Point | null;
  proximity: Point | null;
  rotation: number;
}

interface BoundaryEdges {
  leftEdge: Point[];
  rightEdge: Point[];
}

function prepareCanvas(canvasRef: RefObject<HTMLCanvasElement | null>): { ctx: CanvasRenderingContext2D; w: number; h: number } | null {
  const canvas = canvasRef.current;
  if (!canvas) return null;
  const ctx = getSemanticCanvasContext(canvas);
  if (!ctx) return null;
  const rect = canvas.getBoundingClientRect();
  if (rect.width === 0 || rect.height === 0) return null;
  const dpr = window.devicePixelRatio || 1;
  canvas.width = rect.width * dpr;
  canvas.height = rect.height * dpr;
  ctx.scale(dpr, dpr);
  const w = rect.width;
  const h = rect.height;
  ctx.clearRect(0, 0, w, h);
  return { ctx, w, h };
}

function resolveBoundaryCenter(boundaries: TrackBoundaryData | null): Point[] | null {
  const isGameCoords = boundaries?.coordSystem === "forza" || boundaries?.coordSystem === "f1-2025";
  if (!isGameCoords) return null;
  const centerLine = boundaries!.centerLine;
  return centerLine?.length > 2 ? centerLine : null;
}

function resolveDrawableOutline(outline: Point[] | null, boundaryCenter: Point[] | null, liveTrace: Point[]): DrawableOutline | null {
  const displayOutline = boundaryCenter ?? outline ?? (liveTrace.length >= 5 ? liveTrace : null);
  if (!displayOutline || displayOutline.length < 2) return null;
  return { displayOutline, boundaryCenter, isLiveTrace: !outline && !boundaryCenter };
}

function extendBounds(bounds: TrackBounds, points: Point[]): void {
  for (const point of points) {
    bounds.minX = Math.min(bounds.minX, point.x);
    bounds.maxX = Math.max(bounds.maxX, point.x);
    bounds.minZ = Math.min(bounds.minZ, point.z);
    bounds.maxZ = Math.max(bounds.maxZ, point.z);
  }
}

function computeTrackBounds(displayOutline: Point[], boundaries: TrackBoundaryData | null): TrackBounds {
  const bounds: TrackBounds = {
    minX: Number.POSITIVE_INFINITY,
    maxX: Number.NEGATIVE_INFINITY,
    minZ: Number.POSITIVE_INFINITY,
    maxZ: Number.NEGATIVE_INFINITY,
  };
  extendBounds(bounds, displayOutline);
  if (boundaries?.leftEdge) extendBounds(bounds, boundaries.leftEdge);
  if (boundaries?.rightEdge) extendBounds(bounds, boundaries.rightEdge);
  return bounds;
}

function resolvePlayerProjection(
  sample: LiveTrackSample | null,
  displayOutline: Point[],
  isLiveTrace: boolean,
  isRecorded: boolean,
  hasBoundaryCenter: boolean,
  deadReckonedPosRef: MutableRefObject<Point | null>,
  lapDistRef: MutableRefObject<{ startDist: number; totalDist: number; lastLap: number }>,
  headingRef: MutableRefObject<HeadingState>,
  zoom: TrackMapZoom,
): PlayerProjection {
  // Games that list every car (AC Evo) report the player's slot only once identified; until then the
  // player position is a guess at one of those cars, so no car is marked as the player.
  const playerIdentified = sample?.playerCarIndex !== undefined || !sample?.competitors?.length;
  const point = sample && playerIdentified
    ? pointForLiveTrackSample(sample, displayOutline, {
      useWorldPosition: isLiveTrace || isRecorded || hasBoundaryCenter,
      deadReckonedPosition: isLiveTrace ? deadReckonedPosRef.current : null,
      distanceFraction: lapDistanceFraction(sample, lapDistRef.current),
    })
    : null;
  const proximity = zoom === "proximity" ? point : null;
  if (zoom === "proximity") advanceHeading(headingRef.current, point, performance.now());
  const heading = proximity ? headingRef.current.angle : null;
  return { point, proximity, rotation: heading === null ? 0 : headingUpRotation(heading) };
}

function createCanvasTransform(bounds: TrackBounds, w: number, h: number, rotation: number, proximity: Point | null, zoomLevel: number): ToCanvas {
  const { scale, offsetX, offsetZ } = trackWindowTransform(bounds, w, h, 20, proximity && { center: proximity, radiusM: proximityRadiusM(zoomLevel) });
  const cos = Math.cos(rotation);
  const sin = Math.sin(rotation);
  // Transform world-space to canvas pixels. Coords normalized server-side.
  // Proximity rotates about the canvas centre (the car) so the direction of travel points up.
  return (x, z) => {
    const cx = offsetX + (x - bounds.minX) * scale;
    const cy = offsetZ + (z - bounds.minZ) * scale;
    if (rotation === 0) return [cx, cy];
    const dx = cx - w / 2;
    const dy = cy - h / 2;
    return [w / 2 + dx * cos - dy * sin, h / 2 + dx * sin + dy * cos];
  };
}

function measureOutlineDistances(displayOutline: Point[]): { worldDists: number[]; jumpThreshold: number } {
  // Compute jump threshold: skip segments where world-space distance is abnormally large.
  // Use the 90th percentile * 3 to avoid breaking at normal sparse sections (straights).
  const worldDists: number[] = [];
  for (let i = 1; i < displayOutline.length; i++) {
    const dx = displayOutline[i].x - displayOutline[i - 1].x;
    const dz = displayOutline[i].z - displayOutline[i - 1].z;
    worldDists.push(Math.sqrt(dx * dx + dz * dz));
  }
  const sortedDists = [...worldDists].sort((a, b) => a - b);
  const p90 = sortedDists[Math.floor(sortedDists.length * 0.9)] || 1;
  return { worldDists, jumpThreshold: Math.max(p90 * 3, 50) };
}

function isJumpSegment(index: number, worldDists: number[], jumpThreshold: number): boolean {
  return index > 0 && index <= worldDists.length && worldDists[index - 1] > jumpThreshold;
}

function resolveBoundaryEdges(boundaries: TrackBoundaryData | null): BoundaryEdges | null {
  const leftEdge = boundaries?.leftEdge;
  const rightEdge = boundaries?.rightEdge;
  return leftEdge && leftEdge.length > 2 && rightEdge && rightEdge.length > 2 ? { leftEdge, rightEdge } : null;
}

function drawBoundaryEdges(ctx: CanvasRenderingContext2D, edges: BoundaryEdges, toCanvas: ToCanvas, zoom: TrackMapZoom): void {
  // The zoomed map has no panel behind it, so its road must stand out against the game picture.
  const zoomed = zoom === "proximity";
  ctx.beginPath();
  const [lx0, ly0] = toCanvas(edges.leftEdge[0].x, edges.leftEdge[0].z);
  ctx.moveTo(lx0, ly0);
  for (let i = 1; i < edges.leftEdge.length; i++) {
    const [lx, ly] = toCanvas(edges.leftEdge[i].x, edges.leftEdge[i].z);
    ctx.lineTo(lx, ly);
  }
  for (let i = edges.rightEdge.length - 1; i >= 0; i--) {
    const [rx, ry] = toCanvas(edges.rightEdge[i].x, edges.rightEdge[i].z);
    ctx.lineTo(rx, ry);
  }
  ctx.closePath();
  ctx.fillStyle = `color-mix(in srgb, var(--track-surface) ${zoomed ? 85 : 25}%, transparent)`;
  ctx.fill();

  ctx.strokeStyle = zoomed ? "var(--app-text)" : "color-mix(in srgb, var(--track-edge) 35%, transparent)";
  ctx.lineWidth = zoomed ? 2 : 1;
  strokeBoundaryEdge(ctx, edges.leftEdge, lx0, ly0, toCanvas);
  const [rx0, ry0] = toCanvas(edges.rightEdge[0].x, edges.rightEdge[0].z);
  strokeBoundaryEdge(ctx, edges.rightEdge, rx0, ry0, toCanvas);
}

function strokeBoundaryEdge(ctx: CanvasRenderingContext2D, edge: Point[], startX: number, startY: number, toCanvas: ToCanvas): void {
  ctx.beginPath();
  ctx.moveTo(startX, startY);
  for (let i = 1; i < edge.length; i++) {
    const [x, y] = toCanvas(edge[i].x, edge[i].z);
    ctx.lineTo(x, y);
  }
  ctx.stroke();
}

function strokeOutlinePass(
  ctx: CanvasRenderingContext2D,
  displayOutline: Point[],
  toCanvas: ToCanvas,
  isJump: JumpCheck,
  sx: number,
  sy: number,
  color: string,
  lineWidth: number,
  alpha: number,
  closed: boolean,
  isLiveTrace: boolean,
): void {
  ctx.beginPath();
  ctx.strokeStyle = color;
  ctx.lineWidth = lineWidth;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.globalAlpha = alpha;
  ctx.moveTo(sx, sy);
  for (let i = 1; i < displayOutline.length; i++) {
    const [px, py] = toCanvas(displayOutline[i].x, displayOutline[i].z);
    if (isJump(i)) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  if (!isLiveTrace && closed) ctx.lineTo(sx, sy);
  ctx.stroke();
  ctx.globalAlpha = 1;
}

function drawTrackOutline(
  ctx: CanvasRenderingContext2D,
  displayOutline: Point[],
  toCanvas: ToCanvas,
  isJump: JumpCheck,
  sx: number,
  sy: number,
  isLiveTrace: boolean,
  closed: boolean,
  zoom: TrackMapZoom,
  hasEdges: boolean,
): void {
  // Zoomed view shows the track surface between its edges; a centre-line stroke there only adds clutter.
  if (zoom === "proximity" && hasEdges) return;
  const strokeColor = isLiveTrace ? "color-mix(in srgb, var(--app-accent) 25%, var(--app-surface))" : "var(--track-outline)";
  strokeOutlinePass(ctx, displayOutline, toCanvas, isJump, sx, sy, strokeColor, isLiveTrace ? 3 : 4, 1, closed, isLiveTrace);
  const highlightColor = isLiveTrace ? "var(--app-accent)" : "var(--track-edge)";
  strokeOutlinePass(ctx, displayOutline, toCanvas, isJump, sx, sy, highlightColor, isLiveTrace ? 1.5 : 2, isLiveTrace ? 0.6 : 1, closed, isLiveTrace);
}

function drawStartMarker(ctx: CanvasRenderingContext2D, displayOutline: Point[], toCanvas: ToCanvas, sx: number, sy: number): void {
  ctx.beginPath();
  ctx.arc(sx, sy, 5, 0, Math.PI * 2);
  ctx.fillStyle = "var(--track-start)";
  ctx.fill();
  ctx.strokeStyle = "var(--track-label-background)";
  ctx.lineWidth = 1.5;
  ctx.stroke();

  const aheadIdx = Math.min(Math.floor(displayOutline.length * 0.03) + 1, displayOutline.length - 1);
  const [aheadX, aheadY] = toCanvas(displayOutline[aheadIdx].x, displayOutline[aheadIdx].z);
  const adx = aheadX - sx;
  const ady = aheadY - sy;
  const alen = Math.sqrt(adx * adx + ady * ady);
  if (alen <= 3) return;
  const nx = adx / alen;
  const ny = ady / alen;
  const tipX = sx + nx * 20;
  const tipY = sy + ny * 20;
  const wl = 5;

  ctx.beginPath();
  ctx.moveTo(sx, sy);
  ctx.lineTo(tipX, tipY);
  ctx.strokeStyle = "var(--track-start)";
  ctx.lineWidth = 2;
  ctx.stroke();

  ctx.beginPath();
  ctx.moveTo(tipX, tipY);
  ctx.lineTo(tipX - nx * wl * 2 + ny * wl, tipY - ny * wl * 2 - nx * wl);
  ctx.lineTo(tipX - nx * wl * 2 - ny * wl, tipY - ny * wl * 2 + nx * wl);
  ctx.closePath();
  ctx.fillStyle = "var(--track-start)";
  ctx.fill();
}

function drawIssueMarkers(ctx: CanvasRenderingContext2D, isLiveTrace: boolean, issues: TuneIssue[] | undefined, displayOutline: Point[], toCanvas: ToCanvas): void {
  if (isLiveTrace || !issues?.length || displayOutline.length <= 10) return;
  // Live Tuning Dashboard: transient issue markers, placed by distanceFrac
  for (const issue of issues) {
    if (issue.distanceFrac == null) continue;
    const idx = Math.round(issue.distanceFrac * (displayOutline.length - 1));
    const pt = displayOutline[Math.min(Math.max(idx, 0), displayOutline.length - 1)];
    if (!pt) continue;
    const [ix, iy] = toCanvas(pt.x, pt.z);
    ctx.beginPath();
    ctx.arc(ix, iy, 6, 0, Math.PI * 2);
    ctx.fillStyle = ISSUE_COLORS[issue.severity];
    ctx.globalAlpha = 0.85;
    ctx.fill();
    ctx.globalAlpha = 1;
    ctx.strokeStyle = "var(--track-label-background)";
    ctx.lineWidth = 1.5;
    ctx.stroke();
  }
}

function drawLiveTraceLabel(ctx: CanvasRenderingContext2D, h: number, pointCount: number): void {
  ctx.fillStyle = "var(--app-text-dim)";
  ctx.font = "var(--text-app-caption) var(--font-sans)";
  ctx.textAlign = "left";
  ctx.fillText(m.live_track_mapping({ count: pointCount }), 8, h - 8);
}

function drawCompetitors(
  ctx: CanvasRenderingContext2D,
  sample: LiveTrackSample,
  toCanvas: ToCanvas,
  show: boolean,
): void {
  if (!sample.competitors || !show) return;
  for (const competitor of sample.competitors) {
    if (competitor.carIndex === sample.playerCarIndex) continue;
    const [ox, oy] = toCanvas(competitor.position.x, competitor.position.z);
    const fill = competitor.riskLevel ? RISK_COLORS[competitor.riskLevel] : "var(--track-competitor)";
    drawCarMarker(ctx, ox, oy, competitor.racePosition, competitor.carNumber ?? String(competitor.carIndex), fill, "var(--track-competitor-text)");
  }
}

function drawCars(
  ctx: CanvasRenderingContext2D,
  sample: LiveTrackSample | null,
  toCanvas: ToCanvas,
  w: number,
  h: number,
  isLiveTrace: boolean,
  showCompetitors: boolean,
  point: Point | null,
): void {
  if (!sample) return;
  // Live car position. Selection follows semantic availability, not simulator.
  drawCompetitors(ctx, sample, toCanvas, showCompetitors);
  if (point) {
    const [cx, cy] = toCanvas(point.x, point.z);
    drawCarMarker(ctx, cx, cy, undefined, undefined, "var(--track-position)", "var(--track-position-text)");
    return;
  }
  if (isLiveTrace) return;
  ctx.fillStyle = "var(--app-text-dim)";
  ctx.font = "var(--text-app-caption) var(--font-sans)";
  ctx.textAlign = "center";
  ctx.fillText(m.live_track_waiting_position(), w / 2, h - 8);
}

export function drawLiveTrack({
  canvasRef,
  sample,
  outline,
  closed = true,
  noOutline,
  isRecorded,
  pitLines,
  boundaries,
  issues,
  liveTraceRef,
  deadReckonedPosRef,
  lapDistRef,
  headingRef,
  zoom = "full",
  zoomLevel = DEFAULT_TRACK_MAP_ZOOM_LEVEL,
}: {
  canvasRef: RefObject<HTMLCanvasElement | null>;
  sample: LiveTrackSample | null;
  outline: Point[] | null;
  closed?: boolean;
  noOutline: boolean;
  isRecorded: boolean;
  pitLines: PitLine[];
  boundaries: TrackBoundaryData | null;
  issues?: TuneIssue[];
  liveTraceRef: MutableRefObject<Point[]>;
  deadReckonedPosRef: MutableRefObject<Point | null>;
  lapDistRef: MutableRefObject<{ startDist: number; totalDist: number; lastLap: number }>;
  headingRef: MutableRefObject<HeadingState>;
  zoom?: TrackMapZoom;
  zoomLevel?: number;
}) {
  const prepared = prepareCanvas(canvasRef);
  if (!prepared) return;
  const { ctx, w, h } = prepared;

  // Prefer boundary-derived center-line (geometric track center) over recorded driving line
  const boundaryCenter = resolveBoundaryCenter(boundaries);
  const lmuCenterLine = boundaries?.coordSystem === "lmu-world" && boundaries.centerLine && boundaries.centerLine.length > 2 ? boundaries.centerLine : null;
  const hasGameCoordinates = boundaryCenter !== null || lmuCenterLine !== null;
  const drawable = resolveDrawableOutline(outline, boundaryCenter ?? (outline ? null : lmuCenterLine), liveTraceRef.current);
  if (!drawable) {
    if (noOutline) {
      ctx.fillStyle = "var(--app-text-dim)";
      ctx.font = "var(--text-app-label) var(--font-sans)";
      ctx.textAlign = "center";
      ctx.fillText(m.live_track_drive_to_map(), w / 2, h / 2);
    }
    return;
  }
  const { displayOutline, isLiveTrace } = drawable;

  // Fit-to-canvas: compute bounding box, then uniform scale to preserve aspect ratio
  // Include boundary edges in bounding box so they don't clip
  const bounds = computeTrackBounds(displayOutline, boundaries);
  const projection = resolvePlayerProjection(
    sample, displayOutline, isLiveTrace, isRecorded, hasGameCoordinates,
    deadReckonedPosRef, lapDistRef, headingRef, zoom,
  );
  const toCanvas = createCanvasTransform(bounds, w, h, projection.rotation, projection.proximity, zoomLevel);
  drawPitLines(ctx, pitLines, toCanvas);

  const { worldDists, jumpThreshold } = measureOutlineDistances(displayOutline);
  const isJump: JumpCheck = (index) => isJumpSegment(index, worldDists, jumpThreshold);
  const edges = resolveBoundaryEdges(boundaries);
  if (edges) drawBoundaryEdges(ctx, edges, toCanvas, zoom);

  const [sx, sy] = toCanvas(displayOutline[0].x, displayOutline[0].z);
  drawTrackOutline(ctx, displayOutline, toCanvas, isJump, sx, sy, isLiveTrace, closed, zoom, edges !== null);
  if (!isLiveTrace) drawStartMarker(ctx, displayOutline, toCanvas, sx, sy);
  drawIssueMarkers(ctx, isLiveTrace, issues, displayOutline, toCanvas);
  // "Building map..." label for live trace
  if (isLiveTrace) drawLiveTraceLabel(ctx, h, displayOutline.length);
  drawCars(ctx, sample, toCanvas, w, h, isLiveTrace, isLiveTrace || isRecorded || hasGameCoordinates, projection.point);
}
