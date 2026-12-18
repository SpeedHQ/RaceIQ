import { TRACK_MAP_ZOOMS, isTrackMapZoom, type TrackMapZoom } from "@raceiq/shared/overlays/layout";
import { m } from "@/paraglide/messages";

function zoomLabel(zoom: TrackMapZoom): string {
  switch (zoom) {
    case "full": return m.overlays_trackmap_zoom_full();
    case "proximity": return m.overlays_trackmap_zoom_proximity();
  }
}

export function TrackMapZoomSelect({ value, onChange, widgetTitle, className }: {
  value: TrackMapZoom | undefined;
  onChange: (zoom: TrackMapZoom) => void;
  widgetTitle: string;
  className?: string;
}) {
  return (
    <label className={`flex items-center gap-2 text-xs font-medium ${className ?? ""}`}>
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
  );
}
