import {
  OVERLAY_MIN_HEIGHT,
  OVERLAY_WIDGET_SIZES,
  type OverlayLayoutV1,
  type OverlayPlacement,
  type OverlayUnit,
  type OverlayWidget,
} from "@raceiq/shared/overlays/layout";
import { isWidgetAvailableForGame } from "./overlay-widget-availability";

type StackedStarterKind = "race" | "practice";
export type OverlayStarterKind = StackedStarterKind | "acEvoRace";

const GAME_STARTER_KINDS: Partial<Record<string, readonly OverlayStarterKind[]>> = {
  "ac-evo": ["acEvoRace"],
};

export function overlayStarterKinds(gameId: string): readonly OverlayStarterKind[] {
  return ["race", "practice", ...(GAME_STARTER_KINDS[gameId] ?? [])];
}

type FixedPlacement = Omit<OverlayPlacement, "id" | "monitor">;

const AC_EVO_RACE_PLACEMENTS: readonly FixedPlacement[] = [
  { widget: "relative", enabled: true, x: 616, y: 1642, width: 420, height: 260, opacity: 1 },
  { widget: "standings", enabled: false, x: 32, y: 496, width: 420, height: 900, opacity: 1 },
  { widget: "session", enabled: true, x: 0, y: 0, width: 420, height: 120, opacity: 1 },
  { widget: "flags", enabled: true, x: 2353, y: 1773, width: 596, height: 127, opacity: 1 },
  { widget: "fuel", enabled: true, x: 1036, y: 1633, width: 451, height: 140, opacity: 1 },
  { widget: "tires", enabled: true, x: 1036, y: 1773, width: 451, height: 386, opacity: 1 },
  { widget: "delta", enabled: true, x: 1713, y: 1553, width: 640, height: 40, opacity: 1 },
  { widget: "driving", enabled: true, x: 1487, y: 1633, width: 454, height: 140, opacity: 1 },
  { widget: "pace", enabled: true, x: 2773, y: 1902, width: 980, height: 262, opacity: 1 },
  { widget: "trackmap", enabled: true, x: 2560, y: 0, width: 420, height: 420, opacity: 1 },
  { widget: "brakepoints", enabled: true, x: 1941, y: 1633, width: 362, height: 139, opacity: 1 },
  { widget: "throttlepoints", enabled: true, x: 2303, y: 1634, width: 278, height: 139, opacity: 1 },
  { widget: "damage", enabled: true, x: 2353, y: 1902, width: 420, height: 260, opacity: 1 },
  { widget: "race", enabled: true, x: 1486, y: 1773, width: 866, height: 387, opacity: 1 },
  { widget: "pitwindow", enabled: true, x: 80, y: 1800, width: 420, height: 360, opacity: 1 },
  { widget: "trackmap", enabled: true, x: 2980, y: 0, width: 420, height: 420, opacity: 1 },
  { widget: "segments", enabled: true, x: 1775, y: 1773, width: 578, height: 129, opacity: 1 },
  { widget: "fuelgauge", enabled: true, x: 816, y: 1900, width: 220, height: 260, opacity: 1 },
  { widget: "menu", enabled: true, x: 0, y: 2100, width: 80, height: 56, opacity: 1 },
  { widget: "radar", enabled: true, x: 1733, y: 834, width: 300, height: 300, opacity: 0.5 },
];

const STARTER_WIDGETS: Record<StackedStarterKind, readonly OverlayWidget[]> = {
  race: ["timing", "delta", "relative", "standings", "session", "flags", "fuel", "pit", "fuelgauge", "tiregauges", "pitwindow", "race", "tires"],
  practice: ["timing", "delta", "segments", "sectors", "laps", "pace", "inputs", "brakepoints", "throttlepoints", "trackmap", "tires"],
};

const SCREEN_WIDTH = 1920;
const SCREEN_HEIGHT = 1080;
const MARGIN = 24;
const GAP = 16;

/** Stacks widgets top to bottom, opening a new column when the next one would leave the screen. */
function stackedStarterLayout(kind: StackedStarterKind, gameId: string, unit: OverlayUnit): OverlayLayoutV1 {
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

export function starterPresetLayout(kind: OverlayStarterKind, gameId: string, unit: OverlayUnit): OverlayLayoutV1 {
  if (kind !== "acEvoRace") return stackedStarterLayout(kind, gameId, unit);
  return {
    version: 1,
    unit,
    placements: AC_EVO_RACE_PLACEMENTS.map((placement) => ({ ...placement, id: crypto.randomUUID(), monitor: null })),
  };
}
