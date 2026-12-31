import { describe, expect, test } from "bun:test";
import { NormalizedRectSchema, SCREEN_STANDINGS_GAMES } from "@raceiq/shared/telemetry/live/screen-standings";
import { defaultScreenStandingsRegion } from "@raceiq/shared/telemetry/live/screen-standings-layouts";
import { boxFromRegion, boxLimits, defaultBox, dragCorner, moveBox, regionFromBox, resizeBox, type BoardBox, type BoxCorner, type BoxLimits } from "../../ui/settings/screen-standings/board-box";

const FULL_HD = { width: 1920, height: 1080 };
const ULTRAWIDE = { width: 3440, height: 1440 };

function expectInside(box: BoardBox, { image, aspect }: BoxLimits) {
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(image.width + 1e-6);
  expect(box.y + box.height).toBeLessThanOrEqual(image.height + 1e-6);
  expect(box.width / box.height).toBeCloseTo(aspect, 6);
}

describe.each([...SCREEN_STANDINGS_GAMES])("%s board box", (gameId) => {
  const limits = boxLimits(gameId, FULL_HD);
  const start = defaultBox(gameId, limits);

  test("opens at the game's default place", () => {
    const region = regionFromBox(start, limits);
    const expected = defaultScreenStandingsRegion(gameId);
    for (const key of ["x", "y", "width", "height"] as const) expect(region[key]).toBeCloseTo(expected[key], 6);
  });

  test("keeps the board's shape in windows of another shape", () => {
    for (const image of [ULTRAWIDE, { width: 1280, height: 1024 }, { width: 800, height: 1280 }]) {
      const other = boxLimits(gameId, image);
      expectInside(defaultBox(gameId, other), other);
      expectInside(boxFromRegion(regionFromBox(start, limits), other), other);
    }
  });

  test("stops at every edge without changing size", () => {
    for (const [dx, dy] of [[-9999, -9999], [9999, 9999]] as const) {
      const moved = moveBox(start, dx, dy, limits);
      expectInside(moved, limits);
      expect(moved.width).toBeCloseTo(start.width, 6);
    }
    expect(moveBox(start, -9999, -9999, limits)).toMatchObject({ x: 0, y: 0 });
  });

  test("dragging a corner keeps the opposite corner in place", () => {
    const middle = resizeBox({ ...start, x: 700, y: 400 }, 400, limits);
    const outward: Record<BoxCorner, [number, number]> = { nw: [-60, -30], ne: [60, -30], sw: [-60, 30], se: [60, 30] };
    for (const corner of ["nw", "ne", "sw", "se"] as const) {
      const [dx, dy] = outward[corner];
      const grown = dragCorner(middle, corner, dx, dy, limits);
      expect(grown.width).toBeGreaterThan(middle.width);
      expectInside(grown, limits);
      const fixedX = (box: BoardBox) => corner.endsWith("e") ? box.x : box.x + box.width;
      const fixedY = (box: BoardBox) => corner.startsWith("s") ? box.y : box.y + box.height;
      expect(fixedX(grown)).toBeCloseTo(fixedX(middle), 6);
      expect(fixedY(grown)).toBeCloseTo(fixedY(middle), 6);
      expectInside(dragCorner(middle, corner, dx * 100, dy * 100, limits), limits);
      expect(dragCorner(middle, corner, -dx * 100, -dy * 100, limits).width).toBeCloseTo(limits.minWidth, 6);
    }
  });

  test("a new width stays between readable and the image size, and moves the box off an edge", () => {
    const corner = moveBox(start, 9999, 9999, limits);
    const wider = resizeBox(corner, corner.width + 50, limits);
    expect(wider.width).toBeCloseTo(corner.width + 50, 6);
    expect(wider.x).toBeLessThan(corner.x);
    expectInside(wider, limits);
    expect(resizeBox(start, 1, limits).width).toBeCloseTo(limits.minWidth, 6);
    const largest = resizeBox(start, 99999, limits);
    expectInside(largest, limits);
    expect(NormalizedRectSchema.safeParse(regionFromBox(largest, limits)).success).toBe(true);
  });

  test("fits a snapshot smaller than a readable board", () => {
    const tiny = boxLimits(gameId, { width: 90, height: 40 });
    expectInside(defaultBox(gameId, tiny), tiny);
  });
});

test("a saved area opens where it was saved", () => {
  const limits = boxLimits("ac-evo", ULTRAWIDE);
  const box = moveBox(defaultBox("ac-evo", limits), 812, -340, limits);
  const reopened = boxFromRegion(regionFromBox(box, limits), limits);
  for (const key of ["x", "y", "width", "height"] as const) expect(reopened[key]).toBeCloseTo(box[key], 6);
});
