import { encodeFrameLength, encodeMetaFrame, encodeParserBootstrapFrame, encodeSegmentBoundaryFrame, encodeSegmentContextFrame, encodeSegmentContextEndFrame, encodeSparseCaptureFormatFrame, iterateSessionCaptureRecords, PARSER_BOOTSTRAP_VERSION } from "@raceiq/capture-formats/session/framing";
import { openCaptureArchive, prepareSplitWindows, splitCapturePromise, type DetectedLapWindow } from "@raceiq/capture-splitting";
import { getServerGame } from "@raceiq/game-sdk/games/registry";
import { iterateSessionCaptureRecordsFromSource, type SessionCaptureSource } from "@raceiq/backend-core/session-capture/source-loader";
import { initServerGameAdapters } from "../../src/games/init";
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { bootstrap } from "@raceiq/db/test-support/migrations";
import Database from "libsql";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import dgram from "node:dgram";
import { type UpgradeServer } from "../support/upgrade/upgrade-server";
import { F1_HEADER_SIZE } from "@raceiq/capture-formats/f1-2025/f1-wire";
import type { ServerGameAdapter } from "@raceiq/game-sdk/games/types";
import { removeProcessDirectory } from "../support/upgrade/process";
import { openUpgrade, settled, status } from "../support/upgrade/classification-migration";
import { cloneBaseline, prepareBaselines, preservedLaps, removeBaselines } from "../support/upgrade/classification-baselines";

function prepareLegacyWindows(source: SessionCaptureSource, windows: readonly DetectedLapWindow[], game: ServerGameAdapter) {
  return prepareSplitWindows({
    windows,
    source: () => iterateSessionCaptureRecordsFromSource(source, { strict: true, allowLegacyFullFrames: true }),
    codec: {
      gameId: game.id,
      appendsDelayedFinishFrame: game.appendsDelayedFinishFrame,
      createState: () => game.createParserState(),
      ...(game.captureParserCheckpoint ? { captureCheckpoint: (state: unknown) => game.captureParserCheckpoint!(state) } : {}),
      ...(game.restoreParserCheckpoint ? { restoreCheckpoint: (state: unknown, bytes: Uint8Array) => game.restoreParserCheckpoint!(state, Buffer.from(bytes)) } : {}),
      parseFrame: (bytes: Uint8Array, state: unknown) => game.tryParse(Buffer.from(bytes), state),
    },
    bootstrapVersion: PARSER_BOOTSTRAP_VERSION,
  });
}

const temporaryDirectories: string[] = [];
afterEach(async () => {
  for (const directory of temporaryDirectories.splice(0)) await removeProcessDirectory(directory);
}, 60_000);
beforeAll(() => prepareBaselines("acc", "f1", "ambiguousAcc", "sparseAcc"), 120_000);
afterAll(removeBaselines);

test("#222 scalar-matching capture preserves ambiguous historical boundaries without a fabricated grid start", async () => {
  const directory = await mkdtemp(join(tmpdir(), "raceiq-classification-start-evidence-"));
  const dataDir = join(directory, "data");
  let server: UpgradeServer | undefined;
  let database: InstanceType<typeof Database> | undefined;
  try {
    await cloneBaseline("f1", dataDir);
    database = new Database(join(dataDir, "app.db"));
    database.exec("PRAGMA busy_timeout=5000;");
    // The release's initial no-lap source also proves inventory includes unresolved empty recordings.
    database.prepare("UPDATE sessions SET raw_file=? WHERE NOT EXISTS(SELECT 1 FROM laps WHERE laps.session_id=sessions.id)").run(join(directory, "missing-empty-source.bin"));
    const original = preservedLaps(database);
    const quality = database.prepare("SELECT id,is_valid,invalid_reason FROM laps ORDER BY id").all();
    const running = await openUpgrade(dataDir);
    server = running.server;
    const snapshot = await settled(running.address);
    expect(snapshot.status).toBe("complete");
    expect(snapshot.limited).toBe(2);
    expect(snapshot.failed).toBe(0);
    expect(database.prepare("SELECT id FROM laps WHERE classification='grid_start'").all()).toEqual([]);
    expect(database.prepare("SELECT COUNT(*) AS count FROM laps WHERE classification IS NULL").get()).toMatchObject({ count: 5 });
    expect(preservedLaps(database)).toEqual(original);
    expect(database.prepare("SELECT id,is_valid,invalid_reason FROM laps ORDER BY id").all()).toEqual(quality);
    const response = await fetch(`${running.address}/api/sessions/classification-migration-recordings`);
    const list = await response.json() as { recordings: Array<{ state: string; reason: string }> };
    // Its first stored range differs from current detection; four later exact matches cannot justify a partial commit.
    expect(list.recordings).toContainEqual(expect.objectContaining({ state: "limited", reason: "ambiguous_match" }));
    expect(list.recordings).toContainEqual(expect.objectContaining({ state: "limited", reason: "missing_source" }));
    const firstPageResponse = await fetch(`${running.address}/api/sessions/classification-migration-recordings?limit=1`);
    const firstPage = await firstPageResponse.json() as { recordings: Array<{ recordingId: string }>; nextCursor: string | null };
    expect(firstPage.recordings).toHaveLength(1);
    expect(firstPage.nextCursor).not.toBeNull();
    const cursorUrl = `${running.address}/api/sessions/classification-migration-recordings?limit=1&cursor=${encodeURIComponent(firstPage.nextCursor!)}`;
    const secondPageResponse = await fetch(cursorUrl);
    expect(secondPageResponse.status).toBe(200);
    const secondPage = await secondPageResponse.json() as { recordings: Array<{ recordingId: string }> };
    expect(secondPage.recordings).toHaveLength(1);
    expect(secondPage.recordings[0]!.recordingId).not.toBe(firstPage.recordings[0]!.recordingId);
    const retry = await fetch(`${running.address}/api/sessions/classification-migration-retry`, {
      method: "POST", headers: { "Content-Type": "application/json", Origin: running.address },
      body: JSON.stringify({ recordingId: firstPage.recordings[0]!.recordingId }),
    });
    expect(retry.status).toBe(202);
    expect((await fetch(cursorUrl)).status).toBe(409);
  } finally {
    await server?.stop();
    database?.close();
    temporaryDirectories.push(directory);
  }
}, 240_000);

for (const [malformedBootstrap, completeLap] of [[false, false], [true, false], [false, true]] as const) {
  test(`production migration restores parser bootstrap before owned F1 frames${malformedBootstrap ? " or rejects mismatched bootstrap atomically" : completeLap ? " and repairs confirmed grid-start closure" : ""}`, async () => {
    const directory = await mkdtemp(join(tmpdir(), "raceiq-classification-bootstrap-"));
    const dataDir = join(directory, "data");
    let database: InstanceType<typeof Database> | undefined;
    let server: UpgradeServer | undefined;
    try {
      initServerGameAdapters();
      const game = getServerGame("f1-2025");
      const state = game.createParserState();
      const nativePacket = (packetId: number, data: Buffer, time: number, frameNumber = 0) => {
        const bytes = Buffer.alloc(F1_HEADER_SIZE + data.length);
        bytes.writeUInt16LE(2025, 0);
        bytes.writeUInt8(25, 2);
        bytes.writeUInt8(1, 3);
        bytes.writeUInt8(1, 5);
        bytes.writeUInt8(packetId, 6);
        bytes.writeBigUInt64LE(1n, 7);
        bytes.writeFloatLE(time, 15);
        bytes.writeUInt32LE(frameNumber, 23);
        bytes.writeUInt8(255, 28);
        data.copy(bytes, F1_HEADER_SIZE);
        return bytes;
      };
      const lapData = Buffer.alloc(57);
      lapData.writeUInt8(1, 33);
      for (const [id, data] of [[0, Buffer.alloc(60)], [1, Buffer.alloc(125)], [2, lapData], [6, Buffer.alloc(60)]] as const) {
        game.tryParse(nativePacket(id, data, 0), state);
      }
      game.tryParse(nativePacket(3, Buffer.from([83, 84, 76, 71, 5]), 1), state);
      game.tryParse(nativePacket(3, Buffer.from("LGOT"), 2), state);
      if (!game.captureParserCheckpoint) throw new Error("F1 parser checkpoint unavailable");
      const checkpoint = game.captureParserCheckpoint(state);
      if (!checkpoint) throw new Error("F1 parser checkpoint empty");
      lapData.writeUInt32LE(20_000, 4);
      const ownedFrames: Buffer[] = [];
      const addGameFrame = (timing: Buffer, motion: Buffer, time: number) => {
        const frameNumber = ownedFrames.length + 1;
        for (const [id, data] of [[2, timing], [0, motion], [13, Buffer.alloc(237)], [6, Buffer.alloc(60)], [7, Buffer.alloc(55)]] as const) {
          ownedFrames.push(nativePacket(id, data, time, frameNumber));
        }
      };
      if (completeLap) {
        for (let sample = 0; sample <= 40; sample++) {
          const motion = Buffer.alloc(60);
          motion.writeFloatLE(-50 * (1 - sample / 40), 0);
          const timing = Buffer.from(lapData);
          timing.writeUInt32LE(sample * 500, 4);
          timing.writeFloatLE(sample * 25, 20);
          addGameFrame(timing, motion, 22 + sample / 2);
        }
      } else addGameFrame(lapData, Buffer.alloc(60), 22);
      const prefix = Buffer.concat([
        encodeMetaFrame(ownedFrames.length), encodeSparseCaptureFormatFrame(), encodeSegmentBoundaryFrame(),
        encodeParserBootstrapFrame(malformedBootstrap ? "acc" : "f1-2025", checkpoint),
      ]);
      const trailing: Buffer[] = [];
      if (completeLap) {
        const nextLap = Buffer.from(lapData);
        nextLap.writeUInt32LE(20_000, 0);
        nextLap.writeUInt32LE(0, 4);
        nextLap.writeUInt8(2, 33);
        const boundary = nativePacket(2, nextLap, 43, ownedFrames.length + 1);
        trailing.push(encodeSegmentContextFrame(), encodeFrameLength(boundary.length), boundary, encodeSegmentContextEndFrame());
      }
      const sourcePath = join(directory, "checkpoint-dependent.bin");
      await Bun.write(sourcePath, Buffer.concat([
        prefix, ...ownedFrames.flatMap((frame) => [encodeFrameLength(frame.length), frame]), ...trailing,
      ]));
      await cloneBaseline("acc", dataDir);
      database = new Database(join(dataDir, "app.db"));
      database.exec("DELETE FROM laps WHERE id<>(SELECT MIN(id) FROM laps); DELETE FROM sessions WHERE id NOT IN (SELECT session_id FROM laps)");
      const row = database.prepare("SELECT id,session_id FROM laps").get() as { id: number; session_id: number };
      database.prepare("UPDATE sessions SET game_id='f1-2025',car_id='0',track_id='0',raw_file=? WHERE id=?").run(sourcePath, row.session_id);
      database.prepare("UPDATE laps SET lap_number=1,lap_time=20,is_valid=0,invalid_reason=?,raw_byte_offset=?,raw_frame_count=? WHERE id=?")
        .run(completeLap ? "start/end positions too far apart" : "incomplete", prefix.length, ownedFrames.length, row.id);
      const original = preservedLaps(database);
      database.close();
      database = undefined;
      const running = await openUpgrade(dataDir);
      server = running.server;
      const result = await settled(running.address, !malformedBootstrap);
      database = new Database(join(dataDir, "app.db"));
      expect(result.completed).toBe(malformedBootstrap ? 0 : 1);
      expect(result.failed).toBe(malformedBootstrap ? 1 : 0);
      if (malformedBootstrap) {
        expect(result.status).toBe("running");
        expect(result.aggregatesPending).toBe(true);
      }
      expect(database.prepare("SELECT classification,is_valid,invalid_reason FROM laps WHERE id=?").get(row.id)).toMatchObject({
        classification: malformedBootstrap ? null : "grid_start", is_valid: completeLap ? 1 : 0, invalid_reason: completeLap ? null : "incomplete",
      });
      expect(preservedLaps(database)).toEqual(original);
    } finally {
      await server?.stop();
      database?.close();
      temporaryDirectories.push(directory);
    }
  }, 240_000);
}

test("production migration replays selected ACC trailing context without extending stored frame ranges", async () => {
  const directory = await mkdtemp(join(tmpdir(), "raceiq-classification-trailing-context-"));
  let server: UpgradeServer | undefined;
  let database: InstanceType<typeof Database> | undefined;
  try {
    initServerGameAdapters();
    const dataDir = join(directory, "data");
    await cloneBaseline("sparseAcc", dataDir);
    database = new Database(join(dataDir, "app.db"));
    const row = database.prepare("SELECT l.id,l.session_id,l.lap_number,l.raw_byte_offset,l.raw_frame_count,s.raw_file,s.car_id,s.track_id FROM laps l JOIN sessions s ON s.id=l.session_id WHERE l.lap_number=3 AND l.raw_byte_offset IS NOT NULL AND l.raw_frame_count>1 ORDER BY l.id LIMIT 1").get() as {
      id: number; session_id: number; lap_number: number; raw_byte_offset: number; raw_frame_count: number;
      raw_file: string; car_id: string; track_id: string;
    };
    expect(row.raw_byte_offset).toBeGreaterThan(0);
    const source = { rawFile: row.raw_file, source: null, gameId: "acc" as const, carId: row.car_id, trackId: row.track_id };
    const prepared = await prepareLegacyWindows(source, [{
      lapId: String(row.id), lapNumber: row.lap_number, startByteOffset: row.raw_byte_offset, frameCount: row.raw_frame_count,
    }], getServerGame("acc"));
    const outputDirectory = join(directory, "selected");
    const manifest = await splitCapturePromise({
      sourcePath: row.raw_file, outputDirectory, gameId: "acc", sourceRevision: "classification-trailing-context",
      lapWindows: prepared,
    });
    const selected = manifest.chunks.find((chunk) => chunk.kind === "lap");
    if (!selected) throw new Error("Production split emitted no selected ACC lap");
    if (selected.ownedFrameCount === undefined || selected.ownedFrameByteOffset === undefined) {
      throw new Error("Selected ACC lap has no owned source window");
    }
    expect(selected.trailingContextFrameCount).toBe(1);
    let selectedPath: string;
    let selectedBytes: Buffer;
    if ("path" in selected) {
      selectedPath = join(outputDirectory, selected.path);
      selectedBytes = Buffer.from(await Bun.file(selectedPath).arrayBuffer());
    } else {
      selectedPath = join(outputDirectory, "selected-acc-lap.bin");
      if (!("archiveFile" in manifest)) throw new Error("Archive chunk has no archive manifest");
      const archive = await openCaptureArchive(join(outputDirectory, manifest.archiveFile), manifest);
      selectedBytes = await archive.readEntryBuffer(selected.entryName, selected.byteLength);
      await Bun.write(selectedPath, selectedBytes);
    }
    // Standalone exports mark non-owned primer/completion records explicitly.
    // Decode checkpoint groups before reframing so marker bytes cannot invalidate delta distances.
    const frames = [];
    for await (const record of iterateSessionCaptureRecordsFromSource({ ...source, rawFile: selectedPath, captureFormatVersion: 1 }, { strict: true })) {
      if (record.kind === "frame") frames.push(record);
    }
    const pieces = [encodeMetaFrame(frames.length), encodeSparseCaptureFormatFrame(), encodeSegmentBoundaryFrame()];
    let byteOffset = pieces.reduce((total, piece) => total + piece.length, 0);
    let ownedOffset = -1;
    let ownedCount = 0;
    let inContext = false;
    for (const record of frames) {
      const owned = record.offset >= selected.ownedFrameByteOffset! && ownedCount < selected.ownedFrameCount!;
      if (owned === inContext) {
        const marker = owned ? encodeSegmentContextEndFrame() : encodeSegmentContextFrame();
        pieces.push(marker);
        byteOffset += marker.length;
        inContext = !owned;
      }
      if (owned) {
        if (ownedOffset < 0) ownedOffset = byteOffset;
        ownedCount++;
      }
      const prefix = encodeFrameLength(record.frame.length, record.frameTimeMs);
      pieces.push(prefix, record.frame);
      byteOffset += prefix.length + record.frame.length;
    }
    if (inContext) pieces.push(encodeSegmentContextEndFrame());
    expect(ownedCount).toBe(selected.ownedFrameCount);
    selectedBytes = Buffer.concat(pieces);
    await Bun.write(selectedPath, selectedBytes);
    const selectedRecords = [...iterateSessionCaptureRecords(selectedBytes)];
    const contextIndex = selectedRecords.findLastIndex((record) => record.kind === "segment-context");
    const contextEndIndex = selectedRecords.findIndex((record, index) => index > contextIndex && record.kind === "segment-context-end");
    expect(contextIndex).toBeGreaterThanOrEqual(0);
    expect(contextEndIndex).toBeGreaterThan(contextIndex);
    expect(selectedRecords.slice(contextIndex + 1, contextEndIndex).filter((record) => record.kind === "frame")).toHaveLength(1);
    const ownedFrame = selectedRecords.find((record) => record.kind === "frame" && record.offset === ownedOffset);
    if (!ownedFrame || ownedFrame.kind !== "frame") throw new Error("Selected ACC split has no owned frame");
    database.prepare("DELETE FROM laps WHERE session_id=? AND id<>?").run(row.session_id, row.id);
    database.prepare("UPDATE sessions SET raw_file=? WHERE id=?").run(selectedPath, row.session_id);
    database.prepare("UPDATE laps SET raw_byte_offset=?,raw_frame_count=? WHERE id=?")
      .run(ownedFrame.offset, selected.ownedFrameCount, row.id);
    // Normal boot assigns unowned legacy laps to the default driver before migration.
    database.exec("UPDATE laps SET profile_id=1 WHERE profile_id IS NULL");
    const originalRanges = database.prepare("SELECT id,session_id,raw_byte_offset,raw_frame_count FROM laps ORDER BY id").all();
    const originalQuality = database.prepare("SELECT id,is_valid,invalid_reason FROM laps ORDER BY id").all();
    const original = preservedLaps(database);
    database.close();
    database = undefined;
    const running = await openUpgrade(dataDir);
    server = running.server;
    database = new Database(join(dataDir, "app.db"));
    const result = await settled(running.address);
    expect(result.completed).toBeGreaterThan(0);
    expect(result.failed).toBe(0);
    expect(database.prepare("SELECT classification FROM laps WHERE id=?").get(row.id)).toMatchObject({ classification: expect.any(String) });
    expect(database.prepare("SELECT id,session_id,raw_byte_offset,raw_frame_count FROM laps ORDER BY id").all()).toEqual(originalRanges);
    expect(database.prepare("SELECT id,is_valid,invalid_reason FROM laps ORDER BY id").all()).toEqual(originalQuality);
    expect(preservedLaps(database)).toEqual(original);
  } finally {
    await server?.stop();
    database?.close();
    temporaryDirectories.push(directory);
  }
}, 240_000);
for (const defect of ["ambiguous_match", "corrupt_source"] as const) {
  test(`${defect} preserves saved laps and distinguishes limitations from execution failures`, async () => {
    const directory = await mkdtemp(join(tmpdir(), "raceiq-classification-failure-"));
    const dataDir = join(directory, "data");
    let server: UpgradeServer | undefined;
    let database: InstanceType<typeof Database> | undefined;
    try {
      if (defect === "ambiguous_match") {
        await cloneBaseline("ambiguousAcc", dataDir);
        database = new Database(join(dataDir, "app.db"));
        database.exec("UPDATE laps SET profile_id=1 WHERE profile_id IS NULL;");
        expect(database.prepare("SELECT raw_byte_offset,raw_frame_count FROM laps ORDER BY lap_number DESC LIMIT 1").get()).toMatchObject({
          raw_byte_offset: 66_133_836,
          raw_frame_count: 281,
        });
      } else {
        await cloneBaseline("acc", dataDir);
        database = new Database(join(dataDir, "app.db"));
      }
      database.exec("PRAGMA busy_timeout=5000;");
      if (defect === "corrupt_source") {
        const corrupt = join(directory, "corrupt.bin");
        // A declared frame with a truncated payload must not be accepted as partial success.
        await Bun.write(corrupt, Buffer.from([0, 16, 0, 0, 1, 2, 3]));
        database.prepare("UPDATE sessions SET raw_file=?").run(corrupt);
      }
      const original = preservedLaps(database);
      const quality = database.prepare("SELECT id,is_valid,invalid_reason FROM laps ORDER BY id").all();
      const running = await openUpgrade(dataDir);
      server = running.server;
      // Corrupt historical input blocks startup and therefore aggregate publication.
      const snapshot = await settled(running.address, defect !== "corrupt_source");
      expect(snapshot.status).toBe(defect === "corrupt_source" ? "running" : "complete");
      expect(snapshot.failed).toBe(defect === "corrupt_source" ? 1 : 0);
      expect(snapshot.limited).toBe(defect === "ambiguous_match" ? 1 : 0);
      if (defect === "corrupt_source") expect(snapshot.aggregatesPending).toBe(true);
      if (defect === "corrupt_source") {
        // The dashboard worker runs in a separate process; await its real publication rather than mocking its clock.
        const dashboardDeadline = Date.now() + 30_000;
        const readSummary = database.prepare("SELECT duration_status,sector_status FROM dashboard_session_summaries WHERE session_id=(SELECT id FROM sessions LIMIT 1)");
        let summary = readSummary.get() as { duration_status: string; sector_status: string } | undefined;
        while (summary?.duration_status !== "unavailable" || summary?.sector_status !== "unavailable") {
          if (Date.now() >= dashboardDeadline) break;
          await Bun.sleep(50);
          summary = readSummary.get() as { duration_status: string; sector_status: string } | undefined;
        }
        expect(summary).toMatchObject({ duration_status: "unavailable", sector_status: "unavailable" });
      }
      const response = await fetch(`${running.address}/api/sessions/classification-migration-recordings`);
      expect(response.status).toBe(200);
      const list = await response.json() as { recordings: Array<{ state: string; reason: string }> };
      expect(list.recordings).toContainEqual(expect.objectContaining({
        state: defect === "ambiguous_match" ? "limited" : "failed", reason: defect,
      }));
      expect(preservedLaps(database)).toEqual(original);
      expect(database.prepare("SELECT id,is_valid,invalid_reason FROM laps ORDER BY id").all()).toEqual(quality);
      expect(database.prepare("SELECT id FROM laps WHERE classification IS NOT NULL").all()).toEqual([]);
      if (defect === "ambiguous_match") {
        const attempts = database.prepare("SELECT recording_id,attempt FROM classification_migration_recordings ORDER BY recording_id").all();
        const revision = (await status(running.address)).revision;
        await server.stop();
        database.exec("UPDATE classification_migration_recordings SET state='failed' WHERE reason='ambiguous_match'");
        const resumed = await openUpgrade(dataDir);
        server = resumed.server;
        const repaired = await settled(resumed.address);
        expect(repaired.failed).toBe(0);
        expect(repaired.limited).toBe(1);
        expect(repaired.status).toBe("complete");
        expect(repaired.revision).toBeGreaterThan(revision);
        expect(database.prepare("SELECT recording_id,attempt FROM classification_migration_recordings ORDER BY recording_id").all()).toEqual(attempts);
        expect(preservedLaps(database)).toEqual(original);
        expect(database.prepare("SELECT id,is_valid,invalid_reason FROM laps ORDER BY id").all()).toEqual(quality);
        expect(database.prepare("SELECT id FROM laps WHERE classification IS NOT NULL").all()).toEqual([]);
      }
    } finally {
      await server?.stop();
      database?.close();
      temporaryDirectories.push(directory);
    }
  }, 240_000);
}
