import {
  OVERLAY_MIN_HEIGHT,
  OVERLAY_MIN_WIDTH,
  OVERLAY_WIDGET_SIZES,
  type OverlayLayoutV1,
  type OverlayPlacement,
  type OverlayUnit,
  type OverlayWidget,
} from "../../contracts/layout";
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

const AC_EVO_RACE_SCREEN: OverlayScreenSize = { width: 3840, height: 2160 };

const AC_EVO_RACE_PLACEMENTS: readonly FixedPlacement[] = [
  { widget: "relative", enabled: true, x: 632, y: 1704, width: 404, height: 97, opacity: 1 },
  { widget: "standings", enabled: false, x: 32, y: 496, width: 420, height: 900, opacity: 1 },
  { widget: "flags", enabled: true, x: 2349, y: 1774, width: 383, height: 129, opacity: 1 },
  { widget: "fuel", enabled: true, x: 1036, y: 1635, width: 451, height: 139, opacity: 1 },
  { widget: "tires", enabled: true, x: 1036, y: 1774, width: 451, height: 386, opacity: 1 },
  { widget: "delta", enabled: true, x: 1600, y: 1594, width: 640, height: 40, opacity: 1 },
  { widget: "driving", enabled: true, x: 1487, y: 1635, width: 454, height: 139, opacity: 1 },
  { widget: "pace", enabled: true, x: 2770, y: 1902, width: 980, height: 260, opacity: 1 },
  { widget: "trackmap", enabled: true, x: 842, y: 0, width: 420, height: 325, opacity: 1 },
  { widget: "brakepoints", enabled: true, x: 1941, y: 1635, width: 358, height: 139, opacity: 1, reference: "racing-line", audibleCountdown: true },
  { widget: "throttlepoints", enabled: true, x: 2299, y: 1635, width: 433, height: 139, opacity: 1, reference: "racing-line" },
  { widget: "damage", enabled: true, x: 2349, y: 1900, width: 421, height: 260, opacity: 1 },
  { widget: "race", enabled: true, x: 1486, y: 1773, width: 866, height: 387, opacity: 1 },
  { widget: "pitwindow", enabled: true, x: 632, y: 1800, width: 404, height: 360, opacity: 1 },
  { widget: "trackmap", enabled: true, x: 616, y: 1284, width: 420, height: 420, opacity: 1, mapZoom: "proximity" },
  { widget: "segments", enabled: true, x: 1775, y: 1773, width: 577, height: 129, opacity: 1 },
  { widget: "fuelgauge", enabled: true, x: 2732, y: 1642, width: 220, height: 260, opacity: 1 },
  { widget: "menu", enabled: true, x: 0, y: 2100, width: 80, height: 56, opacity: 1, menuWindow: { x: 1440, y: 760, width: 960, height: 640 } },
  { widget: "radar", enabled: true, x: 1770, y: 834, width: 300, height: 300, opacity: 0.5 },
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

function scaleRect<T extends Rect>(rect: T, scale: number, screen: OverlayScreenSize): T {
  const width = Math.min(screen.width, Math.max(OVERLAY_MIN_WIDTH, Math.round(rect.width * scale)));
  const height = Math.min(screen.height, Math.max(OVERLAY_MIN_HEIGHT, Math.round(rect.height * scale)));
  return {
    ...rect,
    x: Math.min(Math.round(rect.x * scale), screen.width - width),
    y: Math.min(Math.round(rect.y * scale), screen.height - height),
    width,
    height,
  };
}

/** Scales the 4K-authored AC Evo layout to the target monitor, keeping every widget on screen. */
function acEvoRaceLayout(unit: OverlayUnit, screen: OverlayScreenSize): OverlayLayoutV1 {
  const scale = Math.min(screen.width / AC_EVO_RACE_SCREEN.width, screen.height / AC_EVO_RACE_SCREEN.height);
  return {
    version: 1,
    unit,
    placements: AC_EVO_RACE_PLACEMENTS.map((placement) => {
      const scaled = scaleRect(placement, scale, screen);
      if (placement.menuWindow) scaled.menuWindow = scaleRect(placement.menuWindow, scale, screen);
      return { ...scaled, id: crypto.randomUUID(), monitor: null };
    }),
  };
}

export function starterPresetLayout(kind: OverlayStarterKind, gameId: string, unit: OverlayUnit, screen: OverlayScreenSize): OverlayLayoutV1 {
  if (kind !== "acEvoRace") return stackedStarterLayout(kind, gameId, unit);
  return acEvoRaceLayout(unit, screen);
}
