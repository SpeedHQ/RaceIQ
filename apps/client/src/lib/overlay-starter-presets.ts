import {
  OVERLAY_MIN_HEIGHT,
  OVERLAY_WIDGET_SIZES,
  type OverlayLayoutV1,
  type OverlayPlacement,
  type OverlayUnit,
  type OverlayWidget,
} from "@raceiq/shared/overlays/layout";
import { isWidgetAvailableForGame } from "./overlay-widget-availability";

export type OverlayStarterKind = "race" | "practice";

export const OVERLAY_STARTER_KINDS: readonly OverlayStarterKind[] = ["race", "practice"];

const STARTER_WIDGETS: Record<OverlayStarterKind, readonly OverlayWidget[]> = {
  race: ["timing", "delta", "relative", "standings", "session", "flags", "fuel", "pit", "fuelgauge", "tiregauges", "pitwindow", "race", "tires"],
  practice: ["timing", "delta", "segments", "sectors", "laps", "pace", "inputs", "brakepoints", "throttlepoints", "trackmap", "tires"],
};

const SCREEN_WIDTH = 1920;
const SCREEN_HEIGHT = 1080;
const MARGIN = 24;
const GAP = 16;

/** Stacks widgets top to bottom, opening a new column when the next one would leave the screen. */
export function starterPresetLayout(kind: OverlayStarterKind, gameId: string, unit: OverlayUnit): OverlayLayoutV1 {
  const bottom = SCREEN_HEIGHT - MARGIN;
  const placements: OverlayPlacement[] = [];
  let columnX = MARGIN;
  let columnWidth = 0;
  let y = MARGIN;

  for (const widget of STARTER_WIDGETS[kind]) {
    if (!isWidgetAvailableForGame(widget, gameId)) continue;
    const size = OVERLAY_WIDGET_SIZES[widget];
    if (y > MARGIN && y + size.height > bottom) {
      columnX += columnWidth + GAP;
      columnWidth = 0;
      y = MARGIN;
    }
    const width = Math.min(size.width, SCREEN_WIDTH - MARGIN - columnX);
    const height = Math.max(OVERLAY_MIN_HEIGHT, Math.min(size.height, bottom - y));
    placements.push({ id: crypto.randomUUID(), widget, enabled: true, monitor: null, x: columnX, y, width, height, opacity: 1 });
    columnWidth = Math.max(columnWidth, width);
    y += height + GAP;
  }
  return { version: 1, unit, placements };
}
