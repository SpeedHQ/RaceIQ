import { calibratedProjection, type TrackProjection } from "@raceiq/scene-3d/wireframe/ScenePlacement";
import type { GameId } from "@raceiq/shared/games/ids";
import { useIRacingTrackMapTelemetry } from "@raceiq/client-platform/hooks/laps";
import type { AlignedTrace } from "@raceiq/shared/racing/comparison/types";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Switch } from "@raceiq/client-ui/switch";
import { type BoundaryData, computeZoom, drawInputsHUD, drawTrackCanvas, findTraceIndexAtDistance, type Point } from "@/lib/comparison-utils";
import { getSemanticCanvasContext } from "@raceiq/scene-3d/rendering/css-canvas";
import { client } from "@/lib/rpc";
import { rpcJson } from "@raceiq/client-platform/rpc/rpc-json";
import { m } from "@raceiq/client-platform/messages";
import { CompareSegmentTable } from "./CompareSegmentTable";
import { buildIRacingMeasuredMapPaths, projectIRacingDistanceToOutline } from "./iracing-map-path";
export interface SegmentTiming {
  name: string;
  type: "corner" | "straight";
  timeA: number;
  timeB: number;
  startFrac: number;
  endFrac: number;
}

interface CompareTrackMapProps {
  outline: Point[];
  outlineBounds: BoundaryData | null;
  traces: AlignedTrace;
  lapAId: number;
  lapBId: number;
  segments: SegmentTiming[];
  hoveredDistanceRef: React.RefObject<number | null>;
  redrawRef: React.MutableRefObject<(() => void) | null>;
  trackId?: string | null;
  gameId?: GameId | null;
  trackProjection?: TrackProjection | null;
}

/** Scrolls only the table, so pointing at a chart never moves the page. */
function showRow(row: HTMLElement) {
  const scroller = row.closest<HTMLElement>("[data-slot=table-container]");
  const header = scroller?.querySelector("thead");
  if (!scroller || !header) return;
  const view = scroller.getBoundingClientRect();
  const { top, bottom } = row.getBoundingClientRect();
  const above = top - view.top - header.getBoundingClientRect().height;
  if (above < 0) scroller.scrollTop += above;
  else if (bottom > view.bottom) scroller.scrollTop += bottom - view.bottom;
}

/** The whole track, the part around the cursor, and the times per segment. */
export function CompareTrackMap({
  outline,
  outlineBounds,
  traces,
  lapAId,
  lapBId,
  segments,
  hoveredDistanceRef,
  redrawRef,
  trackId,
  gameId,
  trackProjection,
}: CompareTrackMapProps) {
  const overviewCanvasRef = useRef<HTMLCanvasElement>(null);
  const zoomCanvasRef = useRef<HTMLCanvasElement>(null);
  const overviewContainerRef = useRef<HTMLDivElement>(null);
  const zoomContainerRef = useRef<HTMLDivElement>(null);
  const segmentTableRef = useRef<HTMLTableSectionElement>(null);
  const prevActiveSegRef = useRef<number>(-1);

  const [boundaries, setBoundaries] = useState<BoundaryData | null>(null);
  const [followCar, setFollowCar] = useState(false);
  const followCarRef = useRef(false);
  useEffect(() => {
    followCarRef.current = followCar;
  }, [followCar]);
  const { data: lapAMapTelemetry } = useIRacingTrackMapTelemetry(gameId === "iracing" ? lapAId : null);
  const { data: lapBMapTelemetry } = useIRacingTrackMapTelemetry(gameId === "iracing" ? lapBId : null);


  // Fetch track boundaries
  useEffect(() => {
    if (!trackId) {
      setBoundaries(null);
      return;
    }
    if (!gameId) return;
    client.api["track-boundaries"][":trackId"]
      .$get({ param: { trackId: encodeURIComponent(trackId) }, query: { gameId: gameId ?? undefined } })
      .then((response) => rpcJson<BoundaryData | null>(response))
      .then(setBoundaries)
      .catch(() => setBoundaries(null));
  }, [trackId, gameId]);

  // iRacing geometry stays fixed; measured GPS uses the persisted calibration origin only.
  const fixedProjection = useMemo(() => gameId === "iracing" && trackProjection?.calibration ? calibratedProjection(trackProjection) : null, [gameId, trackProjection]);
  const measuredMapPaths = useMemo(
    () => gameId === "iracing"
      ? buildIRacingMeasuredMapPaths([lapAMapTelemetry, lapBMapTelemetry], traces.distance, trackProjection?.calibration?.origin ?? null)
      : [],
    [gameId, lapAMapTelemetry, lapBMapTelemetry, traces.distance, trackProjection],
  );
  const hasMeasuredMapPath = measuredMapPaths.some((path) => path !== null);
  const displayOutline = useMemo(() => gameId === "iracing"
    ? fixedProjection ? fixedProjection.points : hasMeasuredMapPath ? [] : outline
    : outline, [gameId, fixedProjection, hasMeasuredMapPath, outline]);
  const sourceBoundaries = gameId === "iracing"
    ? fixedProjection ? fixedProjection.boundaries : hasMeasuredMapPath ? null : outlineBounds
    : boundaries ?? outlineBounds;
  const displayBoundaries = sourceBoundaries;

  const { alignedOutline, alignedBoundaries, trackRange } = useMemo(() => {
    const outline = displayOutline;
    const boundaries = displayBoundaries;

    const computeRange = (pts: Point[]) => {
      let minX = Infinity,
        maxX = -Infinity,
        minZ = Infinity,
        maxZ = -Infinity;
      for (const p of pts) {
        minX = Math.min(minX, p.x);
        maxX = Math.max(maxX, p.x);
        minZ = Math.min(minZ, p.z);
        maxZ = Math.max(maxZ, p.z);
      }
      return Math.max(maxX - minX || 1, maxZ - minZ || 1);
    };
    if (gameId === "iracing") {
      const measuredPoints = measuredMapPaths.flatMap((path) => path?.filter((point): point is Point => point !== null) ?? []);
      return {
        alignedOutline: outline,
        alignedBoundaries: boundaries,
        trackRange: computeRange(outline.length ? outline : measuredPoints),
      };
    }

    // Extract telemetry positions from lap A
    const telPts: Point[] = [];
    for (let i = 0; i < traces.distance.length; i++) {
      if ((traces.positionXA[i] ?? 0) !== 0 || (traces.positionZA[i] ?? 0) !== 0) telPts.push({ x: traces.positionXA[i], z: traces.positionZA[i] });
    }
    if (telPts.length < 20 || outline.length < 10) {
      return { alignedOutline: outline, alignedBoundaries: boundaries, trackRange: computeRange(outline) };
    }

    // Check bounding box overlap between outline and telemetry
    let oMinX = Infinity,
      oMaxX = -Infinity,
      oMinZ = Infinity,
      oMaxZ = -Infinity;
    for (const p of outline) {
      oMinX = Math.min(oMinX, p.x);
      oMaxX = Math.max(oMaxX, p.x);
      oMinZ = Math.min(oMinZ, p.z);
      oMaxZ = Math.max(oMaxZ, p.z);
    }
    let tMinX = Infinity,
      tMaxX = -Infinity,
      tMinZ = Infinity,
      tMaxZ = -Infinity;
    for (const p of telPts) {
      tMinX = Math.min(tMinX, p.x);
      tMaxX = Math.max(tMaxX, p.x);
      tMinZ = Math.min(tMinZ, p.z);
      tMaxZ = Math.max(tMaxZ, p.z);
    }

    const oRangeX = oMaxX - oMinX,
      oRangeZ = oMaxZ - oMinZ;
    const tRangeX = tMaxX - tMinX,
      tRangeZ = tMaxZ - tMinZ;

    // Check if bounding boxes overlap (with some tolerance)
    const overlapX = Math.max(0, Math.min(oMaxX, tMaxX) - Math.max(oMinX, tMinX));
    const overlapZ = Math.max(0, Math.min(oMaxZ, tMaxZ) - Math.max(oMinZ, tMinZ));
    const overlapRatioX = overlapX / Math.max(oRangeX, tRangeX, 1);
    const overlapRatioZ = overlapZ / Math.max(oRangeZ, tRangeZ, 1);
    const overlaps = overlapRatioX > 0.3 && overlapRatioZ > 0.3;

    if (overlaps) {
      return { alignedOutline: outline, alignedBoundaries: boundaries, trackRange: computeRange(outline) };
    }

    // No overlap — need full Procrustes alignment.
    // Downsample both to ~100 points for matching.
    const ds = (pts: Point[], n: number): Point[] => {
      if (pts.length <= n) return pts;
      const step = pts.length / n;
      const out: Point[] = [];
      for (let i = 0; i < n; i++) out.push(pts[Math.floor(i * step)]);
      return out;
    };
    const N = 100;
    const src = ds(outline, N); // outline points (source)
    const tgt = ds(telPts, N); // telemetry points (target)

    const centroid = (pts: Point[]) => {
      let sx = 0,
        sz = 0;
      for (const p of pts) {
        sx += p.x;
        sz += p.z;
      }
      return { x: sx / pts.length, z: sz / pts.length };
    };

    // ICP: iteratively find closest points and compute rigid+scale transform
    let scale = 1,
      rotation = 0,
      tx = 0,
      tz = 0;
    let transformed = src.map((p) => ({ ...p }));

    for (let iter = 0; iter < 30; iter++) {
      // Find closest target point for each transformed source point
      const pairs: { s: Point; t: Point }[] = [];
      for (const sp of transformed) {
        let bestD = Infinity,
          bestT = tgt[0];
        for (const tp of tgt) {
          const d = (sp.x - tp.x) ** 2 + (sp.z - tp.z) ** 2;
          if (d < bestD) {
            bestD = d;
            bestT = tp;
          }
        }
        pairs.push({ s: sp, t: bestT });
      }

      // Procrustes on original source → paired targets
      const srcPaired = pairs.map((_, i) => src[i]);
      const tgtPaired = pairs.map((p) => p.t);
      const cSrc = centroid(srcPaired);
      const cTgt = centroid(tgtPaired);
      const srcC = srcPaired.map((p) => ({ x: p.x - cSrc.x, z: p.z - cSrc.z }));
      const tgtC = tgtPaired.map((p) => ({ x: p.x - cTgt.x, z: p.z - cTgt.z }));

      let num = 0,
        den = 0,
        srcSq = 0;
      for (let i = 0; i < srcC.length; i++) {
        num += srcC[i].x * tgtC[i].z - srcC[i].z * tgtC[i].x;
        den += srcC[i].x * tgtC[i].x + srcC[i].z * tgtC[i].z;
        srcSq += srcC[i].x ** 2 + srcC[i].z ** 2;
      }
      const newRot = Math.atan2(num, den);
      const cosR = Math.cos(newRot),
        sinR = Math.sin(newRot);
      let tgtSq = 0;
      for (const p of tgtC) tgtSq += p.x ** 2 + p.z ** 2;
      const newScale = srcSq > 0 ? Math.sqrt(tgtSq / srcSq) : 1;
      const newTx = cTgt.x - newScale * (cosR * cSrc.x - sinR * cSrc.z);
      const newTz = cTgt.z - newScale * (sinR * cSrc.x + cosR * cSrc.z);

      const dScale = Math.abs(newScale - scale);
      const dRot = Math.abs(newRot - rotation);
      scale = newScale;
      rotation = newRot;
      tx = newTx;
      tz = newTz;

      // Apply transform
      const cosA = Math.cos(rotation),
        sinA = Math.sin(rotation);
      transformed = src.map((p) => ({
        x: scale * (cosA * p.x - sinA * p.z) + tx,
        z: scale * (sinA * p.x + cosA * p.z) + tz,
      }));

      if (dScale < 0.0001 && dRot < 0.0001) break;
    }

    // Apply final transform to full outline
    const cosA = Math.cos(rotation),
      sinA = Math.sin(rotation);
    const applyTransform = (p: Point): Point => ({
      x: scale * (cosA * p.x - sinA * p.z) + tx,
      z: scale * (sinA * p.x + cosA * p.z) + tz,
    });

    const newOutline = outline.map(applyTransform);

    // Also transform boundaries if available
    let newBoundaries = boundaries;
    if (boundaries?.leftEdge && boundaries?.rightEdge && boundaries?.centerLine) {
      newBoundaries = {
        ...boundaries,
        leftEdge: boundaries.leftEdge.map(applyTransform),
        rightEdge: boundaries.rightEdge.map(applyTransform),
        centerLine: boundaries.centerLine.map(applyTransform),
        pitLane: boundaries.pitLane?.map(applyTransform) ?? null,
      };
    }

    return { alignedOutline: newOutline, alignedBoundaries: newBoundaries, trackRange: computeRange(newOutline) };
  }, [displayOutline, traces, displayBoundaries, gameId, measuredMapPaths]);
  const mapTraces = useMemo(() => {
    if (gameId !== "iracing") return traces;
    const measuredA = measuredMapPaths[0];
    const measuredB = measuredMapPaths[1];
    const projected = projectIRacingDistanceToOutline(traces.distance, alignedOutline);
    const pathA = measuredA ?? projected;
    const pathB = measuredB ?? projected;
    const xs = (path: typeof pathA) => path ? path.map((point) => point?.x ?? Number.NaN) : traces.distance.map(() => Number.NaN);
    const zs = (path: typeof pathA) => path ? path.map((point) => point?.z ?? Number.NaN) : traces.distance.map(() => Number.NaN);
    return {
      ...traces,
      positionXA: xs(pathA),
      positionZA: zs(pathA),
      positionXB: xs(pathB),
      positionZB: zs(pathB),
    };
  }, [gameId, measuredMapPaths, traces, alignedOutline]);
  const hasDrawableMap = alignedOutline.length >= 2 || (gameId === "iracing" && hasMeasuredMapPath);


  const drawBoth = useCallback(() => {
    const hd = hoveredDistanceRef.current;

    // Draw overview
    const oc = overviewCanvasRef.current;
    const ocont = overviewContainerRef.current;
    if (oc && ocont && hasDrawableMap) {
      const rect = ocont.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      oc.width = rect.width * dpr;
      oc.height = rect.height * dpr;
      oc.style.width = `${rect.width}px`;
      oc.style.height = `${rect.height}px`;
      const ctx = getSemanticCanvasContext(oc);
      if (ctx) {
        ctx.scale(dpr, dpr);
        const segPts =
          segments.length > 0 && mapTraces.distance.length >= 2
            ? segments
                .map((s) => {
                  const idx = Math.round(s.startFrac * (mapTraces.distance.length - 1));
                  return { x: mapTraces.positionXA[idx] ?? 0, z: mapTraces.positionZA[idx] ?? 0, type: s.type, label: s.name };
                })
                .filter((sp) => Number.isFinite(sp.x) && Number.isFinite(sp.z) && (sp.x !== 0 || sp.z !== 0))
            : undefined;
        drawTrackCanvas(ctx, rect.width, rect.height, alignedOutline, mapTraces, hd, null, segPts, false, alignedBoundaries, false, false, gameId === "iracing");
      }
    }

    // Draw zoomed view
    const zc = zoomCanvasRef.current;
    const zcont = zoomContainerRef.current;
    if (zc && zcont && hasDrawableMap) {
      const rect = zcont.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      zc.width = rect.width * dpr;
      zc.height = rect.height * dpr;
      zc.style.width = `${rect.width}px`;
      zc.style.height = `${rect.height}px`;
      const ctx = getSemanticCanvasContext(zc);
      if (ctx) {
        ctx.scale(dpr, dpr);
        const zoom = hd != null ? computeZoom(mapTraces, hd, trackRange, alignedOutline, gameId === "iracing") : null;
        drawTrackCanvas(ctx, rect.width, rect.height, alignedOutline, mapTraces, hd, zoom, undefined, followCarRef.current, alignedBoundaries, true, true, gameId === "iracing", gameId === "iracing");

        if (hd != null) {
          const index = findTraceIndexAtDistance(mapTraces.distance, hd);
          drawInputsHUD(ctx, rect.width, rect.height, mapTraces, index);
        }
      }
    }
    // Highlight active segment row
    if (segmentTableRef.current && segments.length > 0) {
      let activeIdx = -1;
      if (hd != null && traces.distance.length >= 2) {
        const totalDist = traces.distance.at(-1)! - traces.distance[0];
        if (totalDist > 0) {
          const frac = hd / totalDist;
          activeIdx = segments.findIndex((s) => frac >= s.startFrac && frac < s.endFrac);
        }
      }
      if (activeIdx !== prevActiveSegRef.current) {
        const rows = segmentTableRef.current.children;
        if (prevActiveSegRef.current >= 0 && prevActiveSegRef.current < rows.length) {
          (rows[prevActiveSegRef.current] as HTMLElement).classList.remove("bg-app-card-raised");
        }
        if (activeIdx >= 0 && activeIdx < rows.length) {
          (rows[activeIdx] as HTMLElement).classList.add("bg-app-card-raised");
          showRow(rows[activeIdx] as HTMLElement);
        }
        prevActiveSegRef.current = activeIdx;
      }
    }
  }, [alignedOutline, mapTraces, hoveredDistanceRef, segments, alignedBoundaries, trackRange, gameId, hasDrawableMap]);
  const redrawFrameRef = useRef<number | null>(null);
  const scheduleDraw = useCallback(() => {
    if (redrawFrameRef.current != null) return;
    redrawFrameRef.current = requestAnimationFrame(() => {
      redrawFrameRef.current = null;
      drawBoth();
    });
  }, [drawBoth]);

  // Register redraw function so parent can trigger canvas updates without React re-render
  useEffect(() => {
    redrawRef.current = scheduleDraw;
    return () => {
      redrawRef.current = null;
      if (redrawFrameRef.current != null) cancelAnimationFrame(redrawFrameRef.current);
      redrawFrameRef.current = null;
    };
  }, [scheduleDraw, redrawRef]);

  useEffect(() => {
    drawBoth();
    const observer = new ResizeObserver(drawBoth);
    if (overviewContainerRef.current) observer.observe(overviewContainerRef.current);
    if (zoomContainerRef.current) observer.observe(zoomContainerRef.current);
    return () => observer.disconnect();
  }, [drawBoth]);

  const noOutline = <div className="absolute inset-0 flex items-center justify-center text-app-text-dim text-sm">{m.compare_no_outline()}</div>;
  return (
    <div className="flex flex-col gap-[14px] text-app-body text-app-text @5xl/workspace:h-full @5xl/workspace:overflow-y-auto">
      <section className="flex h-60 shrink-0 flex-col gap-2 rounded-app-card bg-app-card px-[18px] pt-4 pb-3.5 @5xl/workspace:h-auto @5xl/workspace:grow-2 @5xl/workspace:basis-44">
        <h2 className="text-app-heading leading-tight font-semibold">{m.compare_overview()}</h2>
        <div ref={overviewContainerRef} className="relative min-h-0 flex-1 overflow-hidden">
          {hasDrawableMap ? <canvas ref={overviewCanvasRef} className="absolute inset-0" /> : noOutline}
        </div>
      </section>
      <section className="flex h-80 shrink-0 flex-col gap-2 rounded-app-card bg-app-card px-[18px] pt-4 pb-3.5 @5xl/workspace:h-auto @5xl/workspace:grow-3 @5xl/workspace:basis-60">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-app-heading leading-tight font-semibold">{m.compare_zoomed()}</h2>
          <div className="flex items-center gap-2">
            <Switch
              size="sm"
              checked={followCar}
              aria-label={followCar ? m.compare_follow_view() : m.compare_fixed_view()}
              onCheckedChange={(checked) => {
                followCarRef.current = checked;
                setFollowCar(checked);
                scheduleDraw();
              }}
            />
            <span className="text-app-label text-app-text-secondary">{followCar ? m.compare_follow_view() : m.compare_fixed_view()}</span>
          </div>
        </div>
        <div ref={zoomContainerRef} className="relative min-h-0 flex-1 overflow-hidden">
          {hasDrawableMap ? <canvas ref={zoomCanvasRef} className="absolute inset-0" /> : noOutline}
        </div>
      </section>
      <CompareSegmentTable segments={segments} tableRef={segmentTableRef} />
    </div>
  );
}
