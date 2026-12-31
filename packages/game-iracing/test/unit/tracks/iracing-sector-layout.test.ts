import { describe, expect, spyOn, test } from "bun:test";
import { IRACING_LAP_DETECTOR_POLICY } from "@raceiq/game-iracing/lap-policy";
import { computeLapSectors } from "@raceiq/telemetry-core/processor/sectors";
import { normalizeIRacingFrame } from "@raceiq/game-iracing/normalizer";
import type { IRacingSourceFrameV2 } from "@raceiq/capture-formats/iracing/source-frame";
import { SectorTracker } from "@raceiq/backend-core/live-strategy/sector-tracker";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import type { LiveSectorData } from "@raceiq/shared/racing/live/types";

initGameAdapters();

function sourceFrame(sectorStarts: number[]): IRacingSourceFrameV2 {
  return {
    schemaVersion: 2,
    session: {
      sessionId: 1,
      subSessionId: 2,
      sessionNum: 0,
      driverCarIdx: 0,
      trackId: 99,
      trackName: "Test Track",
      trackLengthM: 2350,
      sectorStarts,
      carId: 42,
      carName: "Test Car",
      carClassId: 8,
      carClassName: "Test Class",
      engineIdleRpm: 900,
      engineRedlineRpm: 8500,
      engineCylinderCount: 8,
    },
    values: {
      Lap: 1,
      LapDist: 100,
      LapDistPct: 0.05,
      SessionTime: 1,
      LapCurrentLapTime: 1,
    },
  };
}

function lapPackets(sectorStarts: number[]): TelemetryPacket[] {
  return Array.from({ length: 101 }, (_, index) => {
    const fraction = index / 100;
    return {
      gameId: "iracing",
      CurrentLap: fraction * 32,
      DistanceTraveled: fraction * 2350,
      iracing: {
        trackLengthM: 2350,
        lapDistancePct: fraction,
        sectorStarts,
      },
    } as TelemetryPacket;
  });
}

describe("iRacing native sector layouts", () => {
  test("keeps native split metadata but times laps in RaceIQ's three sectors", async () => {
    for (const sectorStarts of [[0.0000005, 0.5], [0, 0.1, 0.25, 0.45, 0.7, 0.85]]) {
      expect(normalizeIRacingFrame(sourceFrame(sectorStarts)).iracing?.sectorStarts).toEqual(sectorStarts);

      const packets = lapPackets(sectorStarts);
      const sectors = computeLapSectors("99", "iracing", packets, 32, { sectors: { s1End: 1 / 3, s2End: 2 / 3 }, policy: IRACING_LAP_DETECTOR_POLICY });
      expect(sectors).toHaveLength(3);
      expect(sectors!.reduce((sum, time) => sum + time, 0)).toBeCloseTo(32, 6);

      const liveTracker = new SectorTracker();
      await liveTracker.reset("99", "iracing", "42");
      let live: LiveSectorData | null = null;
      for (const packet of packets) live = liveTracker.feed(packet);
      expect(live?.sectorCount).toBe(3);
      expect(live?.currentTimes).toHaveLength(3);
    }
  });

  test("logs a malformed layout once instead of dropping it silently", () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const malformed = [0, 0.5, 0.5];
      expect(
        normalizeIRacingFrame(sourceFrame(malformed)).iracing?.sectorStarts,
      ).toEqual([]);
      expect(
        normalizeIRacingFrame(sourceFrame(malformed)).iracing?.sectorStarts,
      ).toEqual([]);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0]?.[0]).toContain(
        "Ignoring malformed native sector layout",
      );
    } finally {
      warn.mockRestore();
    }
  });
});
