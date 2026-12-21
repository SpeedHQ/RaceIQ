import { m } from "@/paraglide/messages";
import type { TuneIssue } from "@raceiq/shared/racing/tuning/issues";
import type { LiveRiskLevel } from "@raceiq/shared/telemetry/live/gap-trend";
import type { MutableRefObject, RefObject } from "react";
import { pointForLiveTrackSample, type LiveTrackSample } from "./live-track-sample";
import { getSemanticCanvasContext } from "@raceiq/scene-3d/rendering/css-canvas";

import { drawPitLines, type PitLine } from "@/lib/canvas/draw-track";
import { advanceHeading, headingUpRotation, trackWindowTransform, type HeadingState } from "@raceiq/overlays/track-map";
import type { TrackMapZoom } from "@raceiq/overlays/contracts";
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
}) {
  const canvas = canvasRef.current;
  if (!canvas) return;
  const ctx = getSemanticCanvasContext(canvas);
  if (!ctx) return;

  const rect = canvas.getBoundingClientRect();
  if (rect.width === 0 || rect.height === 0) return;
  const dpr = window.devicePixelRatio || 1;
  canvas.width = rect.width * dpr;
  canvas.height = rect.height * dpr;
  ctx.scale(dpr, dpr);
  const w = rect.width;
  const h = rect.height;
  ctx.clearRect(0, 0, w, h);

  // Prefer boundary-derived center-line (geometric track center) over recorded driving line
  const isGameCoords = boundaries?.coordSystem === "forza" || boundaries?.coordSystem === "f1-2025";
  const boundaryCenter = isGameCoords && boundaries!.centerLine?.length > 2 ? boundaries!.centerLine : null;
  const displayOutline = boundaryCenter ?? outline ?? (liveTraceRef.current.length >= 5 ? liveTraceRef.current : null);

  if (!displayOutline || displayOutline.length < 2) {
    if (noOutline) {
      ctx.fillStyle = "var(--app-text-dim)";
      ctx.font = "var(--text-app-label) var(--font-sans)";
      ctx.textAlign = "center";
      ctx.fillText(m.live_track_drive_to_map(), w / 2, h / 2);
    }
    return;
  }

  const isLiveTrace = !outline && !boundaryCenter;

  // Fit-to-canvas: compute bounding box, then uniform scale to preserve aspect ratio
  // Include boundary edges in bounding box so they don't clip
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minZ = Number.POSITIVE_INFINITY;
  let maxZ = Number.NEGATIVE_INFINITY;
  const allPoints = [displayOutline];
  if (boundaries) {
    if (boundaries.leftEdge) allPoints.push(boundaries.leftEdge);
    if (boundaries.rightEdge) allPoints.push(boundaries.rightEdge);
  }
  for (const pts of allPoints) {
    for (const p of pts) {
      minX = Math.min(minX, p.x);
      maxX = Math.max(maxX, p.x);
      minZ = Math.min(minZ, p.z);
      maxZ = Math.max(maxZ, p.z);
    }
  }

  // Games that list every car (AC Evo) report the player's slot only once identified; until then the
  // player position is a guess at one of those cars, so no car is marked as the player.
  const playerIdentified = sample?.playerCarIndex !== undefined || !sample?.competitors?.length;
  const point = sample && playerIdentified
    ? pointForLiveTrackSample(sample, displayOutline, {
      useWorldPosition: isLiveTrace || isRecorded || boundaryCenter !== null,
      deadReckonedPosition: isLiveTrace ? deadReckonedPosRef.current : null,
      distanceFraction: lapDistanceFraction(sample, lapDistRef.current),
    })
    : null;
  const proximity = zoom === "proximity" ? point : null;
  if (zoom === "proximity") advanceHeading(headingRef.current, point, performance.now());
  const { scale, offsetX, offsetZ } = trackWindowTransform({ minX, maxX, minZ, maxZ }, w, h, 20, proximity);
  const heading = proximity ? headingRef.current.angle : null;
  const rotation = heading === null ? 0 : headingUpRotation(heading);
  const cos = Math.cos(rotation);
  const sin = Math.sin(rotation);

  // Transform world-space to canvas pixels. Coords normalized server-side.
  // Proximity rotates about the canvas centre (the car) so the direction of travel points up.
  function toCanvas(x: number, z: number): [number, number] {
    const cx = offsetX + (x - minX) * scale;
    const cy = offsetZ + (z - minZ) * scale;
    if (rotation === 0) return [cx, cy];
    const dx = cx - w / 2;
    const dy = cy - h / 2;
    return [w / 2 + dx * cos - dy * sin, h / 2 + dx * sin + dy * cos];
  }
  drawPitLines(ctx, pitLines, toCanvas);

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
  const jumpThreshold = Math.max(p90 * 3, 50);

  function isJump(i: number): boolean {
    return i > 0 && i <= worldDists.length && worldDists[i - 1] > jumpThreshold;
  }

  const hasEdges = !!(boundaries?.leftEdge && boundaries.leftEdge.length > 2 && boundaries.rightEdge && boundaries.rightEdge.length > 2);

  // Draw track boundary surface (filled polygon behind center-line)
  if (hasEdges && boundaries?.leftEdge && boundaries.rightEdge) {
    ctx.beginPath();
    // Left edge forward
    const [lx0, ly0] = toCanvas(boundaries.leftEdge[0].x, boundaries.leftEdge[0].z);
    ctx.moveTo(lx0, ly0);
    for (let i = 1; i < boundaries.leftEdge.length; i++) {
      const [lx, ly] = toCanvas(boundaries.leftEdge[i].x, boundaries.leftEdge[i].z);
      ctx.lineTo(lx, ly);
    }
    // Right edge reversed (to close the polygon)
    for (let i = boundaries.rightEdge.length - 1; i >= 0; i--) {
      const [rx, ry] = toCanvas(boundaries.rightEdge[i].x, boundaries.rightEdge[i].z);
      ctx.lineTo(rx, ry);
    }
    ctx.closePath();
    ctx.fillStyle = "color-mix(in srgb, var(--track-surface) 25%, transparent)";
    ctx.fill();

    // Stroke edges
    ctx.strokeStyle = "color-mix(in srgb, var(--track-edge) 35%, transparent)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(lx0, ly0);
    for (let i = 1; i < boundaries.leftEdge.length; i++) {
      const [lx, ly] = toCanvas(boundaries.leftEdge[i].x, boundaries.leftEdge[i].z);
      ctx.lineTo(lx, ly);
    }
    ctx.stroke();
    ctx.beginPath();
    const [rx0, ry0] = toCanvas(boundaries.rightEdge[0].x, boundaries.rightEdge[0].z);
    ctx.moveTo(rx0, ry0);
    for (let i = 1; i < boundaries.rightEdge.length; i++) {
      const [rx, ry] = toCanvas(boundaries.rightEdge[i].x, boundaries.rightEdge[i].z);
      ctx.lineTo(rx, ry);
    }
    ctx.stroke();
  }

  const [sx, sy] = toCanvas(displayOutline[0].x, displayOutline[0].z);

  // Zoomed view shows the track surface between its edges; a centre-line stroke there only adds clutter.
  if (!(zoom === "proximity" && hasEdges)) {
    ctx.beginPath();
    ctx.strokeStyle = isLiveTrace ? "color-mix(in srgb, var(--app-accent) 25%, var(--app-surface))" : "var(--track-outline)";
    ctx.lineWidth = isLiveTrace ? 3 : 4;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.moveTo(sx, sy);
    for (let i = 1; i < displayOutline.length; i++) {
      const [px, py] = toCanvas(displayOutline[i].x, displayOutline[i].z);
      if (isJump(i)) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    if (!isLiveTrace && closed) ctx.lineTo(sx, sy);
    ctx.stroke();

    // Thinner highlight
    ctx.beginPath();
    ctx.strokeStyle = isLiveTrace ? "var(--app-accent)" : "var(--track-edge)";
    ctx.lineWidth = isLiveTrace ? 1.5 : 2;
    ctx.globalAlpha = isLiveTrace ? 0.6 : 1;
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

  // Start/finish marker + direction arrow
  if (!isLiveTrace) {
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

    if (alen > 3) {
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
  }

  // Live Tuning Dashboard: transient issue markers, placed by distanceFrac
  if (!isLiveTrace && issues && issues.length > 0 && displayOutline.length > 10) {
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

  // "Building map..." label for live trace
  if (isLiveTrace) {
    ctx.fillStyle = "var(--app-text-dim)";
    ctx.font = "var(--text-app-caption) var(--font-sans)";
    ctx.textAlign = "left";
    ctx.fillText(m.live_track_mapping({ count: displayOutline.length }), 8, h - 8);
  }

  // Live car position. Selection follows semantic availability, not simulator.
  if (sample) {
    if (sample.competitors && (isLiveTrace || isRecorded || boundaryCenter !== null)) {
      for (const competitor of sample.competitors) {
        if (competitor.carIndex === sample.playerCarIndex) continue;
        const [ox, oy] = toCanvas(competitor.position.x, competitor.position.z);
        const fill = competitor.riskLevel ? RISK_COLORS[competitor.riskLevel] : "var(--track-competitor)";
        drawCarMarker(ctx, ox, oy, competitor.racePosition, competitor.carNumber ?? String(competitor.carIndex), fill, "var(--track-competitor-text)");
      }
    }

    if (point) {
      const [cx, cy] = toCanvas(point.x, point.z);
      drawCarMarker(ctx, cx, cy, undefined, undefined, "var(--track-position)", "var(--track-position-text)");
    } else if (!isLiveTrace) {
      ctx.fillStyle = "var(--app-text-dim)";
      ctx.font = "var(--text-app-caption) var(--font-sans)";
      ctx.textAlign = "center";
      ctx.fillText(m.live_track_waiting_position(), w / 2, h - 8);
    }
  }
}
