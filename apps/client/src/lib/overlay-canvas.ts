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

export interface SnapGuide {
  axis: "x" | "y";
  position: number;
}

export interface SnapResult {
  rect: CanvasRect;
  guides: SnapGuide[];
}

function axisLines(rect: CanvasRect, axis: "x" | "y"): number[] {
  const start = axis === "x" ? rect.x : rect.y;
  const size = axis === "x" ? rect.width : rect.height;
  return [start, start + size / 2, start + size];
}

function closestOffset(edges: readonly number[], targets: readonly number[], threshold: number): { offset: number; position: number } | null {
  let best: { offset: number; position: number } | null = null;
  for (const edge of edges) {
    for (const target of targets) {
      const offset = target - edge;
      if (Math.abs(offset) <= threshold && (!best || Math.abs(offset) < Math.abs(best.offset))) best = { offset, position: target };
    }
  }
  return best;
}

/**
 * Sides: the border there is redundant because a flush neighbour's border covers the whole side
 * (when both cover each other, the lower/right rect drops its top/left). Corners: a flush neighbour reaches it.
 */
export interface RectJoins {
  top: boolean;
  right: boolean;
  bottom: boolean;
  left: boolean;
  topLeft: boolean;
  topRight: boolean;
  bottomRight: boolean;
  bottomLeft: boolean;
}

const JOIN_TOLERANCE = 0.5;

function spansOverlap(aStart: number, aSize: number, bStart: number, bSize: number): boolean {
  return Math.min(aStart + aSize, bStart + bSize) - Math.max(aStart, bStart) > JOIN_TOLERANCE;
}

function touches(a: number, b: number): boolean {
  return Math.abs(a - b) <= JOIN_TOLERANCE;
}

function reaches(start: number, size: number, point: number): boolean {
  return start - JOIN_TOLERANCE <= point && point <= start + size + JOIN_TOLERANCE;
}

function within(start: number, size: number, outerStart: number, outerSize: number): boolean {
  return reaches(outerStart, outerSize, start) && reaches(outerStart, outerSize, start + size);
}

/** Where `rect` sits flush against another rect, e.g. after an edge-to-edge snap. */
export function rectJoins(rect: CanvasRect, others: readonly CanvasRect[]): RectJoins {
  const joins: RectJoins = { top: false, right: false, bottom: false, left: false, topLeft: false, topRight: false, bottomRight: false, bottomLeft: false };
  const right = rect.x + rect.width;
  const bottom = rect.y + rect.height;
  for (const other of others) {
    if (spansOverlap(rect.x, rect.width, other.x, other.width)) {
      const reachesLeft = reaches(other.x, other.width, rect.x);
      const reachesRight = reaches(other.x, other.width, right);
      const covered = within(rect.x, rect.width, other.x, other.width);
      if (touches(rect.y, other.y + other.height)) {
        joins.top ||= covered;
        joins.topLeft ||= reachesLeft;
        joins.topRight ||= reachesRight;
      }
      if (touches(bottom, other.y)) {
        joins.bottom ||= covered && !within(other.x, other.width, rect.x, rect.width);
        joins.bottomLeft ||= reachesLeft;
        joins.bottomRight ||= reachesRight;
      }
    }
    if (spansOverlap(rect.y, rect.height, other.y, other.height)) {
      const reachesTop = reaches(other.y, other.height, rect.y);
      const reachesBottom = reaches(other.y, other.height, bottom);
      const covered = within(rect.y, rect.height, other.y, other.height);
      if (touches(rect.x, other.x + other.width)) {
        joins.left ||= covered;
        joins.topLeft ||= reachesTop;
        joins.bottomLeft ||= reachesBottom;
      }
      if (touches(right, other.x)) {
        joins.right ||= covered && !within(other.y, other.height, rect.y, rect.height);
        joins.topRight ||= reachesTop;
        joins.bottomRight ||= reachesBottom;
      }
    }
  }
  return joins;
}

/** Edges a resize drags per axis: -1 start (left/top), 1 end (right/bottom), 0 untouched. */
export interface ResizeEdges {
  x: -1 | 0 | 1;
  y: -1 | 0 | 1;
}

/** Applies a pointer delta to the dragged edges, keeping the opposite edges fixed and each size at least `min`. */
export function resizeRect(start: CanvasRect, edges: ResizeEdges, dx: number, dy: number, min: number): CanvasRect {
  const next = { ...start };
  for (const [axis, size, delta] of [["x", "width", dx], ["y", "height", dy]] as const) {
    const edge = edges[axis];
    if (edge === 0) continue;
    next[size] = Math.max(min, start[size] + edge * delta);
    if (edge === -1) next[axis] = start[axis] + start[size] - next[size];
  }
  return next;
}

/**
 * Aligns a dragged rect to the edges and centres of the targets (other
 * placements and monitors). A move shifts the whole rect so its left, centre or
 * right (top, middle or bottom) meets the nearest line; a resize only moves the
 * dragged edges, keeping the opposite ones fixed. Each axis snaps independently
 * within `threshold`.
 */
export function snapRect(rect: CanvasRect, mode: "move" | ResizeEdges, targets: readonly CanvasRect[], threshold: number): SnapResult {
  const next = { ...rect };
  const guides: SnapGuide[] = [];
  for (const axis of ["x", "y"] as const) {
    const edge = mode === "move" ? null : mode[axis];
    if (edge === 0) continue;
    const size = axis === "x" ? "width" : "height";
    const lines = targets.flatMap((target) => axisLines(target, axis));
    const own = axisLines(rect, axis);
    const match = closestOffset(edge === null ? own : [edge === 1 ? own[2]! : own[0]!], lines, threshold);
    if (!match) continue;
    if (edge === null) next[axis] += match.offset;
    else if (edge === 1) next[size] += match.offset;
    else {
      next[axis] += match.offset;
      next[size] -= match.offset;
    }
    guides.push({ axis, position: match.position });
  }
  return { rect: next, guides };
}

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

function monitorForRect(rect: CanvasRect, monitors: readonly CanvasMonitor[]): CanvasMonitor | null {
  const cx = rect.x + rect.width / 2;
  const cy = rect.y + rect.height / 2;
  return monitors.find((m) => cx >= m.x && cx < m.x + m.width && cy >= m.y && cy < m.y + m.height) ?? primaryMonitor(monitors);
}

/** Centres the rect on one axis of the monitor containing its centre (else primary/first). */
export function centerRect(rect: CanvasRect, axis: "x" | "y", monitors: readonly CanvasMonitor[]): CanvasRect {
  const monitor = monitorForRect(rect, monitors);
  if (!monitor) return rect;
  return axis === "x"
    ? { ...rect, x: monitor.x + (monitor.width - rect.width) / 2 }
    : { ...rect, y: monitor.y + (monitor.height - rect.height) / 2 };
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
  const monitor = monitorForRect(rect, monitors) ?? primary;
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
