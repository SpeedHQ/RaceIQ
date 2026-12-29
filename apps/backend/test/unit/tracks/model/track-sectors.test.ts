import { describe, test, expect } from "bun:test";
import { loadTrackSectorsFor } from "@raceiq/shared/racing/tracks/storage/meta";
import { ACC_LAP_DETECTOR_POLICY } from "@raceiq/game-acc/lap-policy";
import { AMS2_LAP_DETECTOR_POLICY } from "@raceiq/game-ams2/lap-policy";
import { F1_2025_LAP_DETECTOR_POLICY } from "@raceiq/game-f1-2025/lap-policy";
import { computeLapSectors } from "@raceiq/telemetry-core/processor/sectors";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import type { GameId } from "@raceiq/shared/games/ids";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";

initGameAdapters();

/**
 * Build a synthetic lap: 200 packets uniformly distributed across the lap.
 * DistanceTraveled goes from 0 to trackLength, CurrentLap from 0 to lapTime.
 */
function makeLapPackets(
  trackLength: number,
  lapTime: number,
  gameId: GameId,
  opts: { f1Sectors?: { s1: number; s2: number } } = {},
): TelemetryPacket[] {
  const count = 200;
  const packets: TelemetryPacket[] = [];
  for (let i = 0; i < count; i++) {
    const frac = i / (count - 1);
    const isLast = i === count - 1;
    const f1 = gameId === "f1-2025" && opts.f1Sectors
      ? {
          // SessionHistory exposes per-lap sector entries; the computation
          // code looks up lapSectors[LapNumber]. Stamp the final packet
          // with a populated entry.
          lastS1: isLast ? opts.f1Sectors.s1 : 0,
          lastS2: isLast ? opts.f1Sectors.s2 : 0,
          lastS3: isLast ? lapTime - opts.f1Sectors.s1 - opts.f1Sectors.s2 : 0,
          lapSectors: isLast
            ? {
                1: {
                  s1: opts.f1Sectors.s1,
                  s2: opts.f1Sectors.s2,
                  s3: lapTime - opts.f1Sectors.s1 - opts.f1Sectors.s2,
                  lapTime,
                },
              }
            : undefined,
        }
      : undefined;
    packets.push({
      gameId,
      IsRaceOn: 1,
      TimestampMS: Math.round(frac * lapTime * 1000),
      DistanceTraveled: frac * trackLength,
      CurrentLap: frac * lapTime,
      LastLap: 0,
      BestLap: 0,
      LapNumber: 1,
      PositionX: 0,
      PositionZ: 0,
      Speed: 50,
      RacePosition: 1,
      Accel: 200,
      Brake: 0,
      Clutch: 0,
      HandBrake: 0,
      Gear: 3,
      Steer: 0,
      NormalizedDrivingLine: 0,
      NormalizedAIBrakeDifference: 0,
      Boost: 0,
      Fuel: 50,
      CurrentRaceTime: frac * lapTime,
      ...(f1 ? { f1 } : {}),
    } as unknown as TelemetryPacket);
  }
  return packets;
}

describe("per-game track sectors — geometry sidecars", () => {
  test("silverstone f1-2025 sectors load", () => {
    const sectors = loadTrackSectorsFor("silverstone", "f1-2025");
    expect(sectors).toBeDefined();
    expect(sectors!.s1End).toBeCloseTo(0.314, 3);
    expect(sectors!.s2End).toBeCloseTo(0.636, 3);
  });

  test("silverstone fm-2023 sectors load with source", () => {
    const sectors = loadTrackSectorsFor("silverstone", "fm-2023");
    expect(sectors).toBeDefined();
    expect(sectors!.s1End).toBeCloseTo(0.3287, 4);
    expect(sectors!.s2End).toBeCloseTo(0.7101, 4);
    expect(sectors!.source).toBe("corner-anchored");
  });

  test("silverstone sectors differ per game", () => {
    const f1 = loadTrackSectorsFor("silverstone", "f1-2025");
    const acc = loadTrackSectorsFor("silverstone", "acc");
    const fm = loadTrackSectorsFor("silverstone", "fm-2023");
    expect(f1!.s1End).not.toEqual(acc!.s1End);
    expect(f1!.s2End).not.toEqual(fm!.s2End);
    expect(acc!.s2End).not.toEqual(fm!.s2End);
  });

  test("austin has f1-2025 sectors", () => {
    const sectors = loadTrackSectorsFor("austin", "f1-2025");
    expect(sectors).toBeDefined();
    expect(sectors!.s1End).toBeCloseTo(0.294, 3);
    expect(sectors!.s2End).toBeCloseTo(0.646, 3);
  });
});

describe("computeLapSectors — sector source priority", () => {
  // Silverstone: 5891m, ~85s lap time for testing
  const TRACK_LENGTH = 5891;
  const LAP_TIME = 85;

  test("f1-2025 uses sector times from F1 SessionHistory packet", async () => {
    const f1Sectors = { s1: 26.7, s2: 27.4 };
    const packets = makeLapPackets(TRACK_LENGTH, LAP_TIME, "f1-2025", { f1Sectors });
    const sectors = await computeLapSectors("3004", "f1-2025", packets, LAP_TIME, { policy: F1_2025_LAP_DETECTOR_POLICY });
    expect(sectors).not.toBeNull();
    expect(sectors![0]).toBeCloseTo(f1Sectors.s1, 3);
    expect(sectors![1]).toBeCloseTo(f1Sectors.s2, 3);
    expect(sectors![2]).toBeCloseTo(LAP_TIME - f1Sectors.s1 - f1Sectors.s2, 3);
  });

  test("f1-2025 sector times sum to lap time", async () => {
    const f1Sectors = { s1: 27.123, s2: 28.456 };
    const packets = makeLapPackets(TRACK_LENGTH, LAP_TIME, "f1-2025", { f1Sectors });
    const sectors = await computeLapSectors("3004", "f1-2025", packets, LAP_TIME, { policy: F1_2025_LAP_DETECTOR_POLICY });
    expect(sectors).not.toBeNull();
    expect(sectors!.reduce((sum, time) => sum + time, 0)).toBeCloseTo(LAP_TIME, 3);
  });

  test("f1-2025 returns null when F1 packets don't carry sector times", async () => {
    // No opts.f1Sectors → no f1 sub-object. F1 must never fall back to
    // distance-fraction — the game is the authority on its own splits.
    const packets = makeLapPackets(TRACK_LENGTH, LAP_TIME, "f1-2025");
    const sectors = await computeLapSectors("3004", "f1-2025", packets, LAP_TIME, { policy: F1_2025_LAP_DETECTOR_POLICY });
    expect(sectors).toBeNull();
  });

});

test("AMS2 prefers native sectors and falls back from the grid distance reset", () => {
  const packets = makeLapPackets(1933, 66, "ams2");
  const ams2 = {
    carName: "Ginetta G40 Cup", trackName: "Brands Hatch Indy",
    trackLengthM: 1933, lapDistanceM: 0, sessionType: "race",
    lapInvalidated: false, inPits: false,
  };
  packets.unshift({ ...packets[0], ams2, CurrentLap: -1, DistanceTraveled: 1764 });
  packets.at(-1)!.ams2 = { ...ams2, currentSectorTimes: [28, 16, 22] };
  expect(computeLapSectors("test", "ams2", packets, 66, { policy: AMS2_LAP_DETECTOR_POLICY })).toEqual([28, 16, 22]);

  packets.at(-1)!.ams2!.currentSectorTimes = [28, 16, -1];
  const fallback = computeLapSectors("test", "ams2", packets, 66, { policy: AMS2_LAP_DETECTOR_POLICY });
  expect(fallback).toHaveLength(3);
  for (const sector of fallback ?? []) expect(Math.abs(sector - 22)).toBeLessThan(0.5);
});

test("sector times of a lap opening on the previous lap's clock match the same lap without it", () => {
  const lap = makeLapPackets(5891, 85, "ac-evo");
  const carried = [{ ...lap[0], CurrentLap: 92.446 }, ...lap.map(packet => ({ ...packet, LastLap: 92.421 }))];

  const expected = computeLapSectors("test", "ac-evo", lap, 85, { policy: undefined });
  const actual = computeLapSectors("test", "ac-evo", carried, 85, { policy: undefined });

  expect(expected).not.toBeNull();
  expect(actual).not.toBeNull();
  actual!.forEach((time, index) => expect(Math.abs(time - expected![index]!)).toBeLessThan(0.05));
  expect(actual!.reduce((sum, time) => sum + time, 0)).toBeCloseTo(85, 5);
});

test("ACC sectors follow the game's sector index, then distance when no change was recorded", () => {
  const lap = makeLapPackets(5891, 85, "acc");
  const indexed = lap.map((packet, index) => ({ ...packet, acc: { currentSectorIndex: index < 50 ? 0 : index < 120 ? 1 : 2 } }) as TelemetryPacket);
  const sectors = computeLapSectors("test", "acc", indexed, 85, { policy: ACC_LAP_DETECTOR_POLICY })!;
  expect(sectors[0]).toBeCloseTo(indexed[50]!.CurrentLap, 3);
  expect(sectors[1]).toBeCloseTo(indexed[120]!.CurrentLap - indexed[50]!.CurrentLap, 3);
  expect(sectors[2]).toBeCloseTo(85 - indexed[120]!.CurrentLap, 3);

  const distance = computeLapSectors("test", "acc", lap, 85, { policy: undefined });
  expect(distance).not.toBeNull();
  expect(computeLapSectors("test", "acc", lap, 85, { policy: ACC_LAP_DETECTOR_POLICY })).toEqual(distance);
});
