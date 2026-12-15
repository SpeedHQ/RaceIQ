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

interface TrackGeometry {
  path: string;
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
  return { path: commands.join(" ") + (outline.closed ? " Z" : ""), toCanvas };
}

/** Marker position in outline coordinates: the lap fraction projected along the outline. */
export function lapFractionMarker(lapFraction: number | undefined, outline: TrackOutline): MapPoint | null {
  return lapFraction === undefined || !isFiniteNumber(lapFraction) ? null : pointAtLapFraction(outline.points, lapFraction);
}
