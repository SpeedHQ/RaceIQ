import { describe, expect, test } from "bun:test";

import {
  MAX_OVERLAY_PLACEMENTS,
  parseOverlayLayoutLenient,
  parseOverlayLayoutStrict,
  type OverlayPlacement,
} from "../../contracts/layout";

function placement(id: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const base: OverlayPlacement = {
    id,
    widget: "relative",
    enabled: true,
    monitor: null,
    x: 40,
    y: 620,
    width: 420,
    height: 260,
    opacity: 0.9,
  };
  return { ...base, ...overrides };
}

function layout(placements: unknown[], overrides: Record<string, unknown> = {}) {
  return { version: 1, unit: "metric", placements, ...overrides };
}

describe("parseOverlayLayoutStrict", () => {
  test("accepts a valid layout and a null or string monitor", () => {
    const value = layout([placement("a"), placement("b", { monitor: "DISPLAY2", x: -10 })]);
    expect(parseOverlayLayoutStrict(value) as unknown).toEqual(value);
  });

  test("accepts mapZoom on the track map", () => {
    const value = layout([placement("a", { widget: "trackmap", mapZoom: "proximity", mapZoomLevel: 3.5 })]);
    expect(parseOverlayLayoutStrict(value) as unknown).toEqual(value);
  });

  test("accepts exactly the maximum number of placements", () => {
    const placements = Array.from({ length: MAX_OVERLAY_PLACEMENTS }, (_, i) => placement(`p${i}`));
    expect(parseOverlayLayoutStrict(layout(placements))).not.toBeNull();
  });

  const invalid: Array<[string, unknown]> = [
    ["non-object", "nope"],
    ["wrong version", layout([], { version: 2 })],
    ["bad unit", layout([], { unit: "kph" })],
    ["placements not an array", layout([], { placements: {} })],
    ["too many placements", layout(Array.from({ length: MAX_OVERLAY_PLACEMENTS + 1 }, (_, i) => placement(`p${i}`)))],
    ["duplicate ids", layout([placement("a"), placement("a")])],
    ["unknown widget", layout([placement("a", { widget: "nope" })])],
    ["non-string id", layout([placement("a", { id: 5 })])],
    ["numeric monitor", layout([placement("a", { monitor: 1 })])],
    ["non-boolean enabled", layout([placement("a", { enabled: "yes" })])],
    ["fractional x", layout([placement("a", { x: 1.5 })])],
    ["width below range", layout([placement("a", { width: 79 })])],
    ["width above range", layout([placement("a", { width: 3841 })])],
    ["height below range", layout([placement("a", { height: 39 })])],
    ["height above range", layout([placement("a", { height: 2161 })])],
    ["opacity below range", layout([placement("a", { opacity: 0.1 })])],
    ["opacity above range", layout([placement("a", { opacity: 1.1 })])],
    ["NaN opacity", layout([placement("a", { opacity: Number.NaN })])],
    ["mapZoom on a widget without zoom", layout([placement("a", { mapZoom: "proximity" })])],
    ["mapZoomLevel on a widget without zoom", layout([placement("a", { mapZoomLevel: 2 })])],
    ["mapZoomLevel above range", layout([placement("a", { widget: "trackmap", mapZoomLevel: 7 })])],
    ["unknown mapZoom", layout([placement("a", { widget: "trackmap", mapZoom: "close" })])],
  ];
  for (const [name, value] of invalid) {
    test(`rejects ${name}`, () => {
      expect(parseOverlayLayoutStrict(value)).toBeNull();
    });
  }
});

describe("parseOverlayLayoutLenient", () => {
  test("drops unknown widgets and keeps valid placements", () => {
    const result = parseOverlayLayoutLenient(
      layout([placement("a"), placement("b", { widget: "future-widget" }), placement("c", { widget: "fuel" })], { unit: "imperial" }),
    );
    expect(result.unit).toBe("imperial");
    expect(result.placements.map((p) => p.id)).toEqual(["a", "c"]);
  });

  test("drops invalid fields and duplicate ids", () => {
    const result = parseOverlayLayoutLenient(layout([placement("a"), placement("a"), placement("b", { width: 1 })]));
    expect(result.placements.map((p) => p.id)).toEqual(["a"]);
  });

  test("returns an empty layout for unusable input", () => {
    for (const value of [null, undefined, 3, "x", [], { version: 9 }, { version: 1 }]) {
      expect(parseOverlayLayoutLenient(value)).toEqual({ version: 1, unit: "metric", placements: [] });
    }
  });
});

describe("menuWindow", () => {
  const menu = (menuWindow: unknown, widget = "menu") => placement("m", { widget, width: 56, height: 56, menuWindow });

  test("keeps a valid window on a menu placement", () => {
    const window = { x: -20, y: 30, width: 800, height: 500 };
    expect(parseOverlayLayoutStrict(layout([menu(window)]))?.placements[0]?.menuWindow).toEqual(window);
    expect(parseOverlayLayoutLenient(layout([menu(window)])).placements[0]?.menuWindow).toEqual(window);
  });

  test("clamps undersized windows to the minimum", () => {
    const parsed = parseOverlayLayoutLenient(layout([menu({ x: 1, y: 2, width: 100, height: 50 })]));
    expect(parsed.placements[0]?.menuWindow).toEqual({ x: 1, y: 2, width: 480, height: 320 });
  });

  test("drops invalid windows without rejecting the placement", () => {
    for (const bad of [{ x: 1.5, y: 0, width: 800, height: 500 }, { x: 0, y: 0, width: 800 }, "big", null]) {
      expect(parseOverlayLayoutStrict(layout([menu(bad)]))?.placements[0]).not.toHaveProperty("menuWindow");
    }
  });

  test("drops the window on non-menu placements", () => {
    const parsed = parseOverlayLayoutStrict(layout([menu({ x: 0, y: 0, width: 800, height: 500 }, "relative")]));
    expect(parsed?.placements[0]).not.toHaveProperty("menuWindow");
  });
});

describe("legacy fuelcalc placement", () => {
  test("B1: parses as a 56x56 menu and keeps other fields", () => {
    const legacy = placement("f", { widget: "fuelcalc", x: 12, y: 34, width: 420, height: 320, opacity: 0.5, monitor: "m1", enabled: false });
    const expected: OverlayPlacement = { id: "f", widget: "menu", x: 12, y: 34, width: 56, height: 56, opacity: 0.5, monitor: "m1", enabled: false };
    expect(parseOverlayLayoutLenient(layout([legacy])).placements).toEqual([expected]);
    expect(parseOverlayLayoutStrict(layout([legacy]))?.placements).toEqual([expected]);
  });

  test("menu accepts its 56x56 size", () => {
    expect(parseOverlayLayoutStrict(layout([placement("m", { widget: "menu", width: 56, height: 56 })]))).not.toBeNull();
  });
});
