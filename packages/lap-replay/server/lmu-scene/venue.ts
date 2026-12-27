import type { SceneDecoder } from "../scene-engine/scene-decoder";
import { parseCollisionMesh, type CollisionMesh } from "./cbash";
import { readMasMember } from "./mas";
import { classifySurface, surfaceClassList } from "./surfaces";
import type { LmuLayout } from "./layouts";

export const LMU_CELL_SIZE = 64;
const BASE_TILE_SIZE = 256;
const GROUND_CELL_SIZE = 4;
/** Barriers reach about this far below the ground, in metres. */
const BARRIER_FOOT_DEPTH = 0.5;
const MIN_GROUND_SLOPE = 0.8;

type Bounds = [minX: number, minY: number, minZ: number, maxX: number, maxY: number, maxZ: number];

export interface LmuVenueMesh {
  /** `base`, or the `x,z` detail cell it belongs to. */
  cell: string;
  positions: Float32Array;
  indices: Uint16Array | Uint32Array;
  groups: { material: number; start: number; count: number; kerb?: true }[];
  bounds: Bounds;
}

export interface LmuVenue {
  meshes: LmuVenueMesh[];
  roadBounds: Bounds;
}

function emptyBounds(): Bounds {
  return [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
}

function include(bounds: Bounds, x: number, y: number, z: number): void {
  bounds[0] = Math.min(bounds[0], x);
  bounds[1] = Math.min(bounds[1], y);
  bounds[2] = Math.min(bounds[2], z);
  bounds[3] = Math.max(bounds[3], x);
  bounds[4] = Math.max(bounds[4], y);
  bounds[5] = Math.max(bounds[5], z);
}

function cellKey(x: number, z: number, size: number): string {
  return `${Math.floor(x / size)},${Math.floor(z / size)}`;
}

class SurfaceBuilder {
  readonly vertices = new Map<number, number>();
  readonly indices: number[] = [];

  add(corner: number): void {
    let index = this.vertices.get(corner);
    if (index === undefined) this.vertices.set(corner, index = this.vertices.size);
    this.indices.push(index);
  }
}

/** Vertices in the parsed telemetry frame: the game's world frame with Z negated. */
function telemetryPositions(mesh: CollisionMesh): Float32Array {
  const positions = new Float32Array(mesh.vertexCount * 3);
  for (let i = 0; i < mesh.vertexCount; i++) {
    positions[i * 3] = mesh.position(i, 0);
    positions[i * 3 + 1] = mesh.position(i, 1);
    positions[i * 3 + 2] = -mesh.position(i, 2);
  }
  return positions;
}

/** Mean ground height per small cell, from surfaces cars and scenery stand on. */
class GroundHeights {
  private readonly cells = new Map<string, { sum: number; count: number }>();

  add(x: number, y: number, z: number): void {
    const key = cellKey(x, z, GROUND_CELL_SIZE);
    const cell = this.cells.get(key);
    if (cell) { cell.sum += y; cell.count++; }
    else this.cells.set(key, { sum: y, count: 1 });
  }

  at(x: number, z: number): number | undefined {
    const own = this.cells.get(cellKey(x, z, GROUND_CELL_SIZE));
    if (own) return own.sum / own.count;
    let sum = 0, count = 0;
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        const cell = this.cells.get(cellKey(x + dx * GROUND_CELL_SIZE, z + dz * GROUND_CELL_SIZE, GROUND_CELL_SIZE));
        if (cell) { sum += cell.sum; count += cell.count; }
      }
    }
    return count ? sum / count : undefined;
  }
}

function groundSlope(p: Float32Array, a: number, b: number, c: number): number {
  const ux = p[b]! - p[a]!, uy = p[b + 1]! - p[a + 1]!, uz = p[b + 2]! - p[a + 2]!;
  const vx = p[c]! - p[a]!, vy = p[c + 1]! - p[a + 1]!, vz = p[c + 2]! - p[a + 2]!;
  const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
  return Math.abs(ny) / Math.hypot(nx, ny, nz);
}

function groundHeights(mesh: CollisionMesh, positions: Float32Array, classes: Uint8Array): GroundHeights {
  const ground = new GroundHeights();
  for (let t = 0; t < mesh.triangleCount; t++) {
    if (surfaceClassList[classes[mesh.surface(t)]!]!.maxHeight !== undefined) continue;
    const a = mesh.vertex(t, 0) * 3, b = mesh.vertex(t, 1) * 3, c = mesh.vertex(t, 2) * 3;
    if (!(groundSlope(positions, a, b, c) > MIN_GROUND_SLOPE)) continue;
    for (const i of [a, b, c]) ground.add(positions[i]!, positions[i + 1]!, positions[i + 2]!);
    ground.add((positions[a]! + positions[b]! + positions[c]!) / 3, (positions[a + 1]! + positions[b + 1]! + positions[c + 1]!) / 3,
      (positions[a + 2]! + positions[b + 2]! + positions[c + 2]!) / 3);
  }
  return ground;
}

function columnKey(x: number, z: number): string {
  return `${Math.round(x * 10)},${Math.round(z * 10)}`;
}

/**
 * Cut collision-only height: the game extends barriers and walls metres into the air so cars cannot clear them.
 * Where no ground is nearby, a vertical column's own foot stands in for it.
 */
function cutBarriers(mesh: CollisionMesh, positions: Float32Array, classes: Uint8Array): void {
  const limits = new Float32Array(mesh.vertexCount);
  const feet = new Map<string, number>();
  for (let t = 0; t < mesh.triangleCount; t++) {
    const limit = surfaceClassList[classes[mesh.surface(t)]!]!.maxHeight;
    if (limit === undefined) continue;
    for (let corner = 0; corner < 3; corner++) {
      const vertex = mesh.vertex(t, corner), i = vertex * 3;
      limits[vertex] = Math.max(limits[vertex]!, limit);
      const key = columnKey(positions[i]!, positions[i + 2]!);
      feet.set(key, Math.min(feet.get(key) ?? Infinity, positions[i + 1]!));
    }
  }
  const ground = groundHeights(mesh, positions, classes);
  for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
    const limit = limits[vertex]!;
    if (!limit) continue;
    const i = vertex * 3, x = positions[i]!, z = positions[i + 2]!;
    const floor = ground.at(x, z) ?? feet.get(columnKey(x, z))! + BARRIER_FOOT_DEPTH;
    positions[i + 1] = Math.min(positions[i + 1]!, floor + limit);
  }
}

function isDegenerate(p: Float32Array, a: number, b: number, c: number): boolean {
  return Number.isNaN(groundSlope(p, a, b, c));
}

function venueMesh(cell: string, surfaces: Map<number, SurfaceBuilder>, source: Float32Array): LmuVenueMesh {
  let vertexCount = 0, indexCount = 0;
  for (const surface of surfaces.values()) {
    vertexCount += surface.vertices.size;
    indexCount += surface.indices.length;
  }
  const positions = new Float32Array(vertexCount * 3);
  const indices = vertexCount > 65536 ? new Uint32Array(indexCount) : new Uint16Array(indexCount);
  const groups: LmuVenueMesh["groups"] = [];
  const bounds = emptyBounds();
  let vertex = 0, start = 0;
  for (const [material, surface] of surfaces) {
    const first = vertex;
    for (const index of surface.vertices.keys()) {
      const x = source[index * 3]!, y = source[index * 3 + 1]!, z = source[index * 3 + 2]!;
      positions.set([x, y, z], vertex++ * 3);
      include(bounds, x, y, z);
    }
    for (let i = 0; i < surface.indices.length; i++) indices[start + i] = first + surface.indices[i]!;
    groups.push({ material, start, count: surface.indices.length, ...(surfaceClassList[material]!.kerb ? { kerb: true as const } : {}) });
    start += surface.indices.length;
  }
  return { cell, positions, indices, groups, bounds };
}

function triangleCell(positions: Float32Array, a: number, b: number, c: number, road: boolean | undefined): string {
  const x = (positions[a]! + positions[b]! + positions[c]!) / 3, z = (positions[a + 2]! + positions[b + 2]! + positions[c + 2]!) / 3;
  return road ? `base:${cellKey(x, z, BASE_TILE_SIZE)}` : cellKey(x, z, LMU_CELL_SIZE);
}

function surfaceBuilder(cells: Map<string, Map<number, SurfaceBuilder>>, key: string, surfaceClass: number): SurfaceBuilder {
  let surfaces = cells.get(key);
  if (!surfaces) cells.set(key, surfaces = new Map());
  let surface = surfaces.get(surfaceClass);
  if (!surface) surfaces.set(surfaceClass, surface = new SurfaceBuilder());
  return surface;
}

/** Group a collision mesh into streamable meshes: road and kerbs in base tiles, everything else in detail cells. */
export function buildLmuVenue(mesh: CollisionMesh): LmuVenue {
  const classes = Uint8Array.from(mesh.surfaces, surface => classifySurface(surface.material));
  const positions = telemetryPositions(mesh);
  cutBarriers(mesh, positions, classes);
  const roadBounds = emptyBounds();
  const cells = new Map<string, Map<number, SurfaceBuilder>>();
  for (let t = 0; t < mesh.triangleCount; t++) {
    const surfaceClass = classes[mesh.surface(t)]!;
    const { road } = surfaceClassList[surfaceClass]!;
    // The game winds faces clockwise; negating Z mirrors them to counter-clockwise, as the viewer expects.
    const corners = [mesh.vertex(t, 0), mesh.vertex(t, 1), mesh.vertex(t, 2)];
    const [a, b, c] = corners.map(corner => corner * 3) as [number, number, number];
    if (isDegenerate(positions, a, b, c)) continue;
    const surface = surfaceBuilder(cells, triangleCell(positions, a, b, c, road), surfaceClass);
    for (const corner of corners) {
      surface.add(corner);
      if (road) include(roadBounds, positions[corner * 3]!, positions[corner * 3 + 1]!, positions[corner * 3 + 2]!);
    }
  }
  if (!Number.isFinite(roadBounds[0])) throw new Error("Collision mesh has no road surface");
  return { meshes: [...cells].map(([key, surfaces]) => venueMesh(key.startsWith("base:") ? "base" : key, surfaces, positions)), roadBounds };
}

export const lmuVenueDecoder: SceneDecoder<Pick<LmuLayout, "archive" | "collision">, LmuVenue> = {
  decode: ({ archive, collision }) => buildLmuVenue(parseCollisionMesh(readMasMember(archive, collision))),
  transfer: ({ meshes }) => meshes.flatMap(({ positions, indices }) => [positions.buffer as ArrayBuffer, indices.buffer as ArrayBuffer]),
};
