/**
 * buildLapsZip — the export half of the lap/session ZIP feature.
 *
 * The ZIP preserves native payloads and separates owned frames from parser
 * initialization and trailing completion context. Context can complete a
 * selected lap on replay without becoming another owned frame on import.
 * The manifest lists only selected laps.
 *
 *
 * Uses the real (test) SQLite DB directly — same convention as
 * laps-issues-route.test.ts — since getLapsRaw joins laps→sessions with no
 * mockable seam. Frames are synthetic: buildLapsZip never parses them.
 */
import { describe, test, expect, afterEach } from "bun:test";
import { readZip } from "@raceiq/backend-core/archive/bounded-unzip";
import { gunzipSync } from "node:zlib";
import { mkdirSync, rmSync } from "node:fs";
import { db } from "@raceiq/db";
import { sessions, laps } from "@raceiq/db/schema";
import { eq } from "drizzle-orm";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { initServerGameAdapters } from "../../../src/games/init";
import { containsSparseCaptureFrames, encodeFrameLength, encodeMetaFrame, encodeSparseCaptureFormatFrame, iterateSessionCaptureRecords, META_FRAME_MAGIC, SEGMENT_BOUNDARY_MAGIC } from "@raceiq/capture-formats/session/framing";
import { buildLapsZip, importLapsZip, LAPS_ZIP_VERSION } from "../../../src/laps/archive";
import {
  createIRacingSourceDecoderState,
  decodeIRacingSourceFrame,
  IRacingSourceFrameEncoder,
  isIRacingSessionFrame,
  type IRacingSourceFrameV2,
} from "@raceiq/capture-formats/iracing/source-frame";
import { F1_PACKET_IDS } from "@raceiq/capture-formats/f1-2025/f1-wire";
import type { GameId } from "@raceiq/shared/games/ids";
import { encodeAMS2Frame } from "@raceiq/game-ams2/frame";
import { SparseSessionRecorder } from "@raceiq/capture-formats/session/sparse-recorder";
import { decryptGT7Datagram } from "@raceiq/game-gt7/parser";
import { importSessionFrames } from "@raceiq/backend-core/session-capture/import-pipeline";
import { importSessionBin } from "@raceiq/backend-core/session-capture/import-capture";
import { registerDriverProfileLapNotifier } from "@raceiq/backend-core/driver-profile/lap-notifier";

import { encodeAccBroadcastCaptureRecord } from "@raceiq/capture-formats/acc/broadcast-capture";
initGameAdapters();
initServerGameAdapters();

const PAYLOAD = 8;
const FRAME = 4 + PAYLOAD; // uint32 LE length prefix + payload
const META = 12;
/** Byte offset of frame `i` in a capture that starts with the meta frame. */
const frameAt = (i: number) => META + i * FRAME;

/** [meta frame][len][payload]... with payload[0] = frame index, so slices are identifiable. */
function makeCapture(frameCount: number): Buffer {
  const buf = Buffer.alloc(META + frameCount * FRAME);
  buf.writeUInt32LE(META_FRAME_MAGIC, 0);
  buf.writeUInt32LE(4, 4);
  buf.writeUInt32LE(0, 8);
  for (let i = 0; i < frameCount; i++) {
    const at = frameAt(i);
    buf.writeUInt32LE(PAYLOAD, at);
    buf.writeUInt8(i, at + 4);
  }
  return Buffer.concat([buf, encodeSparseCaptureFormatFrame()]);
}

function makeF1Capture(frameCount: number): Buffer {
  const frameBytes = 29;
  const buf = Buffer.alloc(META + frameCount * (4 + frameBytes));
  buf.writeUInt32LE(META_FRAME_MAGIC, 0);
  buf.writeUInt32LE(4, 4);
  buf.writeUInt32LE(0, 8);
  const packetIds = [
    F1_PACKET_IDS.MOTION,
    F1_PACKET_IDS.SESSION,
    F1_PACKET_IDS.LAP_DATA,
    F1_PACKET_IDS.PARTICIPANTS,
    F1_PACKET_IDS.CAR_SETUP,
    F1_PACKET_IDS.CAR_TELEMETRY,
    F1_PACKET_IDS.CAR_STATUS,
    F1_PACKET_IDS.FINAL_CLASSIFICATION,
    F1_PACKET_IDS.CAR_DAMAGE,
    F1_PACKET_IDS.SESSION_HISTORY,
    F1_PACKET_IDS.MOTION_EX,
  ];
  for (let i = 0; i < frameCount; i++) {
    const at = META + i * (4 + frameBytes);
    buf.writeUInt32LE(frameBytes, at);
    buf.writeUInt16LE(2025, at + 4);
    buf.writeUInt8(25, at + 6);
    buf.writeUInt8(1, at + 7);
    buf.writeUInt8(0, at + 8);
    buf.writeUInt8(packetIds[i % packetIds.length]!, at + 10);
    buf.writeBigUInt64LE(1n, at + 11);
    buf.writeUInt8(0, at + 31);
  }
  return Buffer.concat([buf, encodeSparseCaptureFormatFrame()]);
}

/** Native frame indices, including explicit non-owned context; markers skipped. */
function frameIndices(slice: Buffer, ownedOnly = false): number[] {
  const indices: number[] = [];
  let context = false;
  for (const record of iterateSessionCaptureRecords(slice, undefined, { strict: true })) {
    if (record.kind === "segment-context") context = true;
    else if (record.kind === "segment-context-end" || record.kind === "segment-boundary") context = false;
    else if (record.kind === "frame" && (!ownedOnly || !context)) indices.push(record.frame.readUInt8(0));
  }
  return indices;
}

async function readEntry(bytes: Uint8Array, file: string): Promise<Buffer> {
  const unzipped = await readZip(bytes);
  expect(Object.keys(unzipped)).toContain(file);
  return Buffer.from(gunzipSync(Buffer.from(unzipped[file])));
}

describe("buildLapsZip", () => {
  const sessionIds: number[] = [];
  const tmpFiles: string[] = [];

  afterEach(async () => {
    for (const sid of sessionIds) {
      await db.delete(laps).where(eq(laps.sessionId, sid)).run();
      await db.delete(sessions).where(eq(sessions.id, sid)).run();
    }
    sessionIds.length = 0;
    for (const f of tmpFiles) rmSync(f, { force: true });
    tmpFiles.length = 0;
  });

  async function insertSession(
    rawFile: string | null,
    gameId: GameId = "fm-2023",
  ): Promise<number> {
    const row = await db
      .insert(sessions)
      .values({ carId: "3000", trackId: "434343", gameId, rawFile })
      .returning({ id: sessions.id })
      .get();
    sessionIds.push(row!.id);
    return row!.id;
  }

  async function insertLap(
    sessionId: number,
    lapNumber: number,
    rawByteOffset: number | null,
    rawFrameCount: number | null
  ): Promise<number> {
    const row = await db
      .insert(laps)
      .values({
        sessionId,
        lapNumber,
        lapTime: 90 + lapNumber,
        isValid: true,
        rawByteOffset,
        rawFrameCount,
      })
      .returning({ id: laps.id })
      .get();
    return row!.id;
  }

  /** 6-frame capture, laps at frames [0,1], [2,3], [4], trigger [5]. */
  async function fixture(): Promise<{ sid: number; lapIds: number[] }> {
    const path = `${process.env.DATA_DIR ?? "."}/zip-test-${Date.now()}-${Math.random().toString(36).slice(2)}.bin`;
    await Bun.write(path, makeCapture(6));
    tmpFiles.push(path);
    const sid = await insertSession(path);
    const lapIds = [
      await insertLap(sid, 1, frameAt(0), 2),
      await insertLap(sid, 2, frameAt(2), 2),
      await insertLap(sid, 3, frameAt(4), 1),
    ];
    return { sid, lapIds };
  }

  test("GT7 export round trip preserves encrypted datagrams and uses recorded lap time for distance", async () => {
    initGameAdapters(true);
    initServerGameAdapters(true);
    registerDriverProfileLapNotifier(() => {});
    const wire = Buffer.from(await Bun.file(new URL("../../../../../packages/game-gt7/test/fixtures/gt7-format-c-packet.udp", import.meta.url)).arrayBuffer());
    const raw = decryptGT7Datagram(wire)!;
    const prefix = encodeFrameLength(wire.length, 1_700_000_000_000);
    await expect(importSessionBin(Buffer.concat([encodeMetaFrame(), prefix, wire]), "gt7")).rejects.toThrow("Legacy recording imports");
    await expect(importSessionBin(Buffer.concat([encodeMetaFrame(), encodeSparseCaptureFormatFrame(), prefix, wire.subarray(0, 20)]), "gt7")).rejects.toThrow("Truncated session capture record");
    const frames: Array<{ frame: Buffer; frameTimeMs: number }> = [];
    const append = (lap: number, ms: number, lastMs: number, angle: number) => {
      const packet = Buffer.from(raw);
      packet.writeUInt16LE(lap, 0x74);
      packet.writeInt32LE(lastMs, 0x7c);
      packet.writeInt32LE(ms, 0x15c);
      packet.writeFloatLE(100 * Math.sin(angle), 0x04);
      packet.writeFloatLE(100 * Math.cos(angle), 0x0c);
      packet.writeFloatLE(50, 0x4c);
      packet.writeUInt16LE(9, 0x8e);
      const frame = Buffer.from(wire);
      for (let index = 0; index < frame.length; index++) frame[index] = frame[index]! ^ raw[index]! ^ packet[index]!;
      frames.push({ frame, frameTimeMs: 1_700_000_000_000 + frames.length * 200 });
    };
    append(1, 0, 0, 0);
    for (let i = 0; i <= 60; i++) append(1, 17 + 200 * i, 0, i / 60 * 2 * Math.PI);
    append(2, 12_017, 12_017, 0);
    for (let i = 0; i <= 60; i++) append(2, 17 + 200 * i, 12_017, i / 60 * 2 * Math.PI);
    append(3, 12_017, 12_017, 0);
    const seeded = await importSessionFrames(frames, "gt7", { notifyDriverProfile: false, enqueueCaptureSplits: false });
    sessionIds.push(...new Set(seeded.laps.map(lap => lap.sessionId)));
    const sourceLaps = seeded.laps.filter(lap => lap.isValid);
    expect(sourceLaps.map(lap => [lap.lapNumber, lap.lapTime])).toEqual([[1, 12.017], [2, 12.017]]);
    const { bytes, manifest } = await buildLapsZip(sourceLaps.map(lap => lap.lapId));
    const member = await readEntry(bytes, manifest.entries[0]!.file);
    expect(containsSparseCaptureFrames(member)).toBe(true);
    const exported = [...iterateSessionCaptureRecords(member, undefined, { strict: true })].filter(record => record.kind === "frame");
    const byTimestamp = new Map(frames.map(record => [record.frameTimeMs, record.frame]));
    expect(exported.length).toBeGreaterThan(60);
    for (const record of exported) {
      const original = byTimestamp.get(record.frameTimeMs!);
      expect(original).toBeDefined();
      expect(record.frame).toEqual(original!);
      expect(decryptGT7Datagram(record.frame)).not.toBeNull();
    }
    const imported = await importLapsZip(bytes);
    sessionIds.push(...new Set(imported.laps.map(lap => lap.sessionId)));
    expect(imported.errors).toEqual([]);
    expect(imported.skipped).toBe(0);
    expect(imported.laps.map(lap => [lap.lapNumber, lap.lapTime, lap.isValid])).toEqual([[1, 12.017, true], [2, 12.017, true]]);
    expect(new Set(imported.laps.map(lap => lap.sessionId)).size).toBe(1);
  });

  test("published bundle exports selected lap frames without opening the monolithic source", async () => {
    const base = `${process.env.DATA_DIR ?? "."}/bundle-zip-test-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const chunkPath = `${base}.bin`;
    const manifestPath = `${base}.json`;
    const chunkBytes = makeCapture(3);
    await Bun.write(chunkPath, chunkBytes);
    tmpFiles.push(chunkPath);
    const sid = await insertSession(`${base}-source-missing.bin`);
    await db.update(sessions).set({
      captureLayoutVersion: 1,
      captureManifestFile: manifestPath,
    }).where(eq(sessions.id, sid)).run();
    const lapId = await insertLap(sid, 1, frameAt(0), 2);
    await db.update(laps).set({ captureChunkId: "lap-1" }).where(eq(laps.id, lapId)).run();
    const auxiliaryPath = `${base}-auxiliary.bin`;
    const auxiliaryBytes = Buffer.concat([chunkBytes.subarray(0, META), chunkBytes.subarray(frameAt(2))]);
    await Bun.write(auxiliaryPath, auxiliaryBytes);
    tmpFiles.push(auxiliaryPath);
    const manifest = {
      version: 3,
      gameId: "fm-2023",
      sourceRevision: "fixture",
      sourceByteLength: chunkBytes.length,
      sourceRecordCount: 3,
      chunks: [{
        id: "lap-1", kind: "lap", lapId: String(lapId), lapNumber: 1, path: chunkPath.split("/").at(-1)!,
        byteLength: chunkBytes.length, firstOrdinal: 0, recordCount: 2,
        sourceStart: 0, sourceEnd: 2, sourceByteStart: frameAt(0), sourceByteEnd: frameAt(2),
        ownedFrameByteOffset: frameAt(0), ownedFrameCount: 2, trailingContextFrameCount: 1,
      }, {
        id: "auxiliary-2", kind: "auxiliary", path: auxiliaryPath.split("/").at(-1)!,
        byteLength: auxiliaryBytes.length, firstOrdinal: 2, recordCount: 1,
        sourceStart: 2, sourceEnd: 3, sourceByteStart: frameAt(2), sourceByteEnd: frameAt(3),
      }],
    };
    await Bun.write(manifestPath, JSON.stringify(manifest));
    tmpFiles.push(manifestPath);

    const { bytes, manifest: exported } = await buildLapsZip([lapId]);

    expect(frameIndices(await readEntry(bytes, exported.entries[0]!.file))).toEqual([0, 1, 2]);
    expect(exported.entries[0]!.laps.map(({ lapNumber }) => lapNumber)).toEqual([1]);
  });

  test("single lap exports its frames plus the trigger frame that completes it", async () => {
    const { lapIds } = await fixture();
    const { bytes, manifest } = await buildLapsZip([lapIds[0]]);

    expect(manifest.version).toBe(LAPS_ZIP_VERSION);
    expect(manifest.entries).toHaveLength(1);

    const slice = await readEntry(bytes, manifest.entries[0].file);
    expect(slice.readUInt32LE(0)).toBe(META_FRAME_MAGIC); // meta frame re-prepended
    expect(frameIndices(slice)).toEqual([0, 1, 2]); // lap 1's frames + 1 trigger
  });

  test("selected non-contiguous laps export as separated segments", async () => {
    const { lapIds } = await fixture();
    const { bytes, manifest } = await buildLapsZip([lapIds[0], lapIds[2]]);
    expect(manifest.version).toBe(4);
    expect(manifest.entries[0]!.laps.map((l) => l.lapNumber)).toEqual([1, 3]);
    const slice = await readEntry(bytes, manifest.entries[0]!.file);
    expect(frameIndices(slice)).toEqual([0, 1, 2, 4, 5]);
    expect(frameIndices(slice, true)).toEqual([0, 1, 4]); // Boundary and game-policy finish context never become owned frames.
    expect(slice.indexOf(Buffer.from("SEGM"))).toBeGreaterThanOrEqual(0);
  });

  test("export stops at a source segment boundary instead of taking next segment's frame", async () => {
    const capture = makeCapture(3);
    const boundary = Buffer.alloc(16);
    boundary.writeUInt32LE(META_FRAME_MAGIC, 0);
    boundary.writeUInt32LE(8, 4);
    boundary.writeUInt32LE(SEGMENT_BOUNDARY_MAGIC, 8);
    boundary.writeUInt32LE(1, 12);
    const path = `${process.env.DATA_DIR ?? "."}/zip-test-boundary-${Date.now()}.bin`;
    await Bun.write(path, Buffer.concat([capture.subarray(0, frameAt(2)), boundary, capture.subarray(frameAt(2))]));
    tmpFiles.push(path);
    const sid = await insertSession(path);
    const lapId = await insertLap(sid, 1, frameAt(0), 2);

    const { bytes, manifest } = await buildLapsZip([lapId]);
    const slice = await readEntry(bytes, manifest.entries[0]!.file);
    expect(frameIndices(slice)).toEqual([0, 1]);
  });

  test("F1 export bounds parser context instead of copying all prior frames", async () => {
    const frameBytes = 29;
    const path = `${process.env.DATA_DIR ?? "."}/zip-test-f1-context-${Date.now()}.bin`;
    const capture = makeF1Capture(40);
    await Bun.write(path, capture);
    tmpFiles.push(path);
    const sid = await insertSession(path, "f1-2025");
    const lapId = await insertLap(sid, 1, META + 30 * (4 + frameBytes), 1);

    const { bytes, manifest } = await buildLapsZip([lapId]);
    const slice = await readEntry(bytes, manifest.entries[0]!.file);
    const records = [...iterateSessionCaptureRecords(slice)];
    const contextStart = records.findIndex((record) => record.kind === "segment-context");
    const contextEnd = records.findIndex((record) => record.kind === "segment-context-end");
    const contextFrames = records.slice(contextStart + 1, contextEnd)
      .filter((record) => record.kind === "frame");

    expect(contextFrames.length).toBeLessThanOrEqual(30);
  });

  test("entry filename starts with the gameId so import can detect the game", async () => {
    const { lapIds } = await fixture();
    const { manifest } = await buildLapsZip([lapIds[0]]);
    expect(manifest.entries[0].file.startsWith("fm-2023-")).toBe(true);
    expect(manifest.entries[0].file.endsWith(".bin.gz")).toBe(true);
    expect(manifest.entries[0].gameId).toBe("fm-2023");
  });

  test("iRacing later-lap slices carry the preceding session frame", async () => {
    const encoder = new IRacingSourceFrameEncoder();
    const base: IRacingSourceFrameV2 = {
      schemaVersion: 2,
      session: {
        sessionId: 1,
        subSessionId: 2,
        sessionNum: 0,
        driverCarIdx: 0,
        trackId: 434343,
        trackName: "Packed Test Track",
        trackLengthM: 5000,
        sectorStarts: [0, 0.5],
        carId: 3000,
        carName: "Packed Test Car",
        carClassId: 1,
        carClassName: "Test",
        engineIdleRpm: 900,
        engineRedlineRpm: 8000,
        engineCylinderCount: 8,
      },
      values: { SessionTick: 0 },
    };
    const frames = [0, 1, 2, 3].map((tick) =>
      encoder.encode({
        ...base,
        values: { SessionTick: tick },
      }),
    );
    const offsets: number[] = [];
    let offset = META;
    const records = frames.map((frame) => {
      offsets.push(offset);
      const record = Buffer.allocUnsafe(4 + frame.length);
      record.writeUInt32LE(frame.length, 0);
      frame.copy(record, 4);
      offset += record.length;
      return record;
    });
    const meta = makeCapture(0).subarray(0, META);
    const path = `${process.env.DATA_DIR ?? "."}/zip-test-iracing-${Date.now()}.bin`;
    await Bun.write(path, Buffer.concat([meta, ...records, encodeSparseCaptureFormatFrame()]));
    tmpFiles.push(path);

    const sid = await insertSession(path, "iracing");
    const lapId = await insertLap(sid, 2, offsets[2]!, 1);
    const { bytes, manifest } = await buildLapsZip([lapId]);
    const slice = await readEntry(bytes, manifest.entries[0]!.file);

    const exportedFrames = [...iterateSessionCaptureRecords(slice)].flatMap(
      (record) => record.kind === "frame" ? [record.frame] : [],
    );
    expect(exportedFrames).toHaveLength(3);
    expect(isIRacingSessionFrame(exportedFrames[0]!)).toBe(true);

    const decoder = createIRacingSourceDecoderState();
    expect(
      exportedFrames.map(
        (frame) =>
          decodeIRacingSourceFrame(frame, decoder)?.values.SessionTick,
      ),
    ).toEqual([1, 2, 3]);
  });

  test("ACC lap windows retain Broadcast prefixes and preceding parser evidence", async () => {
    const prefix = encodeAccBroadcastCaptureRecord({ frameReceivedAtMs: 1_000, events: [] });
    const ordinary = makeCapture(5);
    const capture = Buffer.concat([
      ordinary.subarray(0, META),
      ...Array.from({ length: 5 }, (_, index) => Buffer.concat([prefix, ordinary.subarray(frameAt(index), frameAt(index + 1))])),
      encodeSparseCaptureFormatFrame(),
    ]);
    const path = `${process.env.DATA_DIR ?? "."}/zip-acc-metadata-${Date.now()}.bin`;
    await Bun.write(path, capture);
    tmpFiles.push(path);
    const sid = await insertSession(path, "acc");
    const selectedOffset = META + 2 * (prefix.length + FRAME);
    const lapId = await insertLap(sid, 2, selectedOffset, 1);
    const { bytes, manifest } = await buildLapsZip([lapId]);
    const records = [...iterateSessionCaptureRecords(await readEntry(bytes, manifest.entries[0]!.file))];
    const contextEnd = records.findIndex((record) => record.kind === "segment-context-end");
    expect(records.slice(0, contextEnd).flatMap((record) => record.kind === "frame" ? [record.frame[0]] : [])).toEqual([0, 1]);
    expect(records.slice(contextEnd + 1).flatMap((record) => record.kind === "frame" ? [record.frame[0]] : [])).toEqual([2, 3]);
    expect(records.filter((record) => record.kind === "acc-broadcast")).toHaveLength(4);
    for (const record of records) {
      if (record.kind === "frame") expect(record.prefixOffset).toBe(record.offset - prefix.length);
    }
  });

  test("AMS2 sparse lap exports preserve every frame and timestamp across independent segments", async () => {
    const path = `${process.env.DATA_DIR ?? "."}/zip-test-ams2-${Date.now()}.bin`;
    tmpFiles.push(path);
    const recorder = new SparseSessionRecorder("ams2");
    recorder.start(path);
    recorder.writeMetaFrame();
    const offsets: number[] = [];
    const frames: Buffer[] = [];
    const times: number[] = [];
    try {
      for (let i = 0; i < 270; i++) {
        // Preserve the full native mapping, including undecoded extension bytes.
        const memory = Buffer.alloc(24576);
        memory.writeUInt32LE(14, 0);
        memory.writeUInt32LE(i * 2, 7320);
        memory.writeUInt32LE(i, 20000);
        const time = 1700000000000 + i * 10;
        const frame = encodeAMS2Frame(memory, time, 7);
        offsets.push(recorder.getCurrentByteOffset());
        frames.push(frame);
        times.push(time);
        recorder.writeRecord(frame, time);
      }
    } finally {
      await recorder.stop();
    }
    const sid = await insertSession(path, "ams2");
    // Each selected window starts inside a checkpoint group, not on a full frame.
    const windows = [{start: 5, count: 10}, {start: 135, count: 20}, {start: 255, count: 10}];
    const ids: number[] = [];
    for (const [index, window] of windows.entries()) {
      ids.push(await insertLap(sid, index + 1, offsets[window.start]!, window.count));
    }
    for (const selection of [[1], [0, 1, 2], [0, 2]]) {
      const {bytes, manifest} = await buildLapsZip(selection.map(index => ids[index]!));
      const records = [...iterateSessionCaptureRecords(await readEntry(bytes, manifest.entries[0]!.file))];
      const exported = records.filter(record => record.kind === "frame");
      const indices = selection.flatMap(index => {
        const window = windows[index]!;
        return Array.from({length: window.count + 1}, (_, frame) => window.start + frame);
      });
      expect(records.filter(record => record.kind === "segment-boundary")).toHaveLength(selection.length);
      expect(exported).toHaveLength(indices.length);
      for (const [index, record] of exported.entries()) {
        expect(record.frame.equals(frames[indices[index]!]!)).toBe(true);
        expect(record.frameTimeMs).toBe(times[indices[index]!]!);
      }
    }
  });

  test("unknown lap ids are rejected", async () => {
    await expect(buildLapsZip([-1])).rejects.toThrow(/No laps matched/);
  });

  test("laps with no raw capture are rejected rather than exported empty", async () => {
    const sid = await insertSession(null); // legacy row: no capture on disk
    const lapId = await insertLap(sid, 1, null, null);
    await expect(buildLapsZip([lapId])).rejects.toThrow(/raw capture/);
  });

  test("a capture missing from disk is skipped", async () => {
    const path = `${process.env.DATA_DIR ?? "."}/zip-test-gone-${Date.now()}.bin`;
    const sid = await insertSession(path); // never written
    const lapId = await insertLap(sid, 1, frameAt(0), 2);
    await expect(buildLapsZip([lapId])).rejects.toThrow(/raw capture/);
  });
});
