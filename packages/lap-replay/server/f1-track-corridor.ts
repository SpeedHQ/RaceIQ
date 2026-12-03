import type { F1SceneMesh } from "./f1-scene-geometry.js";

const cellSize = 32;
const sceneRings = 3;
// Guard rasterization against corrupt coordinates spanning over a hundred kilometers.
const maxRoadRowSpan = 4096;

type CellSpan = { min: number; max: number };
type Grid = Map<number, CellSpan[]>;

function addSpan(grid: Grid, row: number, min: number, max: number) {
  let spans = grid.get(row);
  if (!spans) grid.set(row, spans = []);
  const last = spans[spans.length - 1];
  if (last && min >= last.min && min <= last.max + 1) last.max = Math.max(last.max, max);
  else spans.push({ min, max });
}

function mergeSpans(grid: Grid) {
  for (const spans of grid.values()) {
    spans.sort((a, b) => a.min - b.min);
    let count = 0;
    for (const span of spans) {
      const last = spans[count - 1];
      if (last && span.min <= last.max + 1) last.max = Math.max(last.max, span.max);
      else spans[count++] = span;
    }
    spans.length = count;
  }
}

function grow(grid: Grid, rings: number): Grid {
  const grown: Grid = new Map();
  for (const [row, spans] of grid) {
    for (let z = row - rings; z <= row + rings; z++) {
      for (const { min, max } of spans) addSpan(grown, z, min - rings, max + rings);
    }
  }
  mergeSpans(grown);
  return grown;
}

function firstSpan(spans: CellSpan[] | undefined, x: number): CellSpan | undefined {
  if (!spans) return undefined;
  let lo = 0;
  let hi = spans.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (spans[mid]!.max < x) lo = mid + 1;
    else hi = mid;
  }
  return spans[lo];
}

// Reused per mesh. Rasterize the XZ projection, including vertical faces that project to a line.
class TriangleCells {
  private readonly x = new Float64Array(3);
  private readonly z = new Float64Array(3);
  minX = 0;
  minZ = 0;
  maxX = 0;
  maxZ = 0;
  left = 0;
  right = 0;

  constructor(private readonly mesh: F1SceneMesh) {}

  read(start: number) {
    const { x, z, mesh: { positions, indices } } = this;
    for (let i = 0; i < 3; i++) {
      const vertex = indices[start + i]! * 3;
      x[i] = positions[vertex]! / cellSize;
      z[i] = positions[vertex + 2]! / cellSize;
    }
    this.minX = Math.floor(Math.min(x[0]!, x[1]!, x[2]!));
    this.maxX = Math.floor(Math.max(x[0]!, x[1]!, x[2]!));
    this.minZ = Math.floor(Math.min(z[0]!, z[1]!, z[2]!));
    this.maxZ = Math.floor(Math.max(z[0]!, z[1]!, z[2]!));
  }

  inRow(row: number) {
    if (this.minZ === this.maxZ || this.minX === this.maxX) {
      this.left = this.minX;
      this.right = this.maxX;
      return;
    }
    let left = Infinity;
    let right = -Infinity;
    // Each strip intersects the triangle in a convex polygon. Its X extrema lie on the edges.
    for (let i = 0, j = 2; i < 3; j = i++) {
      const za = this.z[j]!;
      const zb = this.z[i]!;
      const lo = Math.max(row, Math.min(za, zb));
      const hi = Math.min(row + 1, Math.max(za, zb));
      if (lo > hi) continue;
      const xa = this.x[j]!;
      const xb = this.x[i]!;
      const a = za === zb ? xa : xa + (xb - xa) * ((lo - za) / (zb - za));
      const b = za === zb ? xb : xa + (xb - xa) * ((hi - za) / (zb - za));
      left = Math.min(left, a, b);
      right = Math.max(right, a, b);
    }
    this.left = Math.floor(left);
    this.right = Math.floor(right);
  }
}

export class F1TrackCorridor {
  private readonly scene: Grid;
  private readonly padded: Grid;
  private readonly rows: number[];

  constructor(meshes: readonly F1SceneMesh[]) {
    const road: Grid = new Map();
    for (const mesh of meshes) {
      if (mesh.kind !== "road") continue;
      const triangle = new TriangleCells(mesh);
      for (let start = 0; start < mesh.indices.length; start += 3) {
        triangle.read(start);
        if (!Number.isSafeInteger(triangle.minX - sceneRings - 1) || !Number.isSafeInteger(triangle.maxX + sceneRings + 1)
          || !Number.isSafeInteger(triangle.minZ - sceneRings - 1) || !Number.isSafeInteger(triangle.maxZ + sceneRings + 1)
          || triangle.maxZ - triangle.minZ > maxRoadRowSpan) {
          throw new Error(`Invalid F1 road triangle extent: ${mesh.name}`);
        }
        for (let row = triangle.minZ; row <= triangle.maxZ; row++) {
          triangle.inRow(row);
          addSpan(road, row, triangle.left, triangle.right);
        }
      }
    }
    mergeSpans(road);
    this.scene = grow(road, sceneRings);
    this.padded = grow(this.scene, 1);
    this.rows = [...this.scene.keys()].sort((a, b) => a - b);
  }

  intersects(minX: number, minZ: number, maxX: number, maxZ: number): boolean {
    if (!(minX <= maxX && minZ <= maxZ)) return false;
    const left = Math.floor(minX / cellSize);
    const right = Math.floor(maxX / cellSize);
    const near = Math.floor(minZ / cellSize);
    const far = Math.floor(maxZ / cellSize);
    if (near === far) {
      const hit = firstSpan(this.scene.get(near), left);
      return hit !== undefined && hit.min <= right;
    }

    // Walk only occupied rows, regardless of how large the query bounds are.
    let lo = 0;
    let hi = this.rows.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (this.rows[mid]! < near) lo = mid + 1;
      else hi = mid;
    }
    for (let i = lo; i < this.rows.length && this.rows[i]! <= far; i++) {
      const hit = firstSpan(this.scene.get(this.rows[i]!), left);
      if (hit && hit.min <= right) return true;
    }
    return false;
  }

  private retains(triangle: TriangleCells): boolean {
    if (triangle.minX === triangle.maxX && triangle.minZ === triangle.maxZ) {
      const hit = firstSpan(this.scene.get(triangle.minZ), triangle.minX);
      return hit !== undefined && hit.min <= triangle.maxX;
    }

    // Keep local faces intact at the edge, but reject faces that reach farther than one extra cell.
    let touches = false;
    for (let row = triangle.minZ; row <= triangle.maxZ; row++) {
      const padded = this.padded.get(row);
      if (!padded) return false;
      triangle.inRow(row);
      const allowed = firstSpan(padded, triangle.left);
      if (!allowed || allowed.min > triangle.left || allowed.max < triangle.right) return false;
      if (!touches) {
        const hit = firstSpan(this.scene.get(row), triangle.left);
        touches = hit !== undefined && hit.min <= triangle.right;
      }
    }
    return touches;
  }

  trim(mesh: F1SceneMesh): F1SceneMesh | undefined {
    if (mesh.kind === "road" || mesh.kind === "kerb") return mesh;
    const { indices, positions, uvs, groups } = mesh;
    const triangle = new TriangleCells(mesh);
    let firstRemoved = -1;
    let selected: Uint8Array | undefined;
    let kept = 0;
    for (let start = 0; start < indices.length; start += 3) {
      triangle.read(start);
      if (this.retains(triangle)) {
        kept += 3;
        if (firstRemoved >= 0) {
          selected ??= new Uint8Array((indices.length - firstRemoved) / 3);
          selected[(start - firstRemoved) / 3] = 1;
        }
      } else if (firstRemoved < 0) firstRemoved = start;
    }
    if (!kept) return undefined;
    if (firstRemoved < 0) return mesh;

    const compactIndices = new Uint32Array(kept);
    const compactGroups: NonNullable<F1SceneMesh["groups"]> = [];
    const remap = new Uint32Array(positions.length / 3);
    let vertices = 0;
    let corner = 0;
    let groupIndex = 0;
    let writtenGroup = -1;
    let group = groups?.[0];
    for (let start = 0; start < indices.length; start += 3) {
      if (start >= firstRemoved && !selected?.[(start - firstRemoved) / 3]) continue;
      while (group && start >= group.start + group.count) group = groups?.[++groupIndex];
      if (group && start >= group.start) {
        if (writtenGroup !== groupIndex) {
          compactGroups.push({ start: corner, count: 3, material: group.material });
          writtenGroup = groupIndex;
        } else compactGroups[compactGroups.length - 1]!.count += 3;
      }
      for (let i = start; i < start + 3; i++) {
        const vertex = indices[i]!;
        compactIndices[corner++] = (remap[vertex] || (remap[vertex] = ++vertices)) - 1;
      }
    }
    const compactPositions = new Float32Array(vertices * 3);
    const compactUvs = uvs ? new Float32Array(vertices * 2) : undefined;
    for (let vertex = 0; vertex < remap.length; vertex++) {
      const target = remap[vertex]! - 1;
      if (target < 0) continue;
      for (let axis = 0; axis < 3; axis++) compactPositions[3 * target + axis] = positions[3 * vertex + axis]!;
      if (compactUvs && uvs) {
        compactUvs[2 * target] = uvs[2 * vertex]!;
        compactUvs[2 * target + 1] = uvs[2 * vertex + 1]!;
      }
    }
    return { ...mesh, indices: compactIndices, positions: compactPositions, uvs: compactUvs, groups: compactGroups.length ? compactGroups : undefined };
  }
}
