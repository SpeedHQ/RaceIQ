import { describe, expect, test } from "bun:test";
import { cleanLapAverageFromLaps } from "@raceiq/shared/racing/live/clean-lap-average";

describe("cleanLapAverageFromLaps", () => {
  test("needs two clean laps", () => {
    expect(cleanLapAverageFromLaps([90])).toBeNull();
    expect(cleanLapAverageFromLaps([90, 90])).toBe(90);
  });

  test("drops pit and cut laps with the pit tracker's outlier rule", () => {
    expect(cleanLapAverageFromLaps([90, 90, 90, 250, 20, 92])).toBeCloseTo(90.5, 5);
  });

  test("averages only the last five clean laps", () => {
    expect(cleanLapAverageFromLaps([100, 90, 90, 90, 90, 90])).toBe(90);
  });
});
