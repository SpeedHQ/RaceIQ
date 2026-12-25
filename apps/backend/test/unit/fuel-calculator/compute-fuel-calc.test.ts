import { expect, test } from "bun:test";
import { computeFuelCalc, type FuelCalcInput } from "@raceiq/shared/racing/fuel-calculator";

const base: FuelCalcInput = { mode: "laps", raceLaps: 20, raceMinutes: 30, marginLaps: 0, fuelPerLap: 2.5 };

test("laps mode multiplies laps plus margin by fuel per lap", () => {
  expect(computeFuelCalc(base)).toEqual({ lapsToCover: 20, fuelNeeded: 50 });
  expect(computeFuelCalc({ ...base, marginLaps: 1.5 })?.fuelNeeded).toBeCloseTo(53.75);
});

test("time mode rounds lap count up and adds the extra lap", () => {
  const result = computeFuelCalc({ ...base, mode: "time", raceMinutes: 30, avgLapTimeMs: 100_000 });
  expect(result?.lapsToCover).toBe(19);
  const exact = computeFuelCalc({ ...base, mode: "time", raceMinutes: 10, avgLapTimeMs: 60_000 });
  expect(exact?.lapsToCover).toBe(11);
});

test("time mode without a usable lap time has no result", () => {
  expect(computeFuelCalc({ ...base, mode: "time" })).toBeNull();
  expect(computeFuelCalc({ ...base, mode: "time", avgLapTimeMs: 0 })).toBeNull();
});

test("fuelToAdd clamps at zero and stopsNeeded never goes negative", () => {
  expect(computeFuelCalc({ ...base, currentFuel: 80, capacity: 100 })).toEqual({ lapsToCover: 20, fuelNeeded: 50, fuelToAdd: 0, stopsNeeded: 0 });
  expect(computeFuelCalc({ ...base, currentFuel: 20, capacity: 20 })).toEqual({ lapsToCover: 20, fuelNeeded: 50, fuelToAdd: 30, stopsNeeded: 2 });
  expect(computeFuelCalc({ ...base, capacity: 50 })?.stopsNeeded).toBe(0);
});

test("optional outputs stay absent when their inputs are unknown", () => {
  const result = computeFuelCalc(base);
  expect(result).not.toHaveProperty("fuelToAdd");
  expect(result).not.toHaveProperty("stopsNeeded");
});

test("non-positive fuel per lap or race length has no result", () => {
  expect(computeFuelCalc({ ...base, fuelPerLap: 0 })).toBeNull();
  expect(computeFuelCalc({ ...base, raceLaps: 0 })).toBeNull();
});
