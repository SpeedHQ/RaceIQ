import type { NormalizedRect, ScreenStandingsGame } from "./screen-standings";
import layouts from "./screen-standings-layouts.json" with { type: "json" };

type ColumnName = "position" | "name" | "gap" | "penalty" | "carNumber" | "pitStops" | "pitBox";

interface ScreenStandingsLayout {
  /** Window size the measurements were taken at. */
  window: { width: number; height: number };
  /** Default board place in that window, in pixels. Its width and height fix the region's shape. */
  region: { x: number; y: number; width: number; height: number };
  /** Pixels from the top of the region. */
  rows: { top: number; height: number; step: number; count: number };
  /** Left and right edges in pixels from the left of the region. */
  columns: Partial<Record<ColumnName, number[]>>;
}

/** The desktop shell reads the same JSON file. */
const SCREEN_STANDINGS_LAYOUTS: Record<ScreenStandingsGame, ScreenStandingsLayout> = layouts;

export function defaultScreenStandingsRegion(gameId: ScreenStandingsGame): NormalizedRect {
  const { window, region } = SCREEN_STANDINGS_LAYOUTS[gameId];
  return { x: region.x / window.width, y: region.y / window.height, width: region.width / window.width, height: region.height / window.height };
}
