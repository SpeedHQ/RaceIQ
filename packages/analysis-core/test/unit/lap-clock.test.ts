import { describe, expect, test } from "bun:test";
import type { GameId } from "@raceiq/shared/games/ids";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { carriedLapFrames, lapClockSeconds, rebaseLegacyTimestamps } from "@raceiq/analysis-core/racing/laps/lap-clock";

function lap(clocks: number[], resetIndex: number, lastLap: number | null, gameId: GameId = "ac-evo"): TelemetryPacket[] {
  return clocks.map((CurrentLap, index) => ({
    gameId,
    CurrentLap,
    LastLap: index >= resetIndex ? lastLap : 0,
    TimestampMS: CurrentLap * 1000,
  }) as unknown as TelemetryPacket);
}

function carriedClocks(carried: number, reset = 0.04 + carried * 0.05): number[] {
  return [...Array.from({ length: carried }, (_, index) => 95 + index * 0.05), reset, reset + 0.05, reset + 0.1];
}

function expectNonDecreasing(values: ArrayLike<number>) {
  for (let index = 1; index < values.length; index++) expect(values[index]!).toBeGreaterThanOrEqual(values[index - 1]!);
}

describe("lapClockSeconds", () => {
  test("re-bases a single carried frame on the reported lap time", () => {
    const packets = lap(carriedClocks(1), 1, 94.96);
    expect(carriedLapFrames(packets)?.count).toBe(1);
    const clock = lapClockSeconds(packets);
    expect(clock[0]).toBeCloseTo(0.04, 6);
    expectNonDecreasing(clock);
  });

  test("treats a reset at exactly MAX_CARRIED_FRAMES as carried", () => {
    const packets = lap(carriedClocks(8), 8, 94.96);
    expect(carriedLapFrames(packets)?.count).toBe(8);
    const clock = lapClockSeconds(packets);
    expect(clock[0]).toBeCloseTo(0.04, 6);
    expectNonDecreasing(clock);
  });

  test("leaves a reset past MAX_CARRIED_FRAMES on the native clock", () => {
    const packets = lap(carriedClocks(9), 9, 94.96);
    expect(carriedLapFrames(packets)).toBeNull();
    expect(Array.from(lapClockSeconds(packets))).toEqual(packets.map(packet => packet.CurrentLap));
  });

  test.each([0, null])("falls back to a continuous clock when LastLap is %p", lastLap => {
    const packets = lap(carriedClocks(3), 3, lastLap);
    expect(carriedLapFrames(packets)?.count).toBe(3);
    const clock = lapClockSeconds(packets);
    expectNonDecreasing(clock);
    expect(clock[2]).toBeLessThanOrEqual(0);
    expect(clock[2]).toBeCloseTo(-0.05, 6);
    for (const value of clock) expect(Math.abs(value)).toBeLessThan(1);
  });

  test("falls back with a forward interval when only one frame is carried and LastLap is 0", () => {
    const clock = lapClockSeconds(lap(carriedClocks(1), 1, 0));
    expectNonDecreasing(clock);
    expect(clock[0]).toBeCloseTo(-0.05, 6);
  });

  test("falls back when the reported lap time is not below the first frame clock", () => {
    const clock = lapClockSeconds(lap(carriedClocks(3), 3, 95.5));
    expectNonDecreasing(clock);
    for (const value of clock) expect(Math.abs(value)).toBeLessThan(1);
  });

  test("handles empty and single-frame laps", () => {
    expect(lapClockSeconds([]).length).toBe(0);
    expect(carriedLapFrames([])).toBeNull();
    const single = lap([12.5], 0, 0);
    expect(Array.from(lapClockSeconds(single))).toEqual([12.5]);
  });

  test("leaves non-Kunos laps on the native clock", () => {
    const packets = lap(carriedClocks(3), 3, 94.96, "fm-2023");
    expect(carriedLapFrames(packets)).toBeNull();
    expect(Array.from(lapClockSeconds(packets))).toEqual(packets.map(packet => packet.CurrentLap));
  });
});

describe("rebaseLegacyTimestamps", () => {
  test("makes carried legacy timestamps monotonic and keeps recorder clocks", () => {
    const packets = lap(carriedClocks(3), 3, 94.96);
    expect(rebaseLegacyTimestamps(packets)).toBe(true);
    expectNonDecreasing(packets.map(packet => packet.TimestampMS));
    expect(packets[0]!.TimestampMS).toBeCloseTo(40, 3);

    const recorded = lap(carriedClocks(3), 3, 94.96);
    recorded.forEach((packet, index) => {
      packet.extendedRaceIQ = { frameTimeMs: 5000 + index };
      packet.TimestampMS = 5000 + index;
    });
    rebaseLegacyTimestamps(recorded);
    expect(recorded.map(packet => packet.TimestampMS)).toEqual(recorded.map((_, index) => 5000 + index));
  });

  test("ignores non-Kunos laps", () => {
    const packets = lap(carriedClocks(3), 3, 94.96, "fm-2023");
    expect(rebaseLegacyTimestamps(packets)).toBe(false);
    expect(packets[0]!.TimestampMS).toBe(95000);
  });
});
