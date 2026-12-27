import type { TuneIssue } from "@raceiq/shared/racing/tuning/issues";
import type { LiveGapTrendData } from "@raceiq/shared/telemetry/live/gap-trend";
import { type RefObject, useEffect, useMemo, useRef, useState } from "react";
import type { LiveTelemetryView } from "@raceiq/frontend-pure/live-telemetry-view";
import { client } from "@raceiq/client-platform/rpc/platform-client";
import { useTelemetryStore } from "@raceiq/client-platform/stores/telemetry";
import { advanceLiveTrackPosition, type LiveTrackSample, liveTrackSampleFromView } from "./live-track-sample";
import { drawLiveTrack, type Point, type TrackBoundaryData } from "./draw-live-track";
import type { PitLine } from "@raceiq/shared/racing/tracks/track-info";
import type { TrackMapZoom } from "../../contracts";
import { createHeadingState, type HeadingState } from "../lib/overlay-widgets/track-map";

interface Props {
  view: LiveTelemetryView | null;
  /** Overrides the live store risk context, e.g. for an overlay sample preview. */
  gapTrend?: LiveGapTrendData | null;
  /** Live Tuning Dashboard issues positioned by canonical lap fraction. */
  issues?: TuneIssue[];
  /** Fills the parent's height, for broadcast overlays. */
  embedded?: boolean;
  zoom?: TrackMapZoom;
  zoomLevel?: number;
}

export function LiveTrackMap({ view, gapTrend, issues, embedded = false, zoom = "full", zoomLevel }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const liveGapTrend = useTelemetryStore((state) => state.telemetryFrame?.context.gapTrend ?? null);
  const sample = useMemo(
    () => (view ? liveTrackSampleFromView(view, gapTrend === undefined ? liveGapTrend : gapTrend) : null),
    [view, gapTrend, liveGapTrend],
  );
  const gameId = sample?.simulator ?? null;
  const [outline, setOutline] = useState<Point[] | null>(null);
  const [outlineClosed, setOutlineClosed] = useState(true);
  const [pitLines, setPitLines] = useState<PitLine[]>([]);
  const [noOutline, setNoOutline] = useState(false);
  const [isRecorded, setIsRecorded] = useState(false); // true = Forza coords, can plot directly
  const [boundaries, setBoundaries] = useState<TrackBoundaryData | null>(null);
  const lastTrackIdRef = useRef<string | null>(null);

  // Distance-based position tracking
  const lapDistRef = useRef<{ startDist: number; totalDist: number; lastLap: number }>({
    startDist: 0,
    totalDist: 0,
    lastLap: -1,
  });

  // Live trace: build outline from driving data when no pre-made outline exists.
  const liveTraceRef = useRef<Point[]>([]);
  const lastTracePos = useRef<Point | null>(null);
  const deadReckonedPosRef = useRef<Point | null>(null);
  const previousSampleRef = useRef<LiveTrackSample | null>(null);
  const deadReckonedLapRef = useRef<number | null>(null);
  const traceMinDist = 3;
  const headingRef = useRef<HeadingState>(createHeadingState());

  // Auto-detect track changes from canonical identity and fetch outline.
  useEffect(() => {
    if (sample?.trackId === undefined) return;
    const trackId = sample.trackId;
    if (trackId === lastTrackIdRef.current) return;
    lastTrackIdRef.current = trackId;

    // Reset state for new track
    liveTraceRef.current = [];
    lastTracePos.current = null;
    deadReckonedPosRef.current = null;
    previousSampleRef.current = null;
    deadReckonedLapRef.current = null;
    lapDistRef.current = { startDist: 0, totalDist: 0, lastLap: -1 };
    headingRef.current = createHeadingState();
    setOutline(null);
    setOutlineClosed(true);
    setPitLines([]);
    setNoOutline(false);
    setBoundaries(null);

    if (!gameId || !trackId) return;

    // Fetch track boundaries (edges)
    client.api["track-boundaries"][":trackId"]
      .$get({ param: { trackId: encodeURIComponent(trackId) }, query: { gameId: gameId ?? undefined } })
      .then((r) => r.json() as any) // eslint-disable-line @typescript-eslint/no-explicit-any
      .then((data: any) => {
        if (data) setBoundaries(data);
      }) // eslint-disable-line @typescript-eslint/no-explicit-any
      .catch(() => {});

    client.api["track-outline"][":trackId"]
      .$get({ param: { trackId: encodeURIComponent(trackId) }, query: { gameId: gameId ?? undefined } })
      .then((r) => r.json() as any) // eslint-disable-line @typescript-eslint/no-explicit-any
      .then((data: any) => {
        if (data.points && Array.isArray(data.points)) {
          const usable = data.points.length >= 2;
          setOutline(usable ? data.points : null);
          setOutlineClosed(data.closed !== false);
          setPitLines(Array.isArray(data.pitLines) ? data.pitLines : []);
          setIsRecorded(usable && !!data.recorded);
          setNoOutline(!usable);
        } else if (Array.isArray(data) && data.length >= 2) {
          setOutline(data);
          setOutlineClosed(true);
          setPitLines([]);
          setIsRecorded(false);
          setNoOutline(false);
        } else if (Array.isArray(data)) {
          setOutline(null);
          setPitLines([]);
          setIsRecorded(false);
          setNoOutline(true);
        } else {
          throw new Error("invalid format");
        }
      })
      .catch(() => {
        setOutline(null);
        setPitLines([]);
        setIsRecorded(false);
        setNoOutline(true);
      });
  }, [gameId, sample?.trackId]);

  // Track distance at lap boundaries for position estimation
  useEffect(() => {
    if (sample?.lapNumber === undefined || sample.distanceM === undefined) return;
    const distance = lapDistRef.current;
    if (sample.lapNumber !== distance.lastLap) {
      if (distance.lastLap >= 0 && distance.startDist > 0) {
        const completedDistanceM = sample.distanceM - distance.startDist;
        if (completedDistanceM > 50) distance.totalDist = completedDistanceM;
      }
      distance.startDist = sample.distanceM;
      distance.lastLap = sample.lapNumber;
    }
  }, [sample?.distanceM, sample?.lapNumber]);

  // Build a live trace from canonical world position when available. When it is
  // unavailable, dead-reckon from canonical speed and yaw without simulator switches.
  useEffect(() => {
    if (!sample || (sample.playerCarIndex === undefined && sample.competitors?.length)) return;
    let position = sample.positionM ?? null;
    if (!position && sample.yawRad !== undefined && sample.speedMps !== undefined) {
      const previousSample = previousSampleRef.current;
      const lapChanged = deadReckonedLapRef.current !== null && deadReckonedLapRef.current !== sample.lapNumber;
      if (!deadReckonedPosRef.current || lapChanged) {
        deadReckonedPosRef.current = { x: 0, z: 0 };
        liveTraceRef.current = [];
        lastTracePos.current = null;
      } else if (previousSample) {
        deadReckonedPosRef.current = advanceLiveTrackPosition(previousSample, sample, deadReckonedPosRef.current);
      }
      position = deadReckonedPosRef.current;
    }
    previousSampleRef.current = sample;
    deadReckonedLapRef.current = sample.lapNumber ?? null;
    if (!position) return;
    const last = lastTracePos.current;
    if (last && Math.hypot(position.x - last.x, position.z - last.z) < traceMinDist) return;
    liveTraceRef.current.push(position);
    lastTracePos.current = position;
    if (liveTraceRef.current.length > 2000) liveTraceRef.current.shift();
  }, [sample]);

  const drawRef = useRef(() => {});
  drawRef.current = () => drawLiveTrack({ canvasRef, sample, outline, closed: outlineClosed, pitLines, noOutline, isRecorded, boundaries, issues, liveTraceRef, deadReckonedPosRef, lapDistRef, headingRef, zoom, zoomLevel });

  // Redraw
  useEffect(() => {
    if (zoom !== "proximity") drawRef.current();
  });

  // The heading-up map eases its rotation between telemetry samples, so it repaints every frame.
  useEffect(() => {
    if (zoom !== "proximity") return;
    let frame = requestAnimationFrame(function paint() {
      drawRef.current();
      frame = requestAnimationFrame(paint);
    });
    return () => cancelAnimationFrame(frame);
  }, [zoom]);

  return <TrackMapFrame canvasRef={canvasRef} embedded={embedded} />;
}

function TrackMapFrame({ canvasRef, embedded }: { canvasRef: RefObject<HTMLCanvasElement | null>; embedded: boolean }) {
  return (
    <div className={embedded ? "relative h-full" : "relative"}>
      <canvas ref={canvasRef} className={embedded ? "h-full w-full" : "w-full"} style={embedded ? undefined : { height: 250 }} />
    </div>
  );
}
