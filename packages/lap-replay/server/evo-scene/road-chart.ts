import { encodeRgbaPng } from "./png";
import { decodeColorTexture } from "./texture";

/** Side of one finest-level (0) road chart tile, metres; each level up doubles it. */
export const ROAD_CHART_TILE_M = 512;
/** Pixels per side of a chart tile at every level. */
export const ROAD_CHART_TILE_PX = 1024;

export interface RoadChartIndex {
  tileM: number;
  tilePx: number;
  /** Tile coordinates `[x, z]` that ship, per level; a tile covers `tileM * 2 ** level` metres from `x * size`, `z * size`. */
  levels: Record<number, [number, number][]>;
}

const chartEntry = /^content[\\/]tracks[\\/]([^\\/]+)[\\/]generated[\\/]chart[\\/]roads_(\d+)_(-?\d+)_(-?\d+)\.texture$/i;

/** Which road chart tiles the game ships for a map. */
export function roadChartIndex(entries: readonly { path: string }[], map: string): RoadChartIndex {
  const levels: Record<number, [number, number][]> = {};
  for (const { path } of entries) {
    const match = chartEntry.exec(path);
    if (!match || match[1]!.toLowerCase() !== map) continue;
    (levels[Number(match[2])] ??= []).push([Number(match[3]), Number(match[4])]);
  }
  return { tileM: ROAD_CHART_TILE_M, tilePx: ROAD_CHART_TILE_PX, levels };
}

/** One road chart tile as a transparent PNG, or null when it is missing or cannot be decoded. */
export function roadChartTilePng(archive: { read(path: string): Buffer }, map: string, level: number, x: number, z: number): Buffer | null {
  const tile = decodeColorTexture(archive.read, `content/tracks/${map}/generated/chart/roads_${level}_${x}_${z}.texture`, ROAD_CHART_TILE_PX);
  return tile && tile.width === ROAD_CHART_TILE_PX && tile.height === ROAD_CHART_TILE_PX
    ? encodeRgbaPng(tile.rgba, tile.width, tile.height)
    : null;
}
