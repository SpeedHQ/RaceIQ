import { m } from "@raceiq/client-platform/messages";

export function TrackZoomHint() {
  return <p className="my-2 text-right text-app-caption text-app-text-dim">{m.chart_zoom_hint()}</p>;
}
