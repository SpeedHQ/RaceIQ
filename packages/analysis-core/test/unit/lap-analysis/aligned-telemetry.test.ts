import { describe, expect, test } from "bun:test";
import { alignLapSet, prepareLapSetAlignmentIndex, type AlignmentLapInput } from "@raceiq/analysis-core/racing/laps/alignment/build";
import type { IRacingExtendedData } from "@raceiq/shared/telemetry/iracing";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";

function telemetry(wearRR: number[] = [0, 0.1, 0.2]): TelemetryPacket[] {
  return [0, 1, 2].map((distance, index) => ({
    DistanceTraveled: distance,
    CurrentLap: index,
    TimestampMS: index * 1_000,
    Speed: 20 + index,
    Accel: 128,
    Brake: 0,
    Steer: 0,
    CurrentEngineRpm: 4_000 + index,
    Gear: 3,
    PositionX: 0,
    PositionZ: 0,
    Yaw: 0,
    Fuel: 50 - index,
    TireWearFL: index / 10,
    TireWearFR: index / 10,
    TireWearRL: index / 10,
    TireWearRR: wearRR[index],
    TireTempFL: 80,
    TireTempFR: 81,
    TireTempRL: 82,
    TireTempRR: 83,
    TirePressureFrontLeft: 27,
    TirePressureFrontRight: 28,
    TirePressureRearLeft: 29,
    TirePressureRearRight: 30,
    BrakeTempFrontLeft: 300,
    BrakeTempFrontRight: 301,
    BrakeTempRearLeft: 302,
    BrakeTempRearRight: 303,
  })) as TelemetryPacket[];
}

function input(lapId: number, wearRR?: number[]): AlignmentLapInput {
  return {
    lapId,
    lapNumber: lapId,
    lapTime: 60 + lapId,
    isValid: true,
    telemetry: telemetry(wearRR),
    sectorTimes: [20, 21, 22],
    sectorStarts: [0.33, 0.67],
  };
}

describe("aligned telemetry", () => {
  test("keeps ordered laps on an endpoint-inclusive one-metre grid", () => {
    const set = alignLapSet([input(3), input(1), input(2)], { gridStepMeters: 1 });
    expect([...set.distanceMeters]).toEqual([0, 1, 2]);
    expect(set.distanceStartMeters).toBe(0);
    expect(set.distanceEndMeters).toBe(2);
    expect(set.stepMeters).toBe(1);
    expect(set.laps.map((lap) => lap.lapId)).toEqual([3, 1, 2]);
    expect(set.laps[0]?.sectorTimes).toEqual([20, 21, 22]);
    expect(set.laps[0]?.sectorStarts).toEqual([0.33, 0.67]);
  });

  test("retains zero wear and requires every wheel channel", () => {
    const available = alignLapSet([input(1)], { gridStepMeters: 1 }).laps[0]!;
    expect(available.tireWear).not.toBeNull();
    expect(available.tireWear?.FL[0]).toBe(0);
    expect(available.tireWear?.RR[0]).toBe(0);

    const unavailable = alignLapSet([input(2, [-1, Number.NaN, -1])], { gridStepMeters: 1 }).laps[0]!;
    expect(unavailable.tireWear).toBeNull();
  });

  test("falls back from projection to iRacing fractions and then raw distance", () => {
    const iracing = input(1).telemetry.map((packet, index) => ({
      ...packet,
      PositionX: 0,
      PositionZ: 0,
      iracing: {
        sessionTick: index,
        sessionNum: 1,
        sessionType: "practice",
        driverCarIdx: 0,
        trackLengthM: 2,
        lapDistanceM: [1.6, 1.9, 0.1][index]!,
        lapDistancePct: [0.8, 0.95, 0.05][index]!,
        onPitRoad: false,
        playerTrackSurface: 3,
        incidents: 0,
        trackWetness: 0,
        carName: "test",
        carClassName: "test",
        trackName: "test",
      } satisfies IRacingExtendedData,
    }));
    const fractional = alignLapSet([{ ...input(1), telemetry: iracing }], { gridStepMeters: 1 });
    expect(fractional.distanceEndMeters).toBe(2);
    expect(fractional.laps[0]!.sourceIndices.length).toBe(fractional.distanceMeters.length);

    const raw = alignLapSet([{ ...input(2), telemetry: input(2).telemetry.map((packet) => ({ ...packet, PositionX: 0, PositionZ: 0 })) }], { gridStepMeters: 1 });
    expect([...raw.distanceMeters]).toEqual([0, 1, 2]);
  });

  test("prefers valid lap closest to track length and caps dense ranges", () => {
    const short = input(1);
    const long = { ...input(2), telemetry: input(2).telemetry.map((packet) => ({ ...packet, DistanceTraveled: packet.DistanceTraveled * 2 })) };
    const index = prepareLapSetAlignmentIndex([short, long], { gridStepMeters: 0.001, trackLengthMeters: 4 });
    expect(index.referenceLapId).toBe(2);
    const ranged = alignLapSet([short, long], {
      gridStepMeters: 0.001,
      distanceRangeMeters: { start: -10, end: 100_000 },
      preparedIndex: index,
    });
    expect(ranged.distanceStartMeters).toBe(0);
    expect(ranged.distanceMeters.length).toBeLessThanOrEqual(50_000);
  });

  test("projects through repeated reference points without reversing progress or losing missing positions", () => {
    const reference = Array.from({ length: 202 }, (_, i) => {
      const distance = Math.max(0, i - 1) * 10;
      return { ...telemetry()[0], DistanceTraveled: distance, PositionX: 100 + distance, PositionZ: 10 };
    });
    const distances = [0, 10, 20, 15, 30, 40, 50, ...Array.from({ length: 195 }, (_, i) => 60 + i * 10)];
    const candidate = distances.map((distance, i) => ({
      ...reference[i],
      DistanceTraveled: i * 10,
      PositionX: i === 5 ? Number.NaN : 100 + distance,
    }));
    const index = prepareLapSetAlignmentIndex([
      { ...input(1), telemetry: reference },
      { ...input(2), telemetry: candidate },
    ], { gridStepMeters: 1, trackLengthMeters: 2000 });
    expect(index.referenceLapId).toBe(1);
    const projected = index.distancesByLapId.get(2)!;
    expect(projected.slice(0, 7)).toEqual([0, 10, 20, 20, 30, 30, 50]);
    expect(projected.at(-1)).toBe(2000);
    expect(projected.every((distance, i) => i === 0 || distance >= projected[i - 1])).toBe(true);
  });

  test("rejects empty alignment input", () => {
    expect(() => alignLapSet([], { gridStepMeters: 1 })).toThrow("At least one lap required");
  });
});

test("completed invalid laps define the map instead of an unfinished session tail", () => {
  const base = input(1).telemetry[0]!;
  const packets = Array.from({ length: 101 }, (_, i) => ({ ...base,
    DistanceTraveled: i * 20, CurrentLap: i * 0.7, TimestampMS: i * 700,
    PositionX: 300 * Math.cos(i / 100 * 2 * Math.PI),
    PositionZ: 200 * Math.sin(i / 100 * 2 * Math.PI),
  }));
  const completed = { ...input(1), isValid: false, telemetry: packets };
  const unfinished = { ...input(4), lapTime: 0, isValid: false, telemetry: packets.slice(0, 4) };
  for (const laps of [[completed, unfinished], [unfinished, completed]]) {
    const set = alignLapSet(laps, { gridStepMeters: 1 });
    expect(set.referenceLapId).toBe(completed.lapId);
    expect(set.nominalSpanMeters).toBe(2000);
    const trace = set.laps.find(lap => lap.lapId === completed.lapId)!;
    expect(Math.max(...trace.positionX) - Math.min(...trace.positionX)).toBeGreaterThan(590);
    expect(Math.max(...trace.positionZ) - Math.min(...trace.positionZ)).toBeGreaterThan(390);
    expect(set.laps.map(lap => lap.lapId)).toEqual(laps.map(lap => lap.lapId));
  }
});

test("projected laps keep the distance the game records, not uniformly scaled path length", () => {
  const lap = (lateral: number) => Array.from({ length: 101 }, (_, index) => ({
    ...telemetry()[0]!,
    DistanceTraveled: index <= 50 ? index * 9 : 450 + (index - 50) * 11,
    CurrentLap: index,
    PositionX: 100 + index * 10,
    PositionZ: 100 + lateral,
  }));
  const index = prepareLapSetAlignmentIndex(
    [{ ...input(1), telemetry: lap(0) }, { ...input(2), telemetry: lap(2) }],
    { gridStepMeters: 1 },
  );
  for (const lapId of [1, 2]) {
    const distances = index.distancesByLapId.get(lapId)!;
    expect(distances[25]).toBeCloseTo(225, 3);
    expect(distances[50]).toBeCloseTo(450, 3);
    expect(distances[100]).toBeCloseTo(1000, 3);
  }
});

test("alignment follows the driven path while the game holds its lap distance between refreshes", () => {
  const base = input(1).telemetry[0]!;
  const telemetry = Array.from({ length: 201 }, (_, index) => ({ ...base,
    DistanceTraveled: Math.floor(index / 20) * 20, CurrentLap: index / 100, TimestampMS: index * 10, PositionX: index + 1, PositionZ: 0,
  }));
  const index = prepareLapSetAlignmentIndex([{ ...input(1), telemetry }, { ...input(2), telemetry }], { gridStepMeters: 1 });
  for (const lapId of [1, 2]) {
    for (const [frame, distance] of index.distancesByLapId.get(lapId)!.entries()) expect(distance).toBeCloseTo(frame, 6);
  }
});
