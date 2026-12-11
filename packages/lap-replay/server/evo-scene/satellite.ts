import { GROUND_BORDER_PX, GROUND_TILE_M, GROUND_TILE_PX, groundTilePath } from "./ground";
import { encodeRgbaPng } from "./png";
import { ROAD_CHART_TILE_M, ROAD_CHART_TILE_PX } from "./road-chart";
import { decodeColorTexture } from "./texture";

/** Ground tiles are decoded two mips down: 1088 px (1024 plus border) becomes 272 px, 8 m per 1 px at 0.125 px/m. */
const MIP_SHIFT = 2;
const TILE_PX = GROUND_TILE_PX >> MIP_SHIFT;
const BORDER_PX = GROUND_BORDER_PX >> MIP_SHIFT;
const SOURCE_PX = TILE_PX + 2 * BORDER_PX;
const PX_PER_M = TILE_PX / GROUND_TILE_M;
/** The game's map chart level drawn at the same 0.125 px/m: 1024 px over 8192 m. */
const CHART_LEVEL = Math.log2(ROAD_CHART_TILE_PX / (ROAD_CHART_TILE_M * PX_PER_M));
const CHART_TILE_M = ROAD_CHART_TILE_M * 2 ** CHART_LEVEL;
/**
 * The game paints ground it has no photo for, beyond the edge of the world, pure black; block compression
 * leaves a few near-black texels along that edge. Real photo texels never get this dark, so any texel whose
 * brightest channel is below this is no-photo ground and shows the game's map chart instead.
 */
const NO_PHOTO_MAX = 20;
/** Largest rectangle served, in tiles per side; bounds the decode work and the image size. */
const MAX_TILES = 16;

export interface WorldRect { minX: number; minZ: number; maxX: number; maxZ: number }

interface Canvas { rgba: Uint8Array; width: number; height: number; minX: number; minZ: number }

/**
 * Copy the `size` px square at (`border`, `border`) of a `stride` px wide tile to the canvas at world
 * (`x`, `z`); with `photo`, no-photo texels are skipped.
 */
function blit(canvas: Canvas, tile: Uint8Array, stride: number, border: number, size: number, x: number, z: number, photo: boolean) {
  const left = Math.round((x - canvas.minX) * PX_PER_M);
  const top = Math.round((z - canvas.minZ) * PX_PER_M);
  const from = Math.max(0, -left), to = Math.min(size, canvas.width - left);
  if (to <= from) return;
  for (let row = Math.max(0, -top); row < size && top + row < canvas.height; row++) {
    let source = ((row + border) * stride + border + from) * 4;
    let target = ((top + row) * canvas.width + left + from) * 4;
    for (let column = from; column < to; column++, source += 4, target += 4) {
      const r = tile[source]!, g = tile[source + 1]!, b = tile[source + 2]!;
      if (photo && Math.max(r, g, b) < NO_PHOTO_MAX) continue;
      canvas.rgba[target] = r;
      canvas.rgba[target + 1] = g;
      canvas.rgba[target + 2] = b;
      canvas.rgba[target + 3] = 255;
    }
  }
}

/** Paints the game's own map chart under the photo layer. */
function paintChart(canvas: Canvas, archive: { read(path: string): Buffer }, map: string, rect: WorldRect) {
  for (let tz = Math.floor(rect.minZ / CHART_TILE_M); tz * CHART_TILE_M < rect.maxZ; tz++) {
    for (let tx = Math.floor(rect.minX / CHART_TILE_M); tx * CHART_TILE_M < rect.maxX; tx++) {
      const tile = decodeColorTexture(archive.read, `content/tracks/${map}/generated/chart/background_${CHART_LEVEL}_${tx}_${tz}.texture`, ROAD_CHART_TILE_PX);
      if (!tile || tile.width !== ROAD_CHART_TILE_PX || tile.height !== ROAD_CHART_TILE_PX) continue;
      blit(canvas, tile.rgba, ROAD_CHART_TILE_PX, 0, ROAD_CHART_TILE_PX, tx * CHART_TILE_M, tz * CHART_TILE_M, false);
    }
  }
}

/** Paints shipped photo tiles; true when any tile was found. */
function paintPhotos(canvas: Canvas, archive: { read(path: string): Buffer }, map: string, firstX: number, lastX: number, firstZ: number, lastZ: number) {
  let covered = false;
  for (let tz = firstZ; tz <= lastZ; tz++) {
    for (let tx = firstX; tx <= lastX; tx++) {
      const tile = decodeColorTexture(archive.read, groundTilePath(map, tx, tz), SOURCE_PX);
      if (!tile || tile.width !== SOURCE_PX || tile.height !== SOURCE_PX) continue;
      covered = true;
      blit(canvas, tile.rgba, SOURCE_PX, BORDER_PX, TILE_PX, tx * GROUND_TILE_M, tz * GROUND_TILE_M, true);
    }
  }
  return covered;
}

/**
 * The aerial photo of a free-roam map over a world rectangle, as a PNG at 0.125 px/m. Ground the game ships
 * no photo for shows the game's own map chart, and is transparent where neither ships. Null when the
 * rectangle is empty, too large or covers no shipped photo tile.
 */
export function satellitePng(archive: { read(path: string): Buffer }, map: string, rect: WorldRect): Buffer | null {
  const width = Math.round((rect.maxX - rect.minX) * PX_PER_M);
  const height = Math.round((rect.maxZ - rect.minZ) * PX_PER_M);
  if (!(width > 0 && height > 0)) return null;
  const firstX = Math.floor(rect.minX / GROUND_TILE_M), lastX = Math.floor((rect.maxX - 1e-6) / GROUND_TILE_M);
  const firstZ = Math.floor(rect.minZ / GROUND_TILE_M), lastZ = Math.floor((rect.maxZ - 1e-6) / GROUND_TILE_M);
  if (lastX - firstX >= MAX_TILES || lastZ - firstZ >= MAX_TILES) return null;

  const canvas: Canvas = { rgba: new Uint8Array(width * height * 4), width, height, minX: rect.minX, minZ: rect.minZ };
  paintChart(canvas, archive, map, rect);
  const covered = paintPhotos(canvas, archive, map, firstX, lastX, firstZ, lastZ);
  return covered ? encodeRgbaPng(canvas.rgba, width, height) : null;
}
