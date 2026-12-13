import { afterAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { getServerGame } from "@raceiq/game-sdk/games/registry";
import { CapturingDbAdapter, CapturingWsAdapter, NullSessionRecorderAdapter } from "@raceiq/game-sdk/telemetry/pipeline-ports";
import { LiveTelemetryPipeline, stopMaintenanceTasks } from "@raceiq/backend-core/telemetry/live-pipeline";
import { META_FRAME_MAGIC } from "@raceiq/capture-formats/session/framing";
import { initServerGameAdapters } from "../../src/games/init";

initGameAdapters();
initServerGameAdapters();

afterAll(() => stopMaintenanceTasks());

const FIXTURE = "packages/test-fixtures/artifacts/sessions/f1-2025-2026-04-22T11-42-43-029Z.bin.gz";

test("replayed F1 session publishes input markers that appear after the first completed lap", async () => {
  const buf = Buffer.from(gunzipSync(readFileSync(FIXTURE)));
  let offset = buf.length >= 8 && buf.readUInt32LE(0) === META_FRAME_MAGIC ? 8 + buf.readUInt32LE(4) : 0;
  const serverGame = getServerGame("f1-2025");
  const parserState = serverGame.createParserState?.() ?? null;
  const db = new CapturingDbAdapter();
  const ws = new CapturingWsAdapter();
  const pipeline = new LiveTelemetryPipeline(db, ws, { bypassPacketRateFilter: true, skipHistorySeeding: true, skipDevState: true, recorder: new NullSessionRecorderAdapter() });

  while (offset + 4 <= buf.length) {
    const len = buf.readUInt32LE(offset);
    if (offset + 4 + len > buf.length) break;
    const packet = serverGame.tryParse(buf.subarray(offset + 4, offset + 4 + len), parserState);
    offset += 4 + len;
    if (packet) await pipeline.processPacket(packet);
  }
  await pipeline.flushIncompleteLap();

  const frames = ws.broadcastedPackets.filter((entry) => entry.inputMarkers);
  expect(frames.length).toBeGreaterThan(0);
  const available = frames.filter((entry) => entry.inputMarkers!.available);
  expect(available.length).toBeGreaterThan(0);

  const firstWithLast = available.findIndex((entry) => entry.inputMarkers!.references.last);
  expect(firstWithLast).toBeGreaterThan(0);
  for (const entry of available.slice(0, firstWithLast)) expect(entry.inputMarkers!.references.last).toBeNull();

  const withMarkers = available.map((entry) => entry.inputMarkers!.references.last).filter((ref) => ref?.nextBrake);
  expect(withMarkers.length).toBeGreaterThan(0);
  for (const ref of withMarkers) {
    expect(ref!.nextBrake!.distanceToM).toBeGreaterThanOrEqual(0);
    expect(ref!.lapTimeS).toBeGreaterThan(0);
  }
  expect(available.some((entry) => entry.inputMarkers!.references.last?.lastBrake)).toBe(true);
}, { timeout: 180_000 });
