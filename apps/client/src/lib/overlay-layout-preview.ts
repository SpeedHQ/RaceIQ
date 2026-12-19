import {
  OVERLAY_MAX_HEIGHT,
  OVERLAY_MAX_WIDTH,
  OVERLAY_MIN_HEIGHT,
  OVERLAY_MIN_WIDTH,
  type OverlayHostMonitor,
  type OverlayPlacement,
} from "@raceiq/shared/overlays/layout";

export interface PreviewRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

const FALLBACK_MONITOR: OverlayHostMonitor = { id: "primary", width: 1920, height: 1080, primary: true };
const MIN_SIDE_BY_SIDE_PANEL_WIDTH = 220;
export const PREVIEW_GAP = 16;

export function previewMonitors(monitors: readonly OverlayHostMonitor[] | undefined): OverlayHostMonitor[] {
  const valid = (monitors ?? []).filter((monitor) => monitor.width > 0 && monitor.height > 0);
  if (valid.length === 0) return [FALLBACK_MONITOR];
  const primary = valid.find((monitor) => monitor.primary) ?? valid[0];
  return [primary, ...valid.filter((monitor) => monitor !== primary)];
}

/** Unknown or null monitor ids fall back to the primary (first) monitor. */
export function monitorForPlacement(placement: Pick<OverlayPlacement, "monitor">, monitors: readonly OverlayHostMonitor[]): OverlayHostMonitor {
  return monitors.find((monitor) => monitor.id === placement.monitor) ?? monitors[0];
}

export function storedMonitorId(monitor: OverlayHostMonitor): string | null {
  return monitor.primary ? null : monitor.id;
}

/** One shared scale when every monitor fits in a row; otherwise each monitor fills the row width. */
export function previewScales(monitors: readonly OverlayHostMonitor[], containerWidth: number): number[] {
  const total = monitors.reduce((sum, monitor) => sum + monitor.width, 0);
  const shared = (containerWidth - PREVIEW_GAP * (monitors.length - 1)) / total;
  const narrowest = Math.min(...monitors.map((monitor) => monitor.width));
  if (monitors.length === 1 || narrowest * shared >= MIN_SIDE_BY_SIDE_PANEL_WIDTH) return monitors.map(() => Math.min(shared, 1));
  return monitors.map((monitor) => Math.min(containerWidth / monitor.width, 1));
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function displayRect(placement: PreviewRect, monitor: OverlayHostMonitor): PreviewRect {
  const width = Math.min(placement.width, monitor.width);
  const height = Math.min(placement.height, monitor.height);
  return {
    x: clamp(placement.x, 0, monitor.width - width),
    y: clamp(placement.y, 0, monitor.height - height),
    width,
    height,
  };
}

export function moveRect(start: PreviewRect, dx: number, dy: number, monitor: OverlayHostMonitor): PreviewRect {
  return {
    ...start,
    x: Math.round(clamp(start.x + dx, 0, Math.max(0, monitor.width - start.width))),
    y: Math.round(clamp(start.y + dy, 0, Math.max(0, monitor.height - start.height))),
  };
}

export function resizeRectBottomRight(start: PreviewRect, dx: number, dy: number, monitor: OverlayHostMonitor): PreviewRect {
  const maxWidth = Math.max(OVERLAY_MIN_WIDTH, Math.min(OVERLAY_MAX_WIDTH, monitor.width - start.x));
  const maxHeight = Math.max(OVERLAY_MIN_HEIGHT, Math.min(OVERLAY_MAX_HEIGHT, monitor.height - start.y));
  return {
    ...start,
    width: Math.round(clamp(start.width + dx, OVERLAY_MIN_WIDTH, maxWidth)),
    height: Math.round(clamp(start.height + dy, OVERLAY_MIN_HEIGHT, maxHeight)),
  };
}
