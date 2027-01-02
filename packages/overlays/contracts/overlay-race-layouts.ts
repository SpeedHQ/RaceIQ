import type { GameId } from "@raceiq/shared/games/ids";
import type { OverlayPlacement } from "./layout";

export type RaceLayoutPlacement = Omit<OverlayPlacement, "id" | "monitor">;

export const RACE_LAYOUT_SCREEN = { width: 3840, height: 2160 };

const TRACK_MAPS: readonly RaceLayoutPlacement[] = [
  { widget: "trackmap", enabled: true, x: 0, y: 1680, width: 480, height: 480, opacity: 1 },
  { widget: "trackmap", enabled: true, x: 1240, y: 1250, width: 420, height: 420, opacity: 1, mapZoom: "proximity" },
];

const PACE_AND_SEGMENTS: readonly RaceLayoutPlacement[] = [
  { widget: "pace", enabled: true, x: 480, y: 1680, width: 600, height: 340, opacity: 1 },
  { widget: "segments", enabled: true, x: 480, y: 2020, width: 600, height: 140, opacity: 1 },
];

const NEARBY_AND_RELATIVE: readonly RaceLayoutPlacement[] = [
  { widget: "nearby", enabled: true, x: 480, y: 1680, width: 600, height: 250, opacity: 1 },
  { widget: "relative", enabled: true, x: 480, y: 1930, width: 600, height: 230, opacity: 1 },
];

const PIT_AND_DRIVING_AIDS: readonly RaceLayoutPlacement[] = [
  { widget: "pitwindow", enabled: true, x: 1080, y: 2020, width: 440, height: 140, opacity: 1 },
  { widget: "brakepoints", enabled: true, x: 1520, y: 1680, width: 400, height: 152, opacity: 1, reference: "racing-line", audibleCountdown: true },
  { widget: "throttlepoints", enabled: true, x: 1920, y: 1680, width: 400, height: 152, opacity: 1, reference: "racing-line" },
  { widget: "delta", enabled: true, x: 1520, y: 1832, width: 800, height: 100, opacity: 1 },
  { widget: "driving", enabled: true, x: 1520, y: 1932, width: 800, height: 228, opacity: 1 },
];

const FUEL_PIT_AND_LAP_REFERENCE_AIDS: readonly RaceLayoutPlacement[] = [
  { widget: "fuel", enabled: true, x: 1080, y: 1680, width: 440, height: 340, opacity: 1 },
  { widget: "pitwindow", enabled: true, x: 1080, y: 2020, width: 440, height: 140, opacity: 1 },
  { widget: "brakepoints", enabled: true, x: 1520, y: 1680, width: 400, height: 152, opacity: 1, audibleCountdown: true },
  { widget: "throttlepoints", enabled: true, x: 1920, y: 1680, width: 400, height: 152, opacity: 1 },
  { widget: "delta", enabled: true, x: 1520, y: 1832, width: 800, height: 100, opacity: 1 },
  { widget: "driving", enabled: true, x: 1520, y: 1932, width: 800, height: 228, opacity: 1 },
];

const TIRES_TO_RADAR: readonly RaceLayoutPlacement[] = [
  { widget: "tires", enabled: true, x: 2320, y: 1680, width: 440, height: 336, opacity: 1 },
  { widget: "flags", enabled: true, x: 2320, y: 2016, width: 440, height: 144, opacity: 1 },
  { widget: "race", enabled: true, x: 2760, y: 1680, width: 560, height: 480, opacity: 1 },
  { widget: "fuel", enabled: true, x: 3320, y: 1680, width: 520, height: 200, opacity: 1 },
  { widget: "damage", enabled: true, x: 3320, y: 1880, width: 520, height: 280, opacity: 1 },
  { widget: "radar", enabled: true, x: 1680, y: 840, width: 480, height: 480, opacity: 0.5 },
];

const INPUTS_AND_STEERING: readonly RaceLayoutPlacement[] = [
  { widget: "inputs", enabled: true, x: 3320, y: 1680, width: 520, height: 240, opacity: 1 },
  { widget: "steering", enabled: true, x: 3320, y: 1920, width: 520, height: 240, opacity: 1 },
];

const MENU: readonly RaceLayoutPlacement[] = [
  { widget: "menu", enabled: true, x: 0, y: 1600, width: 80, height: 80, opacity: 1, menuWindow: { x: 1440, y: 760, width: 960, height: 640 } },
];

export const RACE_LAYOUTS: Record<GameId, readonly RaceLayoutPlacement[]> = {
  "fm-2023": [
    ...TRACK_MAPS,
    ...PACE_AND_SEGMENTS,
    { widget: "fuel", enabled: true, x: 1080, y: 1680, width: 440, height: 340, opacity: 1 },
    ...PIT_AND_DRIVING_AIDS,
    { widget: "tires", enabled: true, x: 2320, y: 1680, width: 440, height: 480, opacity: 1 },
    { widget: "race", enabled: true, x: 2760, y: 1680, width: 560, height: 480, opacity: 1 },
    ...INPUTS_AND_STEERING,
    ...MENU,
  ],
  "f1-2025": [
    ...TRACK_MAPS,
    { widget: "nearby", enabled: true, x: 480, y: 1680, width: 600, height: 300, opacity: 1 },
    { widget: "weather", enabled: true, x: 480, y: 1980, width: 600, height: 180, opacity: 1 },
    { widget: "ers", enabled: true, x: 1080, y: 1680, width: 440, height: 340, opacity: 1 },
    ...PIT_AND_DRIVING_AIDS,
    ...TIRES_TO_RADAR,
    ...MENU,
  ],
  acc: [
    ...TRACK_MAPS,
    ...NEARBY_AND_RELATIVE,
    { widget: "electronics", enabled: true, x: 1080, y: 1680, width: 440, height: 340, opacity: 1 },
    ...PIT_AND_DRIVING_AIDS,
    ...TIRES_TO_RADAR,
    ...MENU,
  ],
  "ac-evo": [
    { widget: "delta", enabled: true, x: 1480, y: 1568, width: 880, height: 48, opacity: 1 },
    { widget: "segments", enabled: true, x: 2360, y: 1504, width: 440, height: 112, opacity: 1 },
    { widget: "driving", enabled: true, x: 1040, y: 1616, width: 440, height: 168, opacity: 1 },
    { widget: "brakepoints", enabled: true, x: 1480, y: 1616, width: 440, height: 168, opacity: 1, reference: "racing-line", audibleCountdown: true },
    { widget: "throttlepoints", enabled: true, x: 1920, y: 1616, width: 440, height: 168, opacity: 1, reference: "racing-line" },
    { widget: "flags", enabled: true, x: 2200, y: 1784, width: 440, height: 188, opacity: 1 },
    { widget: "tires", enabled: true, x: 1040, y: 1784, width: 440, height: 376, opacity: 1 },
    { widget: "race", enabled: true, x: 1480, y: 1784, width: 720, height: 376, opacity: 1 },
    { widget: "fuel", enabled: true, x: 2640, y: 1840, width: 400, height: 320, opacity: 1 },
    { widget: "pitwindow", enabled: true, x: 2200, y: 1972, width: 440, height: 188, opacity: 1 },
    { widget: "racetimeline", enabled: true, x: 1272, y: 324, width: 1296, height: 120, opacity: 1 },
    { widget: "pace", enabled: true, x: 3040, y: 1840, width: 500, height: 320, opacity: 1 },
    { widget: "trackmap", enabled: true, x: 0, y: 0, width: 380, height: 380, opacity: 1 },
    { widget: "trackmap", enabled: true, x: 1240, y: 1110, width: 420, height: 420, opacity: 1, mapZoom: "proximity" },
    { widget: "damage", enabled: true, x: 3540, y: 1840, width: 300, height: 320, opacity: 1 },
    { widget: "radar", enabled: true, x: 1680, y: 840, width: 480, height: 480, opacity: 0.5 },
    ...MENU.map((menu) => ({ ...menu, y: 2104, height: 56 })),
  ],
  iracing: [
    ...TRACK_MAPS,
    ...NEARBY_AND_RELATIVE,
    ...FUEL_PIT_AND_LAP_REFERENCE_AIDS,
    { widget: "inputs", enabled: true, x: 2320, y: 1680, width: 440, height: 336, opacity: 1 },
    { widget: "flags", enabled: true, x: 2320, y: 2016, width: 440, height: 144, opacity: 1 },
    { widget: "race", enabled: true, x: 2760, y: 1680, width: 560, height: 480, opacity: 1 },
    { widget: "weather", enabled: true, x: 3320, y: 1680, width: 520, height: 180, opacity: 1 },
    { widget: "pace", enabled: true, x: 3320, y: 1860, width: 520, height: 300, opacity: 1 },
    { widget: "radar", enabled: true, x: 1680, y: 840, width: 480, height: 480, opacity: 0.5 },
    ...MENU,
  ],
  ams2: [
    ...TRACK_MAPS,
    ...PACE_AND_SEGMENTS,
    { widget: "fuel", enabled: true, x: 1080, y: 1680, width: 440, height: 340, opacity: 1 },
    ...PIT_AND_DRIVING_AIDS,
    { widget: "tires", enabled: true, x: 2320, y: 1680, width: 440, height: 310, opacity: 1 },
    { widget: "weather", enabled: true, x: 2320, y: 1990, width: 440, height: 170, opacity: 1 },
    { widget: "race", enabled: true, x: 2760, y: 1680, width: 560, height: 480, opacity: 1 },
    ...INPUTS_AND_STEERING,
    ...MENU,
  ],
  lmu: [
    ...TRACK_MAPS,
    ...NEARBY_AND_RELATIVE,
    { widget: "ers", enabled: true, x: 1080, y: 1680, width: 440, height: 340, opacity: 1 },
    ...PIT_AND_DRIVING_AIDS,
    ...TIRES_TO_RADAR,
    ...MENU,
  ],
  gt7: [
    ...TRACK_MAPS,
    ...PACE_AND_SEGMENTS,
    ...FUEL_PIT_AND_LAP_REFERENCE_AIDS,
    { widget: "tires", enabled: true, x: 2320, y: 1680, width: 440, height: 480, opacity: 1 },
    { widget: "race", enabled: true, x: 2760, y: 1680, width: 560, height: 480, opacity: 1 },
    ...INPUTS_AND_STEERING,
    ...MENU,
  ],
  raceroom: [
    { widget: "trackmap", enabled: true, x: 0, y: 1680, width: 480, height: 480, opacity: 1 },
    { widget: "trackmap", enabled: true, x: 1240, y: 1250, width: 420, height: 420, opacity: 1, mapZoom: "proximity" },
    { widget: "pace", enabled: true, x: 480, y: 1680, width: 600, height: 340, opacity: 1 },
    { widget: "fuel", enabled: true, x: 1080, y: 1680, width: 440, height: 200, opacity: 1 },
    { widget: "brakepoints", enabled: true, x: 1520, y: 1680, width: 400, height: 152, opacity: 1, audibleCountdown: true },
    { widget: "delta", enabled: true, x: 1520, y: 1832, width: 800, height: 100, opacity: 1 },
    { widget: "driving", enabled: true, x: 1520, y: 1932, width: 800, height: 228, opacity: 1 },
    { widget: "tires", enabled: true, x: 2320, y: 1680, width: 440, height: 480, opacity: 1 },
    { widget: "inputs", enabled: true, x: 3320, y: 1680, width: 520, height: 240, opacity: 1 },
    { widget: "steering", enabled: true, x: 3320, y: 1920, width: 520, height: 240, opacity: 1 },
    ...MENU,
  ],
};
