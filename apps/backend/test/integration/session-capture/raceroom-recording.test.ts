import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { iterateSessionCaptureRecordsFromSource } from "@raceiq/backend-core/session-capture/source-loader";
import { decodeRaceRoomFrame } from "@raceiq/game-raceroom/frame";
import { expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { registerDriverProfileLapNotifier } from "@raceiq/backend-core/driver-profile/lap-notifier";
import { db } from "@raceiq/db";
import { laps, sessions } from "@raceiq/db/schema";
import { getLapsByIds } from "@raceiq/backend-core/db/lap-read-queries";
import { parsePacket, resetParserState, subscribeParserSource } from "@raceiq/backend-core/games/packet-dispatch";
import { LiveTelemetryPipeline } from "@raceiq/backend-core/telemetry/live-pipeline";
import { RealDbAdapter } from "@raceiq/backend-core/telemetry/pipeline-ports";
import { NullWsAdapter } from "@raceiq/game-sdk/telemetry/pipeline-ports";
import { initServerGameAdapters } from "../../../src/games/init";
import { buildLapsZip, importLapsZip } from "../../../src/laps/archive";
import { configureLiveCaptureRuntime } from "../../../src/session-capture/live-runtime";
import { encodeRaceRoomFrame } from "@raceiq/game-raceroom/frame";
import { snapshot } from "@raceiq/game-raceroom/test-support/snapshot";

test("RaceRoom live recording keeps a faster native-invalid lap for analysis without making it the best lap", async () => {
  initServerGameAdapters();
  configureLiveCaptureRuntime();
  registerDriverProfileLapNotifier(() => {});
  const failures: unknown[] = [];
  const ws = new class extends NullWsAdapter {
    override broadcastNotification(event: Record<string, unknown>) {
      if (event.type === "recording-failed") failures.push(event.error);
    }
  }();
  const pipeline = new LiveTelemetryPipeline(new RealDbAdapter({ notifyDriverProfile: false }), ws, {
    skipHistorySeeding: true, skipDevState: true,
  });
  const unsubscribe = subscribeParserSource(input => pipeline.captureParserSource(input));
  const initial = new Set((await db.select({ id: sessions.id }).from(sessions).where(eq(sessions.gameId, "raceroom"))).map(row => row.id));
  const start = Date.now() - 120_000;
  const samplesPerLap = 160;
  try {
    for (let index = 0; index <= samplesPerLap * 2; index++) {
      const time = start + index * 375;
      const memory = snapshot(Math.floor(index / samplesPerLap), (index % samplesPerLap) / samplesPerLap);
      if (index >= samplesPerLap && index < samplesPerLap * 2) {
        memory.writeFloatLE((index % samplesPerLap) / samplesPerLap * 55, 1100); // lap_time_current_self
      }
      if (index === samplesPerLap * 2) {
        memory.writeFloatLE(55, 1084); // lap_time_previous_self
        memory.writeInt32LE(0, 1180); // prev_lap_valid
      }
      const frame = encodeRaceRoomFrame(memory, time, start >>> 0);
      const packet = parsePacket(frame, time);
      if (!packet) throw new Error("RaceRoom packet was rejected by registered parser");
      await pipeline.processPacket(packet, frame, time);
    }
    expect(pipeline.lapDetector?.session?.bestLapTime).toBe(60);
    await pipeline.finalizeCurrentSession();
  } finally {
    unsubscribe();
    await pipeline.finalizeCurrentSession();
  }
  expect(failures).toEqual([]);
  const recorded = (await db.select().from(sessions).where(eq(sessions.gameId, "raceroom"))).filter(row => !initial.has(row.id));
  expect(recorded).toHaveLength(1);
  const session = recorded[0]!;
  expect([session.carId, session.trackId, session.captureLayoutVersion]).toEqual(["252", "263", 1]);
  const stored = (await db.select().from(laps).where(eq(laps.sessionId, session.id))).filter(lap => lap.lapTime > 0);
  expect(stored.map(lap => [lap.lapTime, lap.isValid, lap.invalidReason])).toEqual([[60, true, null], [55, false, "game-invalidated"]]);
  const replayed = await getLapsByIds(stored.map(lap => lap.id));
  expect(replayed.map(lap => [lap.lapTime, lap.isValid, lap.parseError])).toEqual([[60, true, undefined], [55, false, undefined]]);
  expect(replayed[1]?.telemetry.length).toBeGreaterThan(100);
  const exported = await buildLapsZip(stored.map(lap => lap.id));
  const imported = await importLapsZip(exported.bytes, { ownership: "others" });
  expect(imported.errors).toEqual([]);
  expect(imported.laps.map(lap => [lap.lapTime, lap.isValid])).toEqual([[60, true], [55, false]]);
}, 30_000);


test("RaceRoom live pause is retained across split, persistence, replay and ZIP", async () => {
  initServerGameAdapters(); configureLiveCaptureRuntime(); registerDriverProfileLapNotifier(() => {});
  resetParserState("raceroom");
  const pipeline = new LiveTelemetryPipeline(new RealDbAdapter({ notifyDriverProfile: false }), new NullWsAdapter(), { skipHistorySeeding: true, skipDevState: true });
  const unsubscribe = subscribeParserSource(input => pipeline.captureParserSource(input));
  const before = new Set((await db.select({ id: sessions.id }).from(sessions)).map(row => row.id));
  const start = Date.now() - 90000;
  try {
    for (let index = 0; index <= 160; index++) {
      const time = start + index * 375;
      const memory = snapshot(Math.floor(index / 160), (index % 160) / 160);
      if (index === 80) {
        const paused = Buffer.from(memory); paused.writeInt32LE(1, 20);
        expect(parsePacket(encodeRaceRoomFrame(paused, time - 1, 1), time - 1)).toBeNull();
      }
      const frame = encodeRaceRoomFrame(memory, time, 1);
      const packet = parsePacket(frame, time);
      if (packet) await pipeline.processPacket(packet, frame, time);
    }
    await pipeline.finalizeCurrentSession();
  } finally { unsubscribe(); await pipeline.finalizeCurrentSession(); }
  const recorded = (await db.select().from(sessions)).filter(row => !before.has(row.id) && row.gameId === "raceroom");
  expect(recorded).toHaveLength(1);
  const stored = (await db.select().from(laps).where(eq(laps.sessionId, recorded[0]!.id))).filter(row => row.lapTime > 0);
  expect(stored).toHaveLength(1);
  expect(recorded[0]!.captureLayoutVersion).toBe(1);
  const captureRecords = [];
  for await (const record of iterateSessionCaptureRecordsFromSource({ ...recorded[0]!, rawFile: recorded[0]!.rawFile!, gameId: "raceroom" }, { strict: true })) captureRecords.push(record);
  const bootstraps = captureRecords.filter(record => record.kind === "parser-bootstrap");
  const bootstrap = bootstraps.find(record => record.kind === "parser-bootstrap" && record.gameId === "raceroom" && record.payload.length === 5);
  expect(bootstrap).toBeDefined();
  if (!bootstrap || bootstrap.kind !== "parser-bootstrap") throw new Error("RaceRoom bootstrap missing");
  const manifest = JSON.parse(readFileSync(recorded[0]!.captureManifestFile!, "utf8"));
  const lapChunk = manifest.chunks.find((chunk: { id: string }) => chunk.id === stored[0]!.captureChunkId);
  expect(lapChunk?.kind).toBe("lap");
  expect(lapChunk?.parserBootstrapHash).toBe(createHash("sha256").update(bootstrap.payload).digest("hex"));
  const pausedFrames = captureRecords.filter(record => record.kind === "frame" && decodeRaceRoomFrame(record.frame)?.memory.readInt32LE(20) === 1);
  expect(pausedFrames).toHaveLength(1);
  const replay = await getLapsByIds([stored[0]!.id]);
  expect(replay[0]?.parseError).toBeUndefined();
  const continuity = new Set(replay[0]!.telemetry.map(packet => packet.raceroom?.timingContinuity));
  expect(continuity.has(0)).toBe(true);
  expect(continuity.has(1)).toBe(true);
  const zip = await buildLapsZip([stored[0]!.id]);
  const imported = await importLapsZip(zip.bytes, { ownership: "others" });
  expect(imported.errors).toEqual([]);
  expect(imported.laps).toHaveLength(1);
  const importedReplay = await getLapsByIds([imported.laps[0]!.lapId]);
  expect(importedReplay[0]?.parseError).toBeUndefined();
  const importedContinuity = new Set(importedReplay[0]!.telemetry.map(packet => packet.raceroom?.timingContinuity));
  expect(importedContinuity.has(0)).toBe(true);
  expect(importedContinuity.has(1)).toBe(true);
}, 120_000);
