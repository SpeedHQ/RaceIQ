/**
 * Tests for session-compressor: compression of old .bin files,
 * skipping of new files, and graceful handling of missing files.
 */
import { describe, test, expect, afterEach, beforeEach, spyOn } from "bun:test";
import * as fs from "node:fs";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { db } from "@raceiq/db";
import { sessions } from "@raceiq/db/schema";
import { eq } from "drizzle-orm";
import { runCompressionNow, runUserCompressionNow } from "@raceiq/backend-core/session-capture/compressor";
import { hashRawCapture } from "@raceiq/backend-core/session-capture/identity";
import * as livePipeline from "@raceiq/backend-core/telemetry/live-pipeline";
import * as durableDirectory from "@raceiq/capture-formats/session/durable-directory";
import { decodeStoredBytes } from "@raceiq/capture-formats/session/stored-file";
import { isZstdPieces } from "@raceiq/capture-formats/session/zstd-pieces";
import { writeVerifiedZstd } from "@raceiq/capture-formats/session/zstd-writer";
import { cleanupOrphanSessionFiles, listSessionCaptureFiles } from "@raceiq/backend-core/session-capture/cleanup";
import { withSessionCaptureMaintenanceLock } from "@raceiq/backend-core/session-capture/maintenance-lock";
import { resolveDataDir } from "@raceiq/runtime-config/data-dir";
import { resolveRecordingDirectory } from "@raceiq/runtime-config/recording-directory";

// Insert a minimal session row. createdAt accepts a stored time so we can
// back-date it past the 30-minute compression delay.
async function insertSession(rawFile: string | null, createdAt: string): Promise<number> {
  const result = await db.insert(sessions).values({
    gameId: "fm-2023",
    carId: "1",
    trackId: "1",
    rawFile,
    lapDetectorVersion: "lapdetector_v1",
    createdAt,
  }).returning({ id: sessions.id }).get();
  return result.id;
}

async function deleteSession(id: number) {
  await db.delete(sessions).where(eq(sessions.id, id)).run();
}

/** Same format as SQLite's datetime('now'), which sets the time of recorded sessions. */
const storedMinutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60 * 1000).toISOString().slice(0, 19).replace("T", " ");
const OLD_DATE = storedMinutesAgo(31);
const NEW_DATE = storedMinutesAgo(29);

const RECORDED = Buffer.from(Array.from({ length: 5_000 }, (_, packet) => `packet ${packet} speed ${(packet * 7_919) % 10_007} `).join(""));

describe("session-compressor", () => {
  let tmpDir: string;
  let sessionId: number | null = null;

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), "raceiq-compressor-"));
  });

  afterEach(async () => {
    rmSync(tmpDir, { recursive: true, force: true });
    if (sessionId != null) {
      await deleteSession(sessionId);
      sessionId = null;
    }
  });

  test.each([
    ["plain", "session.bin", (bytes: Buffer) => bytes],
    ["whole gzip", "session.bin.gz", (bytes: Buffer) => gzipSync(bytes)],
    ["gzip under a .bin name", "session.bin", (bytes: Buffer) => gzipSync(bytes)],
    ["gzip of several members", "session.bin", (bytes: Buffer) => Buffer.concat([gzipSync(bytes.subarray(0, 5_000)), gzipSync(bytes.subarray(5_000))])],
  ] as const)("stores a %s recording as zstd under the same path", async (_name, file, encode) => {
    const path = join(tmpDir, file);
    writeFileSync(path, encode(RECORDED));
    const hash = await hashRawCapture(path);
    sessionId = await insertSession(path, OLD_DATE);
    const row = await db.select().from(sessions).where(eq(sessions.id, sessionId)).get();
    await runCompressionNow();

    expect(isZstdPieces(readFileSync(path))).toBe(true);
    expect(decodeStoredBytes(readFileSync(path)).equals(RECORDED)).toBe(true);
    expect(await hashRawCapture(path)).toBe(hash);
    expect(readdirSync(tmpDir)).toEqual([file]);
    expect(await db.select().from(sessions).where(eq(sessions.id, sessionId)).get()).toEqual(row);

    const stored = statSync(path);
    await runCompressionNow();
    expect([statSync(path).ino, statSync(path).mtimeMs]).toEqual([stored.ino, stored.mtimeMs]);
  });

  test("a zstd recording that RaceIQ 0.29 wrapped in gzip becomes readable again", async () => {
    const path = join(tmpDir, "session.bin.gz");
    const zstd = join(tmpDir, "source");
    await writeVerifiedZstd(zstd, RECORDED.length, [RECORDED]);
    const stored = readFileSync(zstd);
    rmSync(zstd);
    writeFileSync(path, gzipSync(stored));
    sessionId = await insertSession(path, OLD_DATE);
    await runCompressionNow();
    expect(readFileSync(path)).toEqual(stored);
    expect(decodeStoredBytes(readFileSync(path)).equals(RECORDED)).toBe(true);
    expect(readdirSync(tmpDir)).toEqual(["session.bin.gz"]);
  });

  test("a damaged gzip recording stays as it is and does not stop the others", async () => {
    const damagedPath = join(tmpDir, "damaged.bin.gz");
    const healthyPath = join(tmpDir, "healthy.bin.gz");
    const compressed = gzipSync(RECORDED);
    const damaged = Buffer.concat([compressed.subarray(0, compressed.length >> 1), compressed.subarray(-4)]);
    writeFileSync(damagedPath, damaged);
    writeFileSync(healthyPath, compressed);
    sessionId = await insertSession(damagedPath, OLD_DATE);
    const healthyId = await insertSession(healthyPath, OLD_DATE);
    try {
      await runCompressionNow();
    } finally {
      await deleteSession(healthyId);
    }
    expect(readFileSync(damagedPath)).toEqual(damaged);
    expect(decodeStoredBytes(readFileSync(healthyPath)).equals(RECORDED)).toBe(true);
    expect(isZstdPieces(readFileSync(healthyPath))).toBe(true);
    expect(readdirSync(tmpDir).sort()).toEqual(["damaged.bin.gz", "healthy.bin.gz"]);
  });

  test("an interrupted pass leaves only temporary files, which the next pass removes", async () => {
    const path = join(tmpDir, "session.bin.gz");
    writeFileSync(path, gzipSync(RECORDED));
    for (const name of [`${path}.${crypto.randomUUID()}.tmp`, `${path}.${crypto.randomUUID()}.zst.tmp`]) writeFileSync(name, "partial");
    sessionId = await insertSession(path, OLD_DATE);
    await runCompressionNow();
    expect(readdirSync(tmpDir)).toEqual(["session.bin.gz"]);
    expect(decodeStoredBytes(readFileSync(path)).equals(RECORDED)).toBe(true);
  });

  test("a user-triggered pass that a session blocks says so and changes nothing", async () => {
    const path = join(tmpDir, "session.bin");
    writeFileSync(path, RECORDED);
    sessionId = await insertSession(path, OLD_DATE);
    const active = spyOn(livePipeline, "isSessionActive").mockReturnValue(true);
    try {
      expect(await runUserCompressionNow()).toContain("session is active");
    } finally {
      active.mockRestore();
    }
    expect(readFileSync(path)).toEqual(RECORDED);
    expect(await runUserCompressionNow()).toBeNull();
    expect(isZstdPieces(readFileSync(path))).toBe(true);
  });

  test("leaves a downsampled recording that is already stored as zstd under its own name", async () => {
    const binPath = join(tmpDir, "downsampled.bin");
    const decoded = Buffer.from("recorded packets ".repeat(100));
    await writeVerifiedZstd(binPath, decoded.length, [decoded]);
    const stored = readFileSync(binPath);

    sessionId = await insertSession(binPath, OLD_DATE);
    await runCompressionNow();

    expect(readFileSync(binPath)).toEqual(stored);
    expect(existsSync(`${binPath}.gz`)).toBe(false);
    expect((await db.select().from(sessions).where(eq(sessions.id, sessionId)).get())?.rawFile).toBe(binPath);
  });

  test("skips .bin files newer than 30 minutes", async () => {
    const binPath = join(tmpDir, "new-session.bin");
    writeFileSync(binPath, RECORDED);

    sessionId = await insertSession(binPath, NEW_DATE);
    await runCompressionNow();

    expect(readFileSync(binPath)).toEqual(RECORDED);
  });

  test("skips gracefully when .bin file is missing from disk", async () => {
    const binPath = join(tmpDir, "missing.bin");
    // Don't create the file — just register the path in DB

    sessionId = await insertSession(binPath, OLD_DATE);
    await expect(runCompressionNow()).resolves.toBeUndefined();

    // DB path unchanged (still points to missing .bin)
    const row = await db.select({ rawFile: sessions.rawFile }).from(sessions).where(eq(sessions.id, sessionId)).get();
    expect(row?.rawFile).toBe(binPath);
  });

  test("round-trips payloads larger than a stream chunk", async () => {
    const binPath = join(tmpDir, "session.bin");
    const payload = Buffer.alloc(1024 * 1024 + 17);
    for (let index = 0; index < payload.length; index++) {
      payload[index] = index % 251;
    }
    writeFileSync(binPath, payload);

    sessionId = await insertSession(binPath, OLD_DATE);
    await runCompressionNow();

    expect(isZstdPieces(readFileSync(binPath))).toBe(true);
    expect(decodeStoredBytes(readFileSync(binPath)).equals(payload)).toBe(true);
    expect(readdirSync(tmpDir)).toEqual(["session.bin"]);
  });

  test("removes partial temporary output after a source read failure", async () => {
    const binPath = join(tmpDir, "session.bin");
    const payload = Buffer.alloc(1024 * 1024, 0x5a);
    writeFileSync(binPath, payload);
    sessionId = await insertSession(binPath, OLD_DATE);
    const openFile = Bun.file;
    let injectedFailures = 0;
    const fileFactory = spyOn(Bun, "file").mockImplementation(((path: string) => {
      const file = openFile(path);
      if (path !== binPath) return file;
      return Object.defineProperty(file, "stream", {
        value: () => new ReadableStream<Uint8Array>({
          pull(controller) {
            if (injectedFailures++ === 0) controller.enqueue(payload.subarray(0, 64 * 1024));
            else controller.error(new Error("Injected source read failure"));
          },
        }),
      });
    }) as typeof Bun.file);
    try {
      await runCompressionNow();
    } finally {
      fileFactory.mockRestore();
    }

    expect(injectedFailures).toBeGreaterThan(1);
    expect(readFileSync(binPath)).toEqual(payload);
    expect(readdirSync(tmpDir)).toEqual(["session.bin"]);
    const row = await db.select({ rawFile: sessions.rawFile }).from(sessions).where(eq(sessions.id, sessionId)).get();
    expect(row?.rawFile).toBe(binPath);
  });

  test("keeps the source when the compressed file cannot replace it", async () => {
    const path = join(tmpDir, "session.bin");
    writeFileSync(path, RECORDED);
    sessionId = await insertSession(path, OLD_DATE);
    const replace = spyOn(durableDirectory, "replaceFile").mockImplementation(async () => { throw Object.assign(new Error("disk full"), { code: "ENOSPC" }); });
    try {
      await runCompressionNow();
      expect(replace).toHaveBeenCalled();
    } finally {
      replace.mockRestore();
    }
    expect(readFileSync(path)).toEqual(RECORDED);
    expect(readdirSync(tmpDir)).toEqual(["session.bin"]);
    await runCompressionNow();
    expect(isZstdPieces(readFileSync(path))).toBe(true);
  });
});

describe("session capture cleanup", () => {
  let cleanupDir: string;

  beforeEach(() => {
    cleanupDir = join(
      resolveDataDir(),
      "sessions",
      `cleanup-test-${crypto.randomUUID()}`,
    );
    mkdirSync(cleanupDir, { recursive: true });
  });

  afterEach(() => {
    rmSync(cleanupDir, { recursive: true, force: true });
  });

  test("orphan sweep discovers ownership folders and legacy game folders without following symlinks", async () => {
    const root = resolveRecordingDirectory();
    const gameId = `cleanup-test-${crypto.randomUUID()}`;
    const paths = [
      join(root, gameId, "own", "mine.bin"),
      join(root, gameId, "others", "others.bin"),
      join(root, gameId, "legacy.bin"),
    ];
    for (const path of paths) {
      mkdirSync(join(path, ".."), { recursive: true });
      writeFileSync(path, Buffer.alloc(32));
    }
    const externalDir = mkdtempSync(join(tmpdir(), "raceiq-cleanup-link-"));
    const externalCapture = join(externalDir, "external.bin");
    writeFileSync(externalCapture, Buffer.alloc(32));
    const link = join(root, gameId, "own", "linked-game");
    fs.symlinkSync(externalDir, link, "junction");
    try {
      const files = await listSessionCaptureFiles();
      expect(files).toEqual(expect.arrayContaining(paths));
      expect(files).not.toContain(externalCapture);
      expect(await cleanupOrphanSessionFiles()).toBeGreaterThanOrEqual(3);
      expect(paths.every((path) => !existsSync(path))).toBe(true);
      expect(existsSync(externalCapture)).toBe(true);
    } finally {
      rmSync(join(root, gameId), { recursive: true, force: true });
      rmSync(externalDir, { recursive: true, force: true });
    }
  });

  test("stops orphan sweep when a recording starts during enumeration", async () => {
    const capturePath = join(cleanupDir, "active-session.bin");
    writeFileSync(capturePath, Buffer.alloc(32));
    let activityChecks = 0;

    const removed = await cleanupOrphanSessionFiles(() => {
      activityChecks++;
      return activityChecks > 1;
    });

    expect(removed).toBe(0);
    expect(activityChecks).toBeGreaterThan(1);
    expect(existsSync(capturePath)).toBe(true);

    await cleanupOrphanSessionFiles();
    expect(existsSync(capturePath)).toBe(false);
  });

  test("serializes capture maintenance with session transitions", async () => {
    let releaseFirst!: () => void;
    let secondStarted = false;
    const first = withSessionCaptureMaintenanceLock(
      () => new Promise<void>((resolve) => {
        releaseFirst = resolve;
      }),
    );
    const second = withSessionCaptureMaintenanceLock(async () => {
      secondStarted = true;
    });

    await Promise.resolve();
    expect(secondStarted).toBe(false);
    releaseFirst();
    await Promise.all([first, second]);
    expect(secondStarted).toBe(true);
  });
});
