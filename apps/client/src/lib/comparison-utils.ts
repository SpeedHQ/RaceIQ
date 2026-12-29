import type { AlignedTrace } from "@raceiq/shared/racing/comparison/types";
import { traceLine } from "@raceiq/client-platform/canvas/draw-track";
import { pointBounds } from "@raceiq/shared/racing/tracks/projection";
import { EMPTY_VALUE } from "@raceiq/shared/core/delta-format";

export const COLOR_A = "var(--comparison-lap-a)";
export const COLOR_B = "var(--comparison-lap-b)";

export function compareSegmentKey(name: string, startFrac: number, endFrac: number): string {
  return `${name}:${startFrac}:${endFrac}`;
}

export interface Point {
  x: number;
  z: number;
}
export interface BoundaryData {
  leftEdge: Point[];
  rightEdge: Point[];
  centerLine: Point[];
  pitLane: Point[] | null;
  coordSystem: string;
}

export function findTraceIndexAtDistance(distances: readonly number[], distance: number): number {
  if (distances.length === 0) return -1;
  if (distance <= distances[0]) return 0;
  const last = distances.length - 1;
  if (distance >= distances[last]) return last;
  let low = 0;
  let high = last;
  while (low <= high) {
    const mid = (low + high) >> 1;
    const value = distances[mid];
    if (value === distance) {
      let first = mid;
      while (first > 0 && distances[first - 1] === distance) first--;
      return first;
    }
    if (value < distance) low = mid + 1;
    else high = mid - 1;
  }
  const right = Math.min(last, low);
  const left = Math.max(0, right - 1);
  return distance - distances[left] <= distances[right] - distance ? left : right;
}

/** Zeroes mean "no position" in games that never sit at the world origin. */
function hasPosition(x: number, z: number, allowOrigin: boolean): boolean {
  return Number.isFinite(x) && Number.isFinite(z) && (allowOrigin || x !== 0 || z !== 0);
}

function mapPosition(xs: number[], zs: number[], count: number, index: number, outline: Point[], allowOrigin: boolean): Point | null {
  if (index < 0 || index >= count) return null;
  const x = xs[index];
  const z = zs[index];
  if (hasPosition(x, z, allowOrigin)) return { x, z };
  if (allowOrigin || outline.length < 2) return null;
  const fraction = count > 1 ? index / (count - 1) : 0;
  return outline[Math.round(fraction * (outline.length - 1))] ?? null;
}

/** Screen-space travel direction; never infer a heading across missing positions. */
function pathDirection(xs: number[], zs: number[], index: number): number | null {
  const valid = (i: number) => Number.isFinite(xs[i]) && Number.isFinite(zs[i]);
  if (!valid(index)) return null;
  let before = index;
  let after = index;
  for (let step = -1; step <= 1; step += 2) {
    for (let offset = 1; offset <= 5; offset++) {
      const next = index + step * offset;
      if (!valid(next)) break;
      if (Math.hypot(xs[next] - xs[index], zs[next] - zs[index]) < 0.1) continue;
      if (step < 0) before = next;
      else after = next;
      break;
    }
  }
  const dx = xs[before] - xs[after];
  const dy = zs[after] - zs[before];
  return Math.hypot(dx, dy) >= 0.1 ? Math.atan2(dy, dx) : null;
}

type ToCanvas = (x: number, z: number) => [number, number];

/** Points that decide the map's extent: the track, or the driven laps when there is no track. */
function extentPoints(outline: Point[], boundaries: BoundaryData | null | undefined, traces: AlignedTrace): Point[] {
  const points = [...outline, ...(boundaries ? [boundaries.leftEdge, boundaries.rightEdge].flat() : [])];
  if (points.length > 0) return points;
  for (const [xs, zs] of [[traces.positionXA, traces.positionZA], [traces.positionXB, traces.positionZB]]) {
    for (let i = 0; i < xs.length; i++) {
      if (hasPosition(xs[i], zs[i], true)) points.push({ x: xs[i], z: zs[i] });
    }
  }
  return points;
}

/** Canvas rotation that turns lap A's travel direction up; null when the direction is unknown. */
function followRotation(traces: AlignedTrace, index: number, usePathDirection: boolean): number | null {
  if (usePathDirection) {
    const direction = pathDirection(traces.positionXA, traces.positionZA, index);
    return direction === null ? null : -Math.PI / 2 - direction;
  }
  const yaw = traces.yawA[index];
  return Number.isFinite(yaw) ? Math.PI - yaw : null;
}

/** Rotates the map around lap A at the canvas centre. Returns whether it saved the context for the caller to restore. */
function rotateToCar(ctx: CanvasRenderingContext2D, w: number, h: number, traces: AlignedTrace, index: number, toCanvas: ToCanvas, allowOrigin: boolean, usePathDirection: boolean): boolean {
  const x = traces.positionXA[index];
  const z = traces.positionZA[index];
  const rotation = followRotation(traces, index, usePathDirection);
  if (rotation === null || !hasPosition(x, z, allowOrigin)) return false;
  const [cx, cy] = toCanvas(x, z);
  ctx.save();
  ctx.translate(w / 2, h / 2);
  ctx.rotate(rotation);
  ctx.translate(-cx, -cy);
  return true;
}

function strokePath(ctx: CanvasRenderingContext2D, points: Point[], toCanvas: ToCanvas, color: string, width: number, close = false): void {
  if (points.length < 2) return;
  ctx.beginPath();
  traceLine(ctx, points, toCanvas);
  if (close) ctx.closePath();
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.stroke();
}

function drawDot(ctx: CanvasRenderingContext2D, x: number, y: number, radius: number, color: string): void {
  ctx.beginPath();
  ctx.arc(x, y, radius, 0, Math.PI * 2);
  ctx.fillStyle = color;
  ctx.fill();
}

function drawTrackSurface(ctx: CanvasRenderingContext2D, { leftEdge, rightEdge }: BoundaryData, toCanvas: ToCanvas, edgeWidth: number): void {
  if (leftEdge.length < 2 || rightEdge.length < 2) return;
  ctx.beginPath();
  traceLine(ctx, [...leftEdge, ...rightEdge.slice().reverse()], toCanvas);
  ctx.closePath();
  ctx.fillStyle = "color-mix(in srgb, var(--track-surface) 18%, transparent)";
  ctx.fill();
  strokePath(ctx, leftEdge, toCanvas, "color-mix(in srgb, var(--track-edge) 30%, transparent)", edgeWidth);
  strokePath(ctx, rightEdge, toCanvas, "color-mix(in srgb, var(--track-edge) 30%, transparent)", edgeWidth);
}

function drawReferenceOutline(ctx: CanvasRenderingContext2D, outline: Point[], toCanvas: ToCanvas, zoomed: boolean): void {
  strokePath(ctx, outline, toCanvas, "var(--track-outline)", zoomed ? 6 : 5, true);
  strokePath(ctx, outline, toCanvas, "var(--track-outline-strong)", zoomed ? 3 : 2, true);
  if (!outline[0]) return;
  const [x, y] = toCanvas(outline[0].x, outline[0].z);
  drawDot(ctx, x, y, zoomed ? 5 : 4, "var(--track-start)");
}

/** One lap's driven line. `breakAtInvalidPositions` leaves a gap where a position is missing instead of joining across it. */
function drawLapLine(ctx: CanvasRenderingContext2D, xs: number[], zs: number[], toCanvas: ToCanvas, color: string, width: number, breakAtInvalidPositions: boolean): void {
  if (xs.length < 2 || (!breakAtInvalidPositions && !xs.some((x, i) => x !== 0 || zs[i] !== 0))) return;
  ctx.beginPath();
  let moved = false;
  for (let i = 0; i < xs.length; i++) {
    if (!hasPosition(xs[i], zs[i], breakAtInvalidPositions)) {
      if (breakAtInvalidPositions) moved = false;
      continue;
    }
    const [x, y] = toCanvas(xs[i], zs[i]);
    if (moved) ctx.lineTo(x, y);
    else ctx.moveTo(x, y);
    moved = true;
  }
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.globalAlpha = 0.8;
  ctx.stroke();
  ctx.globalAlpha = 1;
}

function drawChevron(ctx: CanvasRenderingContext2D, x: number, y: number, direction: number, color: string): void {
  const dx = Math.cos(direction);
  const dy = Math.sin(direction);
  ctx.beginPath();
  ctx.moveTo(x - dx * 7 - dy * 6, y - dy * 7 + dx * 6);
  ctx.lineTo(x + dx * 10, y + dy * 10);
  ctx.lineTo(x - dx * 7 + dy * 6, y - dy * 7 - dx * 6);
  ctx.strokeStyle = color;
  ctx.lineWidth = 3;
  ctx.stroke();
}

/** A lap's position in the zoomed map: a chevron along its path, or a dot with the simulator's own heading. */
function drawLapMarker(ctx: CanvasRenderingContext2D, xs: number[], zs: number[], yaws: number[], index: number, position: Point | null, toCanvas: ToCanvas, color: string, usePathDirection: boolean): void {
  if (!position) return;
  const [x, y] = toCanvas(position.x, position.z);
  const direction = usePathDirection ? pathDirection(xs, zs, index) : null;
  if (direction !== null) {
    drawChevron(ctx, x, y, direction, color);
    return;
  }
  drawDot(ctx, x, y, 7, color);
  const yaw = yaws[index];
  if (usePathDirection || yaw == null) return;
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(x - Math.sin(yaw) * 22, y + Math.cos(yaw) * 22);
  ctx.strokeStyle = "var(--app-text)";
  ctx.lineWidth = 2.5;
  ctx.stroke();
}

/** Both laps at the hovered distance; the overview shows only lap A. */
function drawHoveredPositions(ctx: CanvasRenderingContext2D, traces: AlignedTrace, index: number, outline: Point[], toCanvas: ToCanvas, zoomed: boolean, allowOrigin: boolean, usePathDirection: boolean): void {
  const count = traces.distance.length;
  const a = mapPosition(traces.positionXA, traces.positionZA, count, index, outline, allowOrigin);
  if (!zoomed) {
    if (!a) return;
    const [x, y] = toCanvas(a.x, a.z);
    drawDot(ctx, x, y, 5, "var(--app-text)");
    return;
  }
  const b = mapPosition(traces.positionXB, traces.positionZB, count, index, outline, allowOrigin);
  drawLapMarker(ctx, traces.positionXA, traces.positionZA, traces.yawA, index, a, toCanvas, COLOR_A, usePathDirection);
  drawLapMarker(ctx, traces.positionXB, traces.positionZB, traces.yawB, index, b, toCanvas, COLOR_B, usePathDirection);
}

function drawSegmentMarkers(ctx: CanvasRenderingContext2D, segmentPoints: Array<{ x: number; z: number; type: "corner" | "straight" }> | undefined, toCanvas: ToCanvas): void {
  for (const point of segmentPoints ?? []) {
    const [x, y] = toCanvas(point.x, point.z);
    drawDot(ctx, x, y, 3.5, point.type === "corner" ? "var(--track-corner-marker)" : "var(--track-straight-marker)");
  }
}

function mapProjection(points: Point[], w: number, h: number, zoom: { centerX: number; centerZ: number; range: number } | null): ToCanvas | null {
  const extent = pointBounds(points);
  if (!extent) return null;
  const { minX, maxX, minZ, maxZ } = extent;
  const { centerX, centerZ, range } = zoom ?? { centerX: (minX + maxX) / 2, centerZ: (minZ + maxZ) / 2, range: Math.max(maxX - minX || 1, maxZ - minZ || 1) };
  const scale = Math.min((w - 48) / range, (h - 48) / range);
  return (x, z) => [w / 2 + (centerX - x) * scale, h / 2 + (z - centerZ) * scale];
}

export function drawTrackCanvas(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  outline: Point[],
  traces: AlignedTrace,
  hoveredDistance: number | null,
  zoom: { centerX: number; centerZ: number; range: number } | null,
  segmentPoints?: Array<{ x: number; z: number; type: "corner" | "straight"; label: string }>,
  followCar = false,
  boundaries?: BoundaryData | null,
  hideOutline = false,
  showSegmentMarkers = true,
  breakAtInvalidPositions = false,
  usePathDirection = false,
) {
  ctx.clearRect(0, 0, w, h);
  const toCanvas = mapProjection(extentPoints(outline, boundaries, traces), w, h, zoom);
  if (!toCanvas) return;
  const zoomed = !!zoom;
  const hoveredIndex = hoveredDistance == null ? null : findTraceIndexAtDistance(traces.distance, hoveredDistance);
  const rotated = followCar && zoomed && hoveredIndex !== null
    && rotateToCar(ctx, w, h, traces, hoveredIndex, toCanvas, breakAtInvalidPositions, usePathDirection);
  if (boundaries) drawTrackSurface(ctx, boundaries, toCanvas, zoomed ? 1.5 : 1);
  if (!hideOutline) drawReferenceOutline(ctx, outline, toCanvas, zoomed);
  const lineWidth = zoomed ? 3 : 2;
  drawLapLine(ctx, traces.positionXA, traces.positionZA, toCanvas, COLOR_A, lineWidth, breakAtInvalidPositions);
  drawLapLine(ctx, traces.positionXB, traces.positionZB, toCanvas, COLOR_B, lineWidth, breakAtInvalidPositions);
  if (hoveredIndex !== null) drawHoveredPositions(ctx, traces, hoveredIndex, outline, toCanvas, zoomed, breakAtInvalidPositions, usePathDirection);
  if (showSegmentMarkers && !zoomed) drawSegmentMarkers(ctx, segmentPoints, toCanvas);
  if (rotated) ctx.restore();
}

export function drawInputsHUD(ctx: CanvasRenderingContext2D, w: number, h: number, traces: AlignedTrace, index: number) {
  if (index < 0) return;
  const barW = 14,
    barH = 80,
    wheelR = 28,
    gap = 16,
    y = h - barH - 30,
    total = 2 * (barW * 2 + 4) + wheelR * 4 + gap * 4;
  let x = (w - total) / 2;
  const bar = (value: number, color: string, border: string) => {
    ctx.fillStyle = "var(--app-surface-alt)";
    ctx.fillRect(x, y, barW, barH);
    ctx.fillStyle = color;
    ctx.fillRect(x, y + barH * (1 - value), barW, barH * value);
    ctx.strokeStyle = border;
    ctx.strokeRect(x, y, barW, barH);
    x += barW + 4;
  };
  bar(traces.brakeA[index] ?? 0, "var(--ch-brake)", COLOR_A);
  bar(traces.brakeB[index] ?? 0, "var(--ch-brake)", COLOR_B);
  x += gap;
  const wheel = (steer: number, gear: number, color: string) => {
    const cx = x + wheelR,
      cy = y + barH / 2;
    ctx.beginPath();
    ctx.arc(cx, cy, wheelR, 0, Math.PI * 2);
    ctx.strokeStyle = color;
    ctx.lineWidth = 4;
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx + Math.sin(steer / 127) * wheelR, cy - Math.cos(steer / 127) * wheelR);
    ctx.strokeStyle = "var(--app-text)";
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.fillStyle = "var(--app-text)";
    ctx.font = "var(--font-weight-bold) var(--text-app-heading) var(--font-mono)";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(gear > 0 ? String(gear) : gear === 0 ? "N" : "R", cx, cy);
    ctx.textBaseline = "alphabetic";
    x += wheelR * 2 + gap;
  };
  wheel(traces.steerA[index] ?? 0, traces.gearA[index] ?? 0, COLOR_A);
  wheel(traces.steerB[index] ?? 0, traces.gearB[index] ?? 0, COLOR_B);
  x += gap;
  bar(traces.throttleA[index] ?? 0, "var(--ch-throttle)", COLOR_A);
  bar(traces.throttleB[index] ?? 0, "var(--ch-throttle)", COLOR_B);
}

export function computeZoom(traces: AlignedTrace, hoveredDistance: number, trackRange: number, outline: Point[] = [], allowOrigin = false) {
  const index = findTraceIndexAtDistance(traces.distance, hoveredDistance);
  const a = mapPosition(traces.positionXA, traces.positionZA, traces.distance.length, index, outline, allowOrigin);
  const b = mapPosition(traces.positionXB, traces.positionZB, traces.distance.length, index, outline, allowOrigin);
  if (!a && !b) return null;
  const centerX = a && b ? (a.x + b.x) / 2 : (a ?? b)!.x;
  const centerZ = a && b ? (a.z + b.z) / 2 : (a ?? b)!.z;
  return { centerX, centerZ, range: Math.max(trackRange * 0.02, a && b ? Math.max(Math.abs(a.x - b.x) * 2.5, Math.abs(a.z - b.z) * 2.5) : 0) };
}

export function formatSectionTime(seconds: number): string {
  return seconds <= 0 ? EMPTY_VALUE : seconds.toFixed(3);
}
