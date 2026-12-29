import { expect, test } from "bun:test";
import { StrategyRebuild } from "@raceiq/race-strategy-core/server";
import type { LapCompleteEvent } from "@raceiq/game-sdk/lap-detection/types";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { initStrategyTestAdapters } from "../support/init";

initStrategyTestAdapters();

test("an in-lap finishing in the pit lane stays with the ending stint and one stop makes one boundary", () => {
  let time = 0;
  let distance = 0;
  let fuel = 50;
  const frame = (lap: number, pit: boolean, wear: number): TelemetryPacket => ({
    gameId: "acc", carId: "car", trackId: "track", LapNumber: lap, CurrentLap: 1, LastLap: 0,
    TimestampMS: (time += 100), DistanceTraveled: (distance += 1), Fuel: fuel,
    TireWearFL: wear, TireWearFR: wear, TireWearRL: wear, TireWearRR: wear,
    acc: { pitStatus: pit ? "in_pit_lane" : "out" },
  }) as TelemetryPacket;
  const laps: TelemetryPacket[][] = [];
  const drive = (lap: number, pit: (index: number) => boolean, wear: (index: number) => number, refuelAt = -1) => {
    const packets: TelemetryPacket[] = [];
    for (let index = 0; index < 10; index++) {
      fuel = index === refuelAt ? 50 : fuel - 0.2;
      packets.push(frame(lap, pit(index), wear(index)));
    }
    laps.push(packets);
  };
  drive(1, () => false, (index) => 0.1 + index * 0.001);
  drive(2, () => false, (index) => 0.11 + index * 0.001);
  drive(3, (index) => index >= 7, (index) => 0.12 + index * 0.001);
  drive(4, (index) => index < 6, (index) => index < 3 ? 0.13 : index < 4 ? 0.06 : 0.001 * index, 2);
  drive(5, () => false, (index) => 0.01 + index * 0.001);

  const rebuild = new StrategyRebuild(1, "local-player", "2026-01-01T00:00:00.000Z");
  laps.forEach((packets, index) => {
    if (index > 0) {
      rebuild.prepare({ lapNumber: index, packets: laps[index - 1], lapDistStart: 0, lapTime: 90, isValid: true, classification: null, sectors: null } as unknown as LapCompleteEvent);
    }
    for (const packet of packets) rebuild.observe(packet);
  });
  rebuild.prepare({ lapNumber: 5, packets: laps[4], lapDistStart: 0, lapTime: 90, isValid: true, classification: null, sectors: null } as unknown as LapCompleteEvent);
  rebuild.finish();

  const stints = rebuild.summaries();
  expect(stints.map((stint) => [stint.firstLapNumber, stint.lastLapNumber, stint.completedLaps])).toEqual([[1, 3, 3], [4, 5, 2]]);
  expect(stints[0].boundary.reason).toBe("tire-replacement");
});
