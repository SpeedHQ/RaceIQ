import { OVERLAY_WIDGETS, OVERLAY_WIDGET_SIZES, isTrackMapZoomLevel, type OverlayWidget, type TrackMapZoom } from "../../contracts/layout";

export { OVERLAY_WIDGET_SIZES };
export type { OverlayWidget };
export type OverlayConfig = { widget: OverlayWidget; unit: "metric" | "imperial"; opacity?: number; zoom?: TrackMapZoom; zoomLevel?: number };

function parseOpacity(value: unknown): number | undefined {
  const parsed = typeof value === "number" ? value : typeof value === "string" && value.trim() !== "" ? Number(value) : Number.NaN;
  return Number.isFinite(parsed) && parsed >= 0.2 && parsed < 1 ? parsed : undefined;
}

export function parseOverlayConfig(search: Record<string, unknown>): OverlayConfig {
  const widget = typeof search.widget === "string" && search.widget !== "menu" && (OVERLAY_WIDGETS as readonly string[]).includes(search.widget)
    ? search.widget as OverlayWidget
    : "driving";
  const unit = search.unit === "imperial" ? "imperial" : "metric";
  const opacity = parseOpacity(search.opacity);
  const zoomLevel = Number(search.zoomLevel);
  return {
    widget,
    unit,
    ...(opacity === undefined ? {} : { opacity }),
    ...(search.zoom === "proximity" ? { zoom: "proximity" as const, ...(isTrackMapZoomLevel(zoomLevel) ? { zoomLevel } : {}) } : {}),
  };
}

export function buildOverlayUrl(origin: string, config: OverlayConfig): string {
  const url = new URL("/overlay", origin);
  url.searchParams.set("widget", config.widget);
  url.searchParams.set("unit", config.unit);
  if (config.opacity !== undefined && config.opacity !== 1) url.searchParams.set("opacity", String(config.opacity));
  if (config.zoom === "proximity") {
    url.searchParams.set("zoom", config.zoom);
    if (config.zoomLevel !== undefined) url.searchParams.set("zoomLevel", String(config.zoomLevel));
  }
  return url.toString();

}
