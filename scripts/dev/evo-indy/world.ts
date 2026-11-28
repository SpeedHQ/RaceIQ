import { endianness } from "node:os";
import { meshBounds, type MeshBounds } from "./mesh";

const worldScene = "content/tracks/brands_hatch/brands_hatch.scene";
const indyScene = "content/tracks/brands_hatch/containers/layout_indy.scene";
const meshRoot = "content/tracks/brands_hatch/static_meshes/";
const cellSize = 64;
const littleEndian = endianness() === "LE";

// mesh_65 is the painted concrete section on the Indy racing line.
const indyRoad = /^(?:asph_(?:mid_[124]|new_[156])|layout_indy\/asph_mid_01[5-8]|mesh_65)\.mesh$/;
const baseSurfaces = [
  // Shared root scene contains both layouts. Keep the Indy approach and pit apron.
  /^(?:asph4_(?:[1589]|10)|asph_mid_(?:10|14)|asph_new_2|asph_out|asph_pits(?:_1)?|cracks1|cut_gp_indy)\.mesh$/,
  /^(?:grass(?:_ext(?:_flat)?)?\d*|top(?:_far)?\d*|brd_(?:00[2-5]|1)?_kslayer1|bord_rail(?:00[5-8]|_kslayer1)?|ext_bord_new)\.mesh$/,
  /^(?:curb(?:[-_]grass(?:001)?|-detail001|_bumps|s-ext001|s001|s[6-9])|kerb_hi_[2356]|concrete_(?:box00[12]|green001|green_box)|green_new)\.mesh$/,
  /^(?:sand00[1456]|sand_border(?:00[45])?|smesh_68|whiteline01[146]|yellowline00[12])\.mesh$/,
  // Long barriers span cells; keep them continuous while the driving view moves.
  /^(?:barriers_base_(?:[1-9]|1[01])|layout_indy\/barriers_indy(?:_2)?|fence1_[2-59])\.mesh$/,
];
const localBoundaries = /^(?:box-fence00[1-3]|wall-box001|soft_barrier_[12])\.mesh$/;
const indyDistanceBoards: Readonly<Record<string, RegExp>> = {
  "collidables/dist_1.mesh": /^dist_1 [1789]$/i,
  "collidables/dist_2.mesh": /^dist_2 [178]$/i,
  "collidables/dist_3.mesh": /^dist_3 1$/i,
};

// Scene wire fields: https://github.com/Wackyhcky/EVO2UE/blob/main/FORMAT_NOTES.md#scene--root-trackscene-and-containersscene
function* fields(data: Buffer, wireType: number, ...wanted: number[]): Generator<[number, Buffer]> {
  let offset = 0;
  const advance = (length: number) => {
    offset += length;
    if (offset > data.length) throw new Error("Truncated EVO scene field");
  };
  const uint32 = () => {
    let value = 0;
    for (let shift = 0; shift <= 28; shift += 7) {
      const byte = data[offset]!;
      advance(1);
      if (shift === 28 && byte > 15) break;
      value |= (byte & 127) << shift;
      if (byte < 128) return value >>> 0;
    }
    throw new Error("Invalid EVO scene uint32");
  };
  while (offset < data.length) {
    const tag = uint32();
    if (tag < 8) throw new Error("Invalid EVO scene tag");
    let start = offset;
    switch (tag & 7) {
      case 0: {
        let byte: number;
        do {
          byte = data[offset]!;
          advance(1);
          if (offset - start === 10 && byte > 1) throw new Error("Invalid EVO scene varint");
        } while (byte >= 128);
        break;
      }
      case 1: advance(8); break;
      case 2: {
        const length = uint32();
        start = offset;
        advance(length);
        break;
      }
      case 5: advance(4); break;
      default: throw new Error(`Unsupported EVO scene wire type ${tag & 7}`);
    }
    const field = tag >>> 3;
    if ((tag & 7) === wireType && wanted.includes(field)) yield [field, data.subarray(start, offset)];
  }
}

function block(data: Buffer, field: number): Buffer | undefined {
  for (const [, value] of fields(data, 2, field)) return value;
}

type Vec3 = [number, number, number];
const zero: Vec3 = [0, 0, 0];
const unit: Vec3 = [1, 1, 1];
type Matrix = Float64Array;
const identity = new Float64Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);

function matrix(out: Matrix, x: number, y: number, z: number, rx: number, ry: number, rz: number, kx: number, ky: number, kz: number) {
  const rad = Math.PI / 180;
  const cx = Math.cos(rx * rad), sx = Math.sin(rx * rad);
  const cy = Math.cos(ry * rad), sy = Math.sin(ry * rad);
  const cz = Math.cos(rz * rad), sz = Math.sin(rz * rad);
  // EVO uses Y-up, right-handed world coordinates. Apply X, then Y, then Z.
  out[0] = cz * cy * kx; out[1] = sz * cy * kx; out[2] = -sy * kx; out[3] = 0;
  out[4] = (cz * sy * sx - sz * cx) * ky; out[5] = (sz * sy * sx + cz * cx) * ky; out[6] = cy * sx * ky; out[7] = 0;
  out[8] = (cz * sy * cx + sz * sx) * kz; out[9] = (sz * sy * cx - cz * sx) * kz; out[10] = cy * cx * kz; out[11] = 0;
  out[12] = x; out[13] = y; out[14] = z; out[15] = 1;
}

function transform(data: Buffer | undefined): Matrix {
  if (!data) return identity;
  let position = zero, rotation = zero, scale = unit;
  for (const [field, xyz] of fields(data, 2, 1, 2, 3)) {
    const vector: Vec3 = field === 3 ? [1, 1, 1] : [0, 0, 0];
    for (const [axis, value] of fields(xyz, 5, 1, 2, 3)) vector[axis - 1] = value.readFloatLE();
    if (field === 1) position = vector;
    if (field === 2) rotation = vector;
    if (field === 3) scale = vector;
  }
  if (position.every(value => value === 0) && rotation.every(value => value === 0) && scale.every(value => value === 1)) return identity;
  const result = new Float64Array(16);
  matrix(result, ...position, ...rotation, ...scale);
  return result;
}

function multiply(result: Matrix, parent: Matrix, local: Matrix) {
  for (let col = 0; col < 16; col += 4) {
    for (let row = 0; row < 3; row++) {
      result[col + row] = parent[row]! * local[col]! + parent[row + 4]! * local[col + 1]! +
        parent[row + 8]! * local[col + 2]! + parent[row + 12]! * local[col + 3]!;
    }
  }
  result[3] = result[7] = result[11] = 0;
  result[15] = 1;
}

function compose(parent: Matrix, local: Matrix): Matrix {
  if (parent === identity) return local;
  if (local === identity) return parent;
  const result = new Float64Array(16);
  multiply(result, parent, local);
  return result;
}

function worldBounds(local: MeshBounds, m: Matrix, bounds: MeshBounds): MeshBounds {
  if (m === identity) return local;
  const [minX, minY, minZ, maxX, maxY, maxZ] = local;
  const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2, cz = (minZ + maxZ) / 2;
  const ex = (maxX - minX) / 2, ey = (maxY - minY) / 2, ez = (maxZ - minZ) / 2;
  for (let axis = 0; axis < 3; axis++) {
    // Use the same float32 transform the viewer receives.
    const x = Math.fround(m[axis]!), y = Math.fround(m[axis + 4]!), z = Math.fround(m[axis + 8]!);
    const center = x * cx + y * cy + z * cz + Math.fround(m[axis + 12]!);
    const extent = Math.abs(x) * ex + Math.abs(y) * ey + Math.abs(z) * ez;
    bounds[axis] = center - extent;
    bounds[axis + 3] = center + extent;
  }
  return bounds;
}

function emptyBounds(): MeshBounds {
  return [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
}

function includeBounds(bounds: MeshBounds, other: MeshBounds) {
  for (let axis = 0; axis < 3; axis++) {
    bounds[axis] = Math.min(bounds[axis]!, other[axis]!);
    bounds[axis + 3] = Math.max(bounds[axis + 3]!, other[axis + 3]!);
  }
}

function isCollisionOnly(component: Buffer): boolean {
  for (const [, value] of fields(component, 0, 3)) return value[0] !== 0;
  return false;
}

type Cell = { bounds: MeshBounds; batches: Map<number, Matrix[]> };
type IndexedMesh = { id: number; bounds?: MeshBounds };

export function indexVenue(read: (path: string) => Buffer) {
  const paths: string[] = [];
  const meshes = new Map<string, IndexedMesh>();
  const base: Cell = { bounds: emptyBounds(), batches: new Map() };
  const cellsById = new Map([["base", base]]);
  const roadBounds = emptyBounds();
  const placementBounds = emptyBounds();
  let placements = 0;
  let foundIndy = false;

  function place(path: string, matrix: Matrix, isBase: boolean, isRoad: boolean) {
    let mesh = meshes.get(path);
    if (!mesh) {
      mesh = { id: paths.length };
      paths.push(path);
      meshes.set(path, mesh);
    }
    let cell = base;
    if (isRoad || !isBase) {
      try {
        mesh.bounds ??= meshBounds(read(path));
      } catch (error) {
        throw new Error(`Cannot index EVO mesh bounds: ${path}`, { cause: error });
      }
      const bounds = worldBounds(mesh.bounds, matrix, placementBounds);
      if (!bounds.every(Number.isFinite)) throw new Error(`Invalid EVO placement bounds: ${path}`);
      if (isRoad) includeBounds(roadBounds, bounds);
      if (!isBase) {
        const [minX, , minZ, maxX, , maxZ] = bounds;
        const id = `${Math.floor((minX + maxX) / (2 * cellSize))},${Math.floor((minZ + maxZ) / (2 * cellSize))}`;
        let detail = cellsById.get(id);
        if (!detail) cellsById.set(id, detail = { bounds: emptyBounds(), batches: new Map() });
        cell = detail;
        includeBounds(cell.bounds, bounds);
      }
    }
    let batch = cell.batches.get(mesh.id);
    if (!batch) cell.batches.set(mesh.id, batch = []);
    batch.push(matrix);
    placements++;
  }

  function walk(scene: string, parent: Matrix) {
    for (const [, object] of fields(read(scene), 2, 2)) {
      const components = block(object, 50);
      if (!components) continue;
      for (const [kind, component] of fields(components, 2, 100, 121)) {
        const path = block(component, 1)?.toString().replaceAll("\\", "/").replace(/^\/+/, "").toLowerCase();
        if (!path) continue;
        if (kind === 121) {
          if (scene === worldScene && path === indyScene) {
            if (foundIndy) throw new Error("Duplicate Brands Hatch Indy layout");
            foundIndy = true;
            walk(path, compose(parent, transform(block(object, 4))));
          }
          continue;
        }
        if (!path.startsWith(meshRoot)) continue;
        const relative = path.slice(meshRoot.length);
        const isRoad = indyRoad.test(relative);
        const isBoard = relative === "collidables/brake_main.mesh" ||
          relative === "collidables/brake_polel.mesh" ||
          indyDistanceBoards[relative]?.test(block(object, 1)?.toString() ?? "") === true;
        const isBase = isRoad || isBoard || baseSurfaces.some(pattern => pattern.test(relative));
        if ((!isBase && !localBoundaries.test(relative)) || isCollisionOnly(component)) continue;
        place(path, compose(parent, transform(block(object, 4))), isBase, isRoad);
      }
    }
  }

  walk(worldScene, identity);
  if (!foundIndy || !roadBounds.every(Number.isFinite)) throw new Error("Brands Hatch world is missing its Indy driving surface");

  const cells = new Map<string, Uint8Array<ArrayBuffer>>();
  const cellBounds: Record<string, MeshBounds> = {};
  for (const [id, cell] of cellsById) {
    let words = 0;
    for (const batch of cell.batches.values()) words += 2 + batch.length * 16;
    const bytes = new Uint8Array(words * 4);
    const view = new DataView(bytes.buffer);
    const floats = littleEndian ? new Float32Array(bytes.buffer) : undefined;
    let offset = 0;
    for (const [mesh, batch] of cell.batches) {
      view.setUint32(offset++ * 4, mesh, true);
      view.setUint32(offset++ * 4, batch.length, true);
      for (const matrix of batch) {
        if (floats) floats.set(matrix, offset);
        else for (let i = 0; i < 16; i++) view.setFloat32((offset + i) * 4, matrix[i]!, true);
        offset += 16;
      }
    }
    cells.set(id, bytes);
    if (cell !== base) cellBounds[id] = cell.bounds;
  }
  return { cellSize, cells, cellBounds, paths, placements, roadBounds };
}
