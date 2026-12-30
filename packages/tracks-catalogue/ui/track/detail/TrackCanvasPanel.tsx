import type { Dispatch, MutableRefObject, RefObject, SetStateAction } from "react";
import type { GameId } from "@raceiq/shared/games/ids";
import { formatTrackLengthKm } from "../format-track-length";
import { m } from "@raceiq/client-platform/messages";
import { Button } from "@raceiq/client-ui/button";
import { parseUtcTimestamp } from "@raceiq/frontend-pure/utc-date";
import type { Point, TrackInfo, TrackSectors } from "@raceiq/shared/racing/tracks/track-info";
import { TrackPhoto } from "@raceiq/client-platform/track-photo/TrackPhoto";
import type { WorldRect } from "@raceiq/client-platform/track-photo/placement";
import { InlineTrackMap } from "../InlineTrackMap";

type Pan = { x: number; z: number };
type DragState = { startX: number; startY: number; startPanX: number; startPanZ: number };
interface TrackCanvasPanelProps {
  track: TrackInfo;
  gameId?: GameId | null;
  outline: Point[] | null;
  /** World rectangle the map shows, for the picture behind it. */
  photoView: WorldRect | null;
  canvasRef: RefObject<HTMLCanvasElement | null>;
  dragging: MutableRefObject<DragState | null>;
  pan: Pan;
  setPan: Dispatch<SetStateAction<Pan>>;
  zoom: number;
  setZoom: Dispatch<SetStateAction<number>>;
  sectorBounds: { s1End: number; s2End: number } | null;
  displaySectors: TrackSectors | null;
  mapDisplayMode: "segments" | "sectors";
  setMapDisplayMode: Dispatch<SetStateAction<"segments" | "sectors">>;
  corners: TrackSectors["segments"];
  straights: TrackSectors["segments"];
  racingLineMode: "off" | "game" | "generated";
  setRacingLineMode: (mode: "off" | "game" | "generated") => void;
  hasRacingLine: boolean;
  hasRacingLineChoice: boolean;
}

export function TrackCanvasPanel(props: TrackCanvasPanelProps) {
  const { track, gameId, outline, photoView, canvasRef, dragging, pan, setPan, zoom, setZoom, sectorBounds, displaySectors, mapDisplayMode, setMapDisplayMode, corners, straights, racingLineMode, setRacingLineMode, hasRacingLine, hasRacingLineChoice } = props;
  return (
    <div className="relative h-[260px] overflow-hidden min-w-0 shrink-0 rounded-lg border border-app-border bg-app-bg @3xl/workspace:min-h-0 @3xl/workspace:h-auto @3xl/workspace:flex-1">
      {gameId && photoView && <TrackPhoto gameId={gameId} trackId={track.id} view={photoView} />}
      {outline ? (
        <canvas
          ref={canvasRef}
          className="relative w-full h-full cursor-grab active:cursor-grabbing"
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
      ) : track.mapUrl ? (
        track.mapUrl.startsWith("/api/lmu-assets/") ? <InlineTrackMap src={track.mapUrl} alt={m.trackdetail_map_alt({ track: track.name, variant: track.variant })} className="h-full w-full p-5" /> : <img src={track.mapUrl} alt={m.trackdetail_map_alt({ track: track.name, variant: track.variant })} className="w-full h-full object-contain p-5" />
      ) : (
        <div className="flex items-center justify-center h-full text-app-subtext text-app-text-dim">{m.trackdetail_no_outline_available()}</div>
      )}
      {outline && (
        <div className="absolute top-2 right-2 flex flex-col items-end gap-1">
          <Button
            type="button"
            onClick={() => setZoom((z) => Math.min(z + 0.25, 4))}
            aria-label={m.trackdetail_zoom_in()}
            className="w-7 h-7 text-app-body bg-app-surface-alt/80 border border-app-border-input text-app-text-secondary hover:text-app-text rounded flex items-center justify-center"
          >
            +
          </Button>
          <Button
            type="button"
            onClick={() => setZoom((z) => Math.max(z - 0.25, 0.5))}
            aria-label={m.trackdetail_zoom_out()}
            className="w-7 h-7 text-app-body bg-app-surface-alt/80 border border-app-border-input text-app-text-secondary hover:text-app-text rounded flex items-center justify-center"
          >
            -
          </Button>
          {zoom !== 1 && (
            <Button
              type="button"
              onClick={() => {
                setZoom(1);
                setPan({ x: 0, z: 0 });
              }}
              aria-label={m.trackdetail_reset_zoom()}
              className="px-1.5 py-1 text-app-micro font-mono bg-app-surface-alt/80 border border-app-border-input text-app-text-secondary hover:text-app-text rounded"
            >
              {zoom % 1 === 0 ? `${zoom}x` : `${zoom.toFixed(2)}x`}
            </Button>
          )}
          {(sectorBounds || displaySectors) && (
            <>
              <div className="h-px" />
              <Button
                type="button"
                onClick={() => setMapDisplayMode((m) => (m === "segments" ? "sectors" : "segments"))}
                className={`px-1.5 py-1 text-app-micro font-mono rounded border transition-colors ${
                  mapDisplayMode === "sectors" ? "map-sectors-active" : "bg-app-surface-alt/80 border-app-border-input text-app-text-secondary hover:text-app-text"
                }`}
                title={mapDisplayMode === "sectors" ? m.track_detail_show_segments() : m.track_detail_show_sectors()}
              >
                {mapDisplayMode === "sectors" ? m.overlay_sectors() : m.overlay_segments()}
              </Button>
            </>
          )}
          {hasRacingLine && (
            <>
              <div className="h-px" />
              <Button
                type="button"
                data-track-racing-line-toggle
                aria-pressed={racingLineMode !== "off"}
                onClick={() => setRacingLineMode(racingLineMode === "off" ? "game" : "off")}
                className={`px-1.5 py-1 text-app-micro font-mono rounded border transition-colors ${
                  racingLineMode !== "off" ? "map-sectors-active" : "bg-app-surface-alt/80 border-app-border-input text-app-text-secondary hover:text-app-text"
                }`}
              >
                {m.trackdetail_racing_line()}
              </Button>
              {hasRacingLineChoice && racingLineMode !== "off" && (
                <div className="flex flex-col items-end gap-1">
                  {(["game", "generated"] as const).map((source) => (
                    <Button
                      key={source}
                      type="button"
                      data-track-racing-line-source={source}
                      aria-pressed={racingLineMode === source}
                      onClick={() => setRacingLineMode(source)}
                      className={`px-1.5 py-1 text-app-micro font-mono rounded border transition-colors ${
                        racingLineMode === source ? "map-sectors-active" : "bg-app-surface-alt/80 border-app-border-input text-app-text-secondary hover:text-app-text"
                      }`}
                    >
                      {source === "game" ? m.trackdetail_racing_line_game() : m.trackdetail_racing_line_generated()}
                    </Button>
                  ))}
                </div>
              )}
            </>
          )}
        </div>
      )}
      {/* Track info overlay — bottom left */}
      <div className="absolute bottom-2 left-2 flex items-center gap-2.5 text-app-caption font-mono text-app-text-dim bg-app-surface/70 backdrop-blur-sm rounded px-2 py-1 pointer-events-none">
        {track.lengthKm > 0 && <span>{formatTrackLengthKm(track.lengthKm, gameId)} km</span>}
        {corners.length > 0 && (
          <>
            <span className="text-app-text-dim/40">·</span>
            <span>{m.logbook_corner_count({ count: corners.length })}</span>
          </>
        )}
        {straights.length > 0 && (
          <>
            <span className="text-app-text-dim/40">·</span>
            <span>{m.track_straight_count({ count: straights.length })}</span>
          </>
        )}
        {track.createdAt && (
          <>
            <span className="text-app-text-dim/40">·</span>
            <span>{parseUtcTimestamp(track.createdAt).toLocaleDateString()}</span>
          </>
        )}
      </div>
    </div>
  );
}
