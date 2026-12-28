import { describe, expect, test } from "bun:test";
import { availableGameIdsForWidget, isWidgetAvailableForGame } from "../../contracts/overlay-widget-availability";

describe("overlay widget availability", () => {
  test("FM 2023 reports no competitor timing, session timing or flags", () => {
    for (const widget of ["relative", "session", "flags"] as const) {
      expect(isWidgetAvailableForGame(widget, "fm-2023")).toBe(false);
    }
  });

  test("F1 25 reports flags", () => {
    expect(isWidgetAvailableForGame("flags", "f1-2025")).toBe(true);
  });

  test("Le Mans Ultimate reports relative gaps and flags", () => {
    expect(isWidgetAvailableForGame("relative", "lmu")).toBe(true);
    expect(isWidgetAvailableForGame("flags", "lmu")).toBe(true);
  });

  test("race order is offered only where the game reports competitor positions", () => {
    const games = ["fm-2023", "f1-2025", "acc", "ac-evo", "iracing", "lmu", "ams2"];
    for (const widget of ["standings", "nearby"] as const) {
      expect(availableGameIdsForWidget(widget, games)).toEqual(["f1-2025", "acc", "iracing", "lmu"]);
    }
  });

  test("electronics follows its channel mappings", () => {
    for (const game of ["f1-2025", "acc", "ac-evo", "lmu"]) expect(isWidgetAvailableForGame("electronics", game)).toBe(true);
    expect(isWidgetAvailableForGame("electronics", "fm-2023")).toBe(false);
  });

  test("merged widgets follow their channel mappings", () => {
    for (const game of ["fm-2023", "f1-2025", "acc", "ac-evo", "iracing"]) {
      expect(isWidgetAvailableForGame("tires", game)).toBe(true);
      expect(isWidgetAvailableForGame("trackmap", game)).toBe(true);
    }
    expect(isWidgetAvailableForGame("tires", "nope")).toBe(false);
    expect(isWidgetAvailableForGame("trackmap", "nope")).toBe(false);
  });

  test("context widgets and fuel are available for every game", () => {
    for (const game of ["fm-2023", "f1-2025", "acc", "ac-evo", "iracing"]) {
      expect(isWidgetAvailableForGame("delta", game)).toBe(true);
      expect(isWidgetAvailableForGame("sectors", game)).toBe(true);
      expect(isWidgetAvailableForGame("fuel", game)).toBe(true);
    }
  });

  test("unknown games are unavailable for requirement-bearing widgets", () => {
    expect(availableGameIdsForWidget("flags", ["f1-2025", "nope", "fm-2023"])).toEqual(["f1-2025"]);
  });
});
