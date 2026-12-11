import { describe, expect, test } from "bun:test";

import {
  MAX_OVERLAY_PLACEMENTS,
  parseOverlayLayoutLenient,
  parseOverlayLayoutStrict,
  type OverlayPlacement,
} from "../../overlays/layout";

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
