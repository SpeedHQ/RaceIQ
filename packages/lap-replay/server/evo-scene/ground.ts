import { decodeMesh } from "./mesh";
import type { Matrix } from "./scene-transform";
import { tiledHeader } from "./texture-wire";

/** Side of one aerial-photo tile, metres. Tiles are indexed by `floor(world / TILE_M)`. */
export const GROUND_TILE_M = 2048;
/** Square size, in pixels, of the tile image served to the client after its overlap border is cropped. */
export const GROUND_TILE_PX = 1024;
/** Pixels of overlap border on each side of a decoded tile (of 1088 total at the mip served). */
export const GROUND_BORDER_PX = 32;
export const GROUND_SOURCE_PX = GROUND_TILE_PX + 2 * GROUND_BORDER_PX;

/**
 * The terrain heightmap shares the photo tiling: each `splatmap_<x>_<z>` texture covers one tile at 0.5 m per
 * texel plus an overlap border, stored as uncompressed 4-byte texels whose low 16 bits are the height.
 */
const HEIGHT_SOURCE_PX = 4352;
const HEIGHT_BORDER_PX = 128;
const HEIGHT_TEXEL_M = GROUND_TILE_M / (HEIGHT_SOURCE_PX - 2 * HEIGHT_BORDER_PX);
const HEIGHT_TILE_PX = 128;
const HEIGHT_TILE_BYTES = HEIGHT_TILE_PX * HEIGHT_TILE_PX * 4;
/** Metres per height unit. */
const HEIGHT_SCALE = 1 / 64;

/**
 * Coarse ground surface under a free-roam route: terrain heights on a regular grid aligned to world multiples
 * of `step`, plus the photo tiles that cover it. Corners outside the shipped heightmap take the nearest known
 * height, and no corner around a road rises above it, so the coarse grid never cuts through the carriageway.
 */
export interface GroundField {
  map: string;
  step: number;
  x0: number;
  z0: number;
  cols: number;
  rows: number;
  /** Row-major (z outer, x inner) heights at grid corners, metres; served as a binary resource, not in JSON. */
  heights: Float32Array<ArrayBuffer>;
  tiles: [number, number][];
}

const MARGIN_M = 400;
/** The ground stays this far under every road vertex so the road never z-fights with it. */
const ROAD_CLEARANCE_M = 0.05;
const STEPS = [4, 8, 16, 32, 64, 128];
const MAX_CELLS = 1024;

export function groundTilePath(map: string, x: number, z: number): string {
  return `content/tracks/${map}/generated/terrain/satview_${x}_${z}.texture`;
}

function heightmapPath(map: string, x: number, z: number): string {
  return `content/tracks/${map}/generated/terrain/splatmap_${x}_${z}.texture`;
}

export interface GroundBounds { minX: number; minZ: number; maxX: number; maxZ: number }

interface TerrainArchive {
  read(path: string): Buffer;
  readRange(path: string, offset: number, length: number): Buffer;
  exists(path: string): boolean;
}

/** First tile index of `mip` in a shipped heightmap, or null when the tile is absent or not the expected layout. */
function heightmapStart(archive: TerrainArchive, path: string, mip: number): number | null {
  const size = HEIGHT_SOURCE_PX >> mip;
  const tilesX = Math.ceil(size / HEIGHT_TILE_PX);
  if (!archive.exists(path) || !archive.exists(`${path}mips`)) return null;
  const header = tiledHeader(archive.read(path));
  const start = header.starts[mip];
  return header.width === HEIGHT_SOURCE_PX && header.height === HEIGHT_SOURCE_PX && start !== undefined &&
    header.tileWidth === HEIGHT_TILE_PX && header.tileHeight === HEIGHT_TILE_PX &&
    (header.counts[mip] === undefined || header.counts[mip] === tilesX * tilesX) ? start : null;
}

/** Terrain height sampler reading one mip of the heightmap, a 128-texel tile at a time. */
function terrainSampler(map: string, archive: TerrainArchive, mip: number) {
  const size = HEIGHT_SOURCE_PX >> mip;
  const border = HEIGHT_BORDER_PX >> mip;
  const texel = HEIGHT_TEXEL_M * (1 << mip);
  const tilesX = Math.ceil(size / HEIGHT_TILE_PX);
  const firstTiles = new Map<string, number | null>();
  const tiles = new Map<string, Buffer>();

  function firstTile(path: string): number | null {
    let first = firstTiles.get(path);
    if (first === undefined) firstTiles.set(path, first = heightmapStart(archive, path, mip));
    return first;
  }

  return (x: number, z: number): number => {
    const tx = Math.floor(x / GROUND_TILE_M), tz = Math.floor(z / GROUND_TILE_M);
    const path = heightmapPath(map, tx, tz);
    const first = firstTile(path);
    if (first === null) return Infinity;
    const px = Math.min(size - 1, Math.floor((x - tx * GROUND_TILE_M) / texel) + border);
    const pz = Math.min(size - 1, Math.floor((z - tz * GROUND_TILE_M) / texel) + border);
    const index = first + Math.floor(pz / HEIGHT_TILE_PX) * tilesX + Math.floor(px / HEIGHT_TILE_PX);
    const key = `${path}#${index}`;
    let tile = tiles.get(key);
    if (!tile) tiles.set(key, tile = archive.readRange(`${path}mips`, index * HEIGHT_TILE_BYTES, HEIGHT_TILE_BYTES));
    return tile.readUInt16LE(((pz % HEIGHT_TILE_PX) * HEIGHT_TILE_PX + px % HEIGHT_TILE_PX) * 4) * HEIGHT_SCALE;
  };
}

/** Side, metres, of one full-resolution terrain block: a single 128-texel tile of the heightmap. */
export const TERRAIN_BLOCK_M = HEIGHT_TILE_PX * HEIGHT_TEXEL_M;

/** One full-resolution terrain block: per 0.5 m texel, the height in metres and the splatmap material index. */
interface TerrainBlock {
  height(x: number, z: number): number;
  material(x: number, z: number): number;
}

/**
 * Reader for full-resolution terrain blocks aligned to world multiples of {@link TERRAIN_BLOCK_M}. Each texel's
 * low 16 bits are its height and its third byte the index of its splatmap material in the map's terrain file.
 */
export function terrainBlocks(map: string, archive: TerrainArchive) {
  const tilesX = Math.ceil(HEIGHT_SOURCE_PX / HEIGHT_TILE_PX);
  const starts = new Map<string, number | null>();
  return (blockX: number, blockZ: number): TerrainBlock | null => {
    const x0 = blockX * TERRAIN_BLOCK_M, z0 = blockZ * TERRAIN_BLOCK_M;
    const tx = Math.floor(x0 / GROUND_TILE_M), tz = Math.floor(z0 / GROUND_TILE_M);
    const path = heightmapPath(map, tx, tz);
    let first = starts.get(path);
    if (first === undefined) starts.set(path, first = heightmapStart(archive, path, 0));
    if (first === null) return null;
    const px = (x0 - tx * GROUND_TILE_M) / HEIGHT_TEXEL_M + HEIGHT_BORDER_PX;
    const pz = (z0 - tz * GROUND_TILE_M) / HEIGHT_TEXEL_M + HEIGHT_BORDER_PX;
    const index = first + (pz / HEIGHT_TILE_PX) * tilesX + px / HEIGHT_TILE_PX;
    const tile = archive.readRange(`${path}mips`, index * HEIGHT_TILE_BYTES, HEIGHT_TILE_BYTES);
    const texel = (x: number, z: number) => {
      const col = Math.min(HEIGHT_TILE_PX - 1, Math.max(0, Math.floor((x - x0) / HEIGHT_TEXEL_M)));
      const row = Math.min(HEIGHT_TILE_PX - 1, Math.max(0, Math.floor((z - z0) / HEIGHT_TEXEL_M)));
      return (row * HEIGHT_TILE_PX + col) * 4;
    };
    return {
      height: (x, z) => tile.readUInt16LE(texel(x, z)) * HEIGHT_SCALE,
      material: (x, z) => tile[texel(x, z) + 2]!,
    };
  };
}

interface Grid { step: number; x0: number; z0: number; cols: number; rows: number }

/** Samples every grid corner into `height`; returns how many corners have no terrain (non-finite). */
function sampleGrid(sample: (x: number, z: number) => number, { step, x0, z0, cols, rows }: Grid, height: Float32Array): number {
  let pending = 0;
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      const value = sample(x0 + col * step, z0 + row * step);
      height[row * cols + col] = value;
      if (!Number.isFinite(value)) pending++;
    }
  }
  return pending;
}

/** Mean of the known heights among the 3x3 neighbours of a corner, or NaN when there are none. */
function neighbourMean(height: Float32Array, row: number, col: number, rows: number, cols: number): number {
  let sum = 0, count = 0;
  for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) {
    const r = row + dr, c = col + dc;
    if (r < 0 || c < 0 || r >= rows || c >= cols) continue;
    const value = height[r * cols + c]!;
    if (Number.isFinite(value)) { sum += value; count++; }
  }
  return count ? sum / count : NaN;
}

/** Grows the known heights outward one ring at a time until every corner has a value. */
function growKnownHeights(height: Float32Array, rows: number, cols: number, pendingCorners: number) {
  let pending = pendingCorners;
  const next = new Float32Array(height);
  while (pending) {
    const filled = fillRing(height, next, rows, cols);
    if (!filled) break;
    height.set(next);
    pending -= filled;
  }
}

/** Writes into `next` the neighbour mean of every unknown corner that has a known neighbour; returns the count. */
function fillRing(height: Float32Array, next: Float32Array, rows: number, cols: number): number {
  let filled = 0;
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      if (Number.isFinite(height[row * cols + col]!)) continue;
      const mean = neighbourMean(height, row, col, rows, cols);
      if (Number.isNaN(mean)) continue;
      next[row * cols + col] = mean;
      filled++;
    }
  }
  return filled;
}

/** Appends (u, w, roadHeight) triples, in grid cells, for every road vertex of one mesh placement inside the grid. */
function appendRoadPoints(points: number[], positions: Float32Array, m: Matrix, { step, x0, z0, cols, rows }: Grid) {
  for (let i = 0; i + 2 < positions.length; i += 3) {
    const x = positions[i]!, y = positions[i + 1]!, z = positions[i + 2]!;
    const u = (x * m[0]! + y * m[4]! + z * m[8]! + m[12]! - x0) / step;
    const w = (x * m[2]! + y * m[6]! + z * m[10]! + m[14]! - z0) / step;
    if (u < 0 || w < 0 || u >= cols - 1 || w >= rows - 1) continue;
    points.push(u, w, x * m[1]! + y * m[5]! + z * m[9]! + m[13]!);
  }
}

function collectRoadPoints(roads: ReadonlyMap<string, readonly Matrix[]>, archive: TerrainArchive, grid: Grid): number[] {
  const points: number[] = [];
  for (const [path, matrices] of roads) {
    let positions: Float32Array;
    try {
      positions = decodeMesh(archive.read(path)).positions;
    } catch {
      continue;
    }
    for (const m of matrices) appendRoadPoints(points, positions, m, grid);
  }
  return points;
}

/** One lowering pass over every road point; returns how many points lowered their triangle. */
function lowerPass(height: Float32Array, points: number[], cols: number, last: boolean): number {
  const corners = [0, 0, 0], weights = [0, 0, 0];
  let lowered = 0;
  for (let i = 0; i < points.length; i += 3) {
    const col = Math.floor(points[i]!), row = Math.floor(points[i + 1]!);
    const u = points[i]! - col, w = points[i + 1]! - row;
    const a = row * cols + col, b = a + cols, d = a + 1;
    corners[1] = d; corners[2] = b;
    if (u + w <= 1) {
      corners[0] = a; weights[0] = 1 - u - w; weights[1] = u; weights[2] = w;
    } else {
      corners[0] = b + 1; weights[0] = u + w - 1; weights[1] = 1 - w; weights[2] = 1 - u;
    }
    const surface = height[corners[0]!]! * weights[0]! + height[d]! * weights[1]! + height[b]! * weights[2]!;
    const excess = surface - (points[i + 2]! - ROAD_CLEARANCE_M);
    if (excess <= 0.001) continue;
    const norm = weights[0]! ** 2 + weights[1]! ** 2 + weights[2]! ** 2;
    for (let k = 0; k < 3; k++) {
      const corner = corners[k]!;
      // On the last pass, lower all three corners outright so no road vertex is left covered.
      height[corner] = last ? Math.min(height[corner]!, points[i + 2]! - ROAD_CLEARANCE_M) : height[corner]! - excess * weights[k]! / norm;
    }
    lowered++;
  }
  return lowered;
}

/**
 * Terrain beside a road in a hillside cut can rise above it between grid corners. Lower the corners of the
 * triangle under each road vertex (split as the client draws it) just enough that the surface stays under
 * the road, taking most from the nearest corner so a bank a few metres away keeps its height.
 */
function lowerUnderRoads(height: Float32Array, points: number[], cols: number) {
  for (let pass = 0, lowered = 1; lowered && pass < 8; pass++) {
    lowered = lowerPass(height, points, cols, pass === 7);
  }
}

/** The photo tiles that exist for the grid's extent. */
function groundTiles(map: string, archive: TerrainArchive, { step, x0, z0, cols, rows }: Grid): [number, number][] {
  const tiles: [number, number][] = [];
  const maxX = x0 + (cols - 1) * step, maxZ = z0 + (rows - 1) * step;
  for (let tx = Math.floor(x0 / GROUND_TILE_M); tx <= Math.floor((maxX - 1) / GROUND_TILE_M); tx++) {
    for (let tz = Math.floor(z0 / GROUND_TILE_M); tz <= Math.floor((maxZ - 1) / GROUND_TILE_M); tz++) {
      if (archive.exists(groundTilePath(map, tx, tz))) tiles.push([tx, tz]);
    }
  }
  return tiles;
}

export function buildGroundField(
  map: string,
  area: GroundBounds,
  roads: ReadonlyMap<string, readonly Matrix[]>,
  archive: TerrainArchive,
): GroundField {
  const extent = Math.max(area.maxX - area.minX, area.maxZ - area.minZ) + 2 * MARGIN_M;
  const step = STEPS.find(candidate => extent / candidate <= MAX_CELLS) ?? STEPS[STEPS.length - 1]!;
  const x0 = Math.floor((area.minX - MARGIN_M) / step) * step;
  const z0 = Math.floor((area.minZ - MARGIN_M) / step) * step;
  const cols = Math.ceil((area.maxX + MARGIN_M - x0) / step) + 1;
  const rows = Math.ceil((area.maxZ + MARGIN_M - z0) / step) + 1;
  const grid: Grid = { step, x0, z0, cols, rows };
  const height = new Float32Array(cols * rows);

  // Sample the mip whose texels are about a quarter of a grid step, so each corner averages nearby terrain.
  let mip = 0;
  while (HEIGHT_TEXEL_M * (2 << mip) <= step / 4 && (HEIGHT_SOURCE_PX >> (mip + 1)) >= HEIGHT_TILE_PX) mip++;
  const pending = sampleGrid(terrainSampler(map, archive, mip), grid, height);
  if (pending === cols * rows) throw new Error("No terrain heightmap to build ground from");
  growKnownHeights(height, rows, cols, pending);
  lowerUnderRoads(height, collectRoadPoints(roads, archive, grid), cols);
  return { map, step, x0, z0, cols, rows, heights: height, tiles: groundTiles(map, archive, grid) };
}

/** The ground as listed in the venue directory; its heights are fetched separately as binary. */
export function groundDirectory({ step, x0, z0, cols, rows, tiles }: GroundField) {
  return { step, x0, z0, cols, rows, tiles };
}
