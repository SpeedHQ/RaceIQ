import { m } from "@raceiq/client-platform/messages";
import type { GameId } from "@raceiq/shared/games/ids";
import { formatTrackLengthKm } from "../format-track-length";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { getLocale } from "@raceiq/client-platform/runtime";
import { Button } from "@raceiq/client-ui/button";
import { parseUtcTimestamp } from "@raceiq/frontend-pure/utc-date";
import { getSemanticCanvasContext } from "@raceiq/scene-3d/rendering/css-canvas";
import { resizeCanvasToRect } from "@raceiq/client-platform/canvas/canvas-size";
import type { Point, TrackBoundaries, TrackSectors } from "@raceiq/shared/racing/tracks/track-info";
import { drawTrackDebug } from "./draw-track-debug";

type TrackDebugCanvasProps = {
  outline: Point[] | null;
  boundaries: TrackBoundaries | null;
  displaySectors?: TrackSectors | null;
  sectorBounds?: { s1End: number; s2End: number } | null;
  editingSegments?: boolean;
  editingSectors?: boolean;
  trackLengthKm?: number;
  gameId?: GameId;
  trackCreatedAt?: string;
  corners?: number;
  straights?: number;
};

const ZOOM_STEP_CLASS = "w-7 h-7 text-app-body bg-app-surface-alt/80 border border-app-border-input text-app-text-secondary hover:text-app-text rounded flex items-center justify-center";

export function TrackDebugCanvas({
  outline,
  boundaries,
  displaySectors,
  sectorBounds,
  editingSegments,
  editingSectors,
  trackLengthKm,
  gameId,
  trackCreatedAt,
  corners,
  straights,
}: TrackDebugCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, z: 0 });
  const zoomRef = useRef(1);
  const panRef = useRef({ x: 0, z: 0 });
  const dragging = useRef<{ startX: number; startY: number; startPanX: number; startPanZ: number } | null>(null);
  const [overlayMode, setOverlayMode] = useState<"segments" | "sectors">("segments");
  useEffect(() => {
    if (editingSegments) setOverlayMode("segments");
    else if (editingSectors) setOverlayMode("sectors");
  }, [editingSegments, editingSectors]);

  useEffect(() => {
    zoomRef.current = zoom;
  }, [zoom]);
  useEffect(() => {
    panRef.current = pan;
  }, [pan]);

  // Scroll-to-zoom (cursor-centered)
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const currentZoom = zoomRef.current;
      const currentPan = panRef.current;
      const factor = 0.999 ** e.deltaY;
      const newZoom = Math.min(Math.max(currentZoom * factor, 0.5), 8);
      if (Math.abs(newZoom - currentZoom) < 0.001) return;

      if (newZoom <= 0.51) {
        setZoom(1);
        setPan({ x: 0, z: 0 });
        return;
      }

      const rect = canvas.getBoundingClientRect();
      const mouseX = e.clientX - rect.left;
      const mouseY = e.clientY - rect.top;
      const cx = rect.width / 2;
      const cy = rect.height / 2;
      const ratio = newZoom / currentZoom;
      setZoom(newZoom);
      setPan({
        x: mouseX - cx - (mouseX - cx - currentPan.x) * ratio,
        z: mouseY - cy - (mouseY - cy - currentPan.z) * ratio,
      });
    };
    canvas.addEventListener("wheel", onWheel, { passive: false });
    return () => canvas.removeEventListener("wheel", onWheel);
  }, []);

  // Draw debug canvas
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !outline || outline.length < 2) return;

    const ctx = getSemanticCanvasContext(canvas);
    if (!ctx) return;

    const rect = canvas.getBoundingClientRect();
    const { w, h } = resizeCanvasToRect(canvas, ctx, rect);

    drawTrackDebug(ctx, w, h, { outline, boundaries, displaySectors, sectorBounds, overlayMode, editingSegments, editingSectors, zoom, pan });
  }, [outline, boundaries, zoom, pan, displaySectors, sectorBounds, overlayMode, editingSegments, editingSectors]);

  return (
    <div className="bg-app-bg rounded-lg border border-app-border relative h-[320px] min-h-0 @5xl/workspace:h-auto">
      <canvas
        ref={canvasRef}
        className="w-full h-full cursor-grab active:cursor-grabbing"
        onMouseDown={(e) => {
          dragging.current = { startX: e.clientX, startY: e.clientY, startPanX: pan.x, startPanZ: pan.z };
        }}
        onMouseMove={(e) => {
          if (!dragging.current) return;
          const dx = e.clientX - dragging.current.startX;
          const dy = e.clientY - dragging.current.startY;
          setPan({ x: dragging.current.startPanX + dx, z: dragging.current.startPanZ + dy });
        }}
        onMouseUp={() => {
          dragging.current = null;
        }}
        onMouseLeave={() => {
          dragging.current = null;
        }}
      />
      <div className="absolute top-2 right-2 flex flex-col gap-1">
        <Button onClick={() => setZoom((z) => Math.min(z + 0.25, 8))} className={ZOOM_STEP_CLASS}>
          +
        </Button>
        <Button onClick={() => setZoom((z) => Math.max(z - 0.25, 0.5))} className={ZOOM_STEP_CLASS}>
          -
        </Button>
        {zoom !== 1 && (
          <Button
            onClick={() => {
              setZoom(1);
              setPan({ x: 0, z: 0 });
            }}
            className="w-7 h-7 text-app-compact bg-app-surface-alt/80 border border-app-border-input text-app-text-secondary hover:text-app-text rounded flex items-center justify-center"
          >
            {zoom % 1 === 0 ? `${zoom}x` : `${zoom.toFixed(1)}x`}
          </Button>
        )}
        {(displaySectors || sectorBounds) && (
          <>
            <div className="h-px" />
            <Button
              onClick={() => setOverlayMode((m) => (m === "segments" ? "sectors" : "segments"))}
              className={`px-1.5 py-1 text-app-micro font-mono rounded border transition-colors ${
                overlayMode === "sectors" ? "map-sectors-active" : "bg-app-surface-alt/80 border-app-border-input text-app-text-secondary hover:text-app-text"
              }`}
            >
              {overlayMode === "sectors" ? m.trackdetail_sectors() : m.track_detail_segments()}
            </Button>
          </>
        )}
      </div>
      <TrackFacts trackLengthKm={trackLengthKm} gameId={gameId} corners={corners} straights={straights} trackCreatedAt={trackCreatedAt} />
    </div>
  );
}

function TrackFacts({ trackLengthKm, gameId, corners, straights, trackCreatedAt }: Pick<TrackDebugCanvasProps, "trackLengthKm" | "gameId" | "corners" | "straights" | "trackCreatedAt">) {
  if (!trackLengthKm && !corners && !straights && !trackCreatedAt) return null;
  return (
    <div className="absolute bottom-2 left-2 flex items-center gap-2.5 text-app-caption font-mono text-app-text-dim bg-app-surface/70 backdrop-blur-sm rounded px-2 py-1 pointer-events-none">
      {trackLengthKm != null && trackLengthKm > 0 && <span>{formatTrackLengthKm(trackLengthKm, gameId)} km</span>}
      <CountFact count={corners} unit="corners" />
      <CountFact count={straights} unit="straights" />
      {trackCreatedAt && <Fact>{parseUtcTimestamp(trackCreatedAt).toLocaleDateString(getLocale())}</Fact>}
    </div>
  );
}

function CountFact({ count = 0, unit }: { count?: number; unit: string }) {
  return count > 0 ? <Fact>{count} {unit}</Fact> : null;
}

function Fact({ children }: { children: ReactNode }) {
  return (
    <>
      <span className="text-app-text-dim/40">·</span>
      <span>{children}</span>
    </>
  );
}
