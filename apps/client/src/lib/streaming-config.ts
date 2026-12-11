export const OVERLAY_WIDGET_SIZES = {
  driving: { width: 640, height: 200 },
  inputs: { width: 640, height: 260 },
  steering: { width: 640, height: 260 },
  timing: { width: 640, height: 120 },
  laps: { width: 420, height: 200 },
  pace: { width: 420, height: 260 },
  sectors: { width: 640, height: 150 },
  standings: { width: 420, height: 900 },
  nearby: { width: 420, height: 260 },
  tires: { width: 420, height: 320 },
  fuel: { width: 420, height: 200 },
  damage: { width: 420, height: 360 },
  ers: { width: 420, height: 200 },
  trackmap: { width: 420, height: 420 },
  gforce: { width: 300, height: 340 },
  weather: { width: 420, height: 160 },
  distance: { width: 420, height: 160 },
  recap: { width: 1920, height: 1080 },
} as const;

export type OverlayWidget = keyof typeof OVERLAY_WIDGET_SIZES;
export const OVERLAY_WIDGETS = Object.keys(OVERLAY_WIDGET_SIZES) as readonly OverlayWidget[];
export type OverlayConfig = { widget: OverlayWidget; unit: "metric" | "imperial" };

export function parseOverlayConfig(search: Record<string, unknown>): OverlayConfig {
  const widget = typeof search.widget === "string" && Object.hasOwn(OVERLAY_WIDGET_SIZES, search.widget)
    ? search.widget as OverlayWidget
    : "driving";
  const unit = search.unit === "imperial" ? "imperial" : "metric";
  return { widget, unit };
}

export function buildOverlayUrl(origin: string, config: OverlayConfig): string {
  const url = new URL("/overlay", origin);
  url.searchParams.set("widget", config.widget);
  url.searchParams.set("unit", config.unit);
  return url.toString();
}
