import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq, inArray } from "drizzle-orm";
import { db } from "@raceiq/db";
import { classificationMigrationMeta, laps, liveCaptures, sessionResults, sessions } from "@raceiq/db/schema";
import { reprocessSession } from "@raceiq/backend-core/session-capture/reprocess";
import { replayStaleSessions } from "@raceiq/backend-core/session-capture/reconcile";
import { iterateSessionCaptureRecordsFromSource } from "@raceiq/backend-core/session-capture/source-loader";
import {
  enableParserInstrumentation,
  getParserInstrumentation,
  resetParserInstrumentation,
} from "@raceiq/backend-core/session-capture/test-instrumentation";
import { RACE_RESULT_PROCESSOR_ID } from "@raceiq/backend-core/race-results/processor";
import { deleteSession } from "@raceiq/backend-core/db/session-queries";
import { getSessionResult, upsertSessionResult, type SessionResultInput } from "@raceiq/db/session-result-queries";
import { LAP_DETECTOR_ID } from "@raceiq/game-sdk/lap-detection/detector";
import { LAP_DETECTOR_ACC_ID } from "@raceiq/game-acc/lap-detector";
import { createSessionRoutes } from "@raceiq/sessions-page/server";
import { decompressIfGzipSync, encodeFrameLength, encodeMetaFrame } from "@raceiq/capture-formats/session/framing";
import { LMU_SCORING_INFO, LMU_SCORING_INFO_SIZE, LMU_SCORING_VEHICLE_SIZE, LMU_TELEMETRY, LMU_TELEMETRY_INFO_SIZE } from "@raceiq/capture-formats/lmu/layout";
import { encodeLMUSourcePayload } from "@raceiq/capture-formats/lmu/source-frame";
import { convertSeedFramesToSparse } from "@raceiq/tooling-data/data/seed-capture-conversion";
import type { GameId } from "@raceiq/shared/games/ids";
import type { RaceResultEvidence, RaceResultProvenance } from "@raceiq/shared/racing/results/types";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { seedCaptureFrames } from "../../support/seed-capture";
import { initServerGameAdapters } from "../../../src/games/init";
import { isSessionIdentityInCatalog } from "../../../src/games/session-identity";

initGameAdapters();
initServerGameAdapters();
const sessionRoutes = createSessionRoutes(isSessionIdentityInCatalog);

const EVO_FIXTURE = "packages/test-fixtures/artifacts/sessions/session-ac-evo-mid-2026-04-21T20-24-34-810Z.bin.gz";
const ACC_FIXTURE = "packages/test-fixtures/artifacts/sessions/acc-2026-04-23T16-42-16-158Z.bin.gz";
const SPARSE_CAPTURE_FORMAT_VERSION = 1;
const STALE_DETECTOR_VERSION = "obsolete-detector";

const createdSessions: number[] = [];
const directories: string[] = [];

afterEach(async () => {
  for (const id of createdSessions.splice(0)) await deleteSession(id);
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

const convertedCaptures = new Map<string, Promise<Buffer>>();

async function convertFixture(gameId: GameId, fixture: string): Promise<Buffer> {
  const bytes = decompressIfGzipSync(Buffer.from(readFileSync(fixture)));
  const converted = await convertSeedFramesToSparse(gameId, seedCaptureFrames(bytes));
  try {
    return readFileSync(converted.path);
  } finally {
    converted.cleanup();
  }
}

async function captureCopy(gameId: GameId, fixture: string): Promise<string> {
  const key = `${gameId}:${fixture}`;
  let converted = convertedCaptures.get(key);
  if (!converted) {
    converted = convertFixture(gameId, fixture);
    convertedCaptures.set(key, converted);
  }
  const bytes = await converted;
  const directory = mkdtempSync(join(tmpdir(), "raceiq-single-pass-"));
  directories.push(directory);
  const path = join(directory, "capture.bin");
  writeFileSync(path, bytes);
  return path;
}

async function createSession(gameId: GameId, rawFile: string | null, carId = "stale car", trackId = '["Nurburgring","GP"]') {
  const row = await db.insert(sessions).values({
    gameId, carId, trackId, rawFile, captureFormatVersion: SPARSE_CAPTURE_FORMAT_VERSION,
    lapDetectorVersion: null, notes: "keep session note",
  }).returning().get();
  createdSessions.push(row.id);
  return row;
}

async function replayedSession(gameId: GameId, fixture: string) {
  const session = await createSession(gameId, await captureCopy(gameId, fixture));
  await reprocessSession(session.id);
  const sessionLaps = await db.select().from(laps).where(eq(laps.sessionId, session.id)).orderBy(laps.lapNumber).all();
  if (sessionLaps.length === 0) throw new Error("fixture produced no laps");
  return { session, laps: sessionLaps };
}

async function measureScans<T>(work: () => Promise<T>): Promise<{ value: T; scanned: number }> {
  enableParserInstrumentation();
  resetParserInstrumentation();
  const value = await work();
  return { value, scanned: getParserInstrumentation().sourceFramesScanned };
}

const provenance: RaceResultProvenance = {
  catalogVersion: "catalog-7", catalogHash: "sha256:catalog", catalogSchemaVersion: "schema-2",
  parserVersion: "parser-3", resolverVersion: "resolver-4", derivationId: "race-result-derivation",
  derivationVersion: "3", derivationCodeHash: "sha256:derivation",
  rawInput: { objectId: "session.bin", contentHash: "sha256:raw", byteOffset: 64, byteLength: 128 },
  authorityPolicyId: "race-result-outcome-authority", authorityPolicyVersion: "1",
};
const evidence: RaceResultEvidence = {
  fieldStatus: {
    sessionType: "direct", classification: "direct", finishingPosition: "direct", qualifyingPosition: "direct",
    isPodium: "derived", isFastestLap: "derived", pitEvents: "derived", tyreStrategy: "simplified", fuelStrategy: "unavailable",
  },
  conflicts: [],
};

async function insertResult(sessionId: number, processorVersion: string) {
  const input: SessionResultInput = {
    sessionId, processorVersion, sessionType: "race", classification: "finished", outcomeStatus: "confirmed",
    finishingPosition: 1, qualifyingPosition: null, isPodium: true, isFastestLap: null, pitCount: 0,
    tyreStrategy: null, fuelStrategy: null, provenance, evidence, reasons: [],
  };
  await upsertSessionResult(input);
}

function writeCString(buffer: Buffer, offset: number, length: number, value: string): void {
  Buffer.from(value, "utf8").copy(buffer, offset, 0, length - 1);
}

function lmuCapture(): Buffer {
  const telemetry = Buffer.alloc(LMU_TELEMETRY_INFO_SIZE);
  const scoringInfo = Buffer.alloc(LMU_SCORING_INFO_SIZE);
  writeCString(telemetry, LMU_TELEMETRY.vehicleModel, 30, "Ferrari 499P");
  writeCString(telemetry, LMU_TELEMETRY.vehicleName, 64, "Ferrari AF Corse 2024 #50:LM");
  writeCString(telemetry, LMU_TELEMETRY.trackName, 64, "LeMansWEC");
  writeCString(scoringInfo, LMU_SCORING_INFO.trackName, 64, "Circuit de la Sarthe");
  const frame = encodeLMUSourcePayload({
    gameVersion: 1202, sessionEvent: 9, captureTimestampMs: 1_800_000_000_000, telemetry, scoringInfo, playerScoring: Buffer.alloc(LMU_SCORING_VEHICLE_SIZE),
  });
  return Buffer.concat([encodeMetaFrame(1), encodeFrameLength(frame.length), frame]);
}

describe("single-pass stale session replay", () => {
  test("E1: an old detector version is repaired in one frame scan with metrics, result and version current", async () => {
    const { session, laps: before } = await replayedSession("ac-evo", EVO_FIXTURE);
    const keptLap = before[0]!;
    await db.update(laps).set({ notes: "keep lap note", isFavorite: true, fuelPerLap: 50, tyreWear: 50 }).where(eq(laps.id, keptLap.id)).run();
    await db.update(sessions).set({ lapDetectorVersion: STALE_DETECTOR_VERSION, carId: "stale car" }).where(eq(sessions.id, session.id)).run();

    let frameCount = 0;
    for await (const record of iterateSessionCaptureRecordsFromSource({
      rawFile: session.rawFile!, source: session.source, gameId: "ac-evo", carId: session.carId, trackId: session.trackId,
      captureFormatVersion: SPARSE_CAPTURE_FORMAT_VERSION,
    }, { strict: true })) if (record.kind === "frame") frameCount++;

    const { value: summary, scanned } = await measureScans(() => replayStaleSessions());

    expect(summary.failed).toBe(0);
    expect(summary.reprocessed).toBeGreaterThanOrEqual(1);
    expect(frameCount).toBeGreaterThan(0);
    expect(scanned).toBe(frameCount);
    const repaired = await db.select().from(sessions).where(eq(sessions.id, session.id)).get();
    expect(repaired?.lapDetectorVersion).not.toBe(STALE_DETECTOR_VERSION);
    expect(repaired?.lapDetectorVersion).not.toBeNull();
    expect(repaired?.carId).not.toBe("stale car");
    const lap = await db.select().from(laps).where(eq(laps.id, keptLap.id)).get();
    expect(lap).toMatchObject({ sessionId: session.id, notes: "keep lap note", isFavorite: true });
    expect(lap?.fuelPerLap).not.toBe(50);
    expect(lap?.tyreWear).not.toBe(50);
  }, { timeout: 180_000 });

  test("E2: an old race-result processor triggers a full replay that keeps lap IDs and notes", async () => {
    const { session, laps: before } = await replayedSession("ac-evo", EVO_FIXTURE);
    await db.update(laps).set({ notes: "keep lap note" }).where(eq(laps.id, before[0]!.id)).run();
    await insertResult(session.id, "old-processor");
    await db.update(sessions).set({ lapDetectorVersion: LAP_DETECTOR_ID }).where(eq(sessions.id, session.id)).run();

    const summary = await replayStaleSessions();

    expect(summary.failed).toBe(0);
    const result = await getSessionResult(session.id, "ac-evo");
    expect(result?.processorVersion).toBe(RACE_RESULT_PROCESSOR_ID);
    const after = await db.select().from(laps).where(eq(laps.sessionId, session.id)).orderBy(laps.lapNumber).all();
    expect(after.map((lap) => lap.id)).toEqual(before.map((lap) => lap.id));
    expect(after.find((lap) => lap.id === before[0]!.id)?.notes).toBe("keep lap note");
  }, { timeout: 180_000 });

  test("E3: a current-version session with NULL tyre compounds is replayed and compounds are set", async () => {
    const { session, laps: before } = await replayedSession("acc", ACC_FIXTURE);
    await db.update(laps).set({ tyreCompound: null }).where(eq(laps.sessionId, session.id)).run();
    expect((await db.select().from(sessions).where(eq(sessions.id, session.id)).get())?.lapDetectorVersion).toBe(LAP_DETECTOR_ACC_ID);

    const summary = await replayStaleSessions();

    expect(summary.failed).toBe(0);
    const after = await db.select().from(laps).where(eq(laps.sessionId, session.id)).all();
    expect(after.map((lap) => lap.id).sort()).toEqual(before.map((lap) => lap.id).sort());
    expect(after.every((lap) => lap.tyreCompound !== null)).toBe(true);
  }, { timeout: 180_000 });

  test("E4: an LMU session with numeric car and track IDs is replayed and identity resolves", async () => {
    const directory = mkdtempSync(join(tmpdir(), "raceiq-single-pass-lmu-"));
    directories.push(directory);
    const path = join(directory, "lmu.bin");
    await Bun.write(path, lmuCapture());
    const session = await createSession("lmu", path, "123456", "654321");

    const summary = await replayStaleSessions();

    expect(summary.failed).toBe(0);
    expect(await db.select().from(sessions).where(eq(sessions.id, session.id)).get()).toMatchObject({
      carId: "ferrari_499p_2023", trackId: "lemans_2023/lemanswec", rawFile: path,
    });
  });

  test("E5: a session at or below the migration cutoff is untouched", async () => {
    const session = await createSession("ac-evo", await captureCopy("ac-evo", EVO_FIXTURE));
    const meta = await db.select().from(classificationMigrationMeta).where(eq(classificationMigrationMeta.id, 1)).get();
    if (!meta) throw new Error("classification migration meta row missing");
    await db.update(classificationMigrationMeta).set({ cutoffSessionId: session.id }).where(eq(classificationMigrationMeta.id, 1)).run();
    try {
      const { scanned } = await measureScans(() => replayStaleSessions());
      const untouched = await db.select().from(sessions).where(eq(sessions.id, session.id)).get();
      expect(untouched).toMatchObject({ lapDetectorVersion: null, carId: "stale car" });
      expect(await db.select().from(laps).where(eq(laps.sessionId, session.id)).all()).toEqual([]);
      expect(scanned).toBe(0);
    } finally {
      await db.update(classificationMigrationMeta).set({ cutoffSessionId: meta.cutoffSessionId }).where(eq(classificationMigrationMeta.id, 1)).run();
    }
  });

  test("E6: a stale session with a deleted raw file counts as missingCapture and does not block others", async () => {
    const missing = await createSession("ac-evo", join(tmpdir(), "raceiq-single-pass-missing", "gone.bin"));
    const { session: healthy } = await replayedSession("ac-evo", EVO_FIXTURE);
    await db.update(sessions).set({ lapDetectorVersion: STALE_DETECTOR_VERSION }).where(eq(sessions.id, healthy.id)).run();

    const summary = await replayStaleSessions();

    expect(summary.missingCapture).toBeGreaterThanOrEqual(1);
    expect((await db.select().from(sessions).where(eq(sessions.id, healthy.id)).get())?.lapDetectorVersion).not.toBe(STALE_DETECTOR_VERSION);
    expect((await db.select().from(sessions).where(eq(sessions.id, missing.id)).get())?.lapDetectorVersion).toBeNull();
  }, { timeout: 180_000 });

  test("E7: a second pass selects nothing and scans no frames", async () => {
    const { session } = await replayedSession("ac-evo", EVO_FIXTURE);
    await db.update(sessions).set({ lapDetectorVersion: STALE_DETECTOR_VERSION }).where(eq(sessions.id, session.id)).run();
    await insertResult(session.id, "old-processor");
    await replayStaleSessions();

    const { value: second, scanned } = await measureScans(() => replayStaleSessions());

    expect(second.reprocessed).toBe(0);
    expect(second.failed).toBe(0);
    expect(scanned).toBe(0);
  }, { timeout: 180_000 });

  test("E8: a session with a live capture is deferred, not replayed", async () => {
    const { session } = await replayedSession("ac-evo", EVO_FIXTURE);
    await db.update(sessions).set({ lapDetectorVersion: STALE_DETECTOR_VERSION }).where(eq(sessions.id, session.id)).run();
    await db.insert(liveCaptures).values({
      sessionId: session.id, captureEpoch: `single-pass-${session.id}`, attempt: "1",
      sourcePath: "live.bin", archivePath: "live.bin.gz", status: "recording",
    }).run();

    try {
      const { value: summary } = await measureScans(() => replayStaleSessions());

      expect(summary.deferred).toBeGreaterThanOrEqual(1);
      expect((await db.select().from(sessions).where(eq(sessions.id, session.id)).get())?.lapDetectorVersion).toBe(STALE_DETECTOR_VERSION);
    } finally {
      await db.delete(liveCaptures).where(eq(liveCaptures.sessionId, session.id)).run();
    }
  }, { timeout: 180_000 });

  test("E9: the manual reprocess route gives the same output as startup", async () => {
    const { session, laps: before } = await replayedSession("ac-evo", EVO_FIXTURE);
    await db.update(laps).set({ notes: "keep lap note", fuelPerLap: 50, tyreWear: 50 }).where(eq(laps.id, before[0]!.id)).run();
    await db.update(sessions).set({ lapDetectorVersion: STALE_DETECTOR_VERSION, carId: "stale car" }).where(eq(sessions.id, session.id)).run();
    await insertResult(session.id, "old-processor");

    const response = await sessionRoutes.request("/api/sessions/reprocess-stale", { method: "POST" });

    expect(response.status).toBe(200);
    const body = await response.json() as { failed: unknown[]; results: { sessionId: number }[] };
    expect(body.failed).toEqual([]);
    expect(body.results.map((result) => result.sessionId)).toContain(session.id);
    const repaired = await db.select().from(sessions).where(eq(sessions.id, session.id)).get();
    expect(repaired?.lapDetectorVersion).not.toBe(STALE_DETECTOR_VERSION);
    expect(repaired?.carId).not.toBe("stale car");
    const lap = await db.select().from(laps).where(eq(laps.id, before[0]!.id)).get();
    expect(lap).toMatchObject({ notes: "keep lap note" });
    expect(lap?.fuelPerLap).not.toBe(50);
    expect(lap?.tyreWear).not.toBe(50);
    expect((await getSessionResult(session.id, "ac-evo"))?.processorVersion).toBe(RACE_RESULT_PROCESSOR_ID);
    expect(await db.select().from(sessionResults).where(inArray(sessionResults.sessionId, [session.id])).all()).toHaveLength(1);
  }, { timeout: 180_000 });
});
