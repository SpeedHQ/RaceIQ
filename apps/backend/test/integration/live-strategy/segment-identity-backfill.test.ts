import { afterAll, expect, test } from "bun:test";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { CapturingDbAdapter, NullSessionRecorderAdapter, NullWsAdapter } from "@raceiq/game-sdk/telemetry/pipeline-ports";
import type { LiveTelemetryPublication } from "@raceiq/game-sdk/telemetry/pipeline-ports";
import { LiveTelemetryPipeline, stopMaintenanceTasks } from "@raceiq/backend-core/telemetry/live-pipeline";
import { readAcEvoPackets } from "@raceiq/game-ac-evo/test-support/recordings";
import { acEvoTrackId } from "@raceiq/game-ac-evo-metadata/identity";
import type { LiveSegmentTiming } from "@raceiq/shared/racing/live/types";
import { initServerGameAdapters } from "../../../src/games/init";

initGameAdapters();
initServerGameAdapters();

afterAll(() => stopMaintenanceTasks());

const FIXTURE = "packages/test-fixtures/artifacts/sessions/ac-evo-2026-04-15T17-12-25-825Z.bin.gz";
const SPA_NAME = "Circuit de Spa Francorchamps";
const SPA = acEvoTrackId(SPA_NAME, "GP");

class SegmentStatusWsAdapter extends NullWsAdapter {
  readonly statuses: (LiveSegmentTiming["status"] | undefined)[] = [];

  override publishTelemetry(publication: LiveTelemetryPublication): void {
    this.statuses.push(publication.projection?.frame?.context.segments?.status);
  }
}

class SpaIdentityDbAdapter extends CapturingDbAdapter {
  resolveAcEvoIdentity(carName: string, trackName: string, configuration: string) {
    return trackName === SPA_NAME ? { carId: carName, trackId: acEvoTrackId(trackName, configuration) } : undefined;
  }
}

test("segment timing loads the track once the session's missing track identity is backfilled", async () => {
  const base = readAcEvoPackets(FIXTURE).packets.find((packet) => packet.acc?.acEvo != null);
  if (!base) throw new Error("AC Evo fixture has no packet with AC Evo data");
  const db = new SpaIdentityDbAdapter();
  const ws = new SegmentStatusWsAdapter();
  const pipeline = new LiveTelemetryPipeline(db, ws, { bypassPacketRateFilter: true, skipHistorySeeding: true, skipDevState: true, recorder: new NullSessionRecorderAdapter() });

  for (let frame = 0; frame < 40; frame++) {
    const packet = structuredClone(base);
    packet.IsRaceOn = 1;
    packet.LapNumber = 1;
    packet.CurrentLap = frame * 0.5;
    packet.DistanceTraveled = frame * 25;
    packet.trackId = "";
    packet.acEvoIdentity = frame < 10 ? undefined : { carName: packet.carId, trackName: SPA_NAME, trackConfiguration: "GP" };
    await pipeline.processPacket(packet);
  }

  expect(db.sessions.at(-1)?.trackId).toBe(SPA);
  expect(ws.statuses.at(-1)).toBe("live");
});
