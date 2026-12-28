import { createFileRoute } from "@tanstack/react-router";
import { OverlayCanvas, StreamOverlay, parseCanvasMonitors, parseInputMarkerReference, parseOverlayConfig, useOverlayData, type CanvasMonitor, type OverlayConfig } from "@raceiq/overlays/ui";
import type { InputMarkerReference } from "@raceiq/shared/racing/live/input-markers";

/**
 * `/overlay?widget=…` is one widget for an OBS browser source. `/overlay?monitors=…` is the
 * desktop overlay window: every placement on one transparent canvas, edited in place.
 * Both are public overlay pages and load without signing in.
 */
type OverlaySearch = OverlayConfig & { monitors?: CanvasMonitor[]; reference: InputMarkerReference };

function validateOverlaySearch(search: Record<string, unknown>): OverlaySearch {
  const config = { ...parseOverlayConfig(search), reference: parseInputMarkerReference(search.reference) };
  return search.monitors === undefined ? config : { ...config, monitors: parseCanvasMonitors(search.monitors) };
}

function WidgetOverlay({ config, reference }: { config: OverlayConfig; reference: InputMarkerReference }) {
  const data = useOverlayData(config);
  if (data.status === "waiting") return null;
  return <StreamOverlay config={config} data={data} reference={reference} mapZoom={config.zoom} mapZoomLevel={config.zoomLevel} />;
}

function OverlayRoute() {
  const { monitors, reference, ...config } = Route.useSearch();
  return monitors ? <OverlayCanvas monitors={monitors} /> : <WidgetOverlay config={config} reference={reference} />;
}

export const Route = createFileRoute("/overlay")({ validateSearch: validateOverlaySearch, component: OverlayRoute });
