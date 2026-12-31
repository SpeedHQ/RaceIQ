import { afterAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { insertLap } from "@raceiq/backend-core/db/lap-mutation-queries";
import { getLapMetaById } from "@raceiq/backend-core/db/lap-read-queries";
import { deleteSession, insertSession } from "@raceiq/backend-core/db/session-queries";
import { LiveTelemetryPipeline, stopMaintenanceTasks } from "@raceiq/backend-core/telemetry/live-pipeline";
import { RealDbAdapter } from "@raceiq/backend-core/telemetry/pipeline-ports";
import { iterateSessionFrames } from "@raceiq/capture-formats/session/framing";
import { newMigratedClient, runMigrations } from "@raceiq/db/test-support/migrations";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { getServerGame } from "@raceiq/game-sdk/games/registry";
import { CapturingDbAdapter, CapturingWsAdapter, NullSessionRecorderAdapter } from "@raceiq/game-sdk/telemetry/pipeline-ports";
import type { SuspensionIdle } from "@raceiq/shared/telemetry/suspension-idle";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { initServerGameAdapters } from "../../../src/games/init";

initGameAdapters();
initServerGameAdapters();
afterAll(stopMaintenanceTasks);

const RECORDING = "packages/test-fixtures/artifacts/sessions/session-ac-evo-mid-2026-04-21T20-24-34-810Z.bin.gz";
const IDLE: SuspensionIdle = { travelM: [-0.034, -0.039, -0.02, -0.016], norm: [0.16, 0.11, 0.3, 0.34] };
const suspension = (fields: TelemetryPacket) => ({
  travelM: [fields.SuspensionTravelMFL, fields.SuspensionTravelMFR, fields.SuspensionTravelMRL, fields.SuspensionTravelMRR],
  norm: [fields.NormSuspensionTravelFL, fields.NormSuspensionTravelFR, fields.NormSuspensionTravelRL, fields.NormSuspensionTravelRR],
});

class IdleDbAdapter extends CapturingDbAdapter {
  readonly saved: { sessionId: number; idle: SuspensionIdle }[] = [];
  async saveSuspensionIdle(sessionId: number, idle: SuspensionIdle): Promise<void> {
    this.saved.push({ sessionId, idle });
  }
}

function createPipeline() {
  const adapter = new IdleDbAdapter();
  const pipeline = new LiveTelemetryPipeline(adapter, new CapturingWsAdapter(), {
    bypassPacketRateFilter: true, skipHistorySeeding: true, skipDevState: true, recorder: new NullSessionRecorderAdapter(),
  });
  return { adapter, pipeline };
}

test("migrating an existing database keeps sessions and queues only AC Evo ones for calibration", async () => {
  const client = await newMigratedClient(104);
  try {
    await client.execute(`INSERT INTO sessions (id, car_id, track_id, game_id, notes, lap_detector_version)
      VALUES (7, 'car', 'track', 'ac-evo', 'keep', 'evo-detector'), (8, '1', '2', 'iracing', 'keep', 'iracing-detector')`);
    await runMigrations(client);
    expect((await client.execute("SELECT id, notes, suspension_idle, lap_detector_version FROM sessions ORDER BY id")).rows).toMatchObject([
      { id: 7, notes: "keep", suspension_idle: null, lap_detector_version: null },
      { id: 8, notes: "keep", suspension_idle: null, lap_detector_version: "iracing-detector" },
    ]);
  } finally {
    client.close();
  }
});

test("every lap of a session reads its latest parked height", async () => {
  const sessionId = await insertSession("car", "track", "ac-evo");
  const lapId = await insertLap(sessionId, 1, 80.9, true, null, 0, null, null, null, null, null);
  const adapter = new RealDbAdapter();
  try {
    expect((await getLapMetaById(lapId))?.suspensionIdle).toBeNull();
    await adapter.saveSuspensionIdle(sessionId, { travelM: [0, 0, 0, 0.001], norm: [0.5, 0.5, 0.5, 0.51] });
    await adapter.saveSuspensionIdle(sessionId, IDLE);
    expect((await getLapMetaById(lapId))?.suspensionIdle).toEqual(IDLE);
  } finally {
    await deleteSession(sessionId);
  }
});

test("importing a recording that ends in the pits stores its height in the pit box, not where it stopped on track", async () => {
  const game = getServerGame("ac-evo");
  const frames = Array.from(iterateSessionFrames(gunzipSync(readFileSync(RECORDING))));
  const { adapter, pipeline } = createPipeline();
  const indexState = game.createParserState();
  const fullState = game.createParserState();
  for (const [index, frame] of frames.entries()) {
    const indexed = game.tryParseLapIndex(frame, indexState);
    if (!indexed) continue;
    if (index < 20) {
      const full = game.tryParse(frame, fullState);
      if (full) expect(suspension(indexed as unknown as TelemetryPacket)).toEqual(suspension(full));
    }
    await pipeline.processLapIndexPacket(indexed);
  }
  const { norm } = adapter.saved.at(-1)!.idle;
  [0.39, 0.37, 0.53, 0.53].forEach((parked, corner) => expect(Math.abs(norm[corner]! - parked)).toBeLessThan(0.03));
}, 60_000);

test("a live session stores its parked height, and a car that never stops stores none", async () => {
  const game = getServerGame("ac-evo");
  const parserState = game.createParserState();
  let template: TelemetryPacket | null = null;
  for (const frame of iterateSessionFrames(gunzipSync(readFileSync(RECORDING)))) {
    template = game.tryParse(frame, parserState);
    if (template) break;
  }
  const [fl, fr, rl, rr] = IDLE.travelM;
  const feed = async (speeds: readonly number[]) => {
    const { adapter, pipeline } = createPipeline();
    for (const [step, Speed] of speeds.entries()) {
      await pipeline.processPacket({
        ...structuredClone(template!), IsRaceOn: 1, Speed, TimestampMS: 1_000_000 + step * 16, CurrentLap: 10 + step * 0.016,
        SuspensionTravelMFL: fl, SuspensionTravelMFR: fr, SuspensionTravelMRL: rl, SuspensionTravelMRR: rr,
        NormSuspensionTravelFL: IDLE.norm[0], NormSuspensionTravelFR: IDLE.norm[1], NormSuspensionTravelRL: IDLE.norm[2], NormSuspensionTravelRR: IDLE.norm[3],
      });
    }
    return adapter.saved;
  };
  expect((await feed([...Array(10).fill(30), ...Array(100).fill(0)])).map(({ idle }) => idle)).toEqual([IDLE]);
  expect(await feed(Array(150).fill(30))).toEqual([]);
}, 60_000);
