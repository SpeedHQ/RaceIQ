import { expect, test } from "bun:test";
import { LiveTelemetryProjector } from "@raceiq/telemetry-core/telemetry/live-projector";

test("LMU per-car laps, class and driver reach the live frame aligned to competitor car indexes", () => {
  const packet = {
    gameId: "lmu", TimestampMS: 1000, Speed: 40,
    lmu: {
      playerCarIndex: 4,
      competitorCarIndex: [4, 9], competitorPosition: [2, 1], competitorLapsComplete: [3, 3], competitorPositionX: [0, 10], competitorPositionZ: [0, 10],
      competitorDriverName: ["Me", "Rival"], competitorCarClassId: ["Hyper", "Hyper"], competitorLastLapTime: [215.2, 214.7], competitorBestLapTime: [214.9, 0],
    },
  } as never;
  const { radarFrame } = new LiveTelemetryProjector().project({ packet, sessionId: 1, receivedAtMs: 1100 });
  const value = (id: string) => radarFrame?.values[radarFrame.ids.indexOf(id as never)]?.value;
  expect(value("identity.player-car-index")).toBe(4);
  expect(value("race.competitor.car-index")).toEqual([4, 9]);
  expect(value("timing.competitor.last-lap-time")).toEqual([215.2, 214.7]);
  expect(value("timing.competitor.best-lap-time")).toEqual([214.9, 0]);
  expect(value("race.competitor.car-class-id")).toEqual(["Hyper", "Hyper"]);
  expect(value("race.competitor.driver-name")).toEqual(["Me", "Rival"]);
});
