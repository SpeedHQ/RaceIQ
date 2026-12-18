import { describe, expect, test } from "bun:test";
import { OVERLAY_MIN_WIDTH, type OverlayLayoutV1 } from "@raceiq/shared/overlays/layout";
import { boundsFromRect, centerRect, parseCanvasMonitors, placementRect, rectJoins, resizeRect, snapRect, type CanvasMonitor } from "../src/lib/overlay-canvas";
import { addPlacement, updatePlacement } from "../src/lib/overlay-layout-edit";

// Secondary monitor sits left of primary; canvas origin is the union's top-left.
const primary: CanvasMonitor = { id: "p", primary: true, x: 1920, y: 0, width: 2560, height: 1440 };
const secondary: CanvasMonitor = { id: "s", primary: false, x: 0, y: 100, width: 1920, height: 1080 };
const monitors = [secondary, primary];

describe("parseCanvasMonitors", () => {
  test("accepts an array and a JSON string", () => {
    expect(parseCanvasMonitors(monitors)).toEqual(monitors);
    expect(parseCanvasMonitors(JSON.stringify(monitors))).toEqual(monitors);
  });

  test("drops invalid entries and bad input", () => {
    const parsed = parseCanvasMonitors([
      primary,
      { ...secondary, id: 5 },
      { ...secondary, id: "nan", x: Number.NaN },
      { ...secondary, id: "zero", width: 0 },
      { ...secondary, id: "neg", height: -1 },
      null,
    ]);
    expect(parsed).toEqual([primary]);
    expect(parseCanvasMonitors("not json")).toEqual([]);
    expect(parseCanvasMonitors(undefined)).toEqual([]);
  });

  test("marks the first monitor primary when none is", () => {
    const parsed = parseCanvasMonitors([{ ...secondary }, { ...primary, primary: false }]);
    expect(parsed.map((m) => m.primary)).toEqual([true, false]);
  });
});

describe("placementRect", () => {
  const base = { monitor: null, x: 40, y: 50, width: 300, height: 200 };

  test("null without monitors", () => {
    expect(placementRect(base, [])).toBeNull();
  });

  test("primary placement offsets by the primary origin", () => {
    expect(placementRect(base, monitors)).toEqual({ x: 1960, y: 50, width: 300, height: 200 });
  });

  test("named secondary monitor", () => {
    expect(placementRect({ ...base, monitor: "s" }, monitors)).toEqual({ x: 40, y: 150, width: 300, height: 200 });
  });

  test("negative-origin monitor", () => {
    const left: CanvasMonitor = { id: "l", primary: false, x: -1000, y: -200, width: 1000, height: 800 };
    expect(placementRect({ ...base, monitor: "l" }, [{ ...primary, x: 0 }, left])).toEqual({ x: -960, y: -150, width: 300, height: 200 });
  });

  test("unknown monitor falls back to primary", () => {
    expect(placementRect({ ...base, monitor: "gone" }, monitors)).toEqual(placementRect(base, monitors));
  });

  test("offscreen rect is clamped inside its monitor", () => {
    expect(placementRect({ ...base, x: 99_999, y: -500 }, monitors)).toEqual({ x: 1920 + 2560 - 300, y: 0, width: 300, height: 200 });
    expect(placementRect({ ...base, monitor: "s", x: -50, y: 99_999 }, monitors)).toEqual({ x: 0, y: 100 + 1080 - 200, width: 300, height: 200 });
  });

  test("oversized rect shrinks to the monitor", () => {
    expect(placementRect({ monitor: "s", x: 10, y: 10, width: 5000, height: 4000 }, monitors)).toEqual({ x: 0, y: 100, width: 1920, height: 1080 });
  });
});

describe("boundsFromRect", () => {
  test("null without monitors", () => {
    expect(boundsFromRect({ x: 0, y: 0, width: 300, height: 200 }, [])).toBeNull();
  });

  test("round-trips a primary placement as monitor null", () => {
    const stored = { monitor: null, x: 40, y: 50, width: 300, height: 200 };
    expect(boundsFromRect(placementRect(stored, monitors)!, monitors)).toEqual(stored);
  });

  test("round-trips a secondary placement as its monitor id", () => {
    const stored = { monitor: "s", x: 40, y: 50, width: 300, height: 200 };
    expect(boundsFromRect(placementRect(stored, monitors)!, monitors)).toEqual(stored);
  });

  test("picks the monitor containing the rect centre", () => {
    // Left edge on the secondary monitor, centre on the primary.
    const straddle = boundsFromRect({ x: 1800, y: 200, width: 600, height: 200 }, monitors);
    expect(straddle).toEqual({ monitor: null, x: -120, y: 200, width: 600, height: 200 });
    // Left edge on primary, centre on the secondary.
    const other = boundsFromRect({ x: 1500, y: 200, width: 600, height: 200 }, [secondary, primary]);
    expect(other).toMatchObject({ monitor: "s", x: 1500 });
  });

  test("rounds fractional values", () => {
    expect(boundsFromRect({ x: 1960.4, y: 50.6, width: 300.4, height: 200.5 }, monitors)).toEqual({ monitor: null, x: 40, y: 51, width: 300, height: 201 });
  });

  test("clamps width below the minimum", () => {
    const bounds = boundsFromRect({ x: 1960, y: 50, width: 1, height: 200 }, monitors);
    expect(bounds?.width).toBe(OVERLAY_MIN_WIDTH);
  });
});

describe("updatePlacement monitor patch", () => {
  test("applies monitor", () => {
    const layout: OverlayLayoutV1 = addPlacement({ version: 1, unit: "metric", placements: [] }, "fuel", "a");
    expect(updatePlacement(layout, "a", { monitor: "s" }).placements[0]?.monitor).toBe("s");
    expect(updatePlacement(updatePlacement(layout, "a", { monitor: "s" }), "a", { monitor: null }).placements[0]?.monitor).toBeNull();
  });
});

describe("snapRect", () => {
  const screen = { x: 0, y: 0, width: 1920, height: 1080 };
  const other = { x: 100, y: 100, width: 200, height: 100 };

  test("move aligns the nearest edge on each axis and reports guides", () => {
    const result = snapRect({ x: 305, y: 204, width: 50, height: 50 }, "move", [screen, other], 8);
    expect(result.rect).toEqual({ x: 300, y: 200, width: 50, height: 50 });
    expect(result.guides).toEqual([{ axis: "x", position: 300 }, { axis: "y", position: 200 }]);
  });

  test("move aligns centres", () => {
    expect(snapRect({ x: 933, y: 500, width: 50, height: 30 }, "move", [screen], 8).rect.x).toBe(935);
  });

  test("move outside threshold is unchanged", () => {
    const rect = { x: 320, y: 230, width: 50, height: 50 };
    expect(snapRect(rect, "move", [screen, other], 8)).toEqual({ rect, guides: [] });
  });

  test("resize snaps right and bottom edges only", () => {
    const result = snapRect({ x: 105, y: 400, width: 1810, height: 676 }, { x: 1, y: 1 }, [screen, other], 8);
    expect(result.rect).toEqual({ x: 105, y: 400, width: 1815, height: 680 });
  });

  test("resize from left and top snaps those edges and keeps right and bottom fixed", () => {
    const result = snapRect({ x: 296, y: 104, width: 400, height: 300 }, { x: -1, y: -1 }, [screen, other], 8);
    expect(result.rect).toEqual({ x: 300, y: 100, width: 396, height: 304 });
  });

  test("resize along one axis never snaps the other", () => {
    const result = snapRect({ x: 296, y: 104, width: 400, height: 300 }, { x: 0, y: 1 }, [screen, other], 8);
    expect(result.rect).toEqual({ x: 296, y: 104, width: 400, height: 300 });
  });
});

describe("centerRect", () => {
  const monitors: CanvasMonitor[] = [
    { id: "a", primary: true, x: 0, y: 0, width: 1920, height: 1080 },
    { id: "b", primary: false, x: 1920, y: 0, width: 2560, height: 1440 },
  ];

  test("centres on the monitor holding the rect, one axis only", () => {
    const rect = { x: 2000, y: 50, width: 400, height: 200 };
    expect(centerRect(rect, "x", monitors)).toEqual({ ...rect, x: 3000 });
    expect(centerRect(rect, "y", monitors)).toEqual({ ...rect, y: 620 });
  });
});

describe("resizeRect", () => {
  const start = { x: 100, y: 100, width: 200, height: 100 };

  test("left/top edges move origin and keep opposite edges fixed", () => {
    expect(resizeRect(start, { x: -1, y: -1 }, 20, -30, 40)).toEqual({ x: 120, y: 70, width: 180, height: 130 });
  });

  test("clamps to min without moving the fixed edge", () => {
    expect(resizeRect(start, { x: -1, y: 1 }, 500, -500, 40)).toEqual({ x: 260, y: 100, width: 40, height: 40 });
  });
});

describe("rectJoins", () => {
  const none = { top: false, right: false, bottom: false, left: false, topLeft: false, topRight: false, bottomRight: false, bottomLeft: false };

  test("equal-height side-by-side rects share one border and square the touching corners", () => {
    const left = { x: 0, y: 0, width: 100, height: 50 };
    const right = { x: 100, y: 0, width: 80, height: 50 };
    expect(rectJoins(right, [left])).toEqual({ ...none, left: true, topLeft: true, bottomLeft: true });
    expect(rectJoins(left, [right])).toEqual({ ...none, topRight: true, bottomRight: true });
  });

  test("a partly covered side keeps its border and only squares corners the neighbour reaches", () => {
    const wide = { x: 0, y: 0, width: 200, height: 40 };
    const below = { x: 150, y: 40, width: 100, height: 40 };
    expect(rectJoins(below, [wide])).toEqual({ ...none, topLeft: true });
    expect(rectJoins(wide, [below])).toEqual({ ...none, bottomRight: true });
  });

  test("rects that only meet at a corner or sit apart are not joined", () => {
    const base = { x: 0, y: 0, width: 100, height: 100 };
    expect(rectJoins(base, [{ x: 100, y: 100, width: 50, height: 50 }, { x: 101, y: 0, width: 50, height: 50 }])).toEqual(none);
  });
});
