import { describe, expect, test } from "bun:test";
import type { DerivationContext } from "@raceiq/shared/telemetry/derivations/contracts";
import { getBuiltinTelemetryDerivation } from "@raceiq/telemetry-core/telemetry/derivations/builtins";

const derivation = getBuiltinTelemetryDerivation("timing.competitor.relative-gap")!;

interface Inputs {
  estimated?: number[];
  fraction?: number[];
  location?: (number | string)[];
  cars?: number[];
  paceCar?: boolean[];
  classLap?: number[];
  player?: number;
}

function evaluate(inputs: Inputs): unknown {
  const arrays: Record<string, ArrayLike<unknown> | undefined> = {
    "timing.competitor.estimated-time": inputs.estimated,
    "timing.competitor.lap-fraction": inputs.fraction,
    "race.competitor.track-location": inputs.location,
    "race.competitor.car-index": inputs.cars,
    "race.competitor.is-pace-car": inputs.paceCar,
    "timing.competitor.class-estimated-lap-time": inputs.classLap,
  };
  const context: DerivationContext = {
    number: (id) => (id === "identity.player-car-index" ? inputs.player : undefined),
    boolean: () => undefined,
    text: () => undefined,
    array: (id) => arrays[id],
    unavailable: (reason) => ({ state: "missing", reason }),
    value: (value) => ({ state: "ok", value }),
  };
  const result = derivation.evaluate(context);
  return result.state === "ok" ? result.value : result;
}

const LAP = 100;
const base = (overrides: Inputs): Inputs => ({
  location: [3, 3, 3],
  paceCar: [false, false, false],
  classLap: [LAP, LAP, LAP],
  player: 0,
  ...overrides,
});

describe("timing.competitor.relative-gap derivation", () => {
  test("is signed with negative = ahead on track and zero for the player", () => {
    expect(
      evaluate(base({ estimated: [50, 53, 47.5], fraction: [0.5, 0.53, 0.475] })),
    ).toEqual([0, -3, 2.5]);
  });

  test("wraps across the start/finish line using the class estimated lap time", () => {
    // Player just before the line: a car just past it is ahead, a car just before it behind.
    expect(
      evaluate(base({ estimated: [99, 1, 97], fraction: [0.99, 0.01, 0.97] })),
    ).toEqual([0, -2, 2]);
    // Player just past the line: a car just before it is behind, one past it ahead.
    expect(
      evaluate(base({ estimated: [1, 99, 3], fraction: [0.01, 0.99, 0.03] })),
    ).toEqual([0, 2, -2]);
  });

  test("returns null for the pace car, off-track and not-in-world cars", () => {
    const result = evaluate({
      estimated: [10, 11, 12, 13, 14],
      fraction: [0.1, 0.11, 0.12, 0.13, 0.14],
      location: [3, 3, 0, -1, 1],
      paceCar: [false, true, false, false, false],
      classLap: [LAP, LAP, LAP, LAP, LAP],
      player: 0,
    });
    expect(result).toEqual([0, null, null, null, -4]);
  });

  test("matches roster-ordered named locations to their cars", () => {
    expect(evaluate({
      estimated: [0, 10, 0, 13, 14, 15],
      fraction: [-1, 0.1, -1, 0.13, 0.14, 0.15],
      location: ["track", "track", "off-track", "pit-stall"],
      cars: [1, 3, 4, 5],
      paceCar: [true, false, false, false, false, false],
      classLap: [LAP, LAP, LAP, LAP, LAP, LAP],
      player: 3,
    })).toEqual([null, 3, null, 0, null, -2]);
  });

  test("returns all null when the player is missing, not in world or the pace car", () => {
    const common = { estimated: [10, 11], fraction: [0.1, 0.11], classLap: [LAP, LAP] };
    expect(evaluate({ ...common, location: [3, 3], paceCar: [false, false], player: undefined })).toEqual([null, null]);
    expect(evaluate({ ...common, location: [3, 3], paceCar: [false, false], player: 7 })).toEqual([null, null]);
    expect(evaluate({ ...common, location: [-1, 3], paceCar: [false, false], player: 0 })).toEqual([null, null]);
    expect(evaluate({ ...common, location: [3, 3], paceCar: [true, false], player: 0 })).toEqual([null, null]);
  });

  test("is unavailable when a competitor array is missing", () => {
    expect(evaluate(base({ estimated: [1, 2], fraction: undefined }))).toMatchObject({ state: "missing" });
  });
});
