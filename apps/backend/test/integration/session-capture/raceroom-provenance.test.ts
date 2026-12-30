import { expect, test } from "bun:test";
import { inArray } from "drizzle-orm";
import { db } from "@raceiq/db";
import { laps, sessions } from "@raceiq/db/schema";
import { getLapsByIds } from "@raceiq/backend-core/db/lap-read-queries";
import { cacheDelete } from "@raceiq/backend-core/db/telemetry-replay-storage";
import { registerDriverProfileLapNotifier } from "@raceiq/backend-core/driver-profile/lap-notifier";
import { parsePacket, resetParserState, subscribeParserSource } from "@raceiq/backend-core/games/packet-dispatch";
import { LiveTelemetryPipeline } from "@raceiq/backend-core/telemetry/live-pipeline";
import { RealDbAdapter } from "@raceiq/backend-core/telemetry/pipeline-ports";
import { NullWsAdapter } from "@raceiq/game-sdk/telemetry/pipeline-ports";
import { encodeRaceRoomFrame } from "@raceiq/game-raceroom/frame";
import { R3E, snapshot } from "@raceiq/game-raceroom/test-support/snapshot";
import { initServerGameAdapters } from "../../../src/games/init";
import { configureLiveCaptureRuntime } from "../../../src/session-capture/live-runtime";
import { buildLapsZip, importLapsZip } from "../../../src/laps/archive";

test("synthetic invalid RaceRoom lap retains derived timing through replay and ZIP", async () => {
  initServerGameAdapters();
  configureLiveCaptureRuntime();
  registerDriverProfileLapNotifier(() => {});
  resetParserState("raceroom");
  const before = new Set((await db.select({ id: sessions.id }).from(sessions)).map(row => row.id));
  const pipeline = new LiveTelemetryPipeline(new RealDbAdapter({ notifyDriverProfile: false }), new NullWsAdapter(), {
    skipHistorySeeding: true, skipDevState: true,
  });
  const unsubscribe = subscribeParserSource(input => pipeline.captureParserSource(input));
  const start = Date.now() - 120000;
  try {
    for (let i = 0; i <= 600; i++) {
      const lap = Math.floor(i / 300);
      const memory = snapshot(lap, i % 300 / 300, i > 450);
      if (i > 450 && i < 600) memory.writeFloatLE(-1, R3E.lap_time_current_self);
      if (i === 600) {
        memory.writeFloatLE(-1, R3E.lap_time_previous_self);
        memory.writeInt32LE(0, R3E.prev_lap_valid);
      }
      const time = start + i * 200;
      const frame = encodeRaceRoomFrame(memory, time, 1);
      const packet = parsePacket(frame, time);
      if (packet) await pipeline.processPacket(packet, frame, time);
    }
    await pipeline.finalizeCurrentSession();
  } finally {
    unsubscribe();
    await pipeline.finalizeCurrentSession();
  }
  const created = (await db.select().from(sessions)).filter(row => !before.has(row.id) && row.gameId === "raceroom");
  expect(created).toHaveLength(1);
  const stored = (await db.select().from(laps).where(inArray(laps.sessionId, created.map(s => s.id)))).filter(lap => lap.lapTime > 0);
  expect(stored.map(lap => [lap.lapTime, lap.isValid, lap.timingSource])).toEqual([
    [60, true, "native"], [60, false, "derived-boundary"],
  ]);
  expect(stored[1]?.sectorTimes).toBeNull();
  cacheDelete(stored[1]!.id);
  const replay = await getLapsByIds([stored[1]!.id]);
  expect(replay[0]?.parseError).toBeUndefined();
  expect(replay[0]?.telemetry.length).toBeGreaterThan(100);
  expect(replay[0]?.timingSource).toBe("derived-boundary");
  const zip = await buildLapsZip(stored.map(lap => lap.id));
  const imported = await importLapsZip(zip.bytes, { ownership: "others" });
  expect(imported.errors).toEqual([]);
  const restored = await db.select().from(laps).where(inArray(laps.id, imported.laps.map(lap => lap.lapId)));
  expect(restored.map(lap => lap.timingSource)).toEqual(["native", "derived-boundary"]);
}, 60000);
