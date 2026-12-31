import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { eq, inArray } from "drizzle-orm";
import { client, db } from "@raceiq/db";
import { migrations } from "@raceiq/db/migrations";
import { getLapMetaById } from "@raceiq/backend-core/db/lap-read-queries";
import { withDatabaseTransaction } from "@raceiq/db/write-coordination";
import { sessions, laps, profiles, tunes, experiments, experimentVersions, lapMetrics, lineSpreadCache, lapAnalyses, compareAnalyses } from "@raceiq/db/schema";
import { reprocessSession } from "@raceiq/backend-core/session-capture/reprocess";
import { replayStaleSessions } from "@raceiq/backend-core/session-capture/reconcile";
import { commitLapReconciliation } from "../../support/reconcile-laps";
import { hasKnownClassificationOutcome } from "@raceiq/backend-core/session-capture/classification-migration-worker";
import { updateLapRawIndex } from "@raceiq/backend-core/db/lap-reprocessing-queries";
import type { GameId } from "@raceiq/shared/games/ids";
import { suspensionIdleFromPackets, type SuspensionIdle } from "@raceiq/shared/telemetry/suspension-idle";
import {
  decompressIfGzipSync,
  iterateSessionFrames,
} from "@raceiq/capture-formats/session/framing";
import { GRAPHICS_EVO, PHYSICS } from "@raceiq/capture-formats/ac-evo/structs";
import { ACEVO_PACKED_MAGIC, packTriplet, unpackTriplet } from "@raceiq/capture-formats/kunos/pack-triplet";
import { getServerGame } from "@raceiq/game-sdk/games/registry";
import { convertSeedFramesToSparse } from "@raceiq/tooling-data/data/seed-capture-conversion";
import { copyAcEvoTouristCapture, seedCaptureFrames } from "../../support/seed-capture";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { initServerGameAdapters } from "../../../src/games/init";
import { createSessionRoutes } from "@raceiq/sessions-page/server";
import { isSessionIdentityInCatalog } from "../../../src/games/session-identity";

initGameAdapters();
initServerGameAdapters();
const sessionRoutes = createSessionRoutes(isSessionIdentityInCatalog);

const EVO_RECORDING = "packages/test-fixtures/artifacts/sessions/session-ac-evo-mid-2026-04-21T20-24-34-810Z.bin.gz";
const createdSessions: number[] = [];
const directories: string[] = [];
const createdProfiles: number[] = [];
const createdTunes: number[] = [];
const createdExperiments: number[] = [];

afterEach(async () => {
  if (createdSessions.length) {
    await db.delete(laps).where(inArray(laps.sessionId, createdSessions)).run();
    await db.delete(sessions).where(inArray(sessions.id, createdSessions)).run();
  }
  if (createdExperiments.length) await db.delete(experiments).where(inArray(experiments.id, createdExperiments)).run();
  if (createdTunes.length) await db.delete(tunes).where(inArray(tunes.id, createdTunes)).run();
  if (createdProfiles.length) await db.delete(profiles).where(inArray(profiles.id, createdProfiles)).run();
  for (const directory of directories) rmSync(directory, { recursive: true, force: true });
  createdSessions.length = 0;
  createdExperiments.length = 0;
  createdTunes.length = 0;
  createdProfiles.length = 0;
  directories.length = 0;
});

async function createSession(gameId: GameId, rawFile: string | null, captureFormatVersion: number | null = null) {
  const row = await db.insert(sessions).values({
    gameId, carId: "wrong historical car", trackId: '["Nurburgring","GP"]',
    rawFile, captureFormatVersion, lapDetectorVersion: null, notes: "keep session note", isFavorite: true,
  }).returning().get();
  createdSessions.push(row.id);
  return row;
}

async function captureCopy(gameId: GameId, fixture: string) {
  const bytes = decompressIfGzipSync(Buffer.from(readFileSync(fixture)));
  const converted = await convertSeedFramesToSparse(gameId, seedCaptureFrames(bytes));
  directories.push(dirname(converted.path));
  return converted.path;
}


describe("stale session replay", () => {
  test("repairs filled Evo IDs and non-Evo laps, preserves user fields, and resumes without replaying successes", async () => {
    const profile = await db.insert(profiles).values({ name: "reconciliation profile" }).returning().get();
    createdProfiles.push(profile.id);
    const tune = await db.insert(tunes).values({
      gameId: "ac-evo", name: "reconciliation setup", author: "driver", carId: "Porsche 992 GT3 R Rennsport", category: "test", settings: "{}",
    }).returning().get();
    createdTunes.push(tune.id);
    const experiment = await db.insert(experiments).values({ gameId: "ac-evo", name: "reconciliation experiment" }).returning().get();
    createdExperiments.push(experiment.id);
    const version = await db.insert(experimentVersions).values({ experimentId: experiment.id, version: 1, label: "original setup" }).returning().get();

    const sources = [
      { gameId: "ac-evo" as const, file: "packages/test-fixtures/artifacts/sessions/session-ac-evo-mid-2026-04-21T20-24-34-810Z.bin.gz", carId: "Porsche 992 GT3 R Rennsport", trackId: '["Brands Hatch","GP"]' },
      { gameId: "acc" as const, file: "packages/test-fixtures/artifacts/sessions/acc-2026-04-23T16-42-16-158Z.bin.gz", carId: "34", trackId: "2" },
    ];
    const historical: { sessionId: number; lapId: number; lapNumber: number; carId: string; trackId: string }[] = [];
    for (const source of sources) {
      const session = await createSession(source.gameId, await captureCopy(source.gameId, source.file), 1);
      await reprocessSession(session.id);
      const lap = await db.select().from(laps).where(eq(laps.sessionId, session.id)).orderBy(laps.lapNumber).get();
      if (!lap) throw new Error("Committed capture did not produce expected lap");
      await db.update(laps).set({
        lapNumber: lap.lapNumber + 100, lapTime: 999, notes: "keep lap note", isFavorite: true,
        profileId: profile.id, tuneId: tune.id, experimentId: experiment.id, experimentVersionId: version.id,
        experimentExcluded: 1, experimentExcludedSource: "manual", carSetup: '{"wing":4}',
        createdAt: "2025-01-02 03:04:05", fuelPerLap: 50, tyreWear: 50,
      }).where(eq(laps.id, lap.id)).run();
      await db.insert(lapMetrics).values({ lapId: lap.id, insights: '[{"old":true}]', segmentStats: "[]" }).run();
      await db.update(sessions).set({ carId: "wrong historical car", trackId: '["Nurburgring","GP"]', lapDetectorVersion: null }).where(eq(sessions.id, session.id)).run();
      historical.push({ sessionId: session.id, lapId: lap.id, lapNumber: lap.lapNumber, carId: source.carId, trackId: source.trackId });
    }

    const missing = await createSession("ac-evo", null);
    await db.insert(laps).values({ sessionId: missing.id, lapNumber: 9, lapTime: 448.243, notes: "source unavailable", isFavorite: true }).run();
    const directory = mkdtempSync(join(tmpdir(), "raceiq-corrupt-reconcile-"));
    directories.push(directory);
    const corruptPath = join(directory, "broken.bin");
    writeFileSync(corruptPath, Buffer.from([255, 255, 255, 127]));
    const corrupt = await createSession("ac-evo", corruptPath, 1);
    await db.insert(laps).values({ sessionId: corrupt.id, lapNumber: 10, lapTime: 1184.841, notes: "keep corrupt history" }).run();

    await replayStaleSessions();
    for (const expected of historical) {
      const session = await db.select().from(sessions).where(eq(sessions.id, expected.sessionId)).get();
      expect(session).toMatchObject({ carId: expected.carId, trackId: expected.trackId, notes: "keep session note", isFavorite: true });
      expect(session?.lapDetectorVersion).not.toBeNull();
      if (session?.gameId === "ac-evo") [0.39, 0.37, 0.52, 0.53].forEach((parked, corner) => expect(Math.abs(session.suspensionIdle!.norm[corner]! - parked)).toBeLessThan(0.03));
      else expect(session?.suspensionIdle).toBeNull();
      const lap = await db.select().from(laps).where(eq(laps.id, expected.lapId)).get();
      expect(lap).toMatchObject({
        sessionId: expected.sessionId, lapNumber: expected.lapNumber, notes: "keep lap note", isFavorite: true,
        profileId: profile.id, tuneId: tune.id, experimentId: experiment.id, experimentVersionId: version.id,
        experimentExcluded: 1, experimentExcludedSource: "manual", carSetup: '{"wing":4}', createdAt: "2025-01-02 03:04:05",
      });
      expect(lap?.lapTime).not.toBe(999);
      expect(lap?.fuelPerLap).not.toBe(50);
      expect(lap?.tyreWear).not.toBe(50);
      const metrics = await db.select().from(lapMetrics).where(eq(lapMetrics.lapId, expected.lapId)).all();
      expect(metrics.some((row) => row.insights === '[{"old":true}]')).toBe(false);
    }
    for (const [session, note, time] of [[missing, "source unavailable", 448.243], [corrupt, "keep corrupt history", 1184.841]] as const) {
      expect(await db.select().from(sessions).where(eq(sessions.id, session.id)).get()).toMatchObject({ lapDetectorVersion: null, carId: "wrong historical car" });
      expect(await db.select().from(laps).where(eq(laps.sessionId, session.id)).get()).toMatchObject({ notes: note, lapTime: time });
    }
    const first = historical[0]!;
    await db.update(laps).set({ lapTime: 123.456 }).where(eq(laps.id, first.lapId)).run();
    await replayStaleSessions();
    expect(await db.select().from(laps).where(eq(laps.id, first.lapId)).get()).toMatchObject({ lapTime: 123.456, notes: "keep lap note" });
  }, { timeout: 180_000 });

  test("a recording that ends before a saved lap never deletes laps and is replayed once", async () => {
    const session = await createSession("acc", await captureCopy("acc", "packages/test-fixtures/artifacts/sessions/acc-2026-04-23T16-42-16-158Z.bin.gz"), 1);
    await reprocessSession(session.id);
    const last = (await db.select().from(laps).where(eq(laps.sessionId, session.id)).orderBy(laps.rawByteOffset).all()).at(-1)!;
    await db.insert(laps).values({
      sessionId: session.id, lapNumber: last.lapNumber + 1, lapTime: 101.5, isValid: true, notes: "recorded before the crash",
      rawByteOffset: 2_000_000_000, rawFrameCount: 100, tyreCompound: "",
    }).run();
    await db.update(sessions).set({ lapDetectorVersion: null }).where(eq(sessions.id, session.id)).run();
    const saved = await db.select().from(laps).where(eq(laps.sessionId, session.id)).orderBy(laps.id).all();
    const message = `Session ${session.id} recording ends before lap ${last.lapNumber + 1}; preserving ${saved.length} saved lap(s)`;

    expect(await replayStaleSessions()).toMatchObject({
      scanned: 1, reprocessed: 0, failed: 0, unavailable: 1, errors: [{ sessionId: session.id, message }],
    });
    expect(await db.select().from(laps).where(eq(laps.sessionId, session.id)).orderBy(laps.id).all()).toEqual(saved);
    expect((await replayStaleSessions()).scanned).toBe(0);

    const manual = await sessionRoutes.request(`/api/sessions/${session.id}/reprocess`, { method: "POST" });
    expect(manual.status).toBe(409);
    expect(await manual.json()).toEqual({ error: message });
    expect(await db.select().from(laps).where(eq(laps.sessionId, session.id)).orderBy(laps.id).all()).toEqual(saved);
  }, { timeout: 180_000 });

  test("startup calibrates the suspension of a session recorded before parked heights were stored", async () => {
    const session = await createSession("ac-evo", await captureCopy("ac-evo", EVO_RECORDING), 1);
    await reprocessSession(session.id);
    const flying = await db.select().from(laps).where(eq(laps.sessionId, session.id)).orderBy(laps.lapNumber).get();
    if (!flying) throw new Error("Committed capture did not produce expected lap");
    await db.update(sessions).set({ suspensionIdle: null }).where(eq(sessions.id, session.id)).run();
    expect((await replayStaleSessions()).scanned).toBe(0);
    expect((await getLapMetaById(flying.id))?.suspensionIdle).toBeNull();

    const [, markStale] = migrations.find(({ name }) => name === "session suspension idle")!.sql;
    await client.execute(markStale!);
    expect(await replayStaleSessions()).toMatchObject({ scanned: 1, reprocessed: 1, failed: 0 });

    const calibrated = await getLapMetaById(flying.id);
    [0.39, 0.37, 0.53, 0.53].forEach((parked, corner) => expect(Math.abs(calibrated!.suspensionIdle!.norm[corner]! - parked)).toBeLessThan(0.03));
    expect((await replayStaleSessions()).scanned).toBe(0);
  }, { timeout: 180_000 });

  test("a recording cut short fills a missing parked height but never replaces a stored one", async () => {
    const session = await createSession("ac-evo", await captureCopy("ac-evo", EVO_RECORDING), 1);
    await reprocessSession(session.id);
    await db.insert(laps).values({
      sessionId: session.id, lapNumber: 900, lapTime: 101.5, isValid: true, rawByteOffset: 2_000_000_000, rawFrameCount: 100,
    }).run();
    const whole = { travelM: [-0.034, -0.039, -0.02, -0.016], norm: [0.16, 0.11, 0.3, 0.34] } satisfies SuspensionIdle;
    const replayWith = async (suspensionIdle: SuspensionIdle | null) => {
      await db.update(sessions).set({ suspensionIdle }).where(eq(sessions.id, session.id)).run();
      await expect(reprocessSession(session.id)).rejects.toThrow("recording ends before lap 900");
      return (await db.select().from(sessions).where(eq(sessions.id, session.id)).get())!.suspensionIdle;
    };
    expect(await replayWith(whole)).toEqual(whole);
    const filled = await replayWith(null);
    [0.39, 0.37, 0.53, 0.53].forEach((parked, corner) => expect(Math.abs(filled!.norm[corner]! - parked)).toBeLessThan(0.03));
  }, { timeout: 180_000 });

  test("a replay that detects no laps leaves the parked height alone", async () => {
    const first = Buffer.from(iterateSessionFrames(decompressIfGzipSync(Buffer.from(readFileSync(EVO_RECORDING)))).next().value!);
    const { carOrdinal, trackOrdinal, physics, graphics, staticData } = unpackTriplet(first)!;
    physics.writeFloatLE(0, PHYSICS.speedKmh.offset);
    const parked = Array.from({ length: 200 }, (_, index) => {
      physics.writeInt32LE(index + 1, PHYSICS.packetId.offset);
      // The lap clock restarts just before the recording ends, which discards the frames before it as a pre-lap wait.
      graphics.writeInt32LE(index < 195 ? 10_000 : 0, GRAPHICS_EVO.current_lap_time_ms.offset);
      return packTriplet(ACEVO_PACKED_MAGIC, carOrdinal, trackOrdinal, physics, graphics, staticData);
    });
    const game = getServerGame("ac-evo");
    const parserState = game.createParserState();
    expect(suspensionIdleFromPackets(parked.flatMap((frame) => game.tryParse(frame, parserState) ?? []))).not.toBeNull();

    const converted = await convertSeedFramesToSparse("ac-evo", parked);
    directories.push(dirname(converted.path));
    const session = await createSession("ac-evo", converted.path, 1);
    await db.insert(laps).values({ sessionId: session.id, lapNumber: 7, lapTime: 401.277 }).run();
    await expect(reprocessSession(session.id)).rejects.toThrow("replay detected no laps");
    expect((await db.select().from(sessions).where(eq(sessions.id, session.id)).get())!.suspensionIdle).toBeNull();
  }, { timeout: 60_000 });

  test("a complete recording still drops a saved lap the detector no longer finds", async () => {
    const session = await createSession("acc", await captureCopy("acc", "packages/test-fixtures/artifacts/sessions/acc-2026-04-23T16-42-16-158Z.bin.gz"), 1);
    await reprocessSession(session.id);
    const detected = await db.select().from(laps).where(eq(laps.sessionId, session.id)).orderBy(laps.id).all();
    const split = await db.insert(laps).values({
      sessionId: session.id, lapNumber: 900, lapTime: 5, isValid: true, rawByteOffset: detected[0]!.rawByteOffset! + 1, rawFrameCount: 10,
    }).returning().get();
    await reprocessSession(session.id);
    const kept = await db.select({ id: laps.id }).from(laps).where(eq(laps.sessionId, session.id)).orderBy(laps.id).all();
    expect(kept.map(({ id }) => id)).toEqual(detected.map(({ id }) => id));
    expect(kept.map(({ id }) => id)).not.toContain(split.id);
  }, { timeout: 180_000 });

  test("replacement invalidates caches for affected experiments and preserves matched lap IDs", async () => {
    const session = await createSession("ac-evo", null);
    const experiment = await db.insert(experiments).values({ gameId: "ac-evo", name: "cache invalidation experiment" }).returning().get();
    createdExperiments.push(experiment.id);
    const matched = await db.insert(laps).values({
      sessionId: session.id, lapNumber: 1, lapTime: 100, isValid: true, rawByteOffset: null, rawFrameCount: 0,
      experimentId: experiment.id, notes: "preserve me",
    }).returning().get();
    const unchanged = await db.insert(laps).values({
      sessionId: session.id, lapNumber: 2, lapTime: 101, isValid: true, rawByteOffset: null, rawFrameCount: 0,
    }).returning().get();
    const removed = await db.insert(laps).values({
      sessionId: session.id, lapNumber: 3, lapTime: 102, isValid: true, rawByteOffset: null, rawFrameCount: 0,
    }).returning().get();
    await db.insert(lapAnalyses).values([
      { lapId: matched.id, analysis: "{}" },
      { lapId: unchanged.id, analysis: "{}" },
      { lapId: removed.id, analysis: "{}" },
    ]).run();
    await db.insert(compareAnalyses).values([
      { lapAId: matched.id, lapBId: unchanged.id, analysis: "{}" },
      { lapAId: unchanged.id, lapBId: removed.id, analysis: "{}" },
    ]).run();
    const unrelatedExperiment = await db.insert(experiments).values({ gameId: "ac-evo", name: "unaffected experiment" }).returning().get();
    createdExperiments.push(unrelatedExperiment.id);
    const cacheHash = "cache-invalidation-test";
    await db.insert(lineSpreadCache).values([
      { experimentId: experiment.id, lapSetHash: cacheHash, trace: "stale" },
      { experimentId: unrelatedExperiment.id, lapSetHash: cacheHash, trace: "keep" },
    ]).run();

    await commitLapReconciliation(session.id, [{
      lapId: matched.id, lapNumber: 1, lapTime: 99, isValid: true, isFavorite: false,
      rawByteOffset: null, rawFrameCount: 0, tuneId: null, notes: "preserve me",
      invalidReason: null, sectors: null, classification: null,
    }, {
      lapId: unchanged.id, lapNumber: 2, lapTime: 101, isValid: true, isFavorite: false,
      rawByteOffset: null, rawFrameCount: 0, tuneId: null, notes: null,
      invalidReason: null, sectors: null, classification: null,
    }]);

    expect(await db.select().from(laps).where(eq(laps.id, matched.id)).get()).toMatchObject({ lapTime: 99, notes: "preserve me" });
    const keptReports = await db.select().from(lapAnalyses).where(inArray(lapAnalyses.lapId, [matched.id, unchanged.id, removed.id])).all();
    expect(keptReports.map(({ lapId, staleReason }) => [lapId, staleReason]).sort((a, b) => Number(a[0]) - Number(b[0])))
      .toEqual([[matched.id, "lap-redetected"], [unchanged.id, null]]);
    const keptCompares = await db.select().from(compareAnalyses).all();
    expect(keptCompares.filter(({ lapAId }) => lapAId === matched.id || lapAId === unchanged.id).map(({ lapAId, lapBId, staleReason }) => [lapAId, lapBId, staleReason]))
      .toEqual([[matched.id, unchanged.id, "lap-redetected"]]);
    expect(await db.select().from(lineSpreadCache).where(eq(lineSpreadCache.experimentId, experiment.id)).all()).toEqual([]);
    expect(await db.select().from(lineSpreadCache).where(eq(lineSpreadCache.experimentId, unrelatedExperiment.id)).all()).toHaveLength(1);
  });

  test("in-place lap index update marks reports stale only when the lap changed", async () => {
    const session = await createSession("ac-evo", null);
    const lap = await db.insert(laps).values({
      sessionId: session.id, lapNumber: 1, lapTime: 100, isValid: true, rawByteOffset: null, rawFrameCount: 0,
    }).returning().get();
    await db.insert(lapAnalyses).values({ lapId: lap.id, analysis: "{}" }).run();
    const staleReason = async () => (await db.select().from(lapAnalyses).where(eq(lapAnalyses.lapId, lap.id)).get())?.staleReason;

    await withDatabaseTransaction(client, (transaction) => updateLapRawIndex(lap.id, null, 5, 100, true, null, null, null, undefined, null, undefined, transaction));
    expect(await staleReason()).toBeNull();
    await withDatabaseTransaction(client, (transaction) => updateLapRawIndex(lap.id, null, 5, 98.5, true, null, null, null, undefined, null, undefined, transaction));
    expect(await staleReason()).toBe("lap-redetected");
  });

  test("recomputes historical Tourist attempts with native layout and source finish times", async () => {
    const directory = mkdtempSync(join(tmpdir(), "raceiq-tourist-reconcile-"));
    directories.push(directory);
    const path = join(directory, "capture.bin");
    await copyAcEvoTouristCapture(path);
    const session = await createSession("ac-evo", path, 1);
    await db.insert(laps).values({ sessionId: session.id, lapNumber: 40, lapTime: 448.243, isValid: true, notes: "first orphan note" }).run();
    await db.insert(laps).values({ sessionId: session.id, lapNumber: 41, lapTime: 1184.841, isValid: true, notes: "second orphan note" }).run();
    await replayStaleSessions();
    expect(await db.select().from(sessions).where(eq(sessions.id, session.id)).get()).toMatchObject({ trackId: '["Nurburgring","Touristenfahrten"]' });
    const repaired = await db.select().from(laps).where(eq(laps.sessionId, session.id)).all();
    expect(repaired.filter((lap) => lap.isValid && lap.invalidReason === null).map((lap) => lap.lapTime).sort((a, b) => a - b)).toEqual([398.781, 401.277]);
    expect(repaired.some((lap) => lap.lapTime === 448.243 || lap.lapTime === 1184.841)).toBe(false);
    const repairedSession = await db.select().from(sessions).where(eq(sessions.id, session.id)).get();
    const keptNotes = [...repaired.flatMap((lap) => lap.notes ?? []), repairedSession?.notes ?? ""].join("\n\n");
    expect(keptNotes).toContain("first orphan note");
    expect(keptNotes).toContain("second orphan note");
  }, { timeout: 180_000 });
  test("replacement carries favorite and tune from an overlapping orphan and keeps non-overlapping notes on the session", async () => {
    const tune = await db.insert(tunes).values({
      gameId: "ac-evo", name: "orphan carry setup", author: "driver", carId: "Porsche 992 GT3 R Rennsport", category: "test", settings: "{}",
    }).returning().get();
    createdTunes.push(tune.id);
    const session = await createSession("ac-evo", await captureCopy("ac-evo", "packages/test-fixtures/artifacts/sessions/session-ac-evo-mid-2026-04-21T20-24-34-810Z.bin.gz"), 1);
    await reprocessSession(session.id);
    const first = await db.select().from(laps).where(eq(laps.sessionId, session.id)).orderBy(laps.lapNumber).get();
    if (!first) throw new Error("Committed capture did not produce expected lap");
    await db.update(laps).set({ notes: null, isFavorite: false, tuneId: null }).where(eq(laps.id, first.id)).run();
    await db.insert(laps).values({
      sessionId: session.id, lapNumber: 900, lapTime: 50, rawByteOffset: first.rawByteOffset, rawFrameCount: 1,
      notes: "overlapping orphan note", isFavorite: true, tuneId: tune.id,
    }).run();
    await db.insert(laps).values({
      sessionId: session.id, lapNumber: 901, lapTime: 51, rawByteOffset: null, rawFrameCount: 0, notes: "detached orphan note",
    }).run();
    await db.update(sessions).set({ lapDetectorVersion: null }).where(eq(sessions.id, session.id)).run();

    await reprocessSession(session.id);

    const rows = await db.select().from(laps).where(eq(laps.sessionId, session.id)).all();
    expect(rows.some((lap) => lap.lapNumber === 900 || lap.lapNumber === 901)).toBe(false);
    expect(rows.find((lap) => lap.id === first.id)).toMatchObject({
      notes: "overlapping orphan note", isFavorite: true, tuneId: tune.id,
    });
    expect(rows.flatMap((lap) => lap.notes ?? []).join("\n")).not.toContain("detached orphan note");
    const sessionRow = await db.select().from(sessions).where(eq(sessions.id, session.id)).get();
    expect(sessionRow?.notes).toContain("keep session note");
    expect(sessionRow?.notes).toContain("Lap 901: detached orphan note");
  }, { timeout: 180_000 });

  test("keeps historical laps pending when a sparse capture yields no detected laps", async () => {
    const converted = await convertSeedFramesToSparse("ac-evo", [Buffer.alloc(4)]);
    directories.push(dirname(converted.path));
    const session = await createSession("ac-evo", converted.path, 1);
    const saved = await db.insert(laps).values({
      sessionId: session.id, lapNumber: 7, lapTime: 401.277, notes: "unrecoverable annotation", isFavorite: true,
    }).returning().get();
    await replayStaleSessions();
    expect(await db.select().from(laps).where(eq(laps.id, saved.id)).get()).toMatchObject({
      lapNumber: 7, lapTime: 401.277, notes: "unrecoverable annotation", isFavorite: true,
    });
    expect(await db.select().from(sessions).where(eq(sessions.id, session.id)).get()).toMatchObject({
      lapDetectorVersion: null, carId: "wrong historical car",
    });
  });

  test("stops replaying a detected session whose capture yields no laps", async () => {
    const converted = await convertSeedFramesToSparse("ac-evo", [Buffer.alloc(4)]);
    directories.push(dirname(converted.path));
    const session = await createSession("ac-evo", converted.path, 1);
    await db.update(sessions).set({ lapDetectorVersion: "ac_evo_lapdetector_v1" }).where(eq(sessions.id, session.id)).run();
    const saved = await db.insert(laps).values({ sessionId: session.id, lapNumber: 7, lapTime: 401.277, tyreCompound: "medium" }).returning().get();

    const first = await replayStaleSessions();
    expect(first.errors.map((error) => error.sessionId)).toContain(session.id);
    const second = await replayStaleSessions();
    expect(second.errors.map((error) => error.sessionId)).not.toContain(session.id);
    expect(await db.select().from(laps).where(eq(laps.id, saved.id)).get()).toMatchObject({ lapNumber: 7, lapTime: 401.277 });
  });

  test("accepts known incomplete classification and rejects unknown evidence", () => {
    expect(hasKnownClassificationOutcome({ classification: null, invalidReason: "incomplete" })).toBe(true);
    expect(hasKnownClassificationOutcome({ classification: "out_lap", invalidReason: null })).toBe(true);
    expect(hasKnownClassificationOutcome({ classification: null, invalidReason: null })).toBe(false);
    expect(hasKnownClassificationOutcome({ classification: null, invalidReason: "outlap" })).toBe(false);
  });

});
