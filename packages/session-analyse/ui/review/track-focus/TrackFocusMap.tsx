import { m } from "@raceiq/client-platform/messages";
import { useMemo, useRef } from "react";
import { SECTOR_COLOR_VARS } from "@raceiq/scene-3d/colors";
import type { TuneIssue } from "@raceiq/shared/racing/tuning/issues";
import type { SemanticTuneSample } from "@raceiq/analysis-core/racing/laps/semantic-tune";
import type { LineSpreadTrace } from "@raceiq/analysis-core/racing/laps/consistency-types";
import { buildGeometry, buildStartMarker, type Geometry, type ProjPt, type Pt, type SectorTimesLite, type StartMarker, VIEW } from "../track-map-geometry";
import type { TrackCorner } from "@raceiq/client-platform/hooks/track-queries";
import { spreadAt, spreadColor } from "./line-spread";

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

function computeMapViewBox(visibleRange: { start: number; end: number } | null | undefined, scopedSegments: readonly MapSegment[]) {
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

function BaseRoadLayers({ geometry }: { geometry: Geometry | null }) {
  return (
    <>
      {!geometry && (
        <text x={VIEW / 2} y={VIEW / 2} textAnchor="middle" fontSize={10} fill="var(--app-text-dim)">
          {m.review_no_telemetry()}
        </text>
      )}
      {geometry?.leftEdge && <polyline points={geometry.leftEdge} fill="none" stroke="var(--app-border)" strokeWidth={1} vectorEffect="non-scaling-stroke" />}
      {geometry?.rightEdge && <polyline points={geometry.rightEdge} fill="none" stroke="var(--app-border)" strokeWidth={1} vectorEffect="non-scaling-stroke" />}
    </>
  );
}

function DrivenLayers({ geometry, visibleRange, heatSegments, scopedSegments, highlightedLine }: {
  geometry: Geometry | null;
  visibleRange: { start: number; end: number } | null | undefined;
  heatSegments: MapSegment[] | null;
  scopedSegments: readonly MapSegment[];
  highlightedLine: string | null;
}) {
  return (
    <>
      <g opacity={visibleRange ? 0.2 : 1} style={visibleRange ? { filter: "grayscale(1)" } : undefined}>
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
      {highlightedLine && <polyline points={highlightedLine} fill="none" stroke="var(--app-accent)" strokeWidth={5} strokeLinecap="round" strokeLinejoin="round" opacity={0.55} />}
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

function CornerDots({ geometry, normDist, corners, cornerApexFracs, overlayPoints }: {
  geometry: Geometry | null;
  normDist: Float32Array | null;
  corners: readonly TrackCorner[];
  cornerApexFracs: readonly number[];
  overlayPoints: { brake: number[]; throttle: number[] } | null | undefined;
}) {
  if (overlayPoints) return null;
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

function IssueDots({ issues, geometry, normDist }: {
  issues: readonly TuneIssue[];
  geometry: Geometry | null;
  normDist: Float32Array | null;
}) {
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

function OverlayTicks({ overlayPoints, geometry, normDist }: {
  overlayPoints: { brake: number[]; throttle: number[] } | null | undefined;
  geometry: Geometry | null;
  normDist: Float32Array | null;
}) {
  if (!overlayPoints) return null;
  return (
    <>
      <TickLines fractions={overlayPoints.brake} geometry={geometry} normDist={normDist} color="var(--ch-brake)" keyPrefix="ob" />
      <TickLines fractions={overlayPoints.throttle} geometry={geometry} normDist={normDist} color="var(--ch-throttle)" keyPrefix="ot" />
    </>
  );
}

function MapCursor({ cursorPt }: { cursorPt: { x: number; y: number } | null }) {
  if (!cursorPt) return null;
  return (
    <g pointerEvents="none" data-testid="track-map-cursor">
      <circle cx={cursorPt.x} cy={cursorPt.y} r={4} fill="var(--app-accent)" stroke="var(--app-bg)" strokeWidth={1.2} />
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

type RefCurrent<T> = { current: T };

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

function computeGeometry(telemetry: SemanticTuneSample[] | null, sectorTimes: SectorTimesLite | null, edges: { left: Pt[]; right: Pt[] } | null) {
  return telemetry ? buildGeometry(telemetry, sectorTimes, edges) : null;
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

function computeCornerApexFracs(corners: readonly TrackCorner[], cornerFracs: readonly number[] | undefined) {
  return corners.map((corner, index) => cornerFracs?.[index] ?? corner.distanceStart);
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
}: TrackFocusMapProps) {
  const svgRef = useRef<SVGSVGElement>(null);

  const geometry = useMemo(() => computeGeometry(telemetry, sectorTimes, edges), [telemetry, sectorTimes, edges]);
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
    () => computeMapViewBox(visibleRange, scopedSegments),
    [scopedSegments, visibleRange],
  );

  const cursorSpanMeters = useMemo(() => computeLapDistance(telemetry), [telemetry]);
  const { cursorPt, readoutFrame } = computeCursorState(telemetry, cursorFrac, normDist, geometry);
  const cursorView = useMemo(() => {
    const [x = 0, y = 0, w = VIEW, h = VIEW] = mapViewBox.split(" ").map(Number);
    return { x, y, w, h };
  }, [mapViewBox]);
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
          viewBox={mapViewBox}
          width="100%"
          className="aspect-[1.1/1]"
          style={{ cursor: geometry ? "crosshair" : "default" }}
          onMouseMove={(e) => moveCursor(e, geometry, normDist, svgRef, onCursorFrac)}
          onMouseLeave={() => onCursorFrac(null)}
        >
          <BaseRoadLayers geometry={geometry} />
          <DrivenLayers geometry={geometry} visibleRange={visibleRange} heatSegments={heatSegments} scopedSegments={scopedSegments} highlightedLine={highlightedLine} />
          <StartMarkerLayer startMarker={startMarker} />
          <CornerDots geometry={geometry} normDist={normDist} corners={corners} cornerApexFracs={cornerApexFracs} overlayPoints={overlayPoints} />
          <IssueDots issues={issues} geometry={geometry} normDist={normDist} />
          <OverlayTicks overlayPoints={overlayPoints} geometry={geometry} normDist={normDist} />
          <MapCursor cursorPt={cursorPt} />
        </svg>
        <CursorReadout cursorFrac={cursorFrac} cursorPt={cursorPt} cursorView={cursorView} cursorSpanMeters={cursorSpanMeters} readoutFrame={readoutFrame} />
      </div>
    </div>
  );
}
