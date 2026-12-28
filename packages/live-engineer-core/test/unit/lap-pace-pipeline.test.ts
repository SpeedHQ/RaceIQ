import { expect, test } from "bun:test";
import { LiveTelemetryProjector } from "@raceiq/telemetry-core/telemetry/live-projector";

test("ACC broadcast per-car laps reach the live frame aligned to car indexes", () => {
  const packet = {
    gameId: "acc", TimestampMS: 1000, Speed: 40,
    acc: {
      broadcastSource: { source: "acc-broadcast", state: "available" },
      broadcastPlayerCarIndex: 7, broadcastPlayerCarClassId: "GT3",
      broadcastCarIndex: [7, 8], broadcastCarClassId: ["GT3", "GT4"], broadcastPosition: [2, 1],
      broadcastLastLapTime: [91, 0], broadcastBestLapTime: [90, 88.5], broadcastLastLapValid: [true, false],
    },
  } as never;
  const { radarFrame } = new LiveTelemetryProjector().project({ packet, sessionId: 1, receivedAtMs: 1100 });
  const value = (id: string) => radarFrame?.values[radarFrame.ids.indexOf(id as never)]?.value;
  expect(value("race.competitor.car-index")).toEqual([7, 8]);
  expect(value("timing.competitor.last-lap-time")).toEqual([91, 0]);
  expect(value("timing.competitor.best-lap-time")).toEqual([90, 88.5]);
  expect(value("timing.competitor.last-lap-valid")).toEqual([true, false]);
  expect(value("race.competitor.car-class-id")).toEqual(["GT3", "GT4"]);
});

test("FM 2023 has no live gap-trend frame, so no pace can be derived", () => {
  const packet = { gameId: "fm-2023", TimestampMS: 1000, Speed: 40 } as never;
  const projection = new LiveTelemetryProjector().project({ packet, sessionId: 1, receivedAtMs: 1100 });
  expect(projection.radarFrame?.ids.includes("timing.competitor.best-lap-time" as never) ?? false).toBe(false);
});
