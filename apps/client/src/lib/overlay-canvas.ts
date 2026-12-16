import type { OverlayPlacement } from "@raceiq/shared/overlays/layout";
import { clampPlacementField } from "./overlay-layout-edit";

/**
 * Monitor geometry in PHYSICAL pixels, positioned relative to the top-left of the
 * overlay canvas window (which spans the union of all monitors).
 */
export interface CanvasMonitor {
  id: string;
  primary: boolean;
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Rectangle in physical pixels, relative to the canvas window's top-left. */
export interface CanvasRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

type StoredBounds = Pick<OverlayPlacement, "monitor" | "x" | "y" | "width" | "height">;

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function parseMonitor(value: unknown): CanvasMonitor | null {
  if (typeof value !== "object" || value === null) return null;
  const m = value as Record<string, unknown>;
  if (typeof m.id !== "string") return null;
  const { x, y, width, height } = m;
  if (![x, y, width, height].every(isFiniteNumber) || (width as number) <= 0 || (height as number) <= 0) return null;
  return { id: m.id, primary: m.primary === true, x: x as number, y: y as number, width: width as number, height: height as number };
}

/**
 * Parses the `monitors` query param. The router may hand over an already-parsed
 * array or the raw JSON string. Invalid entries are dropped; when none is primary
 * the first monitor becomes primary.
 */
export function parseCanvasMonitors(value: unknown): CanvasMonitor[] {
  let raw: unknown = value;
  if (typeof value === "string") {
    try {
      raw = JSON.parse(value);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(raw)) return [];
  const monitors = raw.flatMap((entry) => {
    const monitor = parseMonitor(entry);
    return monitor ? [monitor] : [];
  });
  if (monitors.length > 0 && !monitors.some((m) => m.primary)) monitors[0]!.primary = true;
  return monitors;
}

function primaryMonitor(monitors: readonly CanvasMonitor[]): CanvasMonitor | null {
  return monitors.find((m) => m.primary) ?? monitors[0] ?? null;
}

/**
 * Placement bounds are stored in physical pixels relative to their monitor's
 * top-left (`monitor: null` = primary). This maps them to canvas coordinates,
 * shrinking to the monitor size and clamping fully inside it. Stored values are
 * never rewritten by this.
 */
export function placementRect(placement: StoredBounds, monitors: readonly CanvasMonitor[]): CanvasRect | null {
  const monitor = (placement.monitor === null ? null : monitors.find((m) => m.id === placement.monitor)) ?? primaryMonitor(monitors);
  if (!monitor) return null;
  const width = Math.min(placement.width, monitor.width);
  const height = Math.min(placement.height, monitor.height);
  const x = Math.min(Math.max(monitor.x + placement.x, monitor.x), monitor.x + monitor.width - width);
  const y = Math.min(Math.max(monitor.y + placement.y, monitor.y), monitor.y + monitor.height - height);
  return { x, y, width, height };
}

/**
 * Inverse of `placementRect`: picks the monitor containing the rect centre (else
 * primary/first) and returns rounded bounds relative to it. The primary monitor
 * is stored as `monitor: null`.
 */
export function boundsFromRect(rect: CanvasRect, monitors: readonly CanvasMonitor[]): StoredBounds | null {
  const primary = primaryMonitor(monitors);
  if (!primary) return null;
  const cx = rect.x + rect.width / 2;
  const cy = rect.y + rect.height / 2;
  const monitor = monitors.find((m) => cx >= m.x && cx < m.x + m.width && cy >= m.y && cy < m.y + m.height) ?? primary;
  const width = Math.round(rect.width);
  const height = Math.round(rect.height);
  return {
    monitor: monitor === primary ? null : monitor.id,
    x: Math.round(rect.x - monitor.x),
    y: Math.round(rect.y - monitor.y),
    width: clampPlacementField("width", width, width),
    height: clampPlacementField("height", height, height),
  };
}
