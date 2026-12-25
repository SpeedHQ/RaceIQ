import {
  OVERLAY_MIN_HEIGHT,
  OVERLAY_MIN_WIDTH,
  OVERLAY_WIDGET_SIZES,
  type OverlayLayoutV1,
  type OverlayPlacement,
  type OverlayUnit,
  type OverlayWidget,
} from "./layout";
import { RACE_LAYOUT_SCREEN, RACE_LAYOUTS, type RaceLayoutPlacement } from "./overlay-race-layouts";
import { isWidgetAvailableForGame } from "./overlay-widget-availability";

export const OVERLAY_STARTER_KINDS = ["race", "practice"] as const;
export type OverlayStarterKind = (typeof OVERLAY_STARTER_KINDS)[number];

export interface OverlayScreenSize {
  width: number;
  height: number;
}

interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

const PRACTICE_WIDGETS: readonly OverlayWidget[] = ["menu", "timing", "delta", "segments", "sectors", "laps", "pace", "inputs", "brakepoints", "throttlepoints", "trackmap", "tires"];

const SCREEN_WIDTH = 1920;
const SCREEN_HEIGHT = 1080;
const MARGIN = 24;
const GAP = 16;

/** Stacks widgets top to bottom, opening a new column when the next one would leave the screen. */
function practiceLayout(gameId: string, unit: OverlayUnit): OverlayLayoutV1 {
  const bottom = SCREEN_HEIGHT - MARGIN;
  const placements: OverlayPlacement[] = [];
  let columnX = MARGIN;
  let columnWidth = 0;
  let y = MARGIN;

  for (const widget of PRACTICE_WIDGETS) {
    if (!isWidgetAvailableForGame(widget, gameId)) continue;
    const size = OVERLAY_WIDGET_SIZES[widget];
    if (y > MARGIN && y + size.height > bottom) {
      columnX += columnWidth + GAP;
      columnWidth = 0;
      y = MARGIN;
    }
    const width = Math.min(size.width, SCREEN_WIDTH - MARGIN - columnX);
    const height = Math.max(OVERLAY_MIN_HEIGHT, Math.min(size.height, bottom - y));
    placements.push({ id: `starter-practice-${widget}`, widget, enabled: true, monitor: null, x: columnX, y, width, height, opacity: 1 });
    columnWidth = Math.max(columnWidth, width);
    y += height + GAP;
  }
  return { version: 1, unit, placements };
}

function scaleRect<T extends Rect>(rect: T, screen: OverlayScreenSize): T {
  const scale = Math.min(screen.width / RACE_LAYOUT_SCREEN.width, screen.height / RACE_LAYOUT_SCREEN.height);
  const offsetX = (screen.width - RACE_LAYOUT_SCREEN.width * scale) / 2;
  const offsetY = (screen.height - RACE_LAYOUT_SCREEN.height * scale) / 2;
  const left = Math.round(offsetX + rect.x * scale);
  const right = Math.round(offsetX + (rect.x + rect.width) * scale);
  const top = Math.round(offsetY + rect.y * scale);
  const bottom = Math.round(offsetY + (rect.y + rect.height) * scale);
  const width = Math.min(screen.width, Math.max(OVERLAY_MIN_WIDTH, right - left));
  const height = Math.min(screen.height, Math.max(OVERLAY_MIN_HEIGHT, bottom - top));
  return {
    ...rect,
    // A widget raised to the minimum width grows leftwards: the menu button sits just left of the track map in some layouts.
    x: Math.max(0, right - width),
    y: Math.min(top, screen.height - height),
    width,
    height,
  };
}

function raceLayout(gameId: string, unit: OverlayUnit, screen: OverlayScreenSize): OverlayLayoutV1 {
  const layouts: Partial<Record<string, readonly RaceLayoutPlacement[]>> = RACE_LAYOUTS;
  return {
    version: 1,
    unit,
    placements: (layouts[gameId] ?? []).map((placement, index) => {
      const scaled = scaleRect(placement, screen);
      if (placement.menuWindow) scaled.menuWindow = scaleRect(placement.menuWindow, screen);
      return { ...scaled, id: `starter-race-${index}`, monitor: null };
    }),
  };
}

export function starterPresetLayout(kind: OverlayStarterKind, gameId: string, unit: OverlayUnit, screen: OverlayScreenSize): OverlayLayoutV1 {
  return kind === "race" ? raceLayout(gameId, unit, screen) : practiceLayout(gameId, unit);
}
