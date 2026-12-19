import { mkdtemp, readFile, readdir, unlink, rmdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readRaceRoomDumpFramesFromBuffer } from "@raceiq/capture-formats/raceroom/dump";
import { expect, test } from "bun:test";
import { SparseCaptureEncoder } from "@raceiq/capture-formats/session/sparse-recorder";
import { decodeGenericSparseFrame } from "@raceiq/capture-formats/session/generic-sparse";
import { raceRoomAdapter, raceRoomCars } from "@raceiq/game-raceroom-metadata/index";
import { encodeRaceRoomFrame, decodeRaceRoomFrame } from "../src/frame";
import { snapshot } from "./snapshot";
import { normalizeRaceRoomFrame, R3E } from "../src/normalizer";

const timestamp = 1_760_000_000_000;

test("normalizes native units and uses official car and layout IDs", () => {
  const bytes = snapshot(2, 0.5);
  const frame = encodeRaceRoomFrame(bytes, timestamp, 1);
  const packet = normalizeRaceRoomFrame(frame)!;
  expect(packet.TimestampMS).toBe(timestamp);
  expect(packet.LapNumber).toBe(3);
  expect(packet.CurrentLap).toBe(30);
  expect(packet.DistanceTraveled).toBe(7500);
  expect(packet.CurrentEngineRpm).toBeCloseTo(6000, 2);
  expect(packet.Accel).toBe(128);
  expect(packet.raceroom?.deltaToBestSeconds).toBe(-0.25);
  expect(raceRoomAdapter.carClassNames?.[10977]).toBe("Mazda MX-5 Cup");
  expect(raceRoomCars.find(car => car.id === "10914")?.category).toBe("Mazda MX-5 Cup");
  expect(raceRoomAdapter.getCarName(packet.carId)).toBe("Aquila CR1 Sports GT");
  expect(raceRoomAdapter.getTrackName(packet.trackId)).toBe("RaceRoom Raceway - Grand Prix");
  bytes.writeInt32LE(1, R3E.game_in_replay);
  expect(normalizeRaceRoomFrame(encodeRaceRoomFrame(bytes, timestamp, 1))).toBeNull();
});

test("sparse recording restores source bytes and capture time exactly", () => {
  const first = encodeRaceRoomFrame(snapshot(), timestamp, 1);
  const second = encodeRaceRoomFrame(snapshot(0, 0.1), timestamp + 16, 1);
  const encoder = new SparseCaptureEncoder("raceroom");
  expect(encoder.encode(first, 0)).toEqual(first);
  const compressed = encoder.encode(second, first.length + 12);
  expect(compressed.length).toBeLessThan(second.length);
  const restored = decodeGenericSparseFrame(compressed, first);
  expect(restored.equals(second)).toBe(true);
  expect(decodeRaceRoomFrame(restored)?.timestampMs).toBe(timestamp + 16);
  encoder.requestCheckpoint();
  expect(encoder.encode(second, first.length * 2)).toEqual(second);
});

test("live polling ignores duplicates and pause, finalizes on menu, and resumes under a new identity", async () => {
  const { RaceRoomTelemetrySource } = await import("../src/source");
  let memory = snapshot();
  let stops = 0;
  let finishes = 0;
  const sessions: (string | undefined)[] = [];
  const tracks: string[] = [];
  const source = new RaceRoomTelemetrySource({
    reader: { readLatest: () => Buffer.from(memory), stop: () => { stops++; }, disconnect: () => {} },
    dispatch: async packet => { sessions.push(packet.sessionUID); },
    finish: async () => { finishes++; },
    registerTrack: async id => { tracks.push(id); },
  });
  await source.pollOnce();
  await source.pollOnce();
  memory = snapshot(0, 0.1);
  memory.writeInt32LE(1, R3E.game_paused);
  await source.pollOnce();
  expect(finishes).toBe(0);
  memory.writeInt32LE(1, R3E.game_in_menus);
  await source.pollOnce();
  memory = snapshot();
  await source.pollOnce();
  expect(sessions).toHaveLength(2);
  expect(sessions[0]).not.toBe(sessions[1]);
  expect(tracks).toEqual(["263"]);
  await source.stop();
  expect(finishes).toBe(2);
  expect(stops).toBe(1);
});


test("dump shutdown saves exact menu, garage, lap and session snapshots with a finalized count", async () => {
  const { RaceRoomTelemetrySource } = await import("../src/source");
  const directory = await mkdtemp(join(tmpdir(), "raceiq-raceroom-dump-"));
  const menu = snapshot();
  menu.writeInt32LE(1, R3E.game_in_menus);
  const garage = snapshot();
  garage.writeInt32LE(1, 36); // r3e_shared.game_player_in_garage
  const practice = snapshot(0, 0.5);
  const lap = snapshot(1, 0);
  const qualifying = snapshot();
  qualifying.writeInt32LE(1, R3E.session_type);
  const expected = [menu, garage, practice, lap, qualifying, menu];
  let memory: Buffer | null = null;
  const source = new RaceRoomTelemetrySource({
    dump: true,
    dumpDirectory: directory,
    reader: { readLatest: () => memory, stop: () => {}, disconnect: () => {} },
    dispatch: async () => {},
    finish: async () => {},
  });
  try {
    source.start();
    for (const frame of expected) {
      memory = frame;
      await source.pollOnce();
    }
    await source.stop();
    const files = await readdir(directory);
    expect(files).toHaveLength(1);
    expect(files[0]).toMatch(/^raceroom-.*\.riqdump$/);
    const bytes = await readFile(join(directory, files[0]!));
    const records = [...readRaceRoomDumpFramesFromBuffer(bytes)].map(frame => ({ frame, frameTimeMs: frame.readDoubleLE(8) }));
    expect(bytes.readUInt32LE(12)).toBe(expected.length);
    expect(records.map(record => decodeRaceRoomFrame(record.frame)?.memory)).toEqual(expected);
    expect(records.every(record => record.frameTimeMs === decodeRaceRoomFrame(record.frame)?.timestampMs)).toBe(true);
    expect(records.map(record => normalizeRaceRoomFrame(record.frame)?.raceroom?.sessionType)).toEqual([
      undefined, "practice", "practice", "practice", "qualifying", undefined,
    ]);
  } finally {
    await source.stop();
    for (const file of await readdir(directory)) await unlink(join(directory, file));
    await rmdir(directory);
  }
});

test("RaceRoom gear distinguishes unavailable from reverse, neutral and forward", () => {
  for (const [native, expected] of [[-2, NaN], [-1, 0], [0, 11], [1, 1], [6, 6]] as const) {
    const bytes = snapshot();
    bytes.writeInt32LE(native, R3E.gear);
    expect(normalizeRaceRoomFrame(encodeRaceRoomFrame(bytes, timestamp, 1))?.Gear).toBe(expected);
  }
});
