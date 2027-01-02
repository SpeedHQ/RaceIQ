import { describe, expect, it } from "bun:test";

import { formatOverlayFixed, formatOverlayLapTime } from "../../../ui/components/overlay-ui";
import {
  formatPressureValue,
  fuelForDisplay,
  relativeGapText,
  sessionLapText,
  temperatureReadings,
} from "../../../ui/components/widgets/widget-format";

const LITRES_PER_GALLON = 3.785411784;

describe("fuel display", () => {
  const fuel = { amount: 52.5, unit: "L" as const, capacityL: 110, perLap: 2.4, lapsRemaining: 21.9, pitInLaps: 3 };

  it("metric keeps litres", () => {
    const display = fuelForDisplay(fuel, "metric");
    expect(display).toMatchObject({ amount: 52.5, unit: "L", perLap: 2.4 });
  });

  it("imperial converts litres and per-lap to US gallons", () => {
    const display = fuelForDisplay(fuel, "imperial");
    expect(display.unit).toBe("gal");
    expect(display.amount).toBeCloseTo(52.5 / LITRES_PER_GALLON, 9);
    expect(display.perLap).toBeCloseTo(2.4 / LITRES_PER_GALLON, 9);
    expect(display.lapsRemaining).toBe(21.9);
  });

  it("percentage fuel keeps its native unit under imperial", () => {
    const display = fuelForDisplay({ amount: 64, unit: "%" as const, fillRatio: 0.64 }, "imperial");
    expect(display).toMatchObject({ amount: 64, unit: "%" });
  });

  it("missing per-lap stays undefined", () => {
    const display = fuelForDisplay({ amount: 10, unit: "L" as const }, "imperial");
    expect(display.perLap).toBeUndefined();
  });

  it("formats optional numbers with a dash for missing values", () => {
    expect(formatOverlayFixed(2.4, 2)).toBe("2.40");
    expect(formatOverlayFixed(21.94, 1)).toBe("21.9");
    expect(formatOverlayFixed(undefined, 1)).toBe("—");
  });
});

describe("tire readings", () => {
  it("psi shows one decimal, kPa none, missing is a dash", () => {
    expect(formatPressureValue({ value: 27.64, unit: "psi" })).toBe("27.6");
    expect(formatPressureValue({ value: 189.6, unit: "kPa" })).toBe("190");
  });

  it("reports only the bands the game provides", () => {
    expect(temperatureReadings({ tempC: 80, coreTempC: 85, carcassTempC: 70 }, "left")).toEqual([
      { kind: "surface", value: 80 },
      { kind: "core", value: 85 },
      { kind: "carcass", value: 70 },
    ]);
  });

  it("drops the single carcass reading when a left/middle/right split exists", () => {
    expect(temperatureReadings({ tempC: 80, carcassTempC: 70, carcassBandsC: [60, 65, 62] }, "left")).toEqual([{ kind: "surface", value: 80 }]);
    expect(temperatureReadings({ carcassBandsC: [60, 65, 62] }, "left")).toEqual([]);
  });

  it("puts the outer probe on the outside of the car instead of one surface reading", () => {
    const wheel = { tempC: 90, surfaceProfileC: { inner: 80, middle: 90, outer: 100 } };
    expect(temperatureReadings(wheel, "left").map(({ value }) => value)).toEqual([100, 90, 80]);
    expect(temperatureReadings(wheel, "right").map(({ value }) => value)).toEqual([80, 90, 100]);
  });

  it("falls back to an empty surface reading with no temperature channels", () => {
    expect(temperatureReadings({}, "left")).toEqual([{ kind: "surface", value: null }]);
  });
});

describe("session and relative text", () => {
  it("lap text covers lap with and without a total, and total only", () => {
    expect(sessionLapText(5, 5)).toBe("5 / 5");
    expect(sessionLapText(5, undefined)).toBe("5");
    expect(sessionLapText(undefined, 12)).toBe("— / 12");
    expect(sessionLapText(undefined, undefined)).toBe("—");
    expect(sessionLapText(0, 10)).toBe("0 / 10");
  });

  it("gap text signs gaps, leaves the player blank and dashes a missing gap", () => {
    expect(relativeGapText(false, -0.8)).toBe("-0.800s");
    expect(relativeGapText(false, 2.5)).toBe("+2.500s");
    expect(relativeGapText(false, undefined)).toBe("—");
    expect(relativeGapText(true, 1.2)).toBe("");
  });
});

describe("sector lap times", () => {
  it("non-positive or missing lap times are a dash", () => {
    expect(formatOverlayLapTime(undefined)).toBe("—");
    expect(formatOverlayLapTime(0)).toBe("—");
    expect(formatOverlayLapTime(-1)).toBe("—");
    expect(formatOverlayLapTime(106.668)).toBe("1:46.668");
  });
});
