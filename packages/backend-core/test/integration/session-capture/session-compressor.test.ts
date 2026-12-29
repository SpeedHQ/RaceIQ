/**
 * Tests for session-compressor: compression of old .bin files,
 * skipping of new files, and graceful handling of missing files.
 */
import { describe, test, expect, afterEach, beforeEach, spyOn } from "bun:test";
import * as fs from "node:fs";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { client, db } from "@raceiq/db";
import { sessions } from "@raceiq/db/schema";
import { eq } from "drizzle-orm";
import { runCompressionNow } from "@raceiq/backend-core/session-capture/compressor";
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

  test("compresses old .bin file, deletes original, updates DB path", async () => {
    const binPath = join(tmpDir, "session.bin");
    writeFileSync(binPath, Buffer.from("hello world"));

    sessionId = await insertSession(binPath, OLD_DATE);
    await runCompressionNow();

    const gzPath = `${binPath}.gz`;
    expect(existsSync(gzPath)).toBe(true);
    expect(existsSync(binPath)).toBe(false);

    const row = await db.select({ rawFile: sessions.rawFile }).from(sessions).where(eq(sessions.id, sessionId)).get();
    expect(row?.rawFile).toBe(gzPath);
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
    writeFileSync(binPath, Buffer.from("new data"));

    sessionId = await insertSession(binPath, NEW_DATE);
    await runCompressionNow();

    expect(existsSync(binPath)).toBe(true);
    expect(existsSync(`${binPath}.gz`)).toBe(false);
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

  test("skips already-compressed .bin.gz files", async () => {
    const gzPath = join(tmpDir, "session.bin.gz");
    writeFileSync(gzPath, Buffer.from("already compressed"));

    // rawFile already points to .gz — should not appear as an uncompressed candidate
    sessionId = await insertSession(gzPath, OLD_DATE);
    await runCompressionNow();

    // gz file untouched
    expect(existsSync(gzPath)).toBe(true);
    const row = await db.select({ rawFile: sessions.rawFile }).from(sessions).where(eq(sessions.id, sessionId)).get();
    expect(row?.rawFile).toBe(gzPath);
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

    expect(gunzipSync(readFileSync(`${binPath}.gz`))).toEqual(payload);
    expect(readdirSync(tmpDir)).toEqual(["session.bin.gz"]);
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

  test("keeps source and DB path when completed gzip cannot be published", async () => {
    const binPath = join(tmpDir, "session.bin");
    const payload = Buffer.from("preserve source after rename failure");
    writeFileSync(binPath, payload);
    mkdirSync(`${binPath}.gz`);
    sessionId = await insertSession(binPath, OLD_DATE);

    await runCompressionNow();

    expect(readFileSync(binPath)).toEqual(payload);
    expect(readdirSync(tmpDir).sort()).toEqual(["session.bin", "session.bin.gz"]);
    expect(readdirSync(`${binPath}.gz`)).toEqual([]);
    const row = await db.select({ rawFile: sessions.rawFile }).from(sessions).where(eq(sessions.id, sessionId)).get();
    expect(row?.rawFile).toBe(binPath);
  });

  test("does not delete source before the DB update succeeds", async () => {
    const binPath = join(tmpDir, "session.bin");
    const payload = Buffer.from("preserve source after DB failure");
    writeFileSync(binPath, payload);
    sessionId = await insertSession(binPath, OLD_DATE);
    const trigger = `compressor_update_failure_${sessionId}`;
    await client.execute(`
      CREATE TRIGGER ${trigger} BEFORE UPDATE OF raw_file ON sessions
      WHEN OLD.id = ${sessionId}
      BEGIN SELECT RAISE(ABORT, 'Injected session update failure'); END
    `);
    try {
      await runCompressionNow();
    } finally {
      await client.execute(`DROP TRIGGER ${trigger}`);
    }

    expect(readFileSync(binPath)).toEqual(payload);
    expect(readdirSync(tmpDir)).toEqual(["session.bin"]);
    const row = await db.select({ rawFile: sessions.rawFile }).from(sessions).where(eq(sessions.id, sessionId)).get();
    expect(row?.rawFile).toBe(binPath);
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
