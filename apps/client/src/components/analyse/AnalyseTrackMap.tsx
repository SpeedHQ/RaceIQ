import type { SceneBuilder } from "./track-map/scene";
import { forwardRef, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef } from "react";
import { syncCanvasSize } from "@raceiq/client-platform/canvas/canvas-size";
import { getSemanticCanvasContext } from "@raceiq/scene-3d/rendering/css-canvas";
import { compositeTrack, drawCarOverlay } from "./track-map/overlay-drawing";
import { alignOfficialReferenceToPositions, alignTrackBoundariesToPositions, pathForwardOffsets, resolveTrackPositions } from "./track-map/path";
import { drawStaticTrack } from "./track-map/static-drawing";
import type { TrackMapHandle, TrackMapProps, TrackTransform } from "./track-map/types";

export const AnalyseTrackMap = forwardRef<TrackMapHandle, TrackMapProps>(function AnalyseTrackMap(props, ref) {
  const {
    gameId,
    telemetry,
    cursorIdx,
    competitors,
    outline,
    closed = true,
    mapLabels,
    boundaries,
    pitLines,
    sectors,
    segments,
    highlights,
    showInputs,
    showRaceLine = false,
    showTrace = true,
    rotateWithCar,
    zoom = 1,
    zoomBehavior = "default",
  } = props;
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const carCanvasRef = useRef<HTMLCanvasElement>(null);
  const pulseRef = useRef<HTMLCanvasElement>(null);
  const carPosRef = useRef<{ x: number; y: number; w: number; h: number; angle?: number } | null>(null);
  const transformRef = useRef<TrackTransform | null>(null);
  const sceneRef = useRef<SceneBuilder | null>(null);
  const resolvedPositions = useMemo(() => resolveTrackPositions(telemetry, outline, gameId), [telemetry, outline, gameId]);
  const resolvedDirections = useMemo(() => pathForwardOffsets(resolvedPositions), [resolvedPositions]);
  const measuredGeo = gameId === "iracing" && telemetry.some((frame) => {
    const latitude = frame.values["motion.latitude"], longitude = frame.values["motion.longitude"];
    return typeof latitude === "number" && typeof longitude === "number" && Number.isFinite(latitude) && Number.isFinite(longitude) && !(latitude === 0 && longitude === 0)
      && (frame.states["motion.latitude"] === undefined || frame.states["motion.latitude"] === "ok")
      && (frame.freshness["motion.latitude"] === undefined || frame.freshness["motion.latitude"] === "fresh")
      && (frame.states["motion.longitude"] === undefined || frame.states["motion.longitude"] === "ok")
      && (frame.freshness["motion.longitude"] === undefined || frame.freshness["motion.longitude"] === "fresh");
  });
  const reference = useMemo(() => {
    const layers = { outline, mapLabels, pitLines, boundaries };
    return measuredGeo ? alignOfficialReferenceToPositions(layers, resolvedPositions) : layers;
  }, [measuredGeo, outline, mapLabels, pitLines, boundaries, resolvedPositions]);
  const displayBoundaries = useMemo(
    () => gameId === "lmu" ? alignTrackBoundariesToPositions(boundaries, resolvedPositions) : reference.boundaries,
    [boundaries, gameId, reference, resolvedPositions],
  );

  const drawStatic = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const result = drawStaticTrack({
      canvas,
      previousScene: sceneRef.current,
      telemetry,
      gameId,
      resolvedPositions,
      closed,
      outline: reference.outline,
      mapLabels: reference.mapLabels,
      boundaries: displayBoundaries,
      pitLines: reference.pitLines,
      sectors,
      segments,
      highlights,
      showInputs,
      showRaceLine,
      showTrace,
      rotateWithCar,
      zoom,
      zoomBehavior,
    });
    transformRef.current = result.transform;
    sceneRef.current = result.scene;
    if (!result.transform) {
      carPosRef.current = null;
      for (const overlay of [carCanvasRef.current, pulseRef.current]) {
        if (!overlay) continue;
        const ctx = getSemanticCanvasContext(overlay);
        if (!ctx) continue;
        ctx.save();
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.clearRect(0, 0, overlay.width, overlay.height);
        ctx.restore();
      }
      return;
    }
    if (rotateWithCar && carCanvasRef.current) {
      const ctx = getSemanticCanvasContext(carCanvasRef.current);
      ctx?.clearRect(0, 0, carCanvasRef.current.width, carCanvasRef.current.height);
    }
  }, [gameId, telemetry, resolvedPositions, reference, closed, displayBoundaries, sectors, segments, highlights, showInputs, showRaceLine, showTrace, rotateWithCar, zoom, zoomBehavior]);

  const renderOverlayOptions = useCallback(
    () => ({
      canvas: canvasRef.current!,
      carCanvas: carCanvasRef.current!,
      scene: sceneRef.current,
      telemetry,
      resolvedPositions,
      resolvedDirections,
      transform: transformRef.current,
      competitors,
    }),
    [telemetry, resolvedPositions, resolvedDirections, competitors],
  );

  const composite = useCallback(
    (idx: number) => {
      const opts = renderOverlayOptions();
      compositeTrack(opts, idx);
      const pkt = telemetry[idx],
        pos = resolvedPositions[idx];
      if (pkt && pos && transformRef.current)
        carPosRef.current = { x: transformRef.current.w / 2, y: transformRef.current.h / 2, w: transformRef.current.w, h: transformRef.current.h, angle: -Math.PI / 2 };
    },
    [renderOverlayOptions, telemetry, resolvedPositions],
  );
  const drawCar = useCallback(
    (idx: number) => {
      const canvas = carCanvasRef.current;
      if (!canvas) return;
      const position = drawCarOverlay(renderOverlayOptions(), idx);
      if (position) carPosRef.current = position;
    },
    [renderOverlayOptions],
  );
  const updateCursor = useCallback(
    (idx: number) => {
      if (rotateWithCar) composite(idx);
      else drawCar(idx);
    },
    [rotateWithCar, composite, drawCar],
  );
  useImperativeHandle(ref, () => ({ updateCursor }), [updateCursor]);

  useLayoutEffect(() => {
    drawStatic();
    if (rotateWithCar) composite(cursorIdx);
  }, [drawStatic]); // eslint-disable-line react-hooks/exhaustive-deps

  const cursorRef = useRef(cursorIdx);
  useEffect(() => {
    cursorRef.current = cursorIdx;
  }, [cursorIdx]);
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let lastW = 0,
      lastH = 0;
    const ro = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      const { width, height } = entry.contentRect;
      if (width === lastW && height === lastH) return;
      lastW = width;
      lastH = height;
      drawStatic();
      if (rotateWithCar) composite(cursorRef.current);
      else drawCar(cursorRef.current);
    });
    ro.observe(canvas);
    return () => ro.disconnect();
  }, [drawStatic, composite, drawCar, rotateWithCar]);
  useLayoutEffect(() => {
    if (!rotateWithCar) drawCar(cursorIdx);
  }, [cursorIdx, drawCar, rotateWithCar]);

  useEffect(() => {
    const pulse = pulseRef.current;
    if (!pulse) return;
    let animId: number;
    const draw = () => {
      const pos = carPosRef.current;
      if (!pos) {
        animId = requestAnimationFrame(draw);
        return;
      }
      syncCanvasSize(pulse, pos.w, pos.h, window.devicePixelRatio || 1, false);
      const ctx = getSemanticCanvasContext(pulse);
      if (!ctx) {
        animId = requestAnimationFrame(draw);
        return;
      }
      ctx.setTransform(pulse.width / pos.w, 0, 0, pulse.height / pos.h, 0, 0);
      ctx.clearRect(0, 0, pos.w, pos.h);
      const cycle = Date.now() % 2500;
      if (cycle > 1000) {
        animId = requestAnimationFrame(draw);
        return;
      }
      const t = cycle / 1000,
        eased = 1 - (1 - t) ** 3,
        s = 10 + eased * 6;
      ctx.save();
      ctx.translate(pos.x, pos.y);
      if (pos.angle !== undefined) ctx.rotate(pos.angle);
      ctx.beginPath();
      ctx.moveTo(s, 0);
      ctx.lineTo(-s * 0.6, -s * 0.6);
      ctx.lineTo(-s * 0.6, s * 0.6);
      ctx.closePath();
      ctx.globalAlpha = 0.8 * (1 - t);
      ctx.strokeStyle = "var(--app-accent)";
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.restore();
      animId = requestAnimationFrame(draw);
    };
    animId = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(animId);
  }, []);

  return (
    <div className="relative w-full h-full" style={{ minHeight: 220 }}>
      <canvas ref={canvasRef} className="absolute inset-0 w-full h-full" />
      <canvas ref={carCanvasRef} className="absolute inset-0 w-full h-full pointer-events-none" />
      <canvas ref={pulseRef} className="absolute inset-0 w-full h-full pointer-events-none" />
    </div>
  );
});
