import { afterAll, expect, test } from "bun:test";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { CapturingDbAdapter, CapturingWsAdapter, NullSessionRecorderAdapter } from "@raceiq/game-sdk/telemetry/pipeline-ports";
import { LiveTelemetryPipeline, stopMaintenanceTasks } from "@raceiq/backend-core/telemetry/live-pipeline";
import type { LiveRadarData } from "@raceiq/shared/telemetry/live/radar";
import { packet } from "@raceiq/telemetry-core/test-support/telemetry/resolver";
import { initServerGameAdapters } from "../../../src/games/init";

initGameAdapters();
initServerGameAdapters();

afterAll(() => stopMaintenanceTasks());

class RadarCapture extends CapturingWsAdapter {
  radar: LiveRadarData | null | undefined;
  override publishTelemetry(publication: Parameters<CapturingWsAdapter["publishTelemetry"]>[0]): void {
    this.radar = publication.projection?.frame?.context.radar;
    super.publishTelemetry(publication);
  }
}

async function radarIn(sessionType: string): Promise<LiveRadarData | null | undefined> {
  const ws = new RadarCapture();
  const pipeline = new LiveTelemetryPipeline(new CapturingDbAdapter(), ws, { bypassPacketRateFilter: true, skipHistorySeeding: true, skipDevState: true, recorder: new NullSessionRecorderAdapter() });
  for (let step = 0; step < 5; step++) {
    await pipeline.processPacket(packet("lmu", {
      IsRaceOn: 1,
      LapNumber: 1,
      TimestampMS: 1_000 + step * 100,
      CurrentLap: step * 0.1,
      CurrentRaceTime: step * 0.1,
      Speed: 20,
      lmu: {
        carId: "car", trackId: "track", sessionType, telemetryElapsedTime: 1 + step * 0.1, scoringElapsedTime: 1 + step * 0.1, vehicleId: 54, playerCarIndex: 54,
        competitorCarIndex: [54, 16],
        competitorPositionX: [0, 3],
        competitorPositionZ: [step * 2, step * 2],
        competitorSpeed: [20, 20],
        competitorYaw: [0, 0],
      } as never,
    }));
  }
  return ws.radar;
}

test.each(["practice-1", "warmup", "race"])("LMU radar shows the car alongside in %s", async (sessionType) => {
  const radar = await radarIn(sessionType);
  expect(radar?.state).toBe("live");
  expect(radar?.cars).toHaveLength(1);
});

test.each(["qualifying-1", "qualifying-4"])("LMU radar is off in %s", async (sessionType) => {
  expect(await radarIn(sessionType)).toMatchObject({ state: "waiting", cars: [], left: 0, right: 0 });
});
