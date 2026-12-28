import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { appendFileSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { eq } from "drizzle-orm";
import { Effect } from "effect";
import { db } from "@raceiq/db";
import { laps, sessions } from "@raceiq/db/schema";
import * as durableDirectory from "@raceiq/capture-formats/session/durable-directory";
import { encodeFrameLength, encodeMetaFrame, isGzip, META_FRAME_BYTES, type SessionCaptureRecord } from "@raceiq/capture-formats/session/framing";
import { verifyManifest, type Manifest } from "@raceiq/capture-splitting";
import { runCompressionNow, runUserCompressionNow } from "@raceiq/backend-core/session-capture/compressor";
import { repairDirectCaptureManifests } from "@raceiq/backend-core/session-capture/direct-capture-repair";
import { iterateSessionCaptureRecordsFromSource } from "@raceiq/backend-core/session-capture/source-loader";
import * as livePipeline from "@raceiq/backend-core/telemetry/live-pipeline";

const FRAMES_PER_LAP = 3;
const directories: string[] = [];
const sessionIds: number[] = [];

afterEach(async () => {
  for (const id of sessionIds.splice(0)) {
    await db.delete(laps).where(eq(laps.sessionId, id)).run();
    await db.delete(sessions).where(eq(sessions.id, id)).run();
  }
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

interface Bundle {
  directory: string;
  sourcePath: string;
  manifestPath: string;
  manifest: Manifest;
  sessionId: number;
  chunkPaths: [string, string];
  chunkBytes: [Buffer<ArrayBuffer>, Buffer<ArrayBuffer>];
}

async function createBundle(): Promise<Bundle> {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), "raceiq-bundle-compression-")));
  const sourceDirectory = realpathSync(mkdtempSync(join(tmpdir(), "raceiq-bundle-source-")));
  directories.push(directory, sourceDirectory);
  const manifestPath = join(directory, "capture-manifest.json");
  const session = await db.insert(sessions).values({
    gameId: "fm-2023", carId: "1", trackId: "1", rawFile: manifestPath, captureManifestFile: manifestPath,
    captureLayoutVersion: 1, captureFormatVersion: 1, createdAt: new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString(),
  }).returning({ id: sessions.id }).get();
  sessionIds.push(session.id);

  const lapRecords = [0, 1].map((lapIndex) => Buffer.concat(Array.from({ length: FRAMES_PER_LAP }, (_, frameIndex) => {
    const frame = Buffer.alloc(4096, 1 + lapIndex * FRAMES_PER_LAP + frameIndex);
    return Buffer.concat([encodeFrameLength(frame.length), frame]);
  })));
  const chunks: Manifest["chunks"][number][] = [];
  const chunkPaths: string[] = [];
  const chunkBytes: Buffer<ArrayBuffer>[] = [];
  let sourceByte = META_FRAME_BYTES;
  for (const [index, records] of lapRecords.entries()) {
    const lap = await db.insert(laps).values({
      sessionId: session.id, lapNumber: index + 1, lapTime: 90, isValid: true, rawByteOffset: sourceByte, rawFrameCount: FRAMES_PER_LAP,
      captureChunkId: `chunk-${index}`, sourceFrameStart: index * FRAMES_PER_LAP, sourceFrameCount: FRAMES_PER_LAP,
    }).returning({ id: laps.id }).get();
    const bytes = Buffer.concat([encodeMetaFrame(), records]);
    const path = `lap-${index + 1}.bin`;
    writeFileSync(join(directory, path), bytes);
    chunkPaths.push(join(directory, path));
    chunkBytes.push(bytes);
    chunks.push({
      id: `chunk-${index}`, path, kind: "lap", lapId: String(lap.id), lapNumber: index + 1, byteLength: bytes.length,
      firstOrdinal: index * FRAMES_PER_LAP, recordCount: FRAMES_PER_LAP,
      sourceStart: index * FRAMES_PER_LAP, sourceEnd: (index + 1) * FRAMES_PER_LAP,
      sourceByteStart: sourceByte, sourceByteEnd: sourceByte + records.length, sourceRecordByteOffset: META_FRAME_BYTES,
      ownedFrameByteOffset: META_FRAME_BYTES, ownedFrameCount: FRAMES_PER_LAP, trailingContextFrameCount: 0,
    });
    sourceByte += records.length;
  }
  const manifest: Manifest = {
    version: 3, gameId: "fm-2023", sourceRevision: crypto.randomUUID(), sourceCoordinates: "native-wire-v1",
    sourceByteLength: sourceByte, sourceRecordCount: 2 * FRAMES_PER_LAP, chunks,
  };
  writeFileSync(manifestPath, JSON.stringify(manifest));
  const sourcePath = join(sourceDirectory, "source.bin");
  writeFileSync(sourcePath, Buffer.concat([encodeMetaFrame(), ...lapRecords]));
  return {
    directory, sourcePath, manifestPath, manifest, sessionId: session.id,
    chunkPaths: chunkPaths as [string, string], chunkBytes: chunkBytes as [Buffer<ArrayBuffer>, Buffer<ArrayBuffer>],
  };
}

function sealedMinutesAgo(bundle: Bundle, minutes: number): void {
  const time = new Date(Date.now() - minutes * 60 * 1000);
  utimesSync(bundle.manifestPath, time, time);
}

function isCompressed(path: string): boolean {
  return isGzip(readFileSync(path));
}

async function replay(bundle: Bundle): Promise<SessionCaptureRecord[]> {
  const records: SessionCaptureRecord[] = [];
  for await (const record of iterateSessionCaptureRecordsFromSource({
    rawFile: bundle.manifestPath, source: null, gameId: "fm-2023", carId: "1", trackId: "1", captureFormatVersion: 1,
  }, { strict: true })) records.push(record);
  return records;
}

function verify(bundle: Bundle) {
  return Effect.runPromise(verifyManifest(bundle.sourcePath, bundle.directory, bundle.manifest));
}

describe("bundle compression", () => {
  test("compresses 30 minutes after the manifest was last written and keeps replay identical", async () => {
    const bundle = await createBundle();
    const recordsBefore = await replay(bundle);
    expect(recordsBefore).toHaveLength(2 * FRAMES_PER_LAP);
    const manifestBytes = readFileSync(bundle.manifestPath);
    const rowBefore = await db.select().from(sessions).where(eq(sessions.id, bundle.sessionId)).get();

    sealedMinutesAgo(bundle, 29);
    await runCompressionNow();
    expect(bundle.chunkPaths.map((path) => readFileSync(path))).toEqual(bundle.chunkBytes);

    sealedMinutesAgo(bundle, 31);
    await runCompressionNow();
    expect(bundle.chunkPaths.map(isCompressed)).toEqual([true, true]);
    expect(bundle.chunkPaths.map((path) => gunzipSync(readFileSync(path)))).toEqual(bundle.chunkBytes);
    expect(readdirSync(bundle.directory).sort()).toEqual(["capture-manifest.json", "lap-1.bin", "lap-2.bin"]);
    expect(readFileSync(bundle.manifestPath)).toEqual(manifestBytes);
    expect(await db.select().from(sessions).where(eq(sessions.id, bundle.sessionId)).get()).toEqual(rowBefore);
    expect(await replay(bundle)).toEqual(recordsBefore);
    await verify(bundle);
  });

  test("a user-triggered run ignores the age of the recording", async () => {
    const bundle = await createBundle();
    await runUserCompressionNow();
    expect(bundle.chunkPaths.map(isCompressed)).toEqual([true, true]);
  });

  test("accepts a bundle left half compressed by a crash and finishes it", async () => {
    const bundle = await createBundle();
    const recordsBefore = await replay(bundle);
    const swapped = gzipSync(bundle.chunkBytes[0]);
    writeFileSync(bundle.chunkPaths[0], swapped);
    writeFileSync(`${bundle.chunkPaths[1]}.${crypto.randomUUID()}.gz.tmp`, "partial");

    expect(await replay(bundle)).toEqual(recordsBefore);
    await verify(bundle);

    await runUserCompressionNow();
    expect(readFileSync(bundle.chunkPaths[0])).toEqual(swapped);
    expect(isCompressed(bundle.chunkPaths[1])).toBe(true);
    expect(readdirSync(bundle.directory).sort()).toEqual(["capture-manifest.json", "lap-1.bin", "lap-2.bin"]);
    expect(await replay(bundle)).toEqual(recordsBefore);
  });

  test("capture repair republishes laps from a half-compressed bundle", async () => {
    const bundle = await createBundle();
    writeFileSync(bundle.chunkPaths[0], gzipSync(bundle.chunkBytes[0]));
    const published = await db.select().from(laps).where(eq(laps.sessionId, bundle.sessionId)).orderBy(laps.id).all();
    await db.update(laps).set({ captureChunkId: null, sourceFrameStart: null, sourceFrameCount: null })
      .where(eq(laps.sessionId, bundle.sessionId)).run();
    await repairDirectCaptureManifests();
    expect(await db.select().from(laps).where(eq(laps.sessionId, bundle.sessionId)).orderBy(laps.id).all()).toEqual(published);
  });

  test("stops when a recording starts and resumes on a later pass", async () => {
    const bundle = await createBundle();
    const recordsBefore = await replay(bundle);
    const active = spyOn(livePipeline, "isSessionActive").mockImplementation(() => isCompressed(bundle.chunkPaths[0]));
    try {
      await runUserCompressionNow();
    } finally {
      active.mockRestore();
    }
    expect(bundle.chunkPaths.map(isCompressed)).toEqual([true, false]);
    expect(await replay(bundle)).toEqual(recordsBefore);

    await runUserCompressionNow();
    expect(bundle.chunkPaths.map(isCompressed)).toEqual([true, true]);
  });

  test("a file that cannot be replaced stays readable and is retried", async () => {
    const bundle = await createBundle();
    const { replaceFile } = durableDirectory;
    const replace = spyOn(durableDirectory, "replaceFile").mockImplementation(async (temporary, path) => {
      if (path === bundle.chunkPaths[0]) throw Object.assign(new Error("file is open"), { code: "EBUSY" });
      await replaceFile(temporary, path);
    });
    try {
      await runUserCompressionNow();
    } finally {
      replace.mockRestore();
    }
    expect(readFileSync(bundle.chunkPaths[0])).toEqual(bundle.chunkBytes[0]);
    expect(isCompressed(bundle.chunkPaths[1])).toBe(true);
    expect(readdirSync(bundle.directory).sort()).toEqual(["capture-manifest.json", "lap-1.bin", "lap-2.bin"]);

    await runUserCompressionNow();
    expect(bundle.chunkPaths.map(isCompressed)).toEqual([true, true]);
  });

  test("rejects a gzip file that is damaged or decodes to the wrong length", async () => {
    const bundle = await createBundle();
    const compressed = gzipSync(bundle.chunkBytes[0]);
    const damaged = Buffer.concat([compressed.subarray(0, compressed.length >> 1), compressed.subarray(-4)]);
    for (const bytes of [damaged, gzipSync(bundle.chunkBytes[0].subarray(0, -1))]) {
      writeFileSync(bundle.chunkPaths[0], bytes);
      await expect(replay(bundle)).rejects.toThrow();
      await expect(verify(bundle)).rejects.toThrow();
    }
  });

  test("leaves a file alone when its size disagrees with the manifest", async () => {
    const bundle = await createBundle();
    appendFileSync(bundle.chunkPaths[1], "unpublished tail");
    const oversized = readFileSync(bundle.chunkPaths[1]);
    await runUserCompressionNow();
    expect(isCompressed(bundle.chunkPaths[0])).toBe(true);
    expect(readFileSync(bundle.chunkPaths[1])).toEqual(oversized);
  });
});
