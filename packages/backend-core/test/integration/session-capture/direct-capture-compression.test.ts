import { afterAll, afterEach, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { appendFileSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { eq } from "drizzle-orm";
import { Effect } from "effect";
import { db } from "@raceiq/db";
import { laps, sessions } from "@raceiq/db/schema";
import * as durableDirectory from "@raceiq/capture-formats/session/durable-directory";
import { encodeFrameLength, encodeMetaFrame, META_FRAME_BYTES, type SessionCaptureRecord } from "@raceiq/capture-formats/session/framing";
import { decodeStoredBytes } from "@raceiq/capture-formats/session/stored-file";
import { isZstdPieces, locateZstdPieces } from "@raceiq/capture-formats/session/zstd-pieces";
import { STREAMED_PIECE_BYTES } from "@raceiq/capture-formats/session/zstd-writer";
import { encodeSlicedGzip } from "@raceiq/capture-formats/test-support/sliced-gzip";
import { verifyManifest, type Manifest } from "@raceiq/capture-splitting";
import { runCompressionNow, runUserCompressionNow } from "@raceiq/backend-core/session-capture/compressor";
import { repairDirectCaptureManifests } from "@raceiq/backend-core/session-capture/direct-capture-repair";
import { lapSlicingWorkerJob } from "@raceiq/backend-core/session-capture/lap-slice-builder";
import { iterateSessionCaptureRecordsFromSource } from "@raceiq/backend-core/session-capture/source-loader";
import { zstdCaptureFileInPlace } from "@raceiq/backend-core/session-capture/zstd-swap";
import * as livePipeline from "@raceiq/backend-core/telemetry/live-pipeline";
import { runWorkerJobsInline } from "@raceiq/worker-pool/client";

const FRAMES_PER_LAP = 3;
const directories: string[] = [];
const sessionIds: number[] = [];

beforeAll(() => runWorkerJobsInline([lapSlicingWorkerJob]));
afterAll(() => runWorkerJobsInline(null));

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

/** Frames repeat further back than the 32 KB gzip can see, like the ones of LMU opponents. */
const REPEATED_FRAME = Buffer.from(Uint32Array.from({ length: 10_000 }, (_, word) => Math.imul(word + 1, 0x9e3779b1)).buffer);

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
    const frame = Buffer.from(REPEATED_FRAME);
    frame[0] = 1 + lapIndex * FRAMES_PER_LAP + frameIndex;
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

function decodedFiles(bundle: Bundle): Buffer[] {
  return bundle.chunkPaths.map((path) => decodeStoredBytes(readFileSync(path)));
}

function isCompressed(path: string): boolean {
  return isZstdPieces(readFileSync(path));
}

async function replay(bundle: Bundle): Promise<SessionCaptureRecord[]> {
  const records: SessionCaptureRecord[] = [];
  for await (const record of iterateSessionCaptureRecordsFromSource({
    rawFile: bundle.manifestPath, source: null, gameId: "fm-2023", carId: "1", trackId: "1", captureFormatVersion: 1,
  }, { strict: true })) records.push(record);
  return records;
}

function storedState(path: string) {
  const { ino, mtimeMs, size } = statSync(path);
  return { ino, mtimeMs, size };
}

/** Makes the next pass look at a bundle again, as a restart of the app does. */
function revisit(bundle: Bundle): void {
  sealedMinutesAgo(bundle, 60);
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
    expect(decodedFiles(bundle)).toEqual(bundle.chunkBytes);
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
    writeFileSync(bundle.chunkPaths[0], gzipSync(bundle.chunkBytes[0]));
    for (const encoding of ["gz", "zst"]) writeFileSync(`${bundle.chunkPaths[1]}.${crypto.randomUUID()}.${encoding}.tmp`, "partial");

    expect(await replay(bundle)).toEqual(recordsBefore);
    await verify(bundle);

    await runUserCompressionNow();
    expect(bundle.chunkPaths.map(isCompressed)).toEqual([true, true]);
    expect(decodedFiles(bundle)).toEqual(bundle.chunkBytes);
    expect(readdirSync(bundle.directory).sort()).toEqual(["capture-manifest.json", "lap-1.bin", "lap-2.bin"]);
    expect(await replay(bundle)).toEqual(recordsBefore);
  });

  test("converts the gzip files of older versions, whole or in slices, once", async () => {
    const bundle = await createBundle();
    const recordsBefore = await replay(bundle);
    writeFileSync(bundle.chunkPaths[0], gzipSync(bundle.chunkBytes[0]));
    writeFileSync(bundle.chunkPaths[1], encodeSlicedGzip(bundle.chunkBytes[1], [5_000, 9_000]));
    expect(await replay(bundle)).toEqual(recordsBefore);

    await runUserCompressionNow();
    expect(bundle.chunkPaths.map(isCompressed)).toEqual([true, true]);
    expect(decodedFiles(bundle)).toEqual(bundle.chunkBytes);
    expect(await replay(bundle)).toEqual(recordsBefore);
    await verify(bundle);

    const converted = bundle.chunkPaths.map(storedState);
    revisit(bundle);
    await runUserCompressionNow();
    expect(bundle.chunkPaths.map(storedState)).toEqual(converted);
  });

  test("a power cut right after the swap leaves the complete new file", async () => {
    const bundle = await createBundle();
    const recordsBefore = await replay(bundle);
    const sync = spyOn(durableDirectory, "syncDirectory").mockImplementation(async () => { throw new Error("power lost"); });
    try {
      await runUserCompressionNow();
      expect(sync).toHaveBeenCalled();
    } finally {
      sync.mockRestore();
    }
    expect(decodedFiles(bundle)).toEqual(bundle.chunkBytes);
    expect(await replay(bundle)).toEqual(recordsBefore);

    await runUserCompressionNow();
    expect(bundle.chunkPaths.map(isCompressed)).toEqual([true, true]);
    expect(readdirSync(bundle.directory).sort()).toEqual(["capture-manifest.json", "lap-1.bin", "lap-2.bin"]);
    expect(await replay(bundle)).toEqual(recordsBefore);
  });

  test("a damaged or too short gzip file stays as it is and is tried only once", async () => {
    const bundle = await createBundle();
    const compressed = gzipSync(bundle.chunkBytes[0]);
    const damaged = Buffer.concat([compressed.subarray(0, compressed.length >> 1), compressed.subarray(-4)]);
    const short = gzipSync(bundle.chunkBytes[1].subarray(0, -1));
    writeFileSync(bundle.chunkPaths[0], damaged);
    writeFileSync(bundle.chunkPaths[1], short);
    const reported = spyOn(console, "error").mockImplementation(() => {});
    const failures = () => reported.mock.calls.filter(([message]) => bundle.chunkPaths.some((path) => String(message).includes(path))).length;
    try {
      await runUserCompressionNow();
      const first = failures();
      expect(first).toBeGreaterThan(0);
      revisit(bundle);
      await runUserCompressionNow();
      expect(failures()).toBe(first);
    } finally {
      reported.mockRestore();
    }
    expect(bundle.chunkPaths.map((path) => readFileSync(path))).toEqual([damaged, short]);
    expect(readdirSync(bundle.directory).sort()).toEqual(["capture-manifest.json", "lap-1.bin", "lap-2.bin"]);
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

  test("rejects a compressed file that is damaged or decodes to the wrong length", async () => {
    const bundle = await createBundle();
    const compressed = gzipSync(bundle.chunkBytes[0]);
    const damaged = Buffer.concat([compressed.subarray(0, compressed.length >> 1), compressed.subarray(-4)]);
    await runUserCompressionNow();
    const zstd = readFileSync(bundle.chunkPaths[0]);
    const { offset, length } = locateZstdPieces(zstd)[0]!;
    const damagedZstd = Buffer.from(zstd);
    damagedZstd[offset + length - 1]! ^= 0xff;
    const otherLap = readFileSync(bundle.chunkPaths[1]);
    for (const bytes of [damaged, gzipSync(bundle.chunkBytes[0].subarray(0, -1)), damagedZstd, zstd.subarray(0, offset + length), otherLap.subarray(0, -1)]) {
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

describe("converting one file", () => {
  function createFile(bytes: Buffer): string {
    const directory = realpathSync(mkdtempSync(join(tmpdir(), "raceiq-zstd-swap-")));
    directories.push(directory);
    const path = join(directory, "opponents.bin");
    writeFileSync(path, bytes);
    return path;
  }
  const decoded = Buffer.alloc(3 * STREAMED_PIECE_BYTES + 17, "lap data that repeats ");
  const never = () => false;

  test.each([
    ["plain", decoded], ["gzip", gzipSync(decoded)], ["sliced gzip", encodeSlicedGzip(decoded, [1_000, 5_000_000])],
  ] as const)("keeps every byte of a %s file and cuts it in pieces", async (_name, bytes) => {
    const path = createFile(bytes);
    expect(await zstdCaptureFileInPlace(path, decoded.length, never)).toBe("replaced");
    const stored = readFileSync(path);
    expect(locateZstdPieces(stored)).toHaveLength(4);
    expect(decodeStoredBytes(stored).equals(decoded)).toBe(true);
    expect(readdirSync(join(path, ".."))).toEqual(["opponents.bin"]);
  });

  test("a session that starts at any moment leaves the original", async () => {
    let calls = 0;
    const path = createFile(gzipSync(decoded));
    const original = readFileSync(path);
    for (let stopAt = 1; ; stopAt++) {
      calls = 0;
      const result = await zstdCaptureFileInPlace(path, decoded.length, () => ++calls >= stopAt);
      if (result === "replaced") break;
      expect(result).toBe("cancelled");
      expect(readFileSync(path).equals(original)).toBe(true);
      expect(readdirSync(join(path, ".."))).toEqual(["opponents.bin"]);
    }
    // Four pieces written, four read back, and once more before the swap.
    expect(calls).toBe(9);
    expect(decodeStoredBytes(readFileSync(path)).equals(decoded)).toBe(true);
  });

  test("a source that changes during the conversion is not replaced", async () => {
    const path = createFile(decoded);
    let changed = false;
    const changeSource = () => {
      if (!changed) appendFileSync(path, "late bytes");
      changed = true;
      return false;
    };
    await expect(zstdCaptureFileInPlace(path, decoded.length, changeSource)).rejects.toThrow();
    expect(readFileSync(path).equals(Buffer.concat([decoded, Buffer.from("late bytes")]))).toBe(true);
    expect(readdirSync(join(path, ".."))).toEqual(["opponents.bin"]);
  });

  test("empty, tiny and incompressible files stay as they are", async () => {
    const noise = Buffer.from(crypto.getRandomValues(new Uint8Array(50_000)));
    for (const bytes of [Buffer.alloc(0), Buffer.from("ab"), noise]) {
      const path = createFile(bytes);
      expect(await zstdCaptureFileInPlace(path, bytes.length, never)).toBe("kept");
      expect(readFileSync(path).equals(bytes)).toBe(true);
      expect(readdirSync(join(path, ".."))).toEqual(["opponents.bin"]);
    }
  });
});
