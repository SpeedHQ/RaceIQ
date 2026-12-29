import { expect, test } from "bun:test";
import { LiveTelemetryPipeline } from "@raceiq/backend-core/telemetry/live-pipeline";
import { CapturingDbAdapter, NullSessionRecorderAdapter, NullWsAdapter } from "@raceiq/game-sdk/telemetry/pipeline-ports";
import { processTelemetryBatch } from "@raceiq/telemetry-processor/batch";
import { encodeRaceRoomFrame } from "@raceiq/game-raceroom/frame";
import { raceRoomParser } from "@raceiq/game-raceroom/game-parser";
import { R3E, snapshot } from "@raceiq/game-raceroom/test-support/snapshot";
import { initServerGameAdapters } from "../../../src/games/init";

const timestamp = 1_760_000_000_000;

test("portable replay retains two completed laps, sector timing and invalidation", async () => {
  const samples = 160;
  const frames = Array.from({ length: samples * 2 + 1 }, (_, i) => ({
    data: encodeRaceRoomFrame(snapshot(Math.floor(i / samples), i % samples / samples, i === samples + 90), timestamp + i * 375, 1),
  }));
  const result = await processTelemetryBatch("raceroom", frames);
  expect(result.sessions).toHaveLength(1);
  const laps = result.laps.filter(lap => lap.complete);
  expect(laps.map(lap => lap.lapTime)).toEqual([60, 60]);
  expect(laps.map(lap => lap.invalidReason)).toEqual([null, "game-invalidated"]);
  expect(laps[0]?.sectors).toHaveLength(3);
});

test("replays early distance wrap, unavailable timer and authoritative finish data", async () => {
  const samples = 160;
  const frames = Array.from({ length: samples + 1 }, (_, index) => {
    const memory = snapshot(Math.floor(index / samples), index % samples / samples);
    if (index === 40) {
      memory.writeFloatLE(-1, R3E.lap_time_current_self);
      memory.writeFloatLE(-1000, R3E.time_delta_best_self);
    }
    if (index === samples - 1) {
      memory.writeFloatLE(0, R3E.lap_distance);
      memory.writeFloatLE(0, R3E.lap_distance_fraction);
    }
    if (index === samples) {
      memory.writeInt32LE(0, R3E.prev_lap_valid);
      [19, 41, 60].forEach((time, sector) => memory.writeFloatLE(time, R3E.sector_time_previous_self + 4 * sector));
    }
    return { data: encodeRaceRoomFrame(memory, timestamp + index * 375, 1) };
  });
  const result = await processTelemetryBatch("raceroom", frames);
  const completed = result.laps.find(lap => lap.complete)!;
  expect(completed.packets).toHaveLength(samples);
  expect(completed.packets[40]?.raceroom?.deltaToBestSeconds).toBeUndefined();
  expect(completed.lapTime).toBe(60);
  expect(completed.invalidReason).toBe("game-invalidated");
  expect(completed.sectors).toEqual([19, 22, 19]);
});

test("live recording and batch processing give a lap the same sectors", async () => {
  initServerGameAdapters();
  const samples = 160;
  const frames = Array.from({ length: samples * 2 + 1 }, (_, index) => {
    const memory = snapshot(Math.floor(index / samples), (index % samples) / samples);
    if (index === samples) [19, 41, 60].forEach((time, sector) => memory.writeFloatLE(time, R3E.sector_time_previous_self + 4 * sector));
    return encodeRaceRoomFrame(memory, timestamp + index * 375, 1);
  });
  const db = new CapturingDbAdapter();
  const pipeline = new LiveTelemetryPipeline(db, new NullWsAdapter(), {
    bypassPacketRateFilter: true, skipHistorySeeding: true, skipDevState: true, recorder: new NullSessionRecorderAdapter(),
  });
  const state = raceRoomParser.createParserState();
  for (const frame of frames) await pipeline.processPacket(raceRoomParser.tryParse(frame, state)!);
  await pipeline.finalizeCurrentSession();

  const batch = await processTelemetryBatch("raceroom", frames.map((data) => ({ data })));
  const batchSectors = batch.laps.filter((lap) => lap.complete).map((lap) => lap.sectors);
  expect(batchSectors).toHaveLength(2);
  expect(batchSectors[0]).toEqual([19, 22, 19]);
  expect(batchSectors[1]).toHaveLength(3);
  expect(db.laps.filter((lap) => lap.lapTime === 60).map((lap) => lap.sectors)).toEqual(batchSectors);
});
