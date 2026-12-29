import {
  DEFAULT_TRACK_MAP_ZOOM_LEVEL, TRACK_MAP_ZOOMS, TRACK_MAP_ZOOM_LEVEL_MAX, TRACK_MAP_ZOOM_LEVEL_MIN, TRACK_MAP_ZOOM_LEVEL_STEP, isTrackMapZoom, type TrackMapZoom,
} from "../../contracts/layout";
import { m } from "@raceiq/client-platform/messages";

function zoomLabel(zoom: TrackMapZoom): string {
  switch (zoom) {
    case "full": return m.overlays_trackmap_zoom_full();
    case "proximity": return m.overlays_trackmap_zoom_proximity();
  }
}

export function TrackMapZoomSelect({ value, onChange, level = DEFAULT_TRACK_MAP_ZOOM_LEVEL, onLevelChange, widgetTitle, className }: {
  value: TrackMapZoom | undefined;
  onChange: (zoom: TrackMapZoom) => void;
  level?: number;
  onLevelChange: (level: number) => void;
  widgetTitle: string;
  className?: string;
}) {
  return (
    <div className={`flex flex-wrap items-center gap-2 text-xs font-medium ${className ?? ""}`}>
      <label className="flex items-center gap-2">
        <span>{m.overlays_trackmap_zoom_label()}</span>
        <select
          aria-label={`${m.overlays_trackmap_zoom_label()}: ${widgetTitle}`}
          className="rounded-md border border-app-border bg-app-surface px-2 py-1"
          value={value ?? "full"}
          onChange={(event) => { if (isTrackMapZoom(event.target.value)) onChange(event.target.value); }}
        >
          {TRACK_MAP_ZOOMS.map((zoom) => <option key={zoom} value={zoom}>{zoomLabel(zoom)}</option>)}
        </select>
      </label>
      {value === "proximity" && <span className="flex items-center gap-2">
        <input
          type="range"
          aria-label={`${m.overlays_trackmap_zoom_label()}: ${widgetTitle}`}
          aria-valuetext={`${level}×`}
          className="w-28 accent-app-accent"
          min={TRACK_MAP_ZOOM_LEVEL_MIN}
          max={TRACK_MAP_ZOOM_LEVEL_MAX}
          step={TRACK_MAP_ZOOM_LEVEL_STEP}
          value={level}
          onChange={(event) => onLevelChange(Number(event.target.value))}
        />
        <span className="w-8 tabular-nums text-app-text-muted">{level}×</span>
      </span>}
    </div>
  );
}
