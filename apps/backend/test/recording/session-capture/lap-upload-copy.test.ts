import { beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { combineRecordingParts } from "@raceiq/backend-core/session-capture/combine-recording-parts";
import { createLapUploadCopy } from "@raceiq/backend-core/session-capture/lap-upload-copy";
import { compressNativeOnlineRecording, encodeNativeOnlineRecording } from "@raceiq/backend-core/session-capture/online-recording-codec";
import { GRAPHICS_EVO, STATIC_EVO } from "@raceiq/capture-formats/ac-evo/structs";
import { unpackTriplet } from "@raceiq/capture-formats/kunos/pack-triplet";
import { iterateSessionCaptureRecords, type SessionCaptureRecord } from "@raceiq/capture-formats/session/framing";
import { LapDetectorAcEvo } from "@raceiq/game-ac-evo/lap-detector";
import { createAcEvoParserCache, parseAcEvoBuffers } from "@raceiq/game-ac-evo/parser";
import { CapturingDbAdapter } from "@raceiq/game-sdk/telemetry/pipeline-ports";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { MAX_ONLINE_UPLOAD_BYTES } from "@raceiq/online/server/payload";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { normalizeTelemetryPacket } from "@raceiq/telemetry-core/telemetry/normalization";
import { initServerGameAdapters } from "../../../src/games/init";

const SESSIONS = "packages/test-fixtures/artifacts/sessions";
const PARTS = [`${SESSIONS}/ac-evo-tourist-2026-10-10.bin.gz.part1`, `${SESSIONS}/ac-evo-tourist-2026-10-10.bin.gz.part2`];
const LAP_TIMES = [401.277, 398.781];
const OWN_SLOT = 2;
/** The game shows the lap time just after the line. */
const FINISH_FRAMES = 1;

type Frame = Extract<SessionCaptureRecord, { kind: "frame" }>;
interface Lap { time: number; frames: Frame[]; context: Frame[]; finish: Frame[] }

let laps: Lap[] = [];

const graphicsOf = (frame: Buffer) => unpackTriplet(frame)!.graphics;
const framesOf = (recording: Buffer) =>
  [...iterateSessionCaptureRecords(recording, 0, { strict: true })].filter((record): record is Frame => record.kind === "frame");

function encodeLap({ context, frames, finish }: Lap, change: (frame: Buffer) => Buffer = (frame) => frame): Promise<Buffer> {
  const marker = (kind: "segment-context" | "segment-context-end") => ({ kind, offset: 0, endOffset: 0 });
  const changed = (record: Frame): Frame => ({ ...record, frame: change(record.frame) });
  return encodeNativeOnlineRecording((async function* () {
    yield marker("segment-context");
    for (const record of context) yield changed(record);
    yield marker("segment-context-end");
    for (const record of [...frames, ...finish]) yield changed(record);
  })());
}

/** Lap times on a tourist layout only count through this game's own lap detector. */
async function detectLaps(records: Iterable<SessionCaptureRecord>) {
  const detected: { db: CapturingDbAdapter; detector: LapDetectorAcEvo; cache: ReturnType<typeof createAcEvoParserCache> }[] = [];
  const start = () => {
    const db = new CapturingDbAdapter();
    const next = { db, detector: new LapDetectorAcEvo({ db }), cache: createAcEvoParserCache() };
    detected.push(next);
    return next;
  };
  let current = start();
  let isInContext = false;
  let last: TelemetryPacket | null = null;
  for (const record of records) {
    if (record.kind === "segment-context") isInContext = true;
    else if (record.kind === "segment-context-end") isInContext = false;
    else if (record.kind === "segment-boundary") {
      await current.detector.finalizeCurrentSession();
      current = start();
    } else if (record.kind === "frame") {
      const { physics, graphics, staticData } = unpackTriplet(record.frame)!;
      const packet = parseAcEvoBuffers(physics, graphics, staticData, current.cache, record.frameTimeMs);
      if (!packet || isInContext) continue;
      normalizeTelemetryPacket(packet);
      await current.detector.feed(packet, record.offset);
      last = packet;
    }
  }
  await current.detector.finalizeCurrentSession();
  return { laps: detected.flatMap(({ db }) => db.laps), last: last! };
}

async function decode(recording: Buffer) {
  const { laps: decoded, last } = await detectLaps(iterateSessionCaptureRecords(recording, 0, { strict: true }));
  const { graphics, staticData } = unpackTriplet(framesOf(recording).at(-1)!.frame)!;
  const text = (source: Buffer, field: { offset: number; size: number }) => source.toString("latin1", field.offset, field.offset + field.size).split("\0")[0];
  return {
    summary: {
      laps: decoded.filter((lap) => lap.isValid).map((lap) => ({ time: lap.lapTime, sectors: lap.sectors })),
      car: last.carId, track: last.trackId, layout: text(staticData, STATIC_EVO.track_configuration),
      version: text(staticData, STATIC_EVO.ac_evo_version), carName: text(graphics, GRAPHICS_EVO.car_model),
    },
    last,
  };
}

/** The game sends no sector times here: RaceIQ sees a sector end on the next frame, so it can move by one frame. */
function expectSameLap(after: Awaited<ReturnType<typeof decode>>["summary"], before: typeof after) {
  const withoutSectors = ({ laps: decoded, ...summary }: typeof after) => ({ ...summary, times: decoded.map(({ time }) => time) });
  expect(withoutSectors(after)).toEqual(withoutSectors(before));
  for (const [index, { sectors }] of after.laps.entries()) {
    for (const [sector, time] of sectors!.entries()) expect(Math.abs(time - before.laps[index]!.sectors![sector]!)).toBeLessThan(0.04);
  }
}

function withOtherCars(frame: Buffer): Buffer {
  const changed = Buffer.from(frame);
  const graphics = graphicsOf(changed);
  const end = (offset: number) => Math.min(offset, graphics.length);
  const { active_cars, car_coordinates_base: coordinates, car_ids_base: ids, player_car_id_a: own, driver_name, driver_surname, gap_ahead, focused_car_id_a } = GRAPHICS_EVO;
  const position = Buffer.from(graphics.subarray(coordinates.offset, coordinates.offset + 12));
  const ownId = Buffer.from(graphics.subarray(own.offset, own.offset + 16));
  graphics.writeUInt8(4, active_cars.offset);
  graphics.fill("Rival", coordinates.offset, coordinates.offset + 60 * 12);
  graphics.fill("Rival", end(ids.offset), end(ids.offset + 60 * 16));
  graphics.fill("Rival", focused_car_id_a.offset, focused_car_id_a.offset + 16);
  graphics.writeFloatLE(12.5, gap_ahead.offset);
  position.copy(graphics, coordinates.offset + OWN_SLOT * 12);
  if (ids.offset + OWN_SLOT * 16 < graphics.length) ownId.copy(graphics, ids.offset + OWN_SLOT * 16);
  graphics.write("Firstname", driver_name.offset, "latin1");
  graphics.write("Nickname", driver_surname.offset, "latin1");
  return changed;
}

beforeAll(async () => {
  initGameAdapters();
  initServerGameAdapters();
  const recording = await combineRecordingParts(PARTS);
  let capture: Buffer;
  try { capture = gunzipSync(readFileSync(recording.path)); } finally { recording.cleanup(); }
  const records = [...iterateSessionCaptureRecords(capture, 0, { strict: true })];
  const frames = records.filter((record): record is Frame => record.kind === "frame");
  const { laps: found } = await detectLaps(records);
  laps = LAP_TIMES.map((time) => {
    const { rawByteOffset, rawFrameCount } = found.find((lap) => lap.isValid && lap.lapTime === time)!;
    const start = frames.findIndex((frame) => frame.offset === rawByteOffset);
    return { time, context: frames.slice(start - 2, start), frames: frames.slice(start, start + rawFrameCount), finish: frames.slice(start + rawFrameCount, start + rawFrameCount + FINISH_FRAMES) };
  });
}, 120_000);

describe("the copy of an AC EVO lap that is uploaded", () => {
  test("keeps the car, track, layout, version, time and validity of the lap and fits the upload limit", async () => {
    for (const lap of laps) {
      const native = await encodeLap(lap);
      const before = await decode(native);
      const copy = await createLapUploadCopy("ac-evo", native, lap.frames.length);
      const after = await decode(copy);
      expect(before.summary.laps.map(({ time }) => time)).toEqual([lap.time]);
      expectSameLap(after.summary, before.summary);
      const sent = await compressNativeOnlineRecording(copy);
      expect(sent.byteLength).toBeLessThan(MAX_ONLINE_UPLOAD_BYTES);
      expect(framesOf(copy).length).toBeLessThanOrEqual(lap.time * 61);
      expect(framesOf(copy).at(-1)!.frameTimeMs).toBe(lap.finish.at(-1)!.frameTimeMs);
    }
  }, 120_000);

  test("has no in-game name, and leaves the recording it was made from unchanged", async () => {
    const lap = laps[1]!;
    const native = await encodeLap(lap);
    const original = Buffer.from(native);
    const graphics = graphicsOf(lap.frames[0]!.frame);
    const names = [GRAPHICS_EVO.driver_name, GRAPHICS_EVO.driver_surname]
      .map(({ offset, size }) => graphics.toString("latin1", offset, offset + size).split("\0")[0]!).filter(Boolean);
    expect(names).toHaveLength(2);
    const copy = await createLapUploadCopy("ac-evo", native, lap.frames.length);
    for (const name of names) {
      expect(native.includes(name, 0, "latin1")).toBe(true);
      expect(copy.includes(name, 0, "latin1")).toBe(false);
      expect(copy.includes(name, 0, "utf16le")).toBe(false);
    }
    expect(native.equals(original)).toBe(true);
  }, 120_000);

  test("has nothing about the other cars, and still shows the driver's own car", async () => {
    const lap = laps[1]!;
    const native = await encodeLap(lap, withOtherCars);
    const before = await decode(native);
    const copy = await createLapUploadCopy("ac-evo", native, lap.frames.length);
    for (const name of ["Rival", "Firstname", "Nickname"]) {
      expect(native.includes(name)).toBe(true);
      expect(copy.includes(name)).toBe(false);
    }
    const after = await decode(copy);
    expectSameLap(after.summary, before.summary);
    expect([after.last.PositionX, after.last.PositionY, after.last.PositionZ]).toEqual([before.last.PositionX, before.last.PositionY, before.last.PositionZ]);
    for (const { frame } of framesOf(copy)) {
      const graphics = graphicsOf(frame);
      expect(graphics.readFloatLE(GRAPHICS_EVO.gap_ahead.offset)).toBe(0);
    }
  }, 120_000);
});
