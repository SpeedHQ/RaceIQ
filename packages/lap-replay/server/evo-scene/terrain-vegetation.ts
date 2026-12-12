import { TERRAIN_BLOCK_M, terrainBlocks } from "./ground";
import { decodeMesh } from "./mesh";
import type { Matrix } from "./scene-transform";
import { archiveScenePath, block, fields } from "./scene-wire";
import { materialHasColorTexture } from "./texture";

/**
 * Free-roam forests are not placed in any scene: the game grows them at runtime from the terrain file
 * (`<map>.terrainnew`), which lists, per splatmap material, vegetation layers each with candidate meshes and a
 * spacing. This module reproduces the tree layers of that system. The game's own random placement is not
 * shipped, so trees land on a jittered grid at the layer's spacing wherever the terrain carries the material.
 */

interface TreeLayer {
  material: number;
  spacing: number;
  meshes: string[];
  seed: number;
}

interface TerrainArchive {
  read(path: string): Buffer;
  readRange(path: string, offset: number, length: number): Buffer;
  exists(path: string): boolean;
}

/** Layer size class (field 5) from which a layer holds trees; lower classes are grass, shrubs and ground debris. */
const TREE_SIZE_CLASS = 4;

/** Height and splatmap material sampler for one terrain block. */
interface TreeTerrain {
  height(x: number, z: number): number;
  material(x: number, z: number): number;
}

function varint(data: Buffer): number {
  let value = 0;
  for (let i = 0, shift = 0; i < data.length && shift <= 28; i++, shift += 7) {
    value |= (data[i]! & 127) << shift;
    if (data[i]! < 128) break;
  }
  return value >>> 0;
}

function varintField(data: Buffer, field: number): number | undefined {
  for (const [, value] of fields(data, 0, field)) return varint(value);
}

function floatField(data: Buffer, field: number): number | undefined {
  for (const [, value] of fields(data, 5, field)) return value.readFloatLE(0);
}

/** Tree layers of every splatmap material, from the map's terrain file; empty when the map ships none. */
function treeLayers(archive: TerrainArchive, map: string): TreeLayer[] {
  const path = `content/tracks/${map}/${map}.terrainnew`;
  if (!archive.exists(path)) return [];
  const vegetation = block(archive.read(path), 6);
  if (!vegetation) return [];
  const layers: TreeLayer[] = [];
  const drawable = drawableMeshes(archive);
  for (const [, materialVegetation] of fields(vegetation, 2, 2)) {
    const material = varintField(materialVegetation, 1) ?? 0;
    for (const [, layer] of fields(materialVegetation, 2, 2)) {
      const spacing = floatField(layer, 6);
      if ((varintField(layer, 5) ?? 0) < TREE_SIZE_CLASS || !spacing || !(spacing >= 1)) continue;
      const meshes = layerMeshes(archive, layer, drawable);
      if (meshes.length) layers.push({ material, spacing, meshes, seed: layers.length + 1 });
    }
  }
  return layers;
}

/** Memoised check that a tree mesh has at least one material resolving a colour texture. */
function drawableMeshes(archive: TerrainArchive): (meshPath: string) => boolean {
  const textured = new Map<string, boolean>();
  // A tree none of whose materials resolve a colour texture would draw flat white; leave it out.
  return meshPath => {
    let ok = textured.get(meshPath);
    if (ok === undefined) {
      try {
        ok = decodeMesh(archive.read(meshPath)).groups.some(group =>
          materialHasColorTexture(archive.read, group.material, archive.exists));
      } catch {
        ok = false;
      }
      textured.set(meshPath, ok);
    }
    return ok;
  };
}

function layerMeshes(archive: TerrainArchive, layer: Buffer, drawable: (meshPath: string) => boolean): string[] {
  const meshes: string[] = [];
  for (const [, mesh] of fields(layer, 2, 4)) {
    const meshPath = archiveScenePath(mesh.toString("utf8"));
    if (meshPath.endsWith(".mesh") && archive.exists(meshPath) && drawable(meshPath)) meshes.push(meshPath);
  }
  return meshes;
}

/** Deterministic 32-bit hash of a grid cell and layer, so a world always grows the same trees. */
function hash(x: number, z: number, seed: number): number {
  let h = Math.imul(x, 0x27d4eb2d) ^ Math.imul(z, 0x165667b1) ^ Math.imul(seed, 0x9e3779b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca77);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae3d);
  return (h ^ (h >>> 16)) >>> 0;
}

/**
 * Grow the terrain's tree layers over every terrain block `keep` accepts, calling `place` with each tree's mesh
 * and world matrix (random yaw, standing on the terrain).
 */
export function growTerrainTrees(
  archive: TerrainArchive,
  map: string,
  area: { minX: number; minZ: number; maxX: number; maxZ: number },
  keep: (minX: number, minZ: number, maxX: number, maxZ: number) => boolean,
  place: (mesh: string, matrix: Matrix) => void,
) {
  const layers = treeLayers(archive, map);
  if (!layers.length) return;
  const readBlock = terrainBlocks(map, archive);
  for (let bz = Math.floor(area.minZ / TERRAIN_BLOCK_M); bz * TERRAIN_BLOCK_M < area.maxZ; bz++) {
    for (let bx = Math.floor(area.minX / TERRAIN_BLOCK_M); bx * TERRAIN_BLOCK_M < area.maxX; bx++) {
      const x0 = bx * TERRAIN_BLOCK_M, z0 = bz * TERRAIN_BLOCK_M;
      const x1 = x0 + TERRAIN_BLOCK_M, z1 = z0 + TERRAIN_BLOCK_M;
      if (!keep(x0, z0, x1, z1)) continue;
      const terrain = readBlock(bx, bz);
      if (!terrain) continue;
      for (const layer of layers) growLayer(terrain, layer, x0, z0, x1, z1, place);
    }
  }
}

/** Grow one layer's jittered-grid trees inside one terrain block (`[x0,x1) x [z0,z1)`). */
function growLayer(
  terrain: TreeTerrain,
  layer: TreeLayer,
  x0: number, z0: number, x1: number, z1: number,
  place: (mesh: string, matrix: Matrix) => void,
) {
  const { spacing } = layer;
  for (let gz = Math.floor(z0 / spacing); gz * spacing < z1; gz++) {
    for (let gx = Math.floor(x0 / spacing); gx * spacing < x1; gx++) {
      const h = hash(gx, gz, layer.seed);
      const x = (gx + (h & 0xffff) / 0x10000) * spacing;
      const z = (gz + (h >>> 16) / 0x10000) * spacing;
      if (x < x0 || x >= x1 || z < z0 || z >= z1 || terrain.material(x, z) !== layer.material) continue;
      const pick = hash(gx, gz, layer.seed + 0x5bd1);
      const yaw = (pick & 0xffff) / 0x10000 * 2 * Math.PI;
      const c = Math.cos(yaw), s = Math.sin(yaw);
      place(layer.meshes[(pick >>> 16) % layer.meshes.length]!, new Float64Array([
        c, 0, -s, 0,
        0, 1, 0, 0,
        s, 0, c, 0,
        x, terrain.height(x, z), z, 1,
      ]));
    }
  }
}
