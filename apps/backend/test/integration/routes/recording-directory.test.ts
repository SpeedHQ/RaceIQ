import { afterAll, describe, expect, spyOn, test } from "bun:test";
import { createHash } from "node:crypto";
import { copyFile as fsCopyFile, link as fsLink, lstat, mkdir, mkdtemp, readFile, realpath, readdir, rm, symlink, unlink as fsUnlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { gzipSync } from "node:zlib";
import { encodeFrameLength, encodeMetaFrame, encodeSparseCaptureFormatFrame } from "@raceiq/capture-formats/session/framing";
import { openLiveCaptureMember, openCaptureArchive, type ArchiveManifest } from "@raceiq/capture-splitting";
import { beginRecordingStorageImport } from "@raceiq/backend-core/session-capture/storage-activity";
import { eq, sql } from "drizzle-orm";
import { db, readDb } from "@raceiq/db";
import { enqueueSessionCaptureSplit, insertSession, deleteSession } from "@raceiq/backend-core/db/session-queries";
import { sessions, sessionCaptureSplitJobs, liveCaptures, liveCaptureMembers, laps } from "@raceiq/db/schema";
import { loadSettings, saveSettings } from "@raceiq/runtime-config/settings";
import { resolveDataDir } from "@raceiq/runtime-config/data-dir";
import { preflightRecordingDirectoryMove, startRecordingDirectoryMove, getRecordingDirectoryMoveStatus, recoverRecordingDirectoryMove } from "@raceiq/backend-core/session-capture/relocate-recordings";
import { recordingAfterPowerCut } from "../../support/power-cut";
import { settledRecordingDirectoryMove } from "../../support/recording-directory-move";
import { beginLiveCapture, getLiveLapCaptureSnapshot } from "@raceiq/backend-core/db/live-capture-queries";
import { initServerGameAdapters } from "../../../src/games/init";
import { runSessionCaptureSplitQueueOnce } from "@raceiq/backend-core/session-capture/split-manager";
initServerGameAdapters();

async function waitForMove(): Promise<void> {
  expect((await settledRecordingDirectoryMove()).state).toBe("complete");
}
async function waitForMoveError(code: string): Promise<void> {
  expect(await settledRecordingDirectoryMove()).toMatchObject({ state: "error", code });
}
describe("recording-directory relocation", () => {
  const originalDirectory = loadSettings().recordingDirectory;
  let sandbox: string | undefined;

  afterAll(async () => {
    if (originalDirectory !== undefined) saveSettings({ ...loadSettings(), recordingDirectory: originalDirectory });
    if (sandbox) await rm(sandbox, { recursive: true, force: true });
  });

  test("moves into occupied child destination and preserves unrelated bytes", async () => {
    sandbox = await mkdtemp(join(tmpdir(), "raceiq-recording-move-"));
    const source = join(sandbox, "occupied-source");
    const destination = join(source, "raceiq");
    const capture = join(source, "test-game", "capture.bin");
    const unrelated = join(destination, "keep.txt");
    const bytes = Buffer.from("source remains available");
    const preserved = Buffer.from([0, 1, 255, 4]);
    await mkdir(join(source, "test-game"), { recursive: true });
    await mkdir(destination);
    await writeFile(capture, bytes);
    await writeFile(unrelated, preserved);
    saveSettings({ ...loadSettings(), recordingDirectory: source });

    expect(await preflightRecordingDirectoryMove(destination)).toMatchObject({
      current: await realpath(source),
      destination: await realpath(destination),
      containsFiles: true,
    });
    await startRecordingDirectoryMove(destination);
    await waitForMove();
    expect(loadSettings().recordingDirectory).toBe(await realpath(destination));
    expect(await readFile(join(destination, "test-game", "capture.bin"))).toEqual(bytes);
    expect(await readFile(unrelated)).toEqual(preserved);
  });
  test.each([[false, false], [true, false], [false, true], [true, true]])("preserves bundle/job references through move; rollback=%s archive=%s", async (rollback, archived) => {
    const root = await mkdtemp(join(tmpdir(), "raceiq-split-relocation-"));
    const source = join(root, "source");
    const destination = join(root, "destination");
    const bundle = join(source, "fm-2023", "own", "session-bundle");
    const capture = join(source, "fm-2023", "own", "capture.bin");
    const manifestFile = join(bundle, "manifest.json");
    const chunkFile = join(bundle, archived ? "capture.bin.gz" : "lap.bin");
    const bytes = Buffer.from("lossless lap bytes");
    let sessionId: number | undefined;
    await mkdir(bundle, { recursive: true });
    await mkdir(destination);
    await writeFile(capture, bytes);
    const member = archived ? gzipSync(bytes) : bytes;
    await writeFile(chunkFile, member);
    const manifest = archived ? {
      version: 4, gameId: "fm-2023", sourceRevision: "split-move", sourceByteLength: bytes.length,
      sourceRecordCount: 0, archiveFile: "capture.bin.gz",
      chunks: [{ id: "aux", kind: "auxiliary", entryName: "aux.bin", memberOffset: 0, compressedByteLength: member.length,
        byteLength: bytes.length, firstOrdinal: 0, recordCount: 0, sourceStart: 0, sourceEnd: 0, sourceByteStart: 0, sourceByteEnd: 0 }],
    } : { chunks: [{ path: "lap.bin" }] };
    await writeFile(manifestFile, JSON.stringify(manifest));
    saveSettings({ ...loadSettings(), recordingDirectory: source });
    try {
      sessionId = await insertSession("split-move-car", "track", "fm-2023");
      await db.update(sessions).set({ rawFile: capture, captureLayoutVersion: archived ? 2 : 1, captureManifestFile: manifestFile,
        captureArchiveFile: archived ? chunkFile : null }).where(eq(sessions.id, sessionId)).run();
      await db.insert(sessionCaptureSplitJobs).values({
        sessionId, jobId: crypto.randomUUID(), pendingSourceRevision: "split-move",
        sourcePath: capture, status: "queued",
      }).run();
      await startRecordingDirectoryMove(destination, rollback
        ? { saveSettings: () => { throw new Error("injected split settings failure"); } }
        : undefined);
      if (rollback) await waitForMoveError("STORAGE_IO_ERROR");
      else await waitForMove();
      const expectedRoot = rollback ? source : await realpath(destination);
      const expectedCapture = join(expectedRoot, "fm-2023", "own", "capture.bin");
      const expectedBundle = join(expectedRoot, "fm-2023", "own", "session-bundle");
      const row = await db.select().from(sessions).where(eq(sessions.id, sessionId)).get();
      const job = await db.select().from(sessionCaptureSplitJobs).where(eq(sessionCaptureSplitJobs.sessionId, sessionId)).get();
      expect(row?.rawFile).toBe(expectedCapture);
      expect(row?.captureManifestFile).toBe(join(expectedBundle, "manifest.json"));
      expect(job?.sourcePath).toBe(expectedCapture);
      expect(await readFile(join(expectedBundle, archived ? "capture.bin.gz" : "lap.bin"))).toEqual(member);
      expect(JSON.parse(await readFile(join(expectedBundle, "manifest.json"), "utf8"))).toEqual(manifest);
      if (archived) {
        expect(row?.captureArchiveFile).toBe(join(expectedBundle, "capture.bin.gz"));
        const archive = await openCaptureArchive(row!.captureArchiveFile!, manifest as ArchiveManifest);
        expect(await archive.readEntryBuffer("aux.bin", bytes.length)).toEqual(bytes);
      }
      const removedRoot = rollback ? destination : source;
      await expect(readFile(join(removedRoot, "fm-2023", "own", "session-bundle", "manifest.json"))).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      if (sessionId !== undefined) await deleteSession(sessionId);
      saveSettings({ ...loadSettings(), recordingDirectory: originalDirectory ?? null });
      await rm(root, { recursive: true, force: true });
    }
  });
  test.each(["success", "rollback", "recovery"] as const)("relocates sealed live capture and preserves snapshot readability (%s)", async (mode) => {
    const root = await mkdtemp(join(tmpdir(), "raceiq-live-relocation-"));
    const source = join(root, "source");
    const destination = join(root, "destination");
    const liveSource = join(source, "fm-2023", "own", "live.bin");
    const liveArchive = join(source, "fm-2023", "own", "live.bin.gz");
    let sessionId: number | undefined;
    let lapId: number | undefined;
    let captureEpoch: string | undefined;
    const sourceBytes = Buffer.from("live source");
    const archiveBytes = gzipSync(Buffer.from("lossless live lap"));
    await mkdir(dirname(liveSource), { recursive: true });
    await mkdir(destination);
    await writeFile(liveSource, sourceBytes);
    await writeFile(liveArchive, archiveBytes);
    saveSettings({ ...loadSettings(), recordingDirectory: source });
    try {
      sessionId = await insertSession("live-move-car", "track", "fm-2023");
      await db.update(sessions).set({ rawFile: liveSource }).where(eq(sessions.id, sessionId)).run();
      captureEpoch = crypto.randomUUID();
      await beginLiveCapture({ sessionId, captureEpoch, attempt: crypto.randomUUID(), sourcePath: liveSource, archivePath: liveArchive });
      lapId = (await db.insert(laps).values({ sessionId, lapNumber: 1, lapTime: 90, rawByteOffset: 0, rawFrameCount: 1, captureChunkId: "lap-1" })
        .returning({ id: laps.id }).get()).id;
      const descriptor = {
        id: "lap-1", kind: "auxiliary" as const, entryName: "lap-1.gz", memberOffset: 0,
        compressedByteLength: archiveBytes.length, byteLength: Buffer.byteLength("lossless live lap"),
        firstOrdinal: 0, recordCount: 1, sourceStart: 0, sourceEnd: 1,
        sourceByteStart: 0, sourceByteEnd: sourceBytes.length, generation: 1,
      };
      await db.update(liveCaptures).set({
        status: "sealed", generation: 1, committedArchiveLength: archiveBytes.length,
        sourceByteLength: sourceBytes.length, sourceRecordCount: 1,
        sourceDurableWatermark: sourceBytes.length, metadataDurableWatermark: sourceBytes.length,
      }).where(eq(liveCaptures.sessionId, sessionId)).run();
      await db.insert(liveCaptureMembers).values({
        captureEpoch, generation: 1, lapId, ownershipRevision: 0, descriptor: JSON.stringify(descriptor), verification: "{}",
      }).run();


      await startRecordingDirectoryMove(destination, mode === "rollback"
        ? { saveSettings: () => { throw new Error("injected live settings failure"); } }
        : mode === "recovery"
          ? { unlink: async () => { throw new Error("injected source cleanup failure"); } }
          : undefined);
      if (mode === "rollback") await waitForMoveError("STORAGE_IO_ERROR");
      else if (mode === "recovery") {
        await waitForMoveError("SOURCE_CLEANUP_FAILED");
        await recoverRecordingDirectoryMove();
      } else await waitForMove();

      const rootAfter = mode === "rollback" ? source : await realpath(destination);
      const expectedSource = join(rootAfter, "fm-2023", "own", "live.bin");
      const expectedArchive = join(rootAfter, "fm-2023", "own", "live.bin.gz");
      const live = await db.select().from(liveCaptures).where(eq(liveCaptures.sessionId, sessionId)).get();
      expect(live?.sourcePath).toBe(expectedSource);
      expect(live?.archivePath).toBe(expectedArchive);
      expect(await readFile(expectedSource)).toEqual(sourceBytes);
      expect(await readFile(expectedArchive)).toEqual(archiveBytes);
      const snapshot = await getLiveLapCaptureSnapshot(sessionId, lapId);
      expect(snapshot?.archivePath).toBe(expectedArchive);
      if (!snapshot) throw new Error("Relocated live lap snapshot missing");
      const archive = await openLiveCaptureMember(snapshot.archivePath, snapshot.snapshot);
      expect(await archive.readEntryBuffer(snapshot.snapshot.member.entryName, 1024)).toEqual(Buffer.from("lossless live lap"));
      expect(await db.select({ count: sql<number>`count(*)` }).from(liveCaptures).where(eq(liveCaptures.sessionId, sessionId)).get()).toEqual({ count: 1 });
    } finally {
      if (sessionId !== undefined) await deleteSession(sessionId);
      saveSettings({ ...loadSettings(), recordingDirectory: originalDirectory ?? null });
      await rm(root, { recursive: true, force: true });
    }
  });
  test("fails recording path collisions without changing source or destination", async () => {
    const source = join(sandbox!, "collision-source");
    const destination = join(sandbox!, "collision-destination");
    const capture = join(source, "test-game", "capture.bin");
    const existing = join(destination, "test-game", "capture.bin");
    const sourceBytes = Buffer.from("source bytes");
    const existingBytes = Buffer.from("source bytes");
    await mkdir(dirname(capture), { recursive: true });
    await mkdir(dirname(existing), { recursive: true });
    await writeFile(capture, sourceBytes);
    await writeFile(existing, existingBytes);
    saveSettings({ ...loadSettings(), recordingDirectory: source });

    await startRecordingDirectoryMove(destination);
    await waitForMoveError("DESTINATION_CONFLICT");
    expect(loadSettings().recordingDirectory).toBe(source);
    expect(await readFile(capture)).toEqual(sourceBytes);
    expect(await readFile(existing)).toEqual(existingBytes);
  });

  test("does not follow symlink destination directories", async () => {
    const source = join(sandbox!, "symlink-source");
    const destination = join(sandbox!, "symlink-destination");
    const outside = join(sandbox!, "symlink-outside");
    const capture = join(source, "test-game", "capture.bin");
    const bytes = Buffer.from("source preserved");
    await mkdir(join(source, "test-game"), { recursive: true });
    await mkdir(destination);
    await mkdir(outside);
    await writeFile(capture, bytes);
    await symlink(outside, join(destination, "test-game"), "junction");
    saveSettings({ ...loadSettings(), recordingDirectory: source });

    await startRecordingDirectoryMove(destination);
    await waitForMoveError("DESTINATION_CONFLICT");
    expect(loadSettings().recordingDirectory).toBe(source);
    expect(await readFile(capture)).toEqual(bytes);
    expect(await readdir(outside)).toEqual([]);
    expect((await lstat(join(destination, "test-game"))).isSymbolicLink()).toBe(true);
  });

  test("selecting current canonical root is a no-op", async () => {
    const source = join(sandbox!, "same-root");
    const capture = join(source, "test-game", "capture.bin");
    const bytes = Buffer.from("same-root capture");
    await mkdir(join(source, "test-game"), { recursive: true });
    await writeFile(capture, bytes);
    saveSettings({ ...loadSettings(), recordingDirectory: source });
    const canonicalSource = await realpath(source);

    const result = await startRecordingDirectoryMove(canonicalSource);

    expect(result).toEqual({ operationId: "", noOp: true });
    expect(loadSettings().recordingDirectory).toBe(source);
    expect(getRecordingDirectoryMoveStatus().state).not.toBe("moving");
    expect(await readFile(capture)).toEqual(bytes);
  });

  test("copies capture bytes, commits selected directory, then removes source", async () => {
    const source = join(sandbox!, "old");
    const destination = join(source, "raceiq");
    const captureDir = join(source, "test-game");
    const capture = join(captureDir, "capture.bin");
    const bytes = Buffer.from("recording relocation integration fixture");
    await mkdir(captureDir, { recursive: true });
    await writeFile(capture, bytes);
    saveSettings({ ...loadSettings(), recordingDirectory: source });

    const { operationId, noOp } = await startRecordingDirectoryMove(destination);
    expect(noOp).toBeUndefined();
    expect(operationId).toBeTruthy();
    expect((await settledRecordingDirectoryMove()).state).toBe("complete");
    expect(loadSettings().recordingDirectory).toBe(await realpath(destination));
    expect(await readFile(join(destination, "test-game", "capture.bin"))).toEqual(bytes);
    await expect(readFile(capture)).rejects.toMatchObject({ code: "ENOENT" });
  });
  test("rebases shared DB references, preserves metadata, leaves missing and external references correctly scoped", async () => {
    const source = join(sandbox!, "references-old");
    const destination = join(source, "raceiq");
    const capture = join(source, "test-game", "shared.bin");
    const missing = join(source, "test-game", "missing.bin");
    const external = join(sandbox!, "external", "capture.bin");
    const unrelated = join(source, "notes.txt");
    const bytes = Buffer.from("shared raw capture bytes");
    const sessionIds: number[] = [];
    await mkdir(join(source, "test-game"), { recursive: true });
    await mkdir(join(sandbox!, "external"));
    await writeFile(capture, bytes);
    await writeFile(external, "external capture");
    await writeFile(unrelated, "unrelated source content");
    saveSettings({ ...loadSettings(), recordingDirectory: source });
    try {
      const first = await insertSession("car-a", "track-a", "fm-2023", "race");
      const second = await insertSession("car-b", "track-b", "fm-2023", "practice");
      const missingId = await insertSession("car-c", "track-c", "fm-2023");
      const externalId = await insertSession("car-d", "track-d", "fm-2023");
      sessionIds.push(first, second, missingId, externalId);
      await db.update(sessions).set({ rawFile: capture, notes: "first metadata", isFavorite: true, lapDetectorVersion: "detector-a" }).where(eq(sessions.id, first)).run();
      await db.update(sessions).set({ rawFile: capture, notes: "second metadata", isFavorite: false, lapDetectorVersion: "detector-b" }).where(eq(sessions.id, second)).run();
      await db.update(sessions).set({ rawFile: missing }).where(eq(sessions.id, missingId)).run();
      await db.update(sessions).set({ rawFile: external }).where(eq(sessions.id, externalId)).run();
      const before = await db.select().from(sessions).where(eq(sessions.id, first)).get();

      await startRecordingDirectoryMove(destination);
      await waitForMove();

      const after = await db.select().from(sessions).where(eq(sessions.id, first)).get();
      const secondAfter = await db.select().from(sessions).where(eq(sessions.id, second)).get();
      const missingAfter = await db.select().from(sessions).where(eq(sessions.id, missingId)).get();
      const externalAfter = await db.select().from(sessions).where(eq(sessions.id, externalId)).get();
      const destinationCapture = join(await realpath(destination), "test-game", "shared.bin");
      expect(await readFile(destinationCapture)).toEqual(bytes);
      expect(after).toMatchObject({ rawFile: destinationCapture, notes: before!.notes, isFavorite: before!.isFavorite, lapDetectorVersion: before!.lapDetectorVersion, carId: before!.carId, trackId: before!.trackId, gameId: before!.gameId });
      expect(secondAfter?.rawFile).toBe(destinationCapture);
      expect(secondAfter).toMatchObject({ notes: "second metadata", isFavorite: false, lapDetectorVersion: "detector-b" });
      expect(missingAfter?.rawFile).toBe(join(await realpath(destination), "test-game", "missing.bin"));
      await expect(readFile(missingAfter!.rawFile!)).rejects.toMatchObject({ code: "ENOENT" });
      expect(externalAfter?.rawFile).toBe(external);
      await expect(readFile(capture)).rejects.toMatchObject({ code: "ENOENT" });
      expect(await readFile(unrelated, "utf8")).toBe("unrelated source content");
    } finally {
      for (const id of sessionIds) await deleteSession(id);
      saveSettings({ ...loadSettings(), recordingDirectory: originalDirectory ?? null });
    }
  });
  test("does not rebase or copy external file references through native filesystem links", async () => {
    const root = await mkdtemp(join(tmpdir(), "raceiq-recording-symlink-"));
    const source = join(root, "source");
    const destination = join(source, "raceiq");
    const gameDirectory = join(source, "test-game");
    const externalDirectory = join(root, "external");
    const externalFile = join(externalDirectory, "capture.bin");
    const directoryLink = join(gameDirectory, "directory-link");
    // Windows follows a junction to a real file; POSIX additionally covers a leaf file symlink.
    const fileLink = process.platform === "win32" ? join(directoryLink, "capture.bin") : join(gameDirectory, "file-link.bin");
    const externalCapture = join(externalDirectory, "nested", "capture.bin");
    const bytes = Buffer.from("external symlink target");
    const sessionIds: number[] = [];
    await mkdir(gameDirectory, { recursive: true });
    await mkdir(join(externalDirectory, "nested"), { recursive: true });
    await writeFile(externalFile, bytes);
    await writeFile(externalCapture, bytes);
    await symlink(externalDirectory, directoryLink, "junction");
    if (process.platform !== "win32") await symlink(externalFile, fileLink);
    saveSettings({ ...loadSettings(), recordingDirectory: source });
    try {
      const fileSessionId = await insertSession("symlink-file-car", "track", "fm-2023");
      const directorySessionId = await insertSession("symlink-dir-car", "track", "fm-2023");
      sessionIds.push(fileSessionId, directorySessionId);
      await db.update(sessions).set({ rawFile: fileLink }).where(eq(sessions.id, fileSessionId)).run();
      await db.update(sessions).set({ rawFile: join(directoryLink, "nested", "capture.bin") }).where(eq(sessions.id, directorySessionId)).run();

      await startRecordingDirectoryMove(destination);
      await waitForMove();

      const fileSession = await db.select().from(sessions).where(eq(sessions.id, fileSessionId)).get();
      expect(fileSession?.rawFile).toBe(fileLink);
      expect(await readFile(fileLink)).toEqual(bytes);
      await expect(readFile(join(destination, relative(source, fileLink)))).rejects.toMatchObject({ code: "ENOENT" });
      const directorySession = await db.select().from(sessions).where(eq(sessions.id, directorySessionId)).get();
      expect(directorySession?.rawFile).toBe(join(directoryLink, "nested", "capture.bin"));
      expect(await readFile(join(directoryLink, "nested", "capture.bin"))).toEqual(bytes);
      await expect(readFile(join(destination, "test-game", "directory-link", "nested", "capture.bin"))).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      for (const id of sessionIds) await deleteSession(id);
      saveSettings({ ...loadSettings(), recordingDirectory: originalDirectory ?? null });
      await rm(root, { recursive: true, force: true });
    }
  });
  test("rebases database references through the macOS /var alias", async () => {
    const canonicalBase = await realpath(tmpdir());
    if (!canonicalBase.startsWith("/private/var/")) return;
    const lexicalBase = canonicalBase.replace(/^\/private\/var\//, "/var/");
    if (await realpath(lexicalBase).catch(() => "") !== canonicalBase) return;

    const source = join(canonicalBase, "raceiq-alias-source");
    const sourceAlias = join(lexicalBase, "raceiq-alias-source");
    const destination = join(canonicalBase, "raceiq-alias-destination");
    const capture = join(sourceAlias, "test-game", "capture.bin");
    const bytes = Buffer.from("capture through lexical alias");
    let sessionId: number | undefined;
    let canonicalSessionId: number | undefined;
    await mkdir(join(source, "test-game"), { recursive: true });
    await writeFile(join(source, "test-game", "capture.bin"), bytes);
    saveSettings({ ...loadSettings(), recordingDirectory: sourceAlias });
    try {
      sessionId = await insertSession("alias-car", "alias-track", "fm-2023", "race");
      canonicalSessionId = await insertSession("canonical-alias-car", "alias-track", "fm-2023", "race");
      await db.update(sessions).set({ rawFile: capture }).where(eq(sessions.id, sessionId)).run();
      await db.update(sessions).set({ rawFile: join(source, "test-game", "capture.bin") }).where(eq(sessions.id, canonicalSessionId)).run();

      await startRecordingDirectoryMove(destination);
      await waitForMove();

      const expected = join(await realpath(destination), "test-game", "capture.bin");
      expect((await db.select().from(sessions).where(eq(sessions.id, sessionId)).get())?.rawFile).toBe(expected);
      expect((await db.select().from(sessions).where(eq(sessions.id, canonicalSessionId)).get())?.rawFile).toBe(expected);
      expect(await readFile(expected)).toEqual(bytes);
      await expect(readFile(join(source, "test-game", "capture.bin"))).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      if (sessionId !== undefined) await deleteSession(sessionId);
      if (canonicalSessionId !== undefined) await deleteSession(canonicalSessionId);
      saveSettings({ ...loadSettings(), recordingDirectory: originalDirectory ?? null });
      await rm(source, { recursive: true, force: true });
      await rm(destination, { recursive: true, force: true });
    }
  });
  test("moves opponent data named by a manifest and tolerates a missing archive", async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "raceiq-companion-relocation-")));
    const source = join(root, "source");
    const destination = join(root, "destination");
    const manifest = { archiveFile: "missing-archive.dat", opponentCompanion: { file: "opponents.dat" }, chunks: [{ path: "lap.dat" }] };
    const manifestFile = join(source, "game", "capture-manifest.json");
    let sessionId: number | undefined;
    await mkdir(join(source, "game"), { recursive: true });
    await mkdir(destination);
    await writeFile(manifestFile, JSON.stringify(manifest));
    await writeFile(join(source, "game", "opponents.dat"), "opponent bytes");
    await writeFile(join(source, "game", "lap.dat"), "lap bytes");
    saveSettings({ ...loadSettings(), recordingDirectory: source });
    try {
      sessionId = await insertSession("companion-car", "companion-track", "fm-2023");
      await db.update(sessions).set({ captureManifestFile: manifestFile }).where(eq(sessions.id, sessionId)).run();
      await startRecordingDirectoryMove(destination);
      await waitForMove();
      const movedManifest = join(destination, "game", "capture-manifest.json");
      expect((await db.select().from(sessions).where(eq(sessions.id, sessionId)).get())?.captureManifestFile).toBe(movedManifest);
      expect(JSON.parse(await readFile(movedManifest, "utf8"))).toEqual(manifest);
      expect(await readFile(join(destination, "game", "opponents.dat"), "utf8")).toBe("opponent bytes");
      expect(await readFile(join(destination, "game", "lap.dat"), "utf8")).toBe("lap bytes");
      await expect(readFile(join(source, "game", "opponents.dat"))).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      if (sessionId !== undefined) await deleteSession(sessionId);
      saveSettings({ ...loadSettings(), recordingDirectory: originalDirectory ?? null });
      await rm(root, { recursive: true, force: true });
    }
  });

  test("recovery accepts only fields that belong to the referenced table", async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "raceiq-journal-fields-")));
    const source = join(root, "source");
    const destination = join(root, "destination");
    const journalPath = join(resolveDataDir(), "recording-directory-move.json");
    const reference = { sessionId: 999999999, oldPath: join(source, "gone.bin"), newPath: join(destination, "gone.bin") };
    const writeReference = (table: string, field: string) => writeFile(journalPath, JSON.stringify({
      version: 1, operationId: "22222222-2222-4222-8222-222222222222", oldDirectory: source, newDirectory: destination,
      oldSetting: source, entries: [], references: [{ ...reference, table, field }],
    }));
    await mkdir(source);
    await mkdir(destination);
    saveSettings({ ...loadSettings(), recordingDirectory: source });
    try {
      for (const [table, field] of [
        ["sessions", "sourcePath"], ["sessionCaptureSplitJobs", "archivePath"], ["liveCaptures", "stagingPath"], ["constructor", "rawFile"],
      ] as const) {
        await writeReference(table, field);
        await expect(recoverRecordingDirectoryMove()).rejects.toThrow("relocation journal is invalid");
      }
      for (const [table, field] of [
        ["sessions", "captureArchiveFile"], ["sessionCaptureSplitJobs", "stagingPath"], ["liveCaptures", "archivePath"],
      ] as const) {
        await writeReference(table, field);
        await recoverRecordingDirectoryMove();
        await expect(readFile(journalPath)).rejects.toMatchObject({ code: "ENOENT" });
      }
    } finally {
      saveSettings({ ...loadSettings(), recordingDirectory: originalDirectory ?? null });
      await rm(journalPath, { force: true });
      await rm(root, { recursive: true, force: true });
    }
  });

  test("recovers both sides of the settings commit marker idempotently", async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "raceiq-recording-recovery-")));
    const source = join(root, "source");
    const destination = join(source, "raceiq");
    const capture = join(source, "game", "capture.bin");
    const target = join(destination, "game", "capture.bin");
    const unrelatedSource = join(source, "keep.txt");
    const unrelatedDestination = join(destination, "keep.txt");
    const bytes = Buffer.from("verified recovery recording");
    const operationId = "11111111-1111-4111-8111-111111111111";
    const journalPath = join(resolveDataDir(), "recording-directory-move.json");
    let sessionId: number | undefined;
    await mkdir(join(source, "game"), { recursive: true });
    await mkdir(join(destination, "game"), { recursive: true });
    await writeFile(capture, bytes);
    await writeFile(target, bytes);
    await writeFile(unrelatedSource, "preserve source");
    await writeFile(unrelatedDestination, "preserve destination");
    sessionId = await insertSession("recovery-car", "recovery-track", "fm-2023");
    await db.update(sessions).set({ rawFile: capture }).where(eq(sessions.id, sessionId)).run();
    const digest = createHash("sha256").update(bytes).digest("hex");
    const journal = {
      version: 1,
      operationId,
      oldDirectory: await realpath(source),
      newDirectory: await realpath(destination),
      oldSetting: source,
      entries: [{ source: capture, destination: target, size: bytes.length, sha256: digest, published: true }],
      references: [{ sessionId, oldPath: capture, newPath: target }, { sessionId: 999999999, oldPath: join(source, "missing-parent", "nested", "deleted.bin"), newPath: join(destination, "missing-parent", "nested", "deleted.bin") }],
    };
    try {
      saveSettings({ ...loadSettings(), recordingDirectory: source });
      await writeFile(journalPath, JSON.stringify({ ...journal, references: [{ sessionId, oldPath: join(root, "outside.bin"), newPath: target }] }));
      await expect(recoverRecordingDirectoryMove()).rejects.toThrow("[RecordingStorage] Recovery required");
      expect(await readFile(target)).toEqual(bytes);
      expect(await readFile(capture)).toEqual(bytes);
      await writeFile(journalPath, JSON.stringify(journal));
      await recoverRecordingDirectoryMove();
      expect(loadSettings().recordingDirectory).toBe(source);
      expect((await db.select().from(sessions).where(eq(sessions.id, sessionId)).get())?.rawFile).toBe(capture);
      await expect(readFile(target)).rejects.toMatchObject({ code: "ENOENT" });
      expect(await readFile(capture)).toEqual(bytes);
      expect(await readFile(unrelatedSource, "utf8")).toBe("preserve source");
      expect(await readFile(unrelatedDestination, "utf8")).toBe("preserve destination");
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, bytes);
      await writeFile(journalPath, JSON.stringify({ ...journal, entries: [{ source: capture, destination: target, size: bytes.length, sha256: digest }] }));
      await recoverRecordingDirectoryMove();
      await expect(readFile(target)).rejects.toMatchObject({ code: "ENOENT" });
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, bytes);
      const targetInfo = await lstat(target, { bigint: true });
      await writeFile(journalPath, JSON.stringify({ ...journal, entries: [{ source: capture, destination: target, size: bytes.length, sha256: digest, published: false, publication: { dev: String(targetInfo.dev), ino: String(targetInfo.ino) } }] }));
      await recoverRecordingDirectoryMove();
      await expect(readFile(target)).rejects.toMatchObject({ code: "ENOENT" });
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, bytes);
      await writeFile(journalPath, JSON.stringify({ ...journal, entries: [{ source: capture, destination: target, size: bytes.length, sha256: digest, published: false }] }));
      await recoverRecordingDirectoryMove();
      expect(await readFile(target)).toEqual(bytes);
      await fsUnlink(target);

      await mkdir(join(destination, "game"), { recursive: true });
      await writeFile(target, bytes);
      await writeFile(journalPath, JSON.stringify(journal));
      saveSettings({ ...loadSettings(), recordingDirectory: destination });
      await recoverRecordingDirectoryMove();
      await recoverRecordingDirectoryMove();
      expect(loadSettings().recordingDirectory).toBe(destination);
      expect((await db.select().from(sessions).where(eq(sessions.id, sessionId)).get())?.rawFile).toBe(target);
      await expect(readFile(capture)).rejects.toMatchObject({ code: "ENOENT" });
      expect(await readFile(target)).toEqual(bytes);
      expect(await readFile(unrelatedSource, "utf8")).toBe("preserve source");
      expect(await readFile(unrelatedDestination, "utf8")).toBe("preserve destination");
    } finally {
      if (sessionId !== undefined) await deleteSession(sessionId);
      saveSettings({ ...loadSettings(), recordingDirectory: originalDirectory ?? null });
      await rm(journalPath, { force: true });
      await rm(root, { recursive: true, force: true });
    }
  });

  test("rejects relocation while real import activity counter is held", async () => {
    const root = await mkdtemp(join(tmpdir(), "raceiq-import-busy-"));
    const source = join(root, "source");
    const destination = join(root, "destination");
    await mkdir(source);
    await mkdir(destination);
    saveSettings({ ...loadSettings(), recordingDirectory: source });
    const releaseImport = beginRecordingStorageImport();
    try {
      await expect(startRecordingDirectoryMove(destination)).rejects.toMatchObject({ code: "IMPORT_ACTIVE" });
      expect(loadSettings().recordingDirectory).toBe(source);
      expect(getRecordingDirectoryMoveStatus().state).not.toBe("moving");
      expect(await readdir(source)).toEqual([]);
      expect(await readdir(destination)).toEqual([]);
    } finally {
      releaseImport();
      await rm(root, { recursive: true, force: true });
      saveSettings({ ...loadSettings(), recordingDirectory: originalDirectory ?? null });
    }
  });

  test("reserves concurrent move admission before asynchronous validation", async () => {
    const root = await mkdtemp(join(tmpdir(), "raceiq-concurrent-move-"));
    const source = join(root, "source");
    const destination = join(root, "destination");
    await mkdir(source);
    await mkdir(destination);
    saveSettings({ ...loadSettings(), recordingDirectory: source });
    try {
      const first = startRecordingDirectoryMove(destination);
      await expect(startRecordingDirectoryMove(destination)).rejects.toMatchObject({ code: "MOVE_ACTIVE" });
      await first;
      await waitForMove();
      expect(loadSettings().recordingDirectory).toBe(await realpath(destination));
    } finally {
      await rm(root, { recursive: true, force: true });
      saveSettings({ ...loadSettings(), recordingDirectory: originalDirectory ?? null });
    }
  });
  test("rejects relocation while recording is active", async () => {
    const root = await mkdtemp(join(tmpdir(), "raceiq-recording-active-"));
    const source = join(root, "source");
    const destination = join(root, "destination");
    await mkdir(source);
    await mkdir(destination);
    saveSettings({ ...loadSettings(), recordingDirectory: source });
    try {
      await expect(startRecordingDirectoryMove(destination, { isSessionActive: () => true })).rejects.toMatchObject({ code: "RECORDING_ACTIVE" });
      expect(loadSettings().recordingDirectory).toBe(source);
      expect(getRecordingDirectoryMoveStatus().state).not.toBe("moving");
      expect(await readdir(source)).toEqual([]);
      expect(await readdir(destination)).toEqual([]);
    } finally {
      await rm(root, { recursive: true, force: true });
      saveSettings({ ...loadSettings(), recordingDirectory: originalDirectory ?? null });
    }
  });
  test("retries after recovering an owned unpublished destination", async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "raceiq-publication-retry-")));
    const source = join(root, "source");
    const destination = join(root, "destination");
    const capture = join(source, "capture.bin");
    const target = join(destination, "capture.bin");
    const journalPath = join(resolveDataDir(), "recording-directory-move.json");
    const bytes = Buffer.from("publication retry");
    await mkdir(source, { recursive: true });
    await mkdir(destination, { recursive: true });
    await writeFile(capture, bytes);
    saveSettings({ ...loadSettings(), recordingDirectory: source });
    try {
      const temporary = `${target}.move-11111111-1111-4111-8111-111111111111.tmp`;
      await writeFile(temporary, bytes);
      await fsLink(temporary, target);
      const info = await lstat(temporary, { bigint: true });
      await writeFile(journalPath, JSON.stringify({
        version: 1, operationId: "11111111-1111-4111-8111-111111111111",
        oldDirectory: source, newDirectory: destination, oldSetting: source,
        entries: [{ source: capture, destination: target, size: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex"), published: false, publication: { dev: String(info.dev), ino: String(info.ino) } }],
        references: [],
      }));
      await recoverRecordingDirectoryMove();
      await expect(readFile(temporary)).rejects.toMatchObject({ code: "ENOENT" });
      await startRecordingDirectoryMove(destination);
      await waitForMove();
      expect(await readFile(target)).toEqual(bytes);
      expect(loadSettings().recordingDirectory).toBe(destination);
    } finally {
      saveSettings({ ...loadSettings(), recordingDirectory: originalDirectory ?? null });
      await rm(journalPath, { force: true });
      await rm(root, { recursive: true, force: true });
    }
  });

  test("rolls back source and destination when copying reports insufficient space", async () => {
    const root = await mkdtemp(join(tmpdir(), "raceiq-copy-failure-"));
    const source = join(root, "source");
    const destination = join(root, "destination");
    const capture = join(source, "game", "capture.bin");
    const bytes = Buffer.from("copy rollback source");
    await mkdir(join(source, "game"), { recursive: true });
    await mkdir(destination);
    await writeFile(capture, bytes);
    saveSettings({ ...loadSettings(), recordingDirectory: source });
    const target = join(await realpath(destination), "game", "capture.bin");
    try {
      await startRecordingDirectoryMove(destination, {
        copyFile: async (from, to, mode) => {
          if (String(to).includes(".move-") && String(to).endsWith(".tmp")) throw Object.assign(new Error("disk full"), { code: "ENOSPC" });
          return fsCopyFile(from, to, mode);
        },
      });
      await waitForMoveError("INSUFFICIENT_SPACE");
      expect(loadSettings().recordingDirectory).toBe(source);
      expect(await readFile(capture)).toEqual(bytes);
      await expect(readFile(target)).rejects.toMatchObject({ code: "ENOENT" });
      await expect(readFile(join(resolveDataDir(), "recording-directory-move.json"))).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      saveSettings({ ...loadSettings(), recordingDirectory: originalDirectory ?? null });
      await rm(root, { recursive: true, force: true });
    }
  });

  test("restores references and removes verified copies when settings commit fails", async () => {
    const root = await mkdtemp(join(tmpdir(), "raceiq-settings-failure-"));
    const source = join(root, "source");
    const destination = join(source, "raceiq");
    const capture = join(source, "game", "capture.bin");
    const bytes = Buffer.from("settings rollback source");
    let sessionId: number | undefined;
    await mkdir(join(source, "game"), { recursive: true });
    await mkdir(destination);
    await writeFile(capture, bytes);
    saveSettings({ ...loadSettings(), recordingDirectory: source });
    const target = join(await realpath(destination), "game", "capture.bin");
    try {
      sessionId = await insertSession("settings-rollback-car", "track", "fm-2023");
      await db.update(sessions).set({ rawFile: capture }).where(eq(sessions.id, sessionId)).run();
      await startRecordingDirectoryMove(destination, {
        saveSettings: () => { throw new Error("injected settings save failure"); },
      });
      await waitForMoveError("STORAGE_IO_ERROR");
      expect(loadSettings().recordingDirectory).toBe(source);
      expect((await db.select().from(sessions).where(eq(sessions.id, sessionId)).get())?.rawFile).toBe(capture);
      expect(await readFile(capture)).toEqual(bytes);
      await expect(readFile(target)).rejects.toMatchObject({ code: "ENOENT" });
      await expect(readFile(join(resolveDataDir(), "recording-directory-move.json"))).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      if (sessionId !== undefined) await deleteSession(sessionId);
      saveSettings({ ...loadSettings(), recordingDirectory: originalDirectory ?? null });
      await rm(root, { recursive: true, force: true });
    }
  });

  test("a manifest whose chunk file is gone still moves, and an interrupted move still recovers", async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "raceiq-missing-chunk-")));
    const source = join(root, "source");
    const destination = join(root, "destination");
    const journalPath = join(resolveDataDir(), "recording-directory-move.json");
    const manifest = { chunks: [{ path: "deleted.dat" }, { path: "kept.dat" }] };
    const manifestFile = join(source, "game", "capture-manifest.json");
    let sessionId: number | undefined;
    await mkdir(join(source, "game"), { recursive: true });
    await mkdir(destination);
    await writeFile(manifestFile, JSON.stringify(manifest));
    await writeFile(join(source, "game", "kept.dat"), "kept bytes");
    await writeFile(join(source, "game", "other.bin"), "other recording");
    saveSettings({ ...loadSettings(), recordingDirectory: source });
    try {
      sessionId = await insertSession("missing-chunk-car", "missing-chunk-track", "fm-2023");
      await db.update(sessions).set({ captureManifestFile: manifestFile }).where(eq(sessions.id, sessionId)).run();
      let interruptedJournal = "";
      await startRecordingDirectoryMove(destination, {
        copyFile: async () => {
          interruptedJournal = await readFile(journalPath, "utf8");
          throw new Error("power loss");
        },
      });
      await waitForMoveError("STORAGE_IO_ERROR");
      await writeFile(journalPath, interruptedJournal);
      await recoverRecordingDirectoryMove();
      await expect(readFile(journalPath)).rejects.toMatchObject({ code: "ENOENT" });

      await startRecordingDirectoryMove(destination);
      await waitForMove();
      const movedManifest = join(destination, "game", "capture-manifest.json");
      expect((await db.select().from(sessions).where(eq(sessions.id, sessionId)).get())?.captureManifestFile).toBe(movedManifest);
      expect(JSON.parse(await readFile(movedManifest, "utf8"))).toEqual(manifest);
      expect(await readFile(join(destination, "game", "kept.dat"), "utf8")).toBe("kept bytes");
    } finally {
      if (sessionId !== undefined) await deleteSession(sessionId);
      saveSettings({ ...loadSettings(), recordingDirectory: originalDirectory ?? null });
      await rm(journalPath, { force: true });
      await rm(root, { recursive: true, force: true });
    }
  });

  test("a failure right after the database accepts the new paths restores the old ones", async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "raceiq-late-reference-failure-")));
    const source = join(root, "source");
    const destination = join(root, "destination");
    const capture = join(source, "game", "capture.bin");
    const target = join(destination, "game", "capture.bin");
    const pathAtFailure: (string | null | undefined)[] = [];
    let sessionId: number | undefined;
    await mkdir(join(source, "game"), { recursive: true });
    await mkdir(destination);
    await writeFile(capture, "late failure source");
    saveSettings({ ...loadSettings(), recordingDirectory: source });
    const select = readDb.select.bind(readDb);
    const failingRead = spyOn(readDb, "select");
    try {
      sessionId = await insertSession("late-failure-car", "track", "fm-2023");
      await db.update(sessions).set({ rawFile: capture }).where(eq(sessions.id, sessionId)).run();
      const session = eq(sessions.id, sessionId);
      failingRead.mockImplementation(((...fields: Parameters<typeof select>) => {
        if (getRecordingDirectoryMoveStatus().phase !== "committing" || pathAtFailure.length) return select(...fields);
        pathAtFailure.push(undefined);
        const failure = async () => {
          pathAtFailure[0] = (await select().from(sessions).where(session).get())?.rawFile;
          throw new Error("database read failed");
        };
        return { from: () => ({ where: () => ({ all: failure }) }) };
      }) as unknown as typeof readDb.select);
      await startRecordingDirectoryMove(destination);
      await waitForMoveError("STORAGE_IO_ERROR");
      expect(pathAtFailure).toEqual([target]);
      expect((await db.select().from(sessions).where(session).get())?.rawFile).toBe(capture);
      expect(await readFile(capture, "utf8")).toBe("late failure source");
      await expect(readFile(target)).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      failingRead.mockRestore();
      if (sessionId !== undefined) await deleteSession(sessionId);
      saveSettings({ ...loadSettings(), recordingDirectory: originalDirectory ?? null });
      await rm(join(resolveDataDir(), "recording-directory-move.json"), { force: true });
      await rm(root, { recursive: true, force: true });
    }
  });

  test("retries source cleanup after a committed move", async () => {
    const root = await mkdtemp(join(tmpdir(), "raceiq-source-cleanup-"));
    const source = join(root, "source");
    const destination = join(root, "destination");
    const capture = join(source, "game", "capture.bin");
    const bytes = Buffer.from("source cleanup retry");
    let sessionId: number | undefined;
    await mkdir(join(source, "game"), { recursive: true });
    await mkdir(destination);
    await writeFile(capture, bytes);
    saveSettings({ ...loadSettings(), recordingDirectory: source });
    const canonicalCapture = join(await realpath(source), "game", "capture.bin");
    const target = join(await realpath(destination), "game", "capture.bin");
    try {
      sessionId = await insertSession("cleanup-retry-car", "track", "fm-2023");
      await db.update(sessions).set({ rawFile: capture }).where(eq(sessions.id, sessionId)).run();
      await startRecordingDirectoryMove(destination, {
        unlink: async (path) => {
          if (path === canonicalCapture) throw Object.assign(new Error("source busy"), { code: "EACCES" });
          return fsUnlink(path);
        },
      });
      await waitForMoveError("SOURCE_CLEANUP_FAILED");
      expect(loadSettings().recordingDirectory).toBe(await realpath(destination));
      expect((await db.select().from(sessions).where(eq(sessions.id, sessionId)).get())?.rawFile).toBe(target);
      expect(await readFile(capture)).toEqual(bytes);
      expect(await readFile(target)).toEqual(bytes);

      await expect(startRecordingDirectoryMove(destination)).resolves.toMatchObject({ noOp: true });
      expect(getRecordingDirectoryMoveStatus().state).toBe("complete");
      expect((await db.select().from(sessions).where(eq(sessions.id, sessionId)).get())?.rawFile).toBe(target);
      expect(await recordingAfterPowerCut(sessionId)).toBe(target);
      await expect(readFile(capture)).rejects.toMatchObject({ code: "ENOENT" });
      expect(await readFile(target)).toEqual(bytes);
    } finally {
      if (sessionId !== undefined) await deleteSession(sessionId);
      saveSettings({ ...loadSettings(), recordingDirectory: originalDirectory ?? null });
      await rm(root, { recursive: true, force: true });
    }
  });
  test("relocated queued source keeps revision valid and completes real split publication", async () => {
    const root = await mkdtemp(join(tmpdir(), "raceiq-queued-relocation-"));
    const source = join(root, "source");
    const destination = join(root, "destination");
    const capture = join(source, "fm-2023", "own", "capture.bin");
    const prefix = Buffer.concat([encodeMetaFrame(1), encodeSparseCaptureFormatFrame()]);
    const bytes = Buffer.concat([prefix, encodeFrameLength(4), Buffer.from([1, 2, 3, 4])]);
    let sessionId: number | undefined;
    await mkdir(join(source, "fm-2023", "own"), { recursive: true });
    await mkdir(destination);
    await writeFile(capture, bytes);
    saveSettings({ ...loadSettings(), recordingDirectory: source });
    try {
      sessionId = await insertSession("queued-relocation-car", "track", "fm-2023");
      await db.update(sessions).set({ rawFile: capture, ownership: "mine" }).where(eq(sessions.id, sessionId)).run();
      const lap = await db.insert(laps).values({
        sessionId, lapNumber: 1, lapTime: 60, rawByteOffset: prefix.length, rawFrameCount: 1,
      }).returning({ id: laps.id }).get();
      expect(await enqueueSessionCaptureSplit(sessionId)).toBe(true);
      const oldJob = await db.select().from(sessionCaptureSplitJobs).where(eq(sessionCaptureSplitJobs.sessionId, sessionId)).get();
      expect(oldJob?.status).toBe("queued");
      await startRecordingDirectoryMove(destination);
      await waitForMove();
      const movedJob = await db.select().from(sessionCaptureSplitJobs).where(eq(sessionCaptureSplitJobs.sessionId, sessionId)).get();
      const movedSession = await db.select().from(sessions).where(eq(sessions.id, sessionId)).get();
      if (!movedJob || !movedSession?.rawFile) throw new Error("Relocation lost the queued job or session source");
      expect(movedJob.sourcePath).toBe(movedSession.rawFile);
      expect(movedJob?.pendingSourceRevision).not.toBe(oldJob?.pendingSourceRevision);
      expect(await readFile(movedSession!.rawFile!)).toEqual(bytes);
      let published = await db.select().from(sessionCaptureSplitJobs).where(eq(sessionCaptureSplitJobs.sessionId, sessionId)).get();
      for (let attempt = 0; attempt < 10 && published?.status !== "ready"; attempt += 1) {
        await runSessionCaptureSplitQueueOnce();
        published = await db.select().from(sessionCaptureSplitJobs).where(eq(sessionCaptureSplitJobs.sessionId, sessionId)).get();
      }
      expect(published?.status).toBe("ready");
      expect(published?.completedLapArtifacts).toBe(1);
      expect((await db.select({ captureChunkId: laps.captureChunkId }).from(laps).where(eq(laps.id, lap.id)).get())?.captureChunkId).toBeTruthy();
    } finally {
      if (sessionId !== undefined) await deleteSession(sessionId);
      saveSettings({ ...loadSettings(), recordingDirectory: originalDirectory ?? null });
      await rm(root, { recursive: true, force: true });
    }
  });
  test.each([false, true])("moves queued missing-source reference with rollback=%s", async (rollback) => {
    const root = await mkdtemp(join(tmpdir(), "raceiq-missing-queued-move-"));
    const source = join(root, "source");
    const destination = join(root, "destination");
    const missing = join(source, "fm-2023", "own", "missing.bin");
    let sessionId: number | undefined;
    await mkdir(join(source, "fm-2023", "own"), { recursive: true });
    await mkdir(destination);
    saveSettings({ ...loadSettings(), recordingDirectory: source });
    try {
      sessionId = await insertSession("missing-queued-car", "track", "fm-2023");
      await db.update(sessions).set({ rawFile: missing }).where(eq(sessions.id, sessionId)).run();
      await db.insert(sessionCaptureSplitJobs).values({
        sessionId, jobId: crypto.randomUUID(), pendingSourceRevision: "missing-source-revision",
        sourcePath: missing, status: "queued",
      }).run();
      await startRecordingDirectoryMove(destination, rollback
        ? { saveSettings: () => { throw new Error("injected missing-source settings failure"); } }
        : undefined);
      if (rollback) await waitForMoveError("STORAGE_IO_ERROR");
      else await waitForMove();
      const expected = rollback ? missing : join(await realpath(destination), "fm-2023", "own", "missing.bin");
      const row = await db.select().from(sessions).where(eq(sessions.id, sessionId)).get();
      const job = await db.select().from(sessionCaptureSplitJobs).where(eq(sessionCaptureSplitJobs.sessionId, sessionId)).get();
      expect(row?.rawFile).toBe(expected);
      expect(job?.sourcePath).toBe(expected);
      expect(job?.pendingSourceRevision).toBe("missing-source-revision");
    } finally {
      if (sessionId !== undefined) await deleteSession(sessionId);
      saveSettings({ ...loadSettings(), recordingDirectory: originalDirectory ?? null });
      await rm(root, { recursive: true, force: true });
    }
  });
});
