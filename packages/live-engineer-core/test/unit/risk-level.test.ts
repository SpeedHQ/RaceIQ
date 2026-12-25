import { describe, expect, test } from "bun:test";
import { isCalloutRiskLevel, riskLevelFor } from "@raceiq/shared/telemetry/live/gap-trend";

describe("riskLevelFor", () => {
  test.each([
    [0, 0, "clean"], [0, 1, "low"], [0, 2, "low"], [1, 0, "low"], [0, 3, "medium"], [2, 0, "medium"], [1, 1, "medium"], [0, 5, "high"], [3, 0, "high"],
  ] as const)("%i incidents, %i cuts -> %s", (incidentCount, trackCutCount, level) => {
    expect(riskLevelFor({ incidentCount, trackCutCount })).toBe(level);
  });

  test("only medium and high are called out", () => {
    expect(["clean", "low", "medium", "high"].map((level) => isCalloutRiskLevel(level as never))).toEqual([false, false, true, true]);
  });
});
