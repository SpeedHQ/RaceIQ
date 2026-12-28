import { pointAtLapFraction } from "@raceiq/shared/racing/tracks/path";
import type { LiveTelemetrySchemaMessageV1 } from "@raceiq/shared/telemetry/live/contracts";
import { hasSemantic, isFiniteNumber } from "./timing-common";

interface MapPoint { x: number; z: number }
interface TrackOutline { points: readonly MapPoint[]; closed: boolean }

/**
 * Where the car marker comes from: the game's native world position (drawn by the live track map), or its
 * lap fraction placed along the track outline when it reports no world position (iRacing).
 * undefined: the game reports neither.
 */
type TrackMapSource = "position" | "lap-fraction";

export function trackMapSource(schema: LiveTelemetrySchemaMessageV1): TrackMapSource | undefined {
  if (hasSemantic(schema, "motion.position-x") && hasSemantic(schema, "motion.position-z")) return "position";
  return hasSemantic(schema, "timing.lap-fraction") ? "lap-fraction" : undefined;
}

interface BoundariesResponse { centerLine?: readonly MapPoint[] | null }
interface OutlineResponse { points?: readonly MapPoint[]; closed?: boolean }

const isPoints = (value: unknown): value is readonly MapPoint[] =>
  Array.isArray(value) && value.length > 2 && value.every((p) => isFiniteNumber(p?.x) && isFiniteNumber(p?.z));

/** Lap-fraction markers only need the shape of the track, so the curated centre line is preferred over the recorded outline. */
export function selectTrackOutline(
  boundaries: BoundariesResponse | null | undefined,
  outline: OutlineResponse | readonly MapPoint[] | null | undefined,
): TrackOutline | null {
  const centre = boundaries?.centerLine;
  if (isPoints(centre)) return { points: centre, closed: true };
  if (Array.isArray(outline)) return isPoints(outline) ? { points: outline, closed: true } : null;
  const object = outline as OutlineResponse | null | undefined;
  const points = object?.points;
  return isPoints(points) ? { points, closed: object?.closed !== false } : null;
}

/** Half the world window shown by the proximity zoom: the shorter canvas side spans twice this. */
export function proximityRadiusM(zoomLevel: number): number {
  return 300 / zoomLevel;
}

const HEADING_JUMP_M = 300;

/**
 * Direction of travel in map coordinates. `target` is re-measured once the car has moved HEADING_MIN_STEP_M
 * from `anchor`; `angle` is the displayed heading, eased toward `target` so the rotating map turns smoothly.
 */
export interface HeadingState { anchor: MapPoint | null; target: number | null; angle: number | null; atMs: number | null }

const HEADING_MIN_STEP_M = 4;
const HEADING_EASE_MS = 180;

export function createHeadingState(): HeadingState {
  return { anchor: null, target: null, angle: null, atMs: null };
}

/** Measures travel from `point` and eases the displayed heading by the time elapsed since the previous call. */
export function advanceHeading(state: HeadingState, point: MapPoint | null, nowMs: number): void {
  if (point && !state.anchor) {
    state.anchor = point;
  } else if (point && state.anchor) {
    const dx = point.x - state.anchor.x;
    const dz = point.z - state.anchor.z;
    const step = Math.hypot(dx, dz);
    if (step >= HEADING_MIN_STEP_M) {
      if (step < HEADING_JUMP_M) state.target = Math.atan2(dz, dx);
      state.anchor = point;
    }
  }
  if (state.target !== null) {
    if (state.angle === null || state.atMs === null) {
      state.angle = state.target;
    } else {
      // Turn the short way round so crossing ±π never spins the map.
      const delta = Math.atan2(Math.sin(state.target - state.angle), Math.cos(state.target - state.angle));
      state.angle += delta * (1 - Math.exp(-Math.max(0, nowMs - state.atMs) / HEADING_EASE_MS));
    }
  }
  state.atMs = nowMs;
}

/** Rotation (radians, screen y-down) that turns a direction at `angle` to point straight up. */
export function headingUpRotation(angle: number): number {
  return -Math.PI / 2 - angle;
}

export interface TrackWindowTransform {
  scale: number;
  offsetX: number;
  offsetZ: number;
}

/**
 * World-to-canvas transform (`canvas = offset + (world - min) * scale`). Full fits the bounds with padding;
 * proximity centres `proximity.center` and maps the shorter canvas side to twice `radiusM`.
 */
export function trackWindowTransform(
  bounds: { minX: number; maxX: number; minZ: number; maxZ: number },
  width: number,
  height: number,
  padding: number,
  proximity?: { center: MapPoint; radiusM: number } | null,
): TrackWindowTransform {
  if (proximity) {
    const scale = Math.min(width, height) / (proximity.radiusM * 2);
    return {
      scale,
      offsetX: width / 2 - (proximity.center.x - bounds.minX) * scale,
      offsetZ: height / 2 - (proximity.center.z - bounds.minZ) * scale,
    };
  }
  const rangeX = bounds.maxX - bounds.minX || 1;
  const rangeZ = bounds.maxZ - bounds.minZ || 1;
  const scale = Math.min((width - padding * 2) / rangeX, (height - padding * 2) / rangeZ);
  return { scale, offsetX: (width - rangeX * scale) / 2, offsetZ: (height - rangeZ * scale) / 2 };
}

interface TrackGeometry {
  path: string;
  scale: number;
  toCanvas: (point: MapPoint) => { x: number; y: number };
}

function extent(points: readonly MapPoint[], pick: (point: MapPoint) => number): [number, number] {
  return points.reduce<[number, number]>(([lo, hi], p) => [Math.min(lo, pick(p)), Math.max(hi, pick(p))], [Infinity, -Infinity]);
}

/** Fits the outline into width x height, preserving aspect ratio; X is mirrored like the live track map. */
export function buildTrackGeometry(outline: TrackOutline, width: number, height: number, padding = 12): TrackGeometry {
  const [minX, maxX] = extent(outline.points, (p) => p.x);
  const [minZ, maxZ] = extent(outline.points, (p) => p.z);
  const rangeX = maxX - minX || 1;
  const rangeZ = maxZ - minZ || 1;
  const scale = Math.min((width - padding * 2) / rangeX, (height - padding * 2) / rangeZ);
  const offsetX = (width - rangeX * scale) / 2;
  const offsetZ = (height - rangeZ * scale) / 2;
  const toCanvas = (p: MapPoint) => ({ x: offsetX + (maxX - p.x) * scale, y: offsetZ + (p.z - minZ) * scale });
  const commands = outline.points.map((p, index) => {
    const { x, y } = toCanvas(p);
    return `${index === 0 ? "M" : "L"}${x.toFixed(1)} ${y.toFixed(1)}`;
  });
  return { path: commands.join(" ") + (outline.closed ? " Z" : ""), toCanvas, scale };
}

/** Marker position in outline coordinates: the lap fraction projected along the outline. */
export function lapFractionMarker(lapFraction: number | undefined, outline: TrackOutline): MapPoint | null {
  return lapFraction === undefined || !isFiniteNumber(lapFraction) ? null : pointAtLapFraction(outline.points, lapFraction);
}
