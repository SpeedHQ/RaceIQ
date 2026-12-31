import { SLIP_ANGLE_PEAK_RAD } from "@raceiq/analysis-core/racing/analysis/laps/physics/vehicle";
import type { GameId } from "@raceiq/shared/games/ids";
import * as THREE from "three";
import { operatingRangeColor } from "./colors";
import { resolveCssColor } from "./rendering/css-values";
import { tireStateFromUtilization } from "./vehicle-dynamics";
import type { CarModelEnrichment } from "./model-types";

/** Shared Analyse/Spectate perspective and CSS-pixel line proportions. */
export const SCENE_PRESENTATION = {
  fov: 50,
  trackWidth: 3,
  trackOpacity: 0.6,
  inputWidth: 6,
  inputOpacity: 0.9,
} as const;

// ── Geometry ──────────────────────────────────────────────────────────

/**
 * Pre-rotated wheel geometries — baked orientation, no runtime Euler nesting.
 * rotateX(PI/2) stands geometries upright: axis Y → Z (car lateral axle).
 */
export function makeWheelGeometries(radius: number, width: number) {
  const rimRadius = radius * 0.67;
  const tire = new THREE.CylinderGeometry(radius, radius, width, 16, 1, true);
  tire.rotateX(Math.PI / 2);
  const bandGap = width * 0.02;
  const bandWidth = width / 3 - bandGap;
  const surfaceBands = [-width / 3, 0, width / 3].map((offset) => {
    const geometry = new THREE.CylinderGeometry(radius, radius, bandWidth, 16, 1, true);
    geometry.rotateX(Math.PI / 2);
    geometry.translate(0, 0, offset);
    return geometry;
  }) as [THREE.CylinderGeometry, THREE.CylinderGeometry, THREE.CylinderGeometry];
  const carcass = new THREE.CylinderGeometry(radius * 0.84, radius * 0.84, width * 0.92, 16, 1, true);
  carcass.rotateX(Math.PI / 2);
  const core = new THREE.CylinderGeometry(radius * 0.75, radius * 0.75, width * 0.84, 16, 1, true);
  core.rotateX(Math.PI / 2);
  const rim = new THREE.CylinderGeometry(rimRadius, rimRadius, width * 0.8, 8, 1, true);
  rim.rotateX(Math.PI / 2);
  return { tire, surfaceBands, carcass, core, rim };
}

const TREAD_MARKS = 5;
/** Evenly spaced solid strips across the tread, so a turning wheel reads from a distance. */
export function makeTreadMarkGeometries(radius: number, width: number): THREE.BufferGeometry[] {
  return Array.from({ length: TREAD_MARKS }, (_, index) => {
    const mark = new THREE.CylinderGeometry(radius * 1.01, radius * 1.01, width, 2, 1, true, index * Math.PI * 2 / TREAD_MARKS, 0.2);
    mark.rotateX(Math.PI / 2);
    return mark;
  });
}

/** Canonical right-positive steering angle in radians. */
export function steeringAngleRadians(input: number, steering: { id: GameId; steeringCenter: number; steeringRange: number }): number {
  const { steeringCenter, steeringRange } = steering;
  if (!Number.isFinite(input) || !Number.isFinite(steeringCenter) || !Number.isFinite(steeringRange) || steeringRange <= 0) return 0;
  const normalized = (input - steeringCenter) / (steeringRange / 2);
  return Math.max(-0.35, Math.min(0.35, normalized * 0.35));
}

/** Three.js rotates local +X toward -Z for positive Y rotation.
 * Cars use +X forward and +Z right, so right-positive steering needs negative Y rotation.
 */
export function steeringWheelYaw(input: number, steering: { id: GameId; steeringCenter: number; steeringRange: number }): number {
  return -steeringAngleRadians(input, steering);
}

/** Top-down wheel yaw in clockwise-positive degrees (right-positive steer turns the wheel clockwise on screen). */
export function steeringTopDownDegrees(input: number, steering: { id: GameId; steeringCenter: number; steeringRange: number }): number {
  const { steeringCenter, steeringRange } = steering;
  if (!Number.isFinite(input) || !Number.isFinite(steeringCenter) || !Number.isFinite(steeringRange) || steeringRange <= 0) return 0;
  const normalized = (input - steeringCenter) / (steeringRange / 2);
  return (Math.max(-0.35, Math.min(0.35, normalized * 0.35)) * 180) / Math.PI;
}

/** Use measured wheel speed when supported; otherwise derive visual rolling from v = ωr. */
export function visualWheelRotationSpeed(measuredRadS: unknown, speedMps: number, radiusM: number, measurementAvailable: boolean): number {
  if (measurementAvailable && typeof measuredRadS === "number" && Number.isFinite(measuredRadS)) return measuredRadS;
  if (!Number.isFinite(speedMps) || !Number.isFinite(radiusM) || radiusM <= 0) return 0;
  return speedMps / radiusM;
}

// ── Color helpers ─────────────────────────────────────────────────────

const threeColorCache = new Map<string, THREE.Color>();

/** Resolve CSS-owned colors once at the Three.js renderer boundary. */
export function threeColor(color: string): THREE.Color {
  const resolved = resolveCssColor(color);
  if (resolved.includes("var(") || resolved.includes("color-mix(")) return new THREE.Color();

  const cached = threeColorCache.get(resolved);
  if (cached) return cached;

  const value = new THREE.Color(resolved);
  threeColorCache.set(resolved, value);
  return value;
}

export const THREE_COLORS = {
  get appBg() {
    return threeColor("var(--app-bg)");
  },
  get appText() {
    return threeColor("var(--app-text)");
  },
  get appTextDim() {
    return threeColor("var(--app-text-dim)");
  },
  get appSurfaceAlt() {
    return threeColor("var(--app-surface-alt)");
  },
  get appBorder() {
    return threeColor("var(--app-border)");
  },
  get appAccent() {
    return threeColor("var(--app-accent)");
  },
  get wireframeStructure() {
    return threeColor("var(--wireframe-structure)");
  },
  get wireframeAlert() {
    return threeColor("var(--wireframe-alert)");
  },
  get dimensionSecondary() {
    return threeColor("var(--dimension-secondary)");
  },
  get surfaceContact() {
    return threeColor("var(--surface-curb)");
  },
  get surfaceWet() {
    return threeColor("var(--surface-wet)");
  },
  get trackCurbLeft() {
    return threeColor("var(--track-curb-left)");
  },
  get trackCurbRight() {
    return threeColor("var(--track-curb-right)");
  },
  get trackRacingLine() {
    return threeColor("var(--track-racing-line)");
  },
  get loadDistribution() {
    return threeColor("var(--load-distribution)");
  },
} as const;

/** Resolve lateral slip as fraction of peak grip without conflating normalized signals with radians. */
export function resolveTrailLateralUtilization(frame: { values: Record<string, unknown> }, wheelIndex: number): number {
  const physicalAngles = frame.values["tires.tire-slip-angle"];
  const physicalAngle = Array.isArray(physicalAngles) ? physicalAngles[wheelIndex] : undefined;
  if (typeof physicalAngle === "number" && Number.isFinite(physicalAngle)) {
    return Math.abs(physicalAngle) / SLIP_ANGLE_PEAK_RAD;
  }

  const normalizedAngles = frame.values["tires.normalized-tire-slip-angle"];
  const normalizedAngle = Array.isArray(normalizedAngles) ? normalizedAngles[wheelIndex] : undefined;
  return typeof normalizedAngle === "number" && Number.isFinite(normalizedAngle) ? Math.abs(normalizedAngle) : 0;
}

/** Returns a cached THREE.Color driven by tireStateFromUtilization() — single source of truth. */
export function trailColorFromState(wheelStateLabel: string, slipRatio: number, lateralUtilization: number): THREE.Color {
  return threeColor(tireStateFromUtilization(wheelStateLabel, slipRatio, lateralUtilization).color);
}

export function suspensionColor(suspTravel: number, thresholds: readonly number[]): string {
  return operatingRangeColor(suspTravel * 100, thresholds);
}

// ── Geometry filtering ────────────────────────────────────────────────

export const DIST_AHEAD = 80; // meters ahead of car
const DIST_BEHIND = 20; // meters behind car
const DIST_LATERAL = 30; // meters to the side

/**
 * Filter world-space points by directional distance from car — shows more
 * track ahead than behind, based on car's forward direction.
 */
export function filterByDistance(
  pts: { x: number; z: number }[],
  cx: number,
  cz: number,
  yaw: number,
  y: number,
  ahead = DIST_AHEAD,
  behind = DIST_BEHIND,
  lateral = DIST_LATERAL,
): [number, number, number][][] {
  const s = Math.sin(yaw);
  const c = Math.cos(yaw);
  const segments: [number, number, number][][] = [];
  let current: [number, number, number][] = [];

  if (!Array.isArray(pts)) return [];
  for (const p of pts) {
    const dx = p.x - cx;
    const dz = p.z - cz;
    // Transform to car-local: forward/lateral
    const localFwd = dx * s + dz * c;
    const localLat = dx * c - dz * s;
    const dist2 = dx * dx + dz * dz;
    const maxDist = ahead * ahead; // cap total straight-line distance
    const inRange = dist2 <= maxDist && localFwd >= -behind && localFwd <= ahead && Math.abs(localLat) <= lateral;
    if (inRange) {
      current.push([localFwd, y, localLat]);
    } else if (current.length > 1) {
      segments.push(current);
      current = [];
    } else {
      current = [];
    }
  }
  if (current.length > 1) segments.push(current);
  return segments;
}

export interface FilteredTrackSegment {
  sourceStartIndex: number;
  points: [number, number, number][];
}

// ── Pre-allocated wall geometry ──────────────────────────────────────
// Used by TrackBoundaryEdges to avoid creating a new BufferGeometry +
// Float32Array every cursor move. Allocate once per wall with a
// generous max-vertex capacity, mutate the position / index buffers in
// place on update, and use setDrawRange to tell Three.js how many
// triangles are live.

// 4096 vertices × 3 floats × 4 bytes = 48 KB per wall.
// Realistic usage for a 100 m × 60 m window with 2 m point spacing is
// well under 200 vertices — 10×+ overhead for safety.
const MAX_WALL_VERTICES = 4096;
const MAX_WALL_INDICES = MAX_WALL_VERTICES * 3;

/**
 * Allocate a BufferGeometry with pre-sized position + index buffers for
 * an extruded wall. Callers should dispose it on unmount.
 */
export function createWallGeometry(): THREE.BufferGeometry {
  const geom = new THREE.BufferGeometry();
  geom.setAttribute("position", new THREE.BufferAttribute(new Float32Array(MAX_WALL_VERTICES * 3), 3));
  geom.setIndex(new THREE.BufferAttribute(new Uint16Array(MAX_WALL_INDICES), 1));
  // Start empty — updateWallGeometry will bump drawRange as segments arrive.
  geom.setDrawRange(0, 0);
  return geom;
}

/**
 * Fill a pre-allocated wall BufferGeometry's buffers in place from a
 * list of ground-plane segments. Each segment is extruded upward by
 * `wallHeight`. Marks the buffers dirty and updates the draw range.
 */
export function updateWallGeometry(geom: THREE.BufferGeometry, segments: ReadonlyArray<FilteredTrackSegment>, wallHeight: number): void {
  const positions = geom.attributes.position.array as Float32Array;
  const indexAttr = geom.index;
  if (!indexAttr) return;
  const indices = indexAttr.array as Uint16Array;

  let vPtr = 0;
  let iPtr = 0;
  let vertexOffset = 0;

  for (const { points: seg } of segments) {
    if (seg.length < 2) continue;
    // Ensure we don't overflow the pre-allocated buffers. If a track
    // ever has more wall geometry in the window than we planned for,
    // drop the remainder — better than a GPU buffer overrun.
    const vertsNeeded = seg.length * 2;
    const indicesNeeded = (seg.length - 1) * 6;
    if (vPtr + vertsNeeded * 3 > positions.length) break;
    if (iPtr + indicesNeeded > indices.length) break;

    for (const pt of seg) {
      positions[vPtr++] = pt[0];
      positions[vPtr++] = pt[1];
      positions[vPtr++] = pt[2];
      positions[vPtr++] = pt[0];
      positions[vPtr++] = pt[1] + wallHeight;
      positions[vPtr++] = pt[2];
    }
    for (let i = 0; i < seg.length - 1; i++) {
      const b = vertexOffset + i * 2;
      indices[iPtr++] = b;
      indices[iPtr++] = b + 1;
      indices[iPtr++] = b + 2;
      indices[iPtr++] = b + 1;
      indices[iPtr++] = b + 3;
      indices[iPtr++] = b + 2;
    }
    vertexOffset += seg.length * 2;
  }

  geom.attributes.position.needsUpdate = true;
  indexAttr.needsUpdate = true;
  geom.setDrawRange(0, iPtr);
  // Recompute bounds so frustum culling works correctly; cheap for our sizes.
  geom.computeBoundingSphere();
}

// ── Chunk-AABB spatial index ─────────────────────────────────────────
// Splits the point list into sequential chunks and records each chunk's
// world-space AABB. The render-time filter can then skip whole chunks
// whose AABB doesn't overlap the query window, bringing cost from O(n)
// to roughly O(k) where k is the number of points actually near the car.
// Chunk ordering is preserved so the original segment-stitching logic
// still works unchanged.

interface TrackChunk {
  start: number; // inclusive index into pts
  end: number; // exclusive
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

interface TrackPoint3D { x: number; z: number; y?: number }
export interface TrackIndex {
  pts: ReadonlyArray<TrackPoint3D>;
  chunks: ReadonlyArray<TrackChunk>;
}

/**
 * Build a chunk-AABB index over a point list. One-time O(n) cost per
 * outline load — the result is stable as long as `pts` is stable, so
 * callers should wrap in `useMemo([pts])`.
 *
 * `chunkSize` trades off pre-filter test count (more chunks = more AABB
 * tests) against per-chunk wasted work when a chunk passes (bigger chunks
 * = more points scanned inside). 64 is a good default for track-scale
 * data sampled every few meters.
 */
export function buildTrackIndex(pts: ReadonlyArray<TrackPoint3D>, chunkSize = 64): TrackIndex {
  const chunks: TrackChunk[] = [];
  if (!Array.isArray(pts) || pts.length === 0) return { pts, chunks };
  const size = Math.max(1, chunkSize);
  for (let start = 0; start < pts.length; start += size) {
    const end = Math.min(start + size, pts.length);
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (let i = start; i < end; i++) {
      const p = pts[i];
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.z < minZ) minZ = p.z;
      if (p.z > maxZ) maxZ = p.z;
    }
    chunks.push({ start, end, minX, maxX, minZ, maxZ });
  }
  return { pts, chunks };
}

/**
 * Filter world-space points by directional distance from car, using a
 * pre-built `TrackIndex` to skip chunks that can't possibly overlap the
 * query window. Output is identical to `filterByDistance` for the same
 * input points and parameters.
 *
 * The chunk pre-filter uses a loose world-space square around the car
 * (invariant of yaw, since chunks are fixed), then falls through to the
 * exact rotated-window check per point.
 */
export function filterByDistanceIndexed(index: TrackIndex, cx: number, cz: number, yaw: number, y: number, ahead = DIST_AHEAD, behind = DIST_BEHIND, lateral = DIST_LATERAL, referenceY = 0): FilteredTrackSegment[] {
  const pts = index.pts;
  if (!Array.isArray(pts) || pts.length === 0) return [];

  // Loose world-space query AABB: the rotated car-local window fits inside
  // a square of radius max(ahead, behind) + lateral (+small margin).
  const r = Math.max(ahead, behind) + lateral;
  const qMinX = cx - r;
  const qMaxX = cx + r;
  const qMinZ = cz - r;
  const qMaxZ = cz + r;

  const s = Math.sin(yaw);
  const c = Math.cos(yaw);
  const maxDist = ahead * ahead;
  const segments: FilteredTrackSegment[] = [];
  let current: [number, number, number][] = [];
  let currentStartIndex = -1;

  for (const chunk of index.chunks) {
    // Skip entire chunk if its AABB doesn't overlap the query window.
    // A skipped chunk is equivalent to a run of out-of-range points, so
    // any open segment must be closed here (mirroring the per-point
    // "else" branches below).
    if (chunk.maxX < qMinX || chunk.minX > qMaxX || chunk.maxZ < qMinZ || chunk.minZ > qMaxZ) {
      if (current.length > 1) segments.push({ sourceStartIndex: currentStartIndex, points: current });
      current = [];
      currentStartIndex = -1;
      continue;
    }

    for (let i = chunk.start; i < chunk.end; i++) {
      const p = pts[i];
      const dx = p.x - cx;
      const dz = p.z - cz;
      const localFwd = dx * s + dz * c;
      const localLat = dx * c - dz * s;
      const dist2 = dx * dx + dz * dz;
      const inRange = dist2 <= maxDist && localFwd >= -behind && localFwd <= ahead && Math.abs(localLat) <= lateral;
      if (inRange) {
        if (current.length === 0) currentStartIndex = i;
        current.push([localFwd, y + (p.y === undefined ? 0 : p.y - referenceY), localLat]);
      } else if (current.length > 1) {
        segments.push({ sourceStartIndex: currentStartIndex, points: current });
        current = [];
        currentStartIndex = -1;
      } else {
        current = [];
        currentStartIndex = -1;
      }
    }
  }
  if (current.length > 1) segments.push({ sourceStartIndex: currentStartIndex, points: current });
  return segments;
}


export function getWheelOffsets(m: CarModelEnrichment): [number, number][] {
  return [
    [m.halfWheelbase, -m.halfFrontTrack], // FL
    [m.halfWheelbase, m.halfFrontTrack], // FR
    [-m.halfWheelbase, -m.halfRearTrack], // RL
    [-m.halfWheelbase, m.halfRearTrack], // RR
  ];
}
