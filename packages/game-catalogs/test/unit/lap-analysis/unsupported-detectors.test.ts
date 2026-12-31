import { describe, expect, test } from "bun:test";
import { unsupportedDetectors } from "@raceiq/analysis-core/racing/analysis/laps/insights/scan-coverage";
import { gameAdapters, initGameAdapters } from "@raceiq/game-catalogs/games/init";

initGameAdapters({ gt7: true });

describe("detectors a game can never supply", () => {
  test("follow the channels the game declares", () => {
    const iracing = unsupportedDetectors("iracing");
    expect(iracing).toContain("tire-lockup");
    expect(iracing).toContain("driving-abs-activation");
    expect(iracing).toContain("driving-unused-drs");
    expect(unsupportedDetectors("f1-2025")).not.toContain("driving-unused-drs");
    expect(unsupportedDetectors("acc")).not.toContain("driving-abs-activation");
  });

  test("leave out what only one lap might lack", () => {
    for (const { id } of gameAdapters({ gt7: true })) {
      const unsupported = unsupportedDetectors(id);
      for (const lapOnly of ["driving-low-pedal-window", "driving-kerb-riding", "driving-coasting"]) expect(unsupported).not.toContain(lapOnly);
    }
  });
});
