import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { initServerGameAdapters } from "@raceiq/backend/test-support/games";
import { readRecordedTelemetry } from "@raceiq/backend/test-support/replay-packets";
import { LMU_DUMP_HEADER_SIZE, LMU_DUMP_LEGACY_VERSION, LMU_DUMP_MAGIC, iterateLMURawMemory, readLMUFramesFromBuffer } from "@raceiq/capture-formats/lmu/dump-decoder";
import { readLMUFrames } from "@raceiq/capture-formats/lmu/dump";
import {
  LMU_SCORING_INFO,
  LMU_SCORING_INFO_OFFSET,
  LMU_SCORING_VEHICLE,
  LMU_SCORING_VEHICLES_OFFSET,
  LMU_SHARED_MEMORY_SIZE,
  LMU_TELEMETRY,
  LMU_TELEMETRY_HEADER_OFFSET,
  LMU_TELEMETRY_INFO_OFFSET,
} from "@raceiq/capture-formats/lmu/layout";
import { LMUDumpFrameReader } from "@raceiq/game-lmu/dump-reader";
import { LMURecorder } from "@raceiq/game-lmu/test-support/recorder";
import { LMUTelemetrySource } from "@raceiq/game-lmu/source";

const SENTINEL = Buffer.from("fields-the-parser-does-not-know-yet");

function baseMemory(): Buffer {
  const memory = Buffer.alloc(LMU_SHARED_MEMORY_SIZE);
  memory.writeUInt8(1, LMU_TELEMETRY_HEADER_OFFSET);
  memory.writeUInt8(1, LMU_TELEMETRY_HEADER_OFFSET + 2);
  memory.writeInt32LE(42, LMU_TELEMETRY_INFO_OFFSET + LMU_TELEMETRY.id);
  memory.write("Ferrari 499P", LMU_TELEMETRY_INFO_OFFSET + LMU_TELEMETRY.vehicleName);
  memory.write("Circuit de Spa-Francorchamps", LMU_TELEMETRY_INFO_OFFSET + LMU_TELEMETRY.trackName);
  memory.writeInt32LE(1, LMU_SCORING_INFO_OFFSET + LMU_SCORING_INFO.numberOfVehicles);
  memory.writeUInt8(1, LMU_SCORING_INFO_OFFSET + LMU_SCORING_INFO.inRealtime);
  memory.writeInt32LE(1, LMU_SCORING_INFO_OFFSET + LMU_SCORING_INFO.session);
  memory.writeInt32LE(42, LMU_SCORING_VEHICLES_OFFSET + LMU_SCORING_VEHICLE.id);
  memory.writeUInt8(1, LMU_SCORING_VEHICLES_OFFSET + LMU_SCORING_VEHICLE.isPlayer);
  return memory;
}

let directory: string;
beforeAll(() => {
  initGameAdapters();
  initServerGameAdapters();
  directory = mkdtempSync(join(tmpdir(), "raceiq-lmu-raw-dump-"));
});
afterAll(() => rmSync(directory, { recursive: true, force: true }));

describe("LMU raw dump", () => {
  test("processed frames read back as dispatched while raw memory past the known layout is kept", async () => {
    const memory = baseMemory();
    // The game's mapping is larger than the layout the parsers know; only the tap sees the tail.
    const mapping = Buffer.concat([memory, Buffer.alloc(4096)]);
    SENTINEL.copy(mapping, LMU_SHARED_MEMORY_SIZE + 100);
    const delivered: Buffer[] = [];
    const recorder = new LMURecorder();
    let tapConnected = false;
    let tapClosed = false;
    const tap = {
      connect: () => (tapConnected = true),
      copy: () => Buffer.from(mapping),
      close: () => { tapClosed = true; },
    };
    let stopped = false;
    const reader = new LMUDumpFrameReader({ start() {}, async stop() { stopped = true; }, readLatest: () => memory }, tap, recorder);
    const source = new LMUTelemetrySource({
      reader,
      dispatchRawFrame: async (frame) => { delivered.push(Buffer.from(frame)); },
      publishUnavailable() {},
      publishScoringContext() {},
      recordingEnabled: true,
      recorder,
      recordingDir: directory,
      rest: false,
      pollIntervalMs: 60_000,
    });
    source.start();
    // The third poll repeats game time 2 (paused) while a field past the known layout still changes.
    const PAUSED_OFFSET = LMU_SHARED_MEMORY_SIZE + 2048;
    for (const [index, seconds] of [1, 2, 2, 3].entries()) {
      memory.writeDoubleLE(seconds, LMU_TELEMETRY_INFO_OFFSET + LMU_TELEMETRY.elapsedTime);
      memory.writeDoubleLE(seconds, LMU_SCORING_INFO_OFFSET + LMU_SCORING_INFO.currentElapsedTime);
      mapping.set(memory.subarray(0, LMU_SHARED_MEMORY_SIZE));
      mapping.writeUInt8(index, PAUSED_OFFSET);
      await source.pollOnce();
    }
    await source.stop();
    expect(tapConnected && tapClosed && stopped).toBe(true);
    expect(delivered).toHaveLength(3);

    const path = recorder.path!;
    expect(path.endsWith(".riqdump")).toBe(true);
    expect(readLMUFrames(path)).toEqual(delivered);
    expect(readRecordedTelemetry("lmu", path).packets.length).toBeGreaterThan(0);

    const raw = [...iterateLMURawMemory(readFileSync(path))];
    expect(raw).toHaveLength(4);
    for (const record of raw) {
      expect(record.memory.length).toBe(LMU_SHARED_MEMORY_SIZE + 4096);
      expect(record.memory.subarray(LMU_SHARED_MEMORY_SIZE + 100, LMU_SHARED_MEMORY_SIZE + 100 + SENTINEL.length).equals(SENTINEL)).toBe(true);
      expect(record.wallMs).toBeGreaterThan(0);
    }
    expect(raw.map((record) => record.memory.readDoubleLE(LMU_TELEMETRY_INFO_OFFSET + LMU_TELEMETRY.elapsedTime))).toEqual([1, 2, 2, 3]);
    expect(raw.map((record) => record.memory.readUInt8(PAUSED_OFFSET))).toEqual([0, 1, 2, 3]);
  });

  test("legacy v1 dumps decode as before", () => {
    const frame = Buffer.from("legacy-frame");
    const header = Buffer.alloc(LMU_DUMP_HEADER_SIZE);
    LMU_DUMP_MAGIC.copy(header, 0);
    header.writeUInt32LE(LMU_DUMP_LEGACY_VERSION, 8);
    header.writeUInt32LE(1, 12);
    const record = Buffer.alloc(5 + frame.length);
    record.writeUInt32LE(frame.length, 1);
    frame.copy(record, 5);
    expect(readLMUFramesFromBuffer(Buffer.concat([header, record]))).toEqual([frame]);
  });
});
