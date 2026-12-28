import { describe, expect, test } from "bun:test";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { measurePitStop } from "@raceiq/race-strategy-core/server/pit-stop-measurement";
import { weatherCategory, weatherCategoryForWetness, wetnessBucket } from "@raceiq/race-strategy-core/server/strategy-context";

function packet(gameId: TelemetryPacket["gameId"], fields: Partial<TelemetryPacket> = {}): TelemetryPacket {
  return { gameId, TimestampMS: 0, LapNumber: 1, ...fields } as TelemetryPacket;
}

function f1(weather: number, rainPercentage?: number): TelemetryPacket {
  return packet("f1-2025", { f1: { weather, ...(rainPercentage === undefined ? {} : { rainPercentage }) } as NonNullable<TelemetryPacket["f1"]> });
}

function acc(rainIntensity: number, trackGripStatus: string, rainIntensityCode?: number): TelemetryPacket {
  return packet("acc", {
    acc: {
      rainIntensity,
      trackGripStatus,
      ...(rainIntensityCode === undefined ? {} : { rainIntensityCode }),
    } as NonNullable<TelemetryPacket["acc"]>,
  });
}

function iracing(trackWetness: number): TelemetryPacket {
  return packet("iracing", { iracing: { trackWetness } as NonNullable<TelemetryPacket["iracing"]> });
}

function lmu(rainIntensity: number | undefined): TelemetryPacket {
  return packet("lmu", { lmu: rainIntensity === undefined ? {} as NonNullable<TelemetryPacket["lmu"]> : { rainIntensity } as NonNullable<TelemetryPacket["lmu"]> });
}

describe("wetness buckets", () => {
  test("F1 uses weather type and rain percentage", () => {
    expect(wetnessBucket(f1(0))).toBe("dry");
    expect(wetnessBucket(f1(2, 10))).toBe("dry");
    expect(wetnessBucket(f1(3, 10))).toBe("damp");
    expect(wetnessBucket(f1(3, 50))).toBe("wet");
    expect(wetnessBucket(f1(4, 10))).toBe("wet");
    expect(wetnessBucket(f1(4, 80))).toBe("very-wet");
    expect(wetnessBucket(f1(5))).toBe("very-wet");
    expect(wetnessBucket(f1(6))).toBe("unknown");
  });

  test("ACC uses rain intensity and track grip", () => {
    expect(wetnessBucket(acc(0, "optimal"))).toBe("dry");
    expect(wetnessBucket(acc(0.1, "unknown"))).toBe("damp");
    expect(wetnessBucket(acc(0.5, "unknown"))).toBe("wet");
    expect(wetnessBucket(acc(0.9, "unknown"))).toBe("very-wet");
    expect(wetnessBucket(acc(0, "damp"))).toBe("damp");
    expect(wetnessBucket(acc(0, "wet"))).toBe("wet");
    expect(wetnessBucket(acc(0, "flooded"))).toBe("very-wet");
    expect(wetnessBucket(acc(0, "unknown", 0))).toBe("dry");
    expect(wetnessBucket(acc(0, "unknown", 2))).toBe("wet");
    expect(wetnessBucket(packet("acc", { acc: { rainIntensity: 0, trackGripStatus: "unknown" } as NonNullable<TelemetryPacket["acc"]> }))).toBe("dry");
  });

  test("iRacing maps TrackWetness categories", () => {
    expect(wetnessBucket(iracing(0))).toBe("unknown");
    expect(wetnessBucket(iracing(1))).toBe("dry");
    expect(wetnessBucket(iracing(2))).toBe("dry");
    expect(wetnessBucket(iracing(3))).toBe("damp");
    expect(wetnessBucket(iracing(4))).toBe("wet");
    expect(wetnessBucket(iracing(5))).toBe("wet");
    expect(wetnessBucket(iracing(6))).toBe("very-wet");
    expect(wetnessBucket(iracing(7))).toBe("very-wet");
  });

  test("LMU maps rain intensity and rejects missing or invalid values", () => {
    expect(wetnessBucket(lmu(0))).toBe("dry");
    expect(wetnessBucket(lmu(0.1))).toBe("damp");
    expect(wetnessBucket(lmu(0.5))).toBe("wet");
    expect(wetnessBucket(lmu(0.9))).toBe("very-wet");
    expect(wetnessBucket(lmu(1.1))).toBe("unknown");
    expect(wetnessBucket(lmu(-0.1))).toBe("unknown");
    expect(wetnessBucket(lmu(undefined))).toBe("unknown");
  });

  test("Forza and AC Evo always report unknown", () => {
    expect(wetnessBucket(packet("fm-2023", { Fuel: 0.5 }))).toBe("unknown");
    expect(wetnessBucket(packet("ac-evo", { acc: { rainIntensity: 1, trackGripStatus: "flooded", pitStatus: "in_pit" } as NonNullable<TelemetryPacket["acc"]> }))).toBe("unknown");
  });

  test("weather category projects buckets and preserves existing game support", () => {
    expect(weatherCategoryForWetness("dry")).toBe("dry");
    expect(weatherCategoryForWetness("damp")).toBe("wet");
    expect(weatherCategoryForWetness("wet")).toBe("wet");
    expect(weatherCategoryForWetness("very-wet")).toBe("wet");
    expect(weatherCategoryForWetness("unknown")).toBeNull();
    expect(weatherCategory(f1(3))).toBe("wet");
    expect(weatherCategory(lmu(0))).toBe("dry");
    expect(weatherCategory(lmu(0.1))).toBe("wet");
    expect(weatherCategory(lmu(1.1))).toBeNull();
    expect(weatherCategory(acc(0.5, "wet"))).toBeNull();
    expect(weatherCategory(iracing(5))).toBeNull();
  });
});

describe("measurePitStop", () => {
  test("uses the median of at least three clean stint laps and includes stationary time", () => {
    const result = measurePitStop({
      inLapSeconds: 98,
      outLapSeconds: 107,
      cleanStintLapSeconds: [90, 91, 89],
      paceModelLapSeconds: 80,
      stationarySeconds: 5,
      stationaryIn: "out-lap",
    });
    expect(result).toEqual({
      referenceLapSeconds: 90,
      referenceSource: "stint-median",
      inLapSeconds: 98,
      outLapSeconds: 107,
      inLapLossSeconds: 8,
      outLapLossSeconds: 17,
      stationarySeconds: 5,
      stationaryIn: "out-lap",
      totalLossSeconds: 25,
    });
  });

  test("uses the pace model when fewer than three clean laps exist", () => {
    const result = measurePitStop({
      inLapSeconds: 98,
      outLapSeconds: 107,
      cleanStintLapSeconds: [90, 91],
      paceModelLapSeconds: 90,
      stationarySeconds: 5,
      stationaryIn: "in-lap",
    });
    expect(result?.referenceLapSeconds).toBe(90);
    expect(result?.referenceSource).toBe("pace-model");
    expect(result?.totalLossSeconds).toBe(25);
  });

  test("returns null with under three clean laps and no pace model", () => {
    expect(measurePitStop({
      inLapSeconds: 98,
      outLapSeconds: 107,
      cleanStintLapSeconds: [90, 91],
      paceModelLapSeconds: null,
    })).toBeNull();
  });

  test("returns null when either side of the pit visit has no completed lap", () => {
    expect(measurePitStop({ inLapSeconds: 98, outLapSeconds: null, cleanStintLapSeconds: [90, 90, 90] })).toBeNull();
    expect(measurePitStop({ inLapSeconds: null, outLapSeconds: 107, cleanStintLapSeconds: [90, 90, 90] })).toBeNull();
    expect(measurePitStop({ inLapSeconds: 0, outLapSeconds: 107, cleanStintLapSeconds: [90, 90, 90] })).toBeNull();
  });

  test("filters unusable clean laps and defaults stationary values", () => {
    const result = measurePitStop({
      inLapSeconds: 98,
      outLapSeconds: 107,
      cleanStintLapSeconds: [90, Number.NaN, -1, 0],
      paceModelLapSeconds: 92,
      stationarySeconds: -4,
    });
    expect(result?.referenceLapSeconds).toBe(92);
    expect(result?.referenceSource).toBe("pace-model");
    expect(result?.stationarySeconds).toBe(0);
    expect(result?.stationaryIn).toBe("in-lap");
  });
});
