import { describe, expect, test } from "bun:test";
import { OVERLAY_MIN_HEIGHT, OVERLAY_MIN_WIDTH } from "../../contracts/layout";
import { overlayStarterKinds, starterPresetLayout } from "../../ui/lib/overlay-starter-presets";

const SCREENS = [
  { width: 1920, height: 1080 },
  { width: 2560, height: 1440 },
  { width: 3840, height: 2160 },
];

describe("AC Evo Race starter layout", () => {
  test("is offered for AC Evo only", () => {
    expect(overlayStarterKinds("ac-evo")).toContain("acEvoRace");
    expect(overlayStarterKinds("acc")).not.toContain("acEvoRace");
  });

  for (const screen of SCREENS) {
    test(`keeps every widget on screen at ${screen.width}x${screen.height}`, () => {
      const layout = starterPresetLayout("acEvoRace", "ac-evo", "metric", screen);
      expect(layout.placements.length).toBeGreaterThan(0);
      for (const { widget, x, y, width, height, menuWindow } of layout.placements) {
        const rects = [{ x, y, width, height }, ...(menuWindow ? [menuWindow] : [])];
        for (const rect of rects) {
          expect({ widget, ok: rect.x >= 0 && rect.y >= 0 && rect.x + rect.width <= screen.width && rect.y + rect.height <= screen.height }).toEqual({ widget, ok: true });
          expect(rect.width).toBeGreaterThanOrEqual(OVERLAY_MIN_WIDTH);
          expect(rect.height).toBeGreaterThanOrEqual(OVERLAY_MIN_HEIGHT);
        }
      }
    });
  }
});
