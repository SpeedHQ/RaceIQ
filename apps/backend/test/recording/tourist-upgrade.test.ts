import { afterEach, expect, test } from "bun:test";
import Database from "libsql";
import { createHash } from "node:crypto";
import { LAP_DETECTOR_AC_EVO_ID } from "@raceiq/game-ac-evo/lap-detector";
import { CLASSIFICATION_MIGRATION_VERSION } from "@raceiq/backend-core/session-capture/classification-migration";
import { copyFileSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { convertSeedFramesToSparse } from "@raceiq/tooling-data/data/seed-capture-conversion";
import { decompressIfGzipSync, iterateSessionCaptureRecords, SESSION_SEGMENT_BOUNDARY, SESSION_SEGMENT_CONTEXT, SESSION_SEGMENT_CONTEXT_END } from "@raceiq/capture-formats/session/framing";
import { seedReleaseDatabase, writeTouristFixture } from "../support/upgrade/release-database";
import { ROOT } from "../support/upgrade/upgrade-server";
import { COMPLETE, DEFERRED, command, environment, removeTemporaryDirectories, reportUnfinished, startBranch, temporaryDirectories, type StartupBackend } from "../support/upgrade/startup-backend";

afterEach(removeTemporaryDirectories, 60_000);
afterEach(reportUnfinished);

type Session = { id: number; track_id: string; lap_detector_version: string | null; raw_file?: string; ownership?: string };

test("startup preserves ambiguous historical Tourist classification without changing stored laps", async () => {
  const temporary = mkdtempSync(join(tmpdir(), "raceiq-release-upgrade-"));
  let backend: StartupBackend | undefined;
  let database: InstanceType<typeof Database> | undefined;
  try {
    const dataDir = join(temporary, "data");
    await seedReleaseDatabase(dataDir, { gameId: "ac-evo", paths: [writeTouristFixture(temporary)] });
    database = new Database(join(dataDir, "app.db"));
    database.exec("PRAGMA busy_timeout=5000;");
    const before = database.prepare("SELECT id,lap_detector_version FROM sessions ORDER BY id").all() as Array<{ id: number; lap_detector_version: string | null }>;
    expect(before.every((session) => session.lap_detector_version !== null)).toBe(true);
    // Deliberately stale results distinguish replay from a marker-only migration.
    database.exec("UPDATE laps SET lap_time=999, notes='preserved lap annotation', is_favorite=1; UPDATE sessions SET track_id='obsolete layout', notes='preserved session annotation', is_favorite=1;");
    // Keep ordinary startup profile assignment separate from classification preservation.
    database.exec("UPDATE laps SET profile_id=1 WHERE profile_id IS NULL");
    const lapMetadata = database.prepare("SELECT id,session_id,notes,is_favorite,profile_id,car_setup,tune_id,experiment_id,experiment_version_id FROM laps ORDER BY id").all();

    const firstRecording = database.prepare("SELECT raw_file, ownership FROM sessions ORDER BY id LIMIT 1").get() as { raw_file: string; ownership: string };
    // Full-frame conversion is a prerequisite, not part of folder organization.
    // Preserve the release capture's frame ordinals when its byte encoding changes.
    const releaseBytes = decompressIfGzipSync(readFileSync(firstRecording.raw_file));
    const indexedLaps = database.prepare("SELECT id,raw_byte_offset FROM laps ORDER BY id").all() as Array<{ id: number; raw_byte_offset: number }>;
    const requestedOffsets = new Set(indexedLaps.map((lap) => lap.raw_byte_offset));
    const ordinals = new Map<number, number>();
    let ordinal = 0;
    for (const record of iterateSessionCaptureRecords(releaseBytes)) {
      if (record.kind !== "frame") continue;
      if (requestedOffsets.has(record.offset)) ordinals.set(record.offset, ordinal);
      ordinal++;
    }
    const converted = await convertSeedFramesToSparse("ac-evo", (function* () {
      for (const record of iterateSessionCaptureRecords(releaseBytes)) {
        if (record.kind === "frame") yield { frame: record.frame, frameTimeMs: record.frameTimeMs };
        else if (record.kind === "segment-boundary") yield SESSION_SEGMENT_BOUNDARY;
        else if (record.kind === "segment-context") yield SESSION_SEGMENT_CONTEXT;
        else if (record.kind === "segment-context-end") yield SESSION_SEGMENT_CONTEXT_END;
      }
    })());
    const gameDirectory = join(dataDir, "sessions", "ac-evo");
    const legacyPath = join(gameDirectory, "tourist.bin");
    try {
      mkdirSync(gameDirectory, { recursive: true });
      copyFileSync(converted.path, legacyPath);
      const requestedOrdinals = new Set(ordinals.values());
      const convertedOffsets = new Map<number, number>();
      ordinal = 0;
      for (const record of iterateSessionCaptureRecords(readFileSync(converted.path))) {
        if (record.kind !== "frame") continue;
        if (requestedOrdinals.has(ordinal)) convertedOffsets.set(ordinal, record.offset);
        ordinal++;
      }
      for (const lap of indexedLaps) {
        const oldOrdinal = ordinals.get(lap.raw_byte_offset);
        const offset = oldOrdinal === undefined ? undefined : convertedOffsets.get(oldOrdinal);
        if (offset === undefined) throw new Error(`Release lap ${lap.id} has no corresponding converted source frame`);
        database.prepare("UPDATE laps SET raw_byte_offset=? WHERE id=?").run(offset, lap.id);
      }
    } finally {
      converted.cleanup();
    }
    database.prepare("UPDATE sessions SET raw_file=?").run(legacyPath);
    const ownerDirectory = firstRecording.ownership === "others" ? "others" : "own";
    const collision = join(gameDirectory, ownerDirectory, basename(legacyPath));
    const legacyBytes = readFileSync(legacyPath);
    backend = startBranch(dataDir);
    await backend.waitFor(DEFERRED);
    const consentStatus = await backend.request("/api/storage/layout-migration");
    expect(consentStatus.status).toBe(200);
    expect((await consentStatus.json() as { fileCount: number }).fileCount).toBeGreaterThan(0);
    expect(readFileSync(legacyPath)).toEqual(legacyBytes);
    expect(database.prepare("SELECT DISTINCT raw_file FROM sessions").all()).toEqual([{ raw_file: legacyPath }]);
    database.exec("UPDATE sessions SET capture_format_version=1, lap_detector_version=NULL");
    expect(database.prepare("SELECT id FROM sessions WHERE track_id='obsolete layout'").all()).toHaveLength(before.length);
    expect(database.prepare("SELECT id FROM laps WHERE lap_time=999").all().length).toBeGreaterThan(0);
    const deferredBackend = backend;
    await deferredBackend.stop();
    expect(deferredBackend.output()).not.toContain(COMPLETE);
    backend = undefined;
    // Seed conflict before starting the backend that will attempt migration.
    const collisionSessionId = database.prepare(`
      INSERT INTO sessions (game_id, raw_file, lap_detector_version, capture_format_version)
      VALUES ('ac-evo', ?, ?, 1)
    `).run(collision, LAP_DETECTOR_AC_EVO_ID).lastInsertRowid;
    mkdirSync(dirname(collision), { recursive: true });
    writeFileSync(collision, "pre-existing user capture");
    backend = startBranch(dataDir, "replay-stale");
    await backend.waitFor(DEFERRED);
    expect(await backend.organize()).toBe("failed");
    expect(readFileSync(collision, "utf8")).toBe("pre-existing user capture");
    expect(readFileSync(legacyPath).length).toBeGreaterThan(0);
    expect(database.prepare("SELECT id FROM sessions WHERE track_id='obsolete layout'").all()).toHaveLength(before.length);
    expect(database.prepare("SELECT id FROM laps WHERE lap_time=999").all().length).toBeGreaterThan(0);
    expect(backend.output()).not.toContain(COMPLETE);
    database.prepare("DELETE FROM sessions WHERE id=?").run(collisionSessionId);
    await rm(collision);
    expect(await backend.organize()).toBe("success");
    await backend.waitFor("[E2E] Stage entered: replay-stale");
    expect(backend.output()).toContain('[E2E] Stage resources: {"imports":0,"relocating":false}');
    expect(() => readFileSync(join(dataDir, "recording-layout-migration.json"))).toThrow();
    expect(database.prepare("SELECT DISTINCT raw_file FROM sessions").all()).toEqual([{ raw_file: collision }]);
    expect(database.prepare("SELECT id FROM laps WHERE lap_time=999").all().length).toBeGreaterThan(0);
    await backend.releaseStage();
    await backend.ready();
    await backend.waitFor("[StartupWorker] Starting dashboard processor");
    expect(backend.output().split("[StartupWorker] Starting dashboard processor")).toHaveLength(2);
    expect(database.prepare("SELECT id,session_id,notes,is_favorite,profile_id,car_setup,tune_id,experiment_id,experiment_version_id FROM laps ORDER BY id").all()).toEqual(lapMetadata);
    expect(database.prepare("SELECT notes,is_favorite FROM sessions").all()).toEqual(before.map(() => ({ notes: "preserved session annotation", is_favorite: 1 })));
    const after = database.prepare("SELECT id,track_id,lap_detector_version,raw_file,ownership FROM sessions ORDER BY id").all() as Session[];
    expect(after.map((session) => session.id)).toEqual(before.map((session) => session.id));
    for (const session of after) {
      expect(session.track_id).toBe("obsolete layout");
      expect(session.raw_file).toBe(join(gameDirectory, session.ownership === "others" ? "others" : "own", basename(legacyPath)));
    }
    const finishes = database.prepare("SELECT lap_time FROM laps ORDER BY id").all() as Array<{ lap_time: number }>;
    expect(finishes.map((lap) => lap.lap_time)).toEqual(lapMetadata.map(() => 999));
    expect(database.prepare("SELECT id FROM laps WHERE lap_time=999").all().length).toBeGreaterThan(0);
    await backend.stop();
    backend = undefined;
    database.exec("UPDATE laps SET lap_time=123.456");
    const recordingRoot = join(dataDir, "sessions");
    const destinations = [...new Set(after.map((session) => session.raw_file!))];
    writeFileSync(join(dataDir, "recording-layout-migration.json"), JSON.stringify({
      version: 1, root: recordingRoot, destination: recordingRoot, phase: "relocating",
      entries: [{
        source: legacyPath, destinations, published: destinations,
        digest: createHash("sha256").update(legacyBytes).digest("hex"), cutover: true,
        references: after.map((session) => ({ sessionId: session.id, oldPath: legacyPath, newPath: session.raw_file })),
      }],
      progress: { status: "running", done: 1, total: 1, migrated: 1, failed: 0, error: null },
    }));
    backend = startBranch(dataDir);
    await backend.waitFor(DEFERRED);
    const recoveredStatus = await backend.request("/api/storage/layout-migration");
    expect((await recoveredStatus.json() as { fileCount: number }).fileCount).toBe(0);
    expect(backend.output()).not.toContain(COMPLETE);
    expect(await backend.organize()).toBe("success");
    await backend.ready();
    await backend.waitFor("[StartupWorker] Starting dashboard processor");
    const sessionsBeforeClassification = database.prepare("SELECT * FROM sessions ORDER BY id").all();
    const lapsBeforeClassification = database.prepare("SELECT * FROM laps ORDER BY id").all();
    const readOutcomes = database.prepare("SELECT state,reason FROM classification_migration_recordings");
    let outcomes = readOutcomes.all() as Array<{ state: string; reason: string | null }>;
    const deadline = Date.now() + 180_000;
    while (outcomes.length === 0 || outcomes.some((row) => row.state === "pending" || row.state === "running")) {
      if (Date.now() >= deadline) throw new Error(`Historical classification did not settle: ${JSON.stringify(outcomes)}`);
      await Bun.sleep(20);
      outcomes = readOutcomes.all() as typeof outcomes;
    }
    expect(database.prepare("SELECT * FROM sessions ORDER BY id").all()).toEqual(sessionsBeforeClassification);
    expect(database.prepare("SELECT * FROM laps ORDER BY id").all()).toEqual(lapsBeforeClassification);
    expect(outcomes.some((row) => row.state === "failed" || row.state === "limited")).toBe(true);
    expect(outcomes).toContainEqual({ state: "limited", reason: "ambiguous_match" });
    const resumedTimes = database.prepare("SELECT lap_time FROM laps ORDER BY id").all() as Array<{ lap_time: number }>;
    expect(resumedTimes.map((lap) => lap.lap_time)).toEqual(lapMetadata.map(() => 123.456));
    expect(database.prepare("SELECT id,session_id,notes,is_favorite,profile_id,car_setup,tune_id,experiment_id,experiment_version_id FROM laps ORDER BY id").all()).toEqual(lapMetadata);
  } finally {
    await backend?.stop();
    database?.close();
    database = undefined;
    temporaryDirectories.push(temporary);
  }
}, 600_000);

test("startup discovers Tourist in already-processed AC Evo recordings and does not replay successes twice", async () => {
  const temporary = mkdtempSync(join(tmpdir(), "raceiq-evo-layout-backfill-"));
  const dataDir = join(temporary, "data");
  mkdirSync(dataDir);
  let backend: StartupBackend | undefined;
  let database: InstanceType<typeof Database> | undefined;
  try {
    const fixture = writeTouristFixture(temporary);
    await command([process.execPath, "run", "db:seed", "--games=ac-evo", `--fixtures=${fixture}`], ROOT, environment(dataDir));
    database = new Database(join(dataDir, "app.db"));
    database.exec("PRAGMA busy_timeout=5000;");
    // Exercise replay for captures recorded after the classification upgrade.
    database.prepare("UPDATE classification_migration_meta SET version=?,cutoff_session_id=0").run(CLASSIFICATION_MIGRATION_VERSION);
    // Simulate an installation that completed reconciliation before the Tourist-layout migration.
    database.exec(`
      DELETE FROM schema_migrations WHERE version=78;
      UPDATE laps SET lap_time=999;
    `);
    database.prepare("UPDATE sessions SET track_id='obsolete layout', lap_detector_version=?").run(LAP_DETECTOR_AC_EVO_ID);
    const before = database.prepare("SELECT id FROM sessions ORDER BY id").all() as Array<{ id: number }>;
    expect(before.length).toBeGreaterThan(0);

    backend = startBranch(dataDir);
    await backend.ready();
    await backend.waitFor("[StartupWorker] Starting dashboard processor");
    await backend.stop();
    backend = undefined;
    const after = database.prepare("SELECT id,track_id,lap_detector_version FROM sessions ORDER BY id").all() as Array<{ id: number; track_id: string; lap_detector_version: string | null }>;
    expect(after.map((session) => session.id)).toEqual(before.map((session) => session.id));
    for (const session of after) {
      expect(session.track_id).toBe('["Nurburgring","Touristenfahrten"]');
      expect(session.lap_detector_version).toBe(LAP_DETECTOR_AC_EVO_ID);
    }
    const finishes = database.prepare("SELECT lap_time FROM laps WHERE is_valid=1 AND invalid_reason IS NULL ORDER BY lap_time").all() as Array<{ lap_time: number }>;
    expect(finishes.map((lap) => lap.lap_time)).toEqual([398.781, 401.277]);
    expect(database.prepare("SELECT id FROM laps WHERE lap_time=999").all()).toEqual([]);

    // A replay would overwrite this sentinel; successful sessions must be skipped on restart.
    database.exec("UPDATE laps SET lap_time=123.456 WHERE is_valid=1 AND invalid_reason IS NULL");
    backend = startBranch(dataDir);
    await backend.ready();
    await backend.waitFor("[StartupWorker] Starting dashboard processor");
    const restarted = database.prepare("SELECT lap_time FROM laps WHERE is_valid=1 AND invalid_reason IS NULL").all() as Array<{ lap_time: number }>;
    expect(restarted.map((lap) => lap.lap_time)).toEqual([123.456, 123.456]);
  } finally {
    await backend?.stop();
    database?.close();
    database = undefined;
    temporaryDirectories.push(temporary);
  }
}, 240_000);
