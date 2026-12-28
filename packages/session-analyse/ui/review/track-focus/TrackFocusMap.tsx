import { useEffect, useMemo, useRef, useState } from "react";
import { SECTOR_COLOR_VARS, severityColor } from "@raceiq/scene-3d/colors";
import type { TuneIssue } from "@raceiq/shared/racing/tuning/issues";
import type { SemanticTuneSample } from "@raceiq/analysis-core/racing/laps/semantic-tune";
import type { LineSpreadTrace } from "@raceiq/analysis-core/racing/laps/consistency-types";
import { buildGeometry, buildStartMarker, type Geometry, type ProjPt, type Pt, type SectorTimesLite, type StartMarker, VIEW } from "../track-map-geometry";
import type { TrackCorner } from "@raceiq/client-platform/hooks/track-queries";
import type { RacingLineMapOverlay } from "@raceiq/shared/racing/tracks/racing-line-overlay";
import type { GeneratedLine } from "@raceiq/shared/racing/tracks/racing-line-contract";
import { cornerViewBox, projectLine, RacingLineMapLayer } from "./racing-line-map";

// Same threshold server-side (packages/backend-core/lap-analysis/consistency.ts LINE_SPREAD_THRESHOLD_M).
const LINE_SPREAD_THRESHOLD_M = 1.5;

function spreadColor(spreadM: number): string {
  return spreadM < LINE_SPREAD_THRESHOLD_M ? severityColor(0) : spreadM < LINE_SPREAD_THRESHOLD_M * 2 ? severityColor(1) : severityColor(3);
}
/** Linear-interpolate `spreadM` at fraction `f` along the trace's own fracs array. */
function spreadAt(trace: LineSpreadTrace, f: number): number {
  const { fracs, spreadM } = trace;
  const n = fracs.length;
  if (n === 0) return 0;
  if (n === 1 || f <= fracs[0]) return spreadM[0];
  if (f >= fracs[n - 1]) return spreadM[n - 1];
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (fracs[mid] <= f) lo = mid;
    else hi = mid;
  }
  const span = fracs[hi] - fracs[lo];
  if (span <= 0) return spreadM[lo];
  const t = (f - fracs[lo]) / span;
  return spreadM[lo] + (spreadM[hi] - spreadM[lo]) * t;
}

interface TrackFocusMapProps {
  telemetry: SemanticTuneSample[] | null;
  sectorTimes: SectorTimesLite | null;
  edges: { left: Pt[]; right: Pt[] } | null;
  corners: TrackCorner[];
  /** Apex lap-fraction (0..1) for each entry in `corners`, same order — used
   *  to place corner labels and drive the cursor's "nearest corner" chip.
   *  Falls back to `distanceStart` when omitted. */
  cornerFracs?: number[];
  issues: TuneIssue[];
  cursorFrac: number | null;
  onCursorFrac: (f: number | null) => void;
  /** Per-lap brake/throttle onset fracs to overlay as dots on the driven
   *  line (set while hovering a Segment Ledger row, null otherwise). */
  overlayPoints?: { brake: number[]; throttle: number[] } | null;
  /** Corner span highlighted while hovering or pinning a ledger row. */
  highlightRange?: { startFrac: number; endFrac: number } | null;
  /** Racing-line consistency trace (Consistency tab only, null while loading,
   *  no session, or too few clean laps — lane + map overlay render empty). */
  lineSpread?: LineSpreadTrace | null;
  /** Fraction of lap currently selected in a lane zoom. */
  visibleRange?: { start: number; end: number } | null;
  /** Racing-line tab: draws the suggested line + key points and dims the driven line. */
  racingLineOverlay?: RacingLineMapOverlay | null;
}

const SEV_COLOR: Record<string, string> = {
  critical: "var(--status-danger)",
  warn: "var(--status-warning)",
  info: "var(--status-info)",
};

type MapSegment = { x1: number; y1: number; x2: number; y2: number; color: string };

function hasDistanceSpan(distances: readonly (number | undefined)[]) {
  const first = distances[0];
  const last = distances[distances.length - 1];
  if (first === undefined || last === undefined || last <= first) return false;
  for (const distance of distances) if (distance === undefined) return false;
  return true;
}

function indexDistances(count: number) {
  const normalized = new Float32Array(count);
  for (let index = 0; index < count; index++) normalized[index] = count > 1 ? index / (count - 1) : 0;
  return normalized;
}

function normalizeDistances(telemetry: SemanticTuneSample[] | null) {
  if (!telemetry || telemetry.length === 0) return null;
  const distances = telemetry.map((sample) => sample.distanceM);
  if (!hasDistanceSpan(distances)) return indexDistances(telemetry.length);
  const first = distances[0] as number;
  const span = (distances[distances.length - 1] as number) - first;
  const normalized = new Float32Array(telemetry.length);
  for (let index = 0; index < telemetry.length; index++) {
    normalized[index] = Math.max(0, Math.min(1, ((distances[index] as number) - first) / span));
  }
  return normalized;
}

function distFracToIdx(normDist: Float32Array | null, f: number): number {
  if (!normDist || normDist.length === 0) return 0;
  const n = normDist.length;
  if (f <= normDist[0]) return 0;
  if (f >= normDist[n - 1]) return n - 1;
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (normDist[mid] <= f) lo = mid;
    else hi = mid;
  }
  return f - normDist[lo] <= normDist[hi] - f ? lo : hi;
}

function nearestPointIndex(pts: readonly ProjPt[], targetIndex: number) {
  let pointIndex = 0;
  for (let index = 1; index < pts.length; index++) {
    if (Math.abs(pts[index].idx - targetIndex) < Math.abs(pts[pointIndex].idx - targetIndex)) pointIndex = index;
  }
  return pointIndex;
}

function fracToPoint(normDist: Float32Array | null, geometry: Geometry | null, frac: number): { x: number; y: number } | null {
  if (!geometry || geometry.pts.length === 0) return null;
  const targetIndex = distFracToIdx(normDist, frac);
  return geometry.pts[nearestPointIndex(geometry.pts, targetIndex)];
}

function fracToTick(normDist: Float32Array | null, geometry: Geometry | null, frac: number, half = 4): { x1: number; y1: number; x2: number; y2: number } | null {
  if (!geometry || geometry.pts.length < 2) return null;
  const targetIndex = distFracToIdx(normDist, frac);
  const pointIndex = nearestPointIndex(geometry.pts, targetIndex);
  const point = geometry.pts[pointIndex];
  const a = geometry.pts[Math.max(0, pointIndex - 1)];
  const b = geometry.pts[Math.min(geometry.pts.length - 1, pointIndex + 1)];
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy) || 1;
  // Perpendicular unit vector.
  const nx = -dy / len;
  const ny = dx / len;
  return { x1: point.x - nx * half, y1: point.y - ny * half, x2: point.x + nx * half, y2: point.y + ny * half };
}

function computeHeatSegments(geometry: Geometry | null, telemetry: SemanticTuneSample[] | null, normDist: Float32Array | null, lineSpread: LineSpreadTrace | null | undefined): MapSegment[] | null {
  if (!geometry || !telemetry || telemetry.length < 2 || !normDist || !lineSpread || lineSpread.spreadM.length === 0) return null;
  const segs: MapSegment[] = [];
  for (let i = 1; i < geometry.pts.length; i++) {
    const a = geometry.pts[i - 1];
    const b = geometry.pts[i];
    // Color by the segment point's DISTANCE fraction so the heat aligns with
    // the distance-fraction spread trace (not the frame-index fraction).
    const frac = normDist[b.idx];
    segs.push({ x1: a.x, y1: a.y, x2: b.x, y2: b.y, color: spreadColor(spreadAt(lineSpread, frac)) });
  }
  return segs;
}

function computeScopedSegments(geometry: Geometry | null, normDist: Float32Array | null, sectorTimes: SectorTimesLite | null, telemetry: SemanticTuneSample[] | null, visibleRange: { start: number; end: number } | null | undefined): MapSegment[] {
  if (!visibleRange || !geometry || geometry.pts.length < 2) return [];
  const start = Math.max(0, Math.min(1, visibleRange.start));
  const end = Math.max(start, Math.min(1, visibleRange.end));
  const boundaries = sectorTimes?.boundaryIndices ?? [];
  const lastIdx = Math.max(1, (telemetry?.length ?? 1) - 1);
  return geometry.pts.slice(1).flatMap((point, index) => {
    const previous = geometry.pts[index];
    const frac = normDist?.[point.idx] ?? point.idx / lastIdx;
    if (frac < start || frac > end) return [];
    let sector = 0;
    while (sector < boundaries.length && point.idx >= boundaries[sector]) sector++;
    return [{ x1: previous.x, y1: previous.y, x2: point.x, y2: point.y, color: SECTOR_COLOR_VARS[sector % SECTOR_COLOR_VARS.length] }];
  });
}

function computeMapViewBox(overlayActive: boolean, overlayBox: { x: number; y: number; size: number } | null, visibleRange: { start: number; end: number } | null | undefined, scopedSegments: readonly MapSegment[]) {
  if (overlayActive) return overlayBox ? `${overlayBox.x} ${overlayBox.y} ${overlayBox.size} ${overlayBox.size}` : `0 0 ${VIEW} ${VIEW}`;
  if (!visibleRange || scopedSegments.length === 0) return `0 0 ${VIEW} ${VIEW}`;
  const points = scopedSegments.flatMap(({ x1, y1, x2, y2 }) => [
    { x: x1, y: y1 },
    { x: x2, y: y2 },
  ]);
  const minX = Math.min(...points.map((point) => point.x));
  const maxX = Math.max(...points.map((point) => point.x));
  const minY = Math.min(...points.map((point) => point.y));
  const maxY = Math.max(...points.map((point) => point.y));
  const width = Math.max(20, maxX - minX);
  const height = Math.max(20, maxY - minY);
  const padding = Math.max(10, Math.max(width, height) * 0.2);
  return `${minX - padding} ${minY - padding} ${width + padding * 2} ${height + padding * 2}`;
}

function computeZoomedViewBox(overlayActive: boolean, mapViewBox: string, cursorFrac: number | null, cursorPt: { x: number; y: number } | null, cursorSpanMeters: number | null, normDist: Float32Array | null, geometry: Geometry | null, overlayBase: { x: number; y: number; size: number }, zoom: { k: number; fx: number; fy: number }) {
  if (!overlayActive) return mapViewBox;
  // While the chart cursor drives the map, frame a roughly 60 m stretch of
  // track with padding, matching the Analyse tab's hover zoom.
  if (cursorFrac != null && cursorPt) {
    const marginFrac = cursorSpanMeters ? 30 / cursorSpanMeters : 0.01;
    const before = fracToPoint(normDist, geometry, Math.max(0, cursorFrac - marginFrac));
    const after = fracToPoint(normDist, geometry, Math.min(1, cursorFrac + marginFrac));
    const span = (before ? Math.hypot(before.x - cursorPt.x, before.y - cursorPt.y) : 0)
      + (after ? Math.hypot(after.x - cursorPt.x, after.y - cursorPt.y) : 0);
    const size = Math.max(12, span * 1.6);
    return `${cursorPt.x - size / 2} ${cursorPt.y - size / 2} ${size} ${size}`;
  }
  const size = overlayBase.size / zoom.k;
  const x = overlayBase.x + zoom.fx * overlayBase.size - size / 2;
  const y = overlayBase.y + zoom.fy * overlayBase.size - size / 2;
  return `${x} ${y} ${size} ${size}`;
}

function computeHighlightedLine(geometry: Geometry | null, highlightRange: { startFrac: number; endFrac: number } | null | undefined, normDist: Float32Array | null) {
  if (!geometry || !highlightRange) return null;
  const start = Math.max(0, Math.min(1, highlightRange.startFrac));
  const end = Math.max(start, Math.min(1, highlightRange.endFrac));
  const points = geometry.pts.filter((point) => {
    const f = normDist?.[point.idx] ?? 0;
    return f >= start && f <= end;
  });
  return points.length >= 2 ? points.map((point) => `${point.x},${point.y}`).join(" ") : null;
}

function BaseRoadLayers({ geometry, overlayActive, overlayUnit }: {
  geometry: Geometry | null;
  overlayActive: boolean;
  overlayUnit: number;
}) {
  return (
    <>
      {!geometry && (
        <text x={VIEW / 2} y={VIEW / 2} textAnchor="middle" fontSize={10} fill="var(--app-text-dim)">
          No telemetry
        </text>
      )}
      {geometry?.leftEdge && <polyline points={geometry.leftEdge} fill="none" stroke="var(--app-border)" strokeWidth={1} vectorEffect="non-scaling-stroke" />}
      {geometry?.rightEdge && <polyline points={geometry.rightEdge} fill="none" stroke="var(--app-border)" strokeWidth={1} vectorEffect="non-scaling-stroke" />}
      {/* Coaching overlay: primary lap's driven path is the figure (thick accent); suggested line beneath is a thin underlay. */}
      {overlayActive && geometry && <polyline points={geometry.allPoints} fill="none" stroke="var(--app-accent)" strokeWidth={overlayUnit * 3.4} strokeOpacity={0.85} strokeLinejoin="round" strokeLinecap="round" />}
    </>
  );
}

function DrivenLayers({ geometry, overlayActive, visibleRange, heatSegments, scopedSegments, highlightedLine }: {
  geometry: Geometry | null;
  overlayActive: boolean;
  visibleRange: { start: number; end: number } | null | undefined;
  heatSegments: MapSegment[] | null;
  scopedSegments: readonly MapSegment[];
  highlightedLine: string | null;
}) {
  return (
    <>
      <g opacity={visibleRange ? 0.2 : 1} style={visibleRange ? { filter: "grayscale(1)" } : undefined} display={overlayActive ? "none" : undefined}>
        {heatSegments
          ? heatSegments.map((s) => (
              <line key={`${s.x1}-${s.y1}-${s.x2}-${s.y2}`} x1={s.x1} y1={s.y1} x2={s.x2} y2={s.y2} stroke={s.color} strokeWidth={visibleRange ? 1.6 : 2.5} strokeLinecap="round" />
            ))
          : (["s1", "s2", "s3"] as const).map((segKey, i) => (
              <polyline key={segKey} points={geometry?.segments[i]} fill="none" stroke={SECTOR_COLOR_VARS[i]} strokeWidth={visibleRange ? 1.6 : 2} strokeLinejoin="round" strokeLinecap="round" />
            ))}
      </g>
      {scopedSegments.map((segment, index) => (
        <line key={`scope-${index}`} x1={segment.x1} y1={segment.y1} x2={segment.x2} y2={segment.y2} stroke={segment.color} strokeWidth={1.6} strokeLinecap="round" />
      ))}
      {!overlayActive && highlightedLine && <polyline points={highlightedLine} fill="none" stroke="var(--app-accent)" strokeWidth={5} strokeLinecap="round" strokeLinejoin="round" opacity={0.55} />}
    </>
  );
}

function StartMarkerLayer({ startMarker }: { startMarker: StartMarker | null }) {
  if (!startMarker) return null;
  return (
    <g>
      <line x1={startMarker.x} y1={startMarker.y} x2={startMarker.tipX} y2={startMarker.tipY} stroke="var(--track-start)" strokeWidth={1.5} />
      <polygon points={startMarker.head} fill="var(--track-start)" />
      <circle cx={startMarker.x} cy={startMarker.y} r={3} fill="var(--track-start)" />
    </g>
  );
}

function CornerDots({ geometry, normDist, corners, cornerApexFracs, overlayPoints, overlayActive }: {
  geometry: Geometry | null;
  normDist: Float32Array | null;
  corners: readonly TrackCorner[];
  cornerApexFracs: readonly number[];
  overlayPoints: { brake: number[]; throttle: number[] } | null | undefined;
  overlayActive: boolean;
}) {
  if (overlayPoints || overlayActive) return null;
  return (
    <>
      {corners.map((c, i) => {
        const pt = fracToPoint(normDist, geometry, cornerApexFracs[i]);
        if (!pt) return null;
        return (
          <g key={c.index}>
            <circle cx={pt.x} cy={pt.y} r={2.5} fill="var(--app-text-dim)" stroke="var(--app-bg)" strokeWidth={0.75} />
          </g>
        );
      })}
    </>
  );
}

function IssueDots({ issues, overlayActive, geometry, normDist }: {
  issues: readonly TuneIssue[];
  overlayActive: boolean;
  geometry: Geometry | null;
  normDist: Float32Array | null;
}) {
  if (overlayActive) return null;
  return (
    <>
      {issues.map((it) => {
        if (it.distanceFrac == null) return null;
        const pt = fracToPoint(normDist, geometry, it.distanceFrac);
        if (!pt) return null;
        const color = SEV_COLOR[it.severity] ?? SEV_COLOR.info;
        return (
          <g key={`${it.kind}-${it.corner ?? ""}-${it.distanceFrac}-${it.detail}`}>
            {it.severity === "critical" && <circle cx={pt.x} cy={pt.y} r={6} fill={color} opacity={0.25} />}
            <circle cx={pt.x} cy={pt.y} r={3} fill={color} stroke="var(--app-bg)" strokeWidth={1} />
          </g>
        );
      })}
    </>
  );
}

function TickLines({ fractions, geometry, normDist, color, keyPrefix }: {
  fractions: readonly number[];
  geometry: Geometry | null;
  normDist: Float32Array | null;
  color: string;
  keyPrefix: string;
}) {
  return (
    <>
      {fractions.map((f, index) => {
        const tk = fracToTick(normDist, geometry, f);
        if (!tk) return null;
        return <line key={`${keyPrefix}-${index}-${f}`} x1={tk.x1} y1={tk.y1} x2={tk.x2} y2={tk.y2} stroke={color} strokeWidth={1.5} strokeLinecap="round" />;
      })}
    </>
  );
}

function OverlayTicks({ overlayPoints, overlayActive, geometry, normDist }: {
  overlayPoints: { brake: number[]; throttle: number[] } | null | undefined;
  overlayActive: boolean;
  geometry: Geometry | null;
  normDist: Float32Array | null;
}) {
  if (overlayActive || !overlayPoints) return null;
  return (
    <>
      <TickLines fractions={overlayPoints.brake} geometry={geometry} normDist={normDist} color="var(--ch-brake)" keyPrefix="ob" />
      <TickLines fractions={overlayPoints.throttle} geometry={geometry} normDist={normDist} color="var(--ch-throttle)" keyPrefix="ot" />
    </>
  );
}

function MapCursor({ cursorPt, overlayActive, radius }: { cursorPt: { x: number; y: number } | null; overlayActive: boolean; radius: number }) {
  if (!cursorPt) return null;
  return (
    <g pointerEvents="none" data-testid="track-map-cursor">
      {overlayActive ? (
        <>
          <circle cx={cursorPt.x} cy={cursorPt.y} r={radius * 2.1} fill="var(--app-accent)" opacity={0.22} />
          <circle cx={cursorPt.x} cy={cursorPt.y} r={radius} fill="var(--app-bg)" stroke="var(--app-accent)" strokeWidth={radius * 0.45} />
        </>
      ) : (
        <circle cx={cursorPt.x} cy={cursorPt.y} r={4} fill="var(--app-accent)" stroke="var(--app-bg)" strokeWidth={1.2} />
      )}
    </g>
  );
}

function CursorReadout({ cursorFrac, cursorPt, cursorView, cursorSpanMeters, readoutFrame }: {
  cursorFrac: number | null;
  cursorPt: { x: number; y: number } | null;
  cursorView: { x: number; y: number; w: number; h: number };
  cursorSpanMeters: number | null;
  readoutFrame: SemanticTuneSample | null | undefined;
}) {
  if (cursorFrac == null || !cursorPt) return null;
  const leftPct = ((cursorPt.x - cursorView.x) / Math.max(1e-9, cursorView.w)) * 100;
  const topPct = ((cursorPt.y - cursorView.y) / Math.max(1e-9, cursorView.h)) * 100;
  const flipX = leftPct > 60;
  const flipY = topPct > 70;
  const speed = readoutFrame?.speedMps === undefined ? null : `${(readoutFrame.speedMps * 3.6).toFixed(0)} km/h`;
  const distance = cursorSpanMeters ? `${Math.round(cursorFrac * cursorSpanMeters)} m · ` : "";
  return (
    <div
      data-testid="track-map-cursor-readout"
      className="absolute pointer-events-none text-app-caption font-mono tabular-nums bg-app-surface-alt/95 border border-app-border rounded px-1.5 py-0.5 text-app-text-muted whitespace-nowrap shadow"
      style={{
        left: `${leftPct}%`,
        top: `${topPct}%`,
        transform: `translate(${flipX ? "-110%" : "32px"}, ${flipY ? "calc(-100% - 32px)" : "32px"})`,
      }}
    >
      {distance}{(cursorFrac * 100).toFixed(0)}%{speed ? ` · ${speed}` : ""}
    </div>
  );
}

type ZoomState = { k: number; fx: number; fy: number };
type RefCurrent<T> = { current: T };

function clampCenter(value: number, k: number) {
  return Math.min(1 - 0.5 / k, Math.max(0.5 / k, value));
}

function zoomAtWheel(e: React.WheelEvent<SVGSVGElement>, overlayActive: boolean, svgRef: RefCurrent<SVGSVGElement | null>, setZoom: (update: (prev: ZoomState) => ZoomState) => void) {
  if (!overlayActive) return;
  e.preventDefault();
  const rect = svgRef.current?.getBoundingClientRect();
  if (!rect) return;
  const px = (e.clientX - rect.left) / rect.width;
  const py = (e.clientY - rect.top) / rect.height;
  setZoom((prev) => {
    const k = Math.min(40, Math.max(1, prev.k * Math.exp(-e.deltaY * 0.0015)));
    const fxp = prev.fx - 0.5 / prev.k + px / prev.k;
    const fyp = prev.fy - 0.5 / prev.k + py / prev.k;
    return { k, fx: clampCenter(fxp + 0.5 / k - px / k, k), fy: clampCenter(fyp + 0.5 / k - py / k, k) };
  });
}

function startPan(e: React.PointerEvent<SVGSVGElement>, overlayActive: boolean, panRef: RefCurrent<{ x: number; y: number } | null>, didPanRef: RefCurrent<boolean>) {
  if (!overlayActive || e.button !== 0) return;
  panRef.current = { x: e.clientX, y: e.clientY };
  didPanRef.current = false;
  e.currentTarget.setPointerCapture(e.pointerId);
}

function movePan(e: React.PointerEvent<SVGSVGElement>, svgRef: RefCurrent<SVGSVGElement | null>, panRef: RefCurrent<{ x: number; y: number } | null>, didPanRef: RefCurrent<boolean>, setZoom: (update: (prev: ZoomState) => ZoomState) => void) {
  const start = panRef.current;
  if (!start) return;
  const rect = svgRef.current?.getBoundingClientRect();
  if (!rect) return;
  const dx = e.clientX - start.x;
  const dy = e.clientY - start.y;
  if (Math.abs(dx) + Math.abs(dy) > 3) didPanRef.current = true;
  panRef.current = { x: e.clientX, y: e.clientY };
  setZoom((prev) => ({
    ...prev,
    fx: clampCenter(prev.fx - dx / (rect.width * prev.k), prev.k),
    fy: clampCenter(prev.fy - dy / (rect.height * prev.k), prev.k),
  }));
}

function handlePointerMove(e: React.PointerEvent<SVGSVGElement>, overlayActive: boolean, svgRef: RefCurrent<SVGSVGElement | null>, panRef: RefCurrent<{ x: number; y: number } | null>, didPanRef: RefCurrent<boolean>, setZoom: (update: (prev: ZoomState) => ZoomState) => void) {
  if (!overlayActive) return;
  movePan(e, svgRef, panRef, didPanRef, setZoom);
}

function moveCursor(e: React.MouseEvent<SVGSVGElement>, geometry: Geometry | null, normDist: Float32Array | null, svgRef: RefCurrent<SVGSVGElement | null>, onCursorFrac: (f: number | null) => void) {
  if (!geometry || !svgRef.current) return;
  const rect = svgRef.current.getBoundingClientRect();
  const mx = ((e.clientX - rect.left) / rect.width) * VIEW;
  const my = ((e.clientY - rect.top) / rect.height) * VIEW;
  let best = geometry.pts[0];
  let bestD = Number.POSITIVE_INFINITY;
  for (const p of geometry.pts) {
    const d = (p.x - mx) ** 2 + (p.y - my) ** 2;
    if (d < bestD) {
      bestD = d;
      best = p;
    }
  }
  // Emit the nearest frame's DISTANCE fraction so lanes/ledgers (distance-frac)
  // receive the cursor in the same space they render in.
  if (best && normDist) onCursorFrac(normDist[best.idx]);
}

function handleMapMouseMove(e: React.MouseEvent<SVGSVGElement>, overlayActive: boolean, geometry: Geometry | null, normDist: Float32Array | null, svgRef: RefCurrent<SVGSVGElement | null>, onCursorFrac: (f: number | null) => void) {
  if (overlayActive) return;
  moveCursor(e, geometry, normDist, svgRef, onCursorFrac);
}

function clearSelectedCorner(overlayActive: boolean, selectedCorner: number | null, didPanRef: RefCurrent<boolean>, onSelectCorner: ((index: number | null) => void) | undefined) {
  if (!overlayActive || selectedCorner == null || didPanRef.current) return;
  didPanRef.current = false;
  onSelectCorner?.(null);
}

function computeGeometry(telemetry: SemanticTuneSample[] | null, sectorTimes: SectorTimesLite | null, edges: { left: Pt[]; right: Pt[] } | null) {
  return telemetry ? buildGeometry(telemetry, sectorTimes, edges) : null;
}

function projectOverlayLine(overlayLine: GeneratedLine | null, geometry: Geometry | null) {
  if (!overlayLine || !geometry) return null;
  return projectLine(overlayLine, geometry.project);
}

function computeOverlayBox(racingLineOverlay: RacingLineMapOverlay | null | undefined, overlayProjected: readonly { x: number; y: number }[] | null, selectedCorner: number | null) {
  if (!racingLineOverlay || !overlayProjected) return null;
  const target = racingLineOverlay.targets.find((entry) => entry.index === selectedCorner);
  return target ? cornerViewBox(racingLineOverlay.line, overlayProjected, target) : null;
}

function useEscapeClearsSelection(overlayActive: boolean, selectedCorner: number | null, onSelectCorner: ((index: number | null) => void) | undefined) {
  useEffect(() => {
    if (!overlayActive || selectedCorner == null || !onSelectCorner) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onSelectCorner(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [overlayActive, selectedCorner, onSelectCorner]);
}

function computeLapDistance(telemetry: SemanticTuneSample[] | null) {
  if (!telemetry || telemetry.length < 2) return null;
  const first = telemetry[0]?.distanceM;
  const last = telemetry[telemetry.length - 1]?.distanceM;
  return typeof first === "number" && typeof last === "number" && last > first ? last - first : null;
}

function computeCursorState(telemetry: SemanticTuneSample[] | null, cursorFrac: number | null, normDist: Float32Array | null, geometry: Geometry | null) {
  const cursorIdx = cursorFrac != null && telemetry ? distFracToIdx(normDist, cursorFrac) : null;
  const cursorPt = cursorFrac != null ? fracToPoint(normDist, geometry, cursorFrac) : null;
  const readoutFrame = cursorIdx != null && telemetry ? telemetry[cursorIdx] : null;
  return { cursorPt, readoutFrame };
}

function computeCursorSpanMeters(overlayActive: boolean, racingLineOverlay: RacingLineMapOverlay | null | undefined, lapDistance: number | null) {
  return overlayActive && racingLineOverlay ? racingLineOverlay.line.length : lapDistance;
}

function computeCornerApexFracs(corners: readonly TrackCorner[], cornerFracs: readonly number[] | undefined) {
  return corners.map((corner, index) => cornerFracs?.[index] ?? corner.distanceStart);
}

function RacingLineLayer({ overlay, projected, geometry, unit }: {
  overlay: RacingLineMapOverlay | null | undefined;
  projected: readonly { x: number; y: number }[] | null | undefined;
  geometry: Geometry | null;
  unit: number;
}) {
  if (!overlay || !projected || !geometry) return null;
  return <RacingLineMapLayer overlay={overlay} projected={projected} unit={unit} />;
}

/**
 * Focus-lap track map: driven line (3 sector-colored segments), optional
 * track edges, corner markers, issue dots (severity-colored, critical gets a
 * halo), a cursor dot synced to `cursorFrac`, and a "nearest corner" chip
 * that tracks the cursor (or the lap
 * average when no cursor is set).
 */
export function TrackFocusMap({
  telemetry,
  sectorTimes,
  edges,
  corners,
  cornerFracs,
  issues,
  cursorFrac,
  onCursorFrac,
  overlayPoints,
  highlightRange,
  lineSpread,
  visibleRange = null,
  racingLineOverlay = null,
}: TrackFocusMapProps) {
  const svgRef = useRef<SVGSVGElement>(null);

  const geometry = useMemo(() => computeGeometry(telemetry, sectorTimes, edges), [telemetry, sectorTimes, edges]);
  const overlayLine = racingLineOverlay?.line ?? null;
  const overlayProjected = useMemo(() => projectOverlayLine(overlayLine, geometry), [overlayLine, geometry]);
  const overlayActive = racingLineOverlay != null && overlayProjected != null && geometry != null;
  const selectedCorner = racingLineOverlay?.selectedCorner ?? null;
  const onSelectCorner = racingLineOverlay?.onSelectCorner;
  useEscapeClearsSelection(overlayActive, selectedCorner, onSelectCorner);
  const overlayBox = useMemo(() => computeOverlayBox(racingLineOverlay, overlayProjected, selectedCorner), [racingLineOverlay, overlayProjected, selectedCorner]);

  // Per-frame normalized distance fraction (0..1 by DistanceTraveled). The
  // shared `cursorFrac` and the lineSpread trace are distance fractions, but
  // telemetry frames are uniform in TIME, not distance (dense in slow corners).
  // Mapping frac<->frame via array index would misplace the cursor, corner and
  // issue dots, and smear the heat coloring longitudinally. Use the real
  // distance instead (fall back to index fraction when DistanceTraveled is flat).
  const normDist = useMemo(() => normalizeDistances(telemetry), [telemetry]);

  const heatSegments = useMemo(
    () => computeHeatSegments(geometry, telemetry, normDist, lineSpread),
    [geometry, telemetry, normDist, lineSpread],
  );
  // Keep the complete lap as context, but emphasize only lane scope when a
  // range is selected. Segment rendering avoids a second projection.
  const scopedSegments = useMemo(
    () => computeScopedSegments(geometry, normDist, sectorTimes, telemetry, visibleRange),
    [geometry, normDist, sectorTimes, telemetry, visibleRange],
  );
  const mapViewBox = useMemo(
    () => computeMapViewBox(overlayActive, overlayBox, visibleRange, scopedSegments),
    [overlayActive, overlayBox, scopedSegments, visibleRange],
  );

  // User zoom/pan over the coaching overlay: center kept as fractions of the
  // base box so the zoomed view stays inside it. Reset whenever the base box
  // changes (corner selection re-frames the map).
  const [zoom, setZoom] = useState<ZoomState>({ k: 1, fx: 0.5, fy: 0.5 });
  const panRef = useRef<{ x: number; y: number } | null>(null);
  const didPanRef = useRef(false);
  useEffect(() => { setZoom({ k: 1, fx: 0.5, fy: 0.5 }); }, [overlayBox, overlayActive]);
  const overlayBase = overlayBox ?? { x: 0, y: 0, size: VIEW };
  const lapDistance = useMemo(() => computeLapDistance(telemetry), [telemetry]);
  const cursorSpanMeters = computeCursorSpanMeters(overlayActive, racingLineOverlay, lapDistance);
  const { cursorPt, readoutFrame } = computeCursorState(telemetry, cursorFrac, normDist, geometry);
  const zoomedViewBox = useMemo(
    () => computeZoomedViewBox(overlayActive, mapViewBox, cursorFrac, cursorPt, cursorSpanMeters, normDist, geometry, overlayBase, zoom),
    [mapViewBox, overlayActive, overlayBase, zoom, cursorPt, cursorFrac, cursorSpanMeters],
  );
  const cursorView = useMemo(() => {
    const [x = 0, y = 0, w = VIEW, h = VIEW] = zoomedViewBox.split(" ").map(Number);
    return { x, y, w, h };
  }, [zoomedViewBox]);
  const cursorRadius = Math.max(0.55, Math.min(cursorView.w, cursorView.h) * 0.014);
  const overlayUnit = Math.max(0.01, Math.min(cursorView.w, cursorView.h) / VIEW);

  // Start/finish marker + direction arrow, shared with TrackDetail's canvas
  // renderer so every game's map reads the same way.
  const startMarker = useMemo(() => buildStartMarker(geometry?.pts), [geometry]);

  const cornerApexFracs = useMemo(() => computeCornerApexFracs(corners, cornerFracs), [corners, cornerFracs]);
  const highlightedLine = useMemo(
    () => computeHighlightedLine(geometry, highlightRange, normDist),
    [geometry, highlightRange, normDist],
  );

  return (
    <div className="space-y-2">
      <div className="relative">
        <svg
          ref={svgRef}
          viewBox={zoomedViewBox}
          width="100%"
          className="aspect-[1.1/1] touch-none"
          style={{ cursor: geometry && !overlayActive ? "crosshair" : "grab" }}
          onMouseMove={(e) => handleMapMouseMove(e, overlayActive, geometry, normDist, svgRef, onCursorFrac)}
          onWheel={(e) => zoomAtWheel(e, overlayActive, svgRef, setZoom)}
          onPointerDown={(e) => startPan(e, overlayActive, panRef, didPanRef)}
          onPointerMove={(e) => handlePointerMove(e, overlayActive, svgRef, panRef, didPanRef, setZoom)}
          onPointerUp={() => { panRef.current = null; }}
          onPointerCancel={() => { panRef.current = null; }}
          onClick={() => clearSelectedCorner(overlayActive, selectedCorner, didPanRef, onSelectCorner)}
          onMouseLeave={() => onCursorFrac(null)}
        >
          <BaseRoadLayers geometry={geometry} overlayActive={overlayActive} overlayUnit={overlayUnit} />
          <DrivenLayers geometry={geometry} overlayActive={overlayActive} visibleRange={visibleRange} heatSegments={heatSegments} scopedSegments={scopedSegments} highlightedLine={highlightedLine} />
          <StartMarkerLayer startMarker={startMarker} />
          <CornerDots geometry={geometry} normDist={normDist} corners={corners} cornerApexFracs={cornerApexFracs} overlayPoints={overlayPoints} overlayActive={overlayActive} />
          <IssueDots issues={issues} overlayActive={overlayActive} geometry={geometry} normDist={normDist} />
          <OverlayTicks overlayPoints={overlayPoints} overlayActive={overlayActive} geometry={geometry} normDist={normDist} />
          <RacingLineLayer overlay={racingLineOverlay} projected={overlayProjected} geometry={geometry} unit={overlayUnit} />
          <MapCursor cursorPt={cursorPt} overlayActive={overlayActive} radius={cursorRadius} />
        </svg>
        <CursorReadout cursorFrac={cursorFrac} cursorPt={cursorPt} cursorView={cursorView} cursorSpanMeters={cursorSpanMeters} readoutFrame={readoutFrame} />
      </div>
    </div>
  );
}
