import { describe, expect, test } from "bun:test";
import { OVERLAY_MIN_HEIGHT, OVERLAY_MIN_WIDTH, parseOverlayLayoutStrict } from "../../contracts/layout";
import { RACE_LAYOUTS } from "../../contracts/overlay-race-layouts";
import { OVERLAY_STARTER_KINDS, starterPresetLayout } from "../../contracts/overlay-starter-presets";
import { isWidgetAvailableForGame } from "../../contracts/overlay-widget-availability";

const SCREENS = [
  { width: 1920, height: 1080 },
  { width: 2560, height: 1440 },
  { width: 3840, height: 2160 },
  { width: 3440, height: 1440 },
  { width: 5120, height: 1440 },
  { width: 2560, height: 1600 },
];

interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

function overlaps(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

const touchesRight = (a: Rect, b: Rect): boolean => a.x + a.width === b.x && a.y < b.y + b.height && b.y < a.y + a.height;
const touchesBelow = (a: Rect, b: Rect): boolean => a.y + a.height === b.y && a.x < b.x + b.width && b.x < a.x + a.width;

function touchingPairs(rects: readonly Rect[]): string[] {
  return rects.flatMap((a, i) => rects.flatMap((b, j) => [
    ...(touchesRight(a, b) ? [`${i}>${j}`] : []),
    ...(touchesBelow(a, b) ? [`${i}v${j}`] : []),
  ]));
}

/** Where the cars on the game's own leaderboard stay visible because RaceIQ has no standings for the game, at 3840x2160. */
const GAME_LEADERBOARDS: Record<string, Rect> = {
  "fm-2023": { x: 0, y: 0, width: 1060, height: 440 },
  "ac-evo": { x: 66, y: 1562, width: 958, height: 530 },
  ams2: { x: 0, y: 0, width: 640, height: 1010 },
  gt7: { x: 0, y: 0, width: 730, height: 1100 },
};

/** The room chat on the AC Evo pit menu, with the field to type in, at 3840x2160. */
const AC_EVO_CHAT: Rect = { x: 2970, y: 470, width: 820, height: 1370 };

const LMU_MULTI_FUNCTION_DISPLAY: Rect = { x: 36, y: 1620, width: 806, height: 510 };

function isUsableOnScreen(rect: Rect, screen: { width: number; height: number }): boolean {
  return rect.x >= 0 && rect.y >= 0 && rect.x + rect.width <= screen.width && rect.y + rect.height <= screen.height
    && rect.width >= OVERLAY_MIN_WIDTH && rect.height >= OVERLAY_MIN_HEIGHT;
}

describe("Race starter layout", () => {
  for (const [gameId, source] of Object.entries(RACE_LAYOUTS)) {
    describe(gameId, () => {
      for (const screen of SCREENS) {
        test(`fits without overlaps at ${screen.width}x${screen.height}`, () => {
          const { placements } = starterPresetLayout("race", gameId, "metric", screen);
          expect(placements).toHaveLength(source.length);

          const unusable = placements.filter((placement) =>
            !isUsableOnScreen(placement, screen) || (placement.menuWindow && !isUsableOnScreen(placement.menuWindow, screen)));
          expect(unusable).toEqual([]);

          const overlapping = placements.flatMap((a, index) =>
            placements.slice(index + 1).filter((b) => overlaps(a, b)).map((b) => `${a.widget}/${b.widget}`));
          expect(overlapping).toEqual([]);
          expect(touchingPairs(placements)).toEqual(expect.arrayContaining(touchingPairs(source)));
        });
      }

      test("matches the authored placements at 3840x2160", () => {
        const { placements } = starterPresetLayout("race", gameId, "metric", { width: 3840, height: 2160 });
        expect(placements.map(({ id: _id, monitor: _monitor, ...placement }) => placement)).toEqual([...source]);
      });

      test("is accepted by the layout API parser unchanged", () => {
        const layout = starterPresetLayout("race", gameId, "metric", { width: 1920, height: 1080 });
        expect(parseOverlayLayoutStrict(layout)).toEqual(layout);
      });

      test("uses only widgets available for the game", () => {
        const { placements } = starterPresetLayout("race", gameId, "metric", { width: 3840, height: 2160 });
        expect(placements.map(({ widget }) => widget).filter((widget) => !isWidgetAvailableForGame(widget, gameId))).toEqual([]);
      });

      test("is centred on a 5120x1440 screen", () => {
        const { placements } = starterPresetLayout("race", gameId, "metric", { width: 5120, height: 1440 });
        const delta = placements.find(({ widget }) => widget === "delta")!;
        expect(Math.abs(delta.x + delta.width / 2 - 2560)).toBeLessThanOrEqual(1);
      });

      test.each(OVERLAY_STARTER_KINDS)("has one menu button in the %s starter", (kind) => {
        const { placements } = starterPresetLayout(kind, gameId, "metric", { width: 1920, height: 1080 });
        expect(placements.filter(({ widget }) => widget === "menu")).toHaveLength(1);
      });

      test("has a full track map and a relative map around the car", () => {
        const { placements } = starterPresetLayout("race", gameId, "metric", { width: 3840, height: 2160 });
        const zooms = placements.filter(({ widget }) => widget === "trackmap").map(({ mapZoom }) => mapZoom ?? "full");
        expect(zooms.sort()).toEqual(["full", "proximity"]);
      });

      test("keeps everything except the radar, track maps, race timeline and menu button in the bottom third", () => {
        const { placements } = starterPresetLayout("race", gameId, "metric", { width: 3840, height: 2160 });
        expect(placements.filter(({ widget, y }) => y < 1440 && widget !== "radar" && widget !== "trackmap" && widget !== "racetimeline" && widget !== "menu")).toEqual([]);
      });

      test("puts the radar at the centre of the screen and always has brake points", () => {
        const { placements } = starterPresetLayout("race", gameId, "metric", { width: 3840, height: 2160 });
        const radar = placements.find(({ widget }) => widget === "radar");
        expect(radar !== undefined).toBe(isWidgetAvailableForGame("radar", gameId));
        if (radar) expect([radar.x + radar.width / 2, radar.y + radar.height / 2]).toEqual([1920, 1080]);
        expect(placements.some(({ widget }) => widget === "brakepoints")).toBe(true);
      });
    });
  }

  for (const [gameId, leaderboard] of Object.entries(GAME_LEADERBOARDS)) {
    test(`keeps the ${gameId} leaderboard visible`, () => {
      const { placements } = starterPresetLayout("race", gameId, "metric", { width: 3840, height: 2160 });
      expect(isWidgetAvailableForGame("standings", gameId)).toBe(false);
      expect(placements.filter((placement) => overlaps(placement, leaderboard)).map(({ widget }) => widget)).toEqual([]);
    });
  }

  test("leaves room for the LMU multi-function display", () => {
    const { placements } = starterPresetLayout("race", "lmu", "metric", { width: 3840, height: 2160 });
    expect(placements.filter((placement) => overlaps(placement, LMU_MULTI_FUNCTION_DISPLAY)).map(({ widget }) => widget)).toEqual([]);
  });

  test("leaves the AC Evo room chat free", () => {
    const { placements } = starterPresetLayout("race", "ac-evo", "metric", { width: 3840, height: 2160 });
    expect(placements.filter((placement) => overlaps(placement, AC_EVO_CHAT)).map(({ widget }) => widget)).toEqual([]);
  });

  test.each([1080, 1440])("the AC Evo layout keeps its proportions at %pp", (height) => {
    const scale = height / 2160;
    const { placements } = starterPresetLayout("race", "ac-evo", "metric", { width: 3840 * scale, height });
    const offBy = placements.flatMap((placement, index) => (["x", "y", "width", "height"] as const)
      .map((side) => Math.abs(placement[side] - RACE_LAYOUTS["ac-evo"][index]![side] * scale)));
    expect(Math.max(...offBy)).toBeLessThanOrEqual(1);
  });

  test("has no placements for an unknown game", () => {
    expect(starterPresetLayout("race", "unknown-game", "metric", { width: 1920, height: 1080 }).placements).toEqual([]);
  });
});

describe("Practice starter layout", () => {
  test.each(Object.keys(RACE_LAYOUTS).flatMap((gameId) => SCREENS.map((screen) => [gameId, `${screen.width}x${screen.height}`, screen] as const)))("%s fits %s without overlaps", (gameId, _size, screen) => {
    const layout = starterPresetLayout("practice", gameId, "metric", screen);
    const { placements } = layout;
    expect(placements.length).toBeGreaterThan(0);
    expect(parseOverlayLayoutStrict(layout)).toEqual(layout);
    expect(placements.filter(({ x, y, width, height }) => x < 0 || y < 0 || x + width > screen.width || y + height > screen.height).map(({ widget }) => widget)).toEqual([]);
    expect(placements.flatMap((a, index) => placements.slice(index + 1).filter((b) => overlaps(a, b)).map((b) => `${a.widget}/${b.widget}`))).toEqual([]);
    expect(new Set(placements.map(({ id }) => id)).size).toBe(placements.length);
  });

  test("leaves out widgets whose channels the game does not report", () => {
    const widgets = starterPresetLayout("practice", "unknown-game", "metric", { width: 1920, height: 1080 }).placements.map(({ widget }) => widget);
    expect(widgets).toContain("delta");
    expect(widgets).not.toContain("brakepoints");
    expect(widgets).not.toContain("throttlepoints");
  });
});
