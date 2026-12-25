import { readAMS2DumpFrames } from "@raceiq/capture-formats/ams2/dump";
/**
 * Generic lap/session ZIP round-trips across all supported games.
 * LMU-only opponent and supplemental-data cases live in packages/game-lmu.
 */
/**
 * End-to-end round-trip for the lap/session ZIP feature, against a *real*
 * recorded capture rather than the synthetic frames used in
 * lap-export-zip.test.ts.
 *
 * lap-export-zip.test.ts proves the export byte maths in isolation; it cannot
 * prove the bytes it produces are actually importable, because its frames are
 * 8-byte stubs that no parser accepts. This suite closes that gap: seed a real
 * session by replaying a committed capture, export a lap from it, import the
 * zip back, and assert the same lap reappears with the same lap time.
 */
import { describe, test, expect, afterAll, afterEach } from "bun:test";
import { gzipSync, gunzipSync } from "node:zlib";
import { rmSync, readFileSync, truncateSync } from "node:fs";
import { LAPS_ZIP_LIMITS } from "@raceiq/backend-core/archive/bounded-unzip";
import { and, eq, inArray } from "drizzle-orm";
import { createZip, readZip } from "@raceiq/backend-core/archive/bounded-unzip";
import { db } from "@raceiq/db";
import { sessions, laps, sessionCaptureSplitJobs } from "@raceiq/db/schema";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { initServerGameAdapters } from "../../../src/games/init";
import { META_FRAME_BYTES, encodeSegmentContextEndFrame, encodeSegmentContextFrame, iterateSessionCaptureRecords, iterateSessionFrames } from "@raceiq/capture-formats/session/framing";
import { getServerGame } from "@raceiq/game-sdk/games/registry";
import { isIRacingSessionFrame } from "@raceiq/capture-formats/iracing/source-frame";
import { readIRacingFrames } from "@raceiq/capture-formats/iracing/dump";
import { importSessionFrames } from "@raceiq/backend-core/session-capture/import-pipeline";
import { getSessions } from "@raceiq/backend-core/db/session-queries";
import { getSessionResult } from "@raceiq/db/session-result-queries";
import { buildLapsZip, detectLapsZip, importLapsZip, type LapsZipManifest } from "../../../src/laps/archive";
import { importMotec } from "@raceiq/backend-core/motec/import";
import { parseRawLapFrames, parseSessionLapsBatched } from "@raceiq/backend-core/db/telemetry-replay-storage";
import { readRecordedTelemetry } from "@raceiq/game-servers/replay-packets";
import { reprocessSession } from "@raceiq/backend-core/session-capture/reprocess";
import { setCaptureFileFactoryForTest, type SessionCaptureSource } from "@raceiq/backend-core/session-capture/source-loader";
import { encodeLmuSparseFrame } from "@raceiq/capture-formats/session/lmu-sparse";
import { queryLapTelemetryBySemanticId } from "@raceiq/backend-core/telemetry/replay";
import { KNOWN_GAME_IDS, type GameId } from "@raceiq/shared/games/ids";
import { buildLd, buildLdx, syntheticStint } from "@raceiq/test-support/motec/ld";
import { getAllAcEvoCars } from "@raceiq/game-ac-evo-metadata/racing/cars/ac-evo";
import { registerDriverProfileLapNotifier } from "@raceiq/backend-core/driver-profile/lap-notifier";
import { initMotecTargets } from "../../../src/games/motec-init";
import { LMU_MAX_SOURCE_FRAME_SIZE } from "@raceiq/capture-formats/lmu/frame-header";
import { decodeLMUSourceFrame, encodeLMUSourceFrame } from "@raceiq/capture-formats/lmu/source-frame";
import { LMU_SHARED_MEMORY_SIZE, LMU_GAME_VERSION_OFFSET, LMU_SESSION_EVENT_OFFSET, LMU_TELEMETRY_HEADER_OFFSET, LMU_TELEMETRY_INFO_OFFSET, LMU_TELEMETRY, LMU_SCORING_INFO, LMU_SCORING_INFO_OFFSET, LMU_SCORING_VEHICLE, LMU_SCORING_VEHICLES_OFFSET } from "@raceiq/capture-formats/lmu/layout";
import type { LmuLiveContext } from "@raceiq/shared/telemetry/lmu";
import { stageIbtUpload, commitStagedIbt } from "../../../src/imports/iracing-ibt";
import { createRecording, drivenRows } from "@raceiq/game-iracing/test-support/games/iracing-ibt";
import { encodeLmuContext } from "@raceiq/shared/telemetry/lmu-context";
import { importSessionBin } from "@raceiq/backend-core/session-capture/import-capture";
import { readLmuOpponentCaptureFrames, indexLmuOpponentLaps } from "@raceiq/backend-core/lap-analysis/lmu-opponent-laps";
import { readLmuOpponentRetention } from "@raceiq/backend-core/session-capture/lmu-companion";
import { materializeRawFixture } from "@raceiq/test-support/data/materialize-recording-fixtures";
import { getPracticeReferenceLaps } from "@raceiq/backend-core/db/lap-read-queries";
import { getTrackLengthMeters } from "@raceiq/backend-core/tracks/info";
import { extractSavedMarkerLap, loadAllTimeBestMarkerLap, loadPinnedMarkerLap, loadPracticeMarkerLaps } from "@raceiq/backend-core/live-strategy/input-marker-tracker";
import { selectPracticeReferences } from "@raceiq/shared/racing/practice/reference";
initGameAdapters();
initServerGameAdapters();
initMotecTargets();
registerDriverProfileLapNotifier(() => {});

/** Complete laps from committed capture with valid raw windows. */
const MIN_FRAMES = 0;

const CAPTURE = "packages/test-fixtures/artifacts/sessions/fm-2023-2026-04-09T21-55-03-186Z.bin.gz";
const IRACING_CAPTURE = "packages/test-fixtures/artifacts/sessions/iracing-daytona-am-vantage-gt3-pit.bin.gz";
const GAME_CAPTURES: Record<Exclude<GameId, "gt7">, { capture: string; label: string }> = {
  "fm-2023": { capture: CAPTURE, label: "Forza Motorsport" },
  "f1-2025": { capture: "packages/test-fixtures/artifacts/sessions/f1-2025-2026-04-22T11-42-43-029Z.bin.gz", label: "F1 25" },
  acc: { capture: "packages/test-fixtures/artifacts/sessions/acc-2026-04-23T16-42-16-158Z.bin.gz", label: "Assetto Corsa Competizione" },
  "ac-evo": { capture: "packages/test-fixtures/artifacts/sessions/session-ac-evo-mid-2026-04-21T20-24-34-810Z.bin.gz", label: "Assetto Corsa Evo" },
  iracing: { capture: IRACING_CAPTURE, label: "iRacing" },
  ams2: { capture: "packages/test-fixtures/artifacts/sessions/ams2-time-trial.bin.gz", label: "Automobilista 2" },
  lmu: { capture: "packages/game-lmu/test/fixtures/sessions/lmu-real-opponents-2026-10-22.bin.gz", label: "Le Mans Ultimate" },
};
function captureSource(session: {
  rawFile: string | null;
  source: string | null;
  gameId: string;
  carId: string;
  trackId: string;
}): SessionCaptureSource {
  if (!session.rawFile) throw new Error("Session has no capture");
  return {
    rawFile: session.rawFile,
    source: session.source,
    gameId: session.gameId as GameId,
    carId: session.carId,
    trackId: session.trackId,
  };
}



describe("lap export → import round-trip (real capture)", () => {
  const createdSessions: number[] = [];
  const tmpFiles: string[] = [];
  const seededSessions: number[] = [];
  const seedImports = new Map<string, Promise<number[]>>();

  afterAll(async () => {
    if (!seededSessions.length) return;
    const captures = await db.select({ rawFile: sessions.rawFile }).from(sessions)
      .where(inArray(sessions.id, seededSessions)).all();
    await db.delete(laps).where(inArray(laps.sessionId, seededSessions)).run();
    await db.delete(sessions).where(inArray(sessions.id, seededSessions)).run();
    for (const { rawFile } of captures) if (rawFile) rmSync(rawFile, { force: true });
  });

  afterEach(async () => {
    if (createdSessions.length) {
      await db.delete(laps).where(inArray(laps.sessionId, createdSessions)).run();
      await db.delete(sessions).where(inArray(sessions.id, createdSessions)).run();
    }
    createdSessions.length = 0;
    for (const f of tmpFiles) rmSync(f, { force: true });
    tmpFiles.length = 0;
  });

  /**
   * Replay a committed capture. The replay runs the real pipeline, so the UDP
   * recorder writes its own .bin and the lap rows' raw offsets point into it —
   * exactly the state a live-recorded session is in. Do NOT repoint rawFile at
   * the source capture: the recorder's file is framed differently and the
   * offsets would no longer line up.
   *
   * A replay can produce several sessions (a race restart splits them), most of
   * which are junk — e.g. a 2-frame "incomplete lap (session ended)" stub. Pick
   * the session holding the real laps rather than assuming it is the first.
   *
   * Each distinct capture is imported once and shared: tests must not write to
   * the seeded session. Rows are read fresh on every call.
   */
  async function seedSession({
    capture = CAPTURE,
    gameId = "fm-2023",
    minimumLaps = 2,
    frameTimeStartMs,
  }: {
    capture?: string;
    gameId?: GameId;
    minimumLaps?: number;
    frameTimeStartMs?: number;
  } = {}) {
    const key = JSON.stringify([gameId, capture, frameTimeStartMs]);
    let seedImport = seedImports.get(key);
    if (!seedImport) {
      seedImport = importSeed(capture, gameId, frameTimeStartMs);
      seedImports.set(key, seedImport);
    }
    const sids = await seedImport;

    const all = await db.select().from(laps).where(inArray(laps.sessionId, sids)).all();
    const withCapture = all.filter((r) => r.rawByteOffset !== null && (r.rawFrameCount ?? 0) > MIN_FRAMES);
    expect(withCapture.length).toBeGreaterThan(0);

    const sessionCounts = new Map<number, number>();
    for (const row of withCapture) sessionCounts.set(row.sessionId, (sessionCounts.get(row.sessionId) ?? 0) + 1);
    const sid = [...sessionCounts.entries()].sort((a, b) => b[1] - a[1])[0]![0];
    expect(sessionCounts.get(sid)).toBeGreaterThanOrEqual(minimumLaps);
    if (gameId === "fm-2023") {
      expect(await getSessionResult(sid, gameId)).not.toBeNull();
    }
    return { sid, rows: withCapture.filter((r) => r.sessionId === sid) };
  }

  async function importSeed(capture: string, gameId: GameId, frameTimeStartMs: number | undefined): Promise<number[]> {
    const frames = gameId === "ams2"
      ? readAMS2DumpFrames(capture)
      : gameId === "iracing"
      ? readIRacingFrames(capture)
      : gameId === "lmu"
        ? [...iterateSessionCaptureRecords(Buffer.from(gunzipSync(await Bun.file(capture).arrayBuffer())))]
            .filter((record): record is Extract<typeof record, { kind: "frame" }> => record.kind === "frame")
            .map(({ frame }) => Buffer.from(frame))
        : iterateSessionFrames(
            Buffer.from(gunzipSync(await Bun.file(capture).arrayBuffer())),
          );
    const sourceFrames = frameTimeStartMs === undefined ? frames : (async function* () {
      let index = 0;
      for await (const frame of frames) {
        yield { frame, frameTimeMs: frameTimeStartMs + index * 10 + Math.floor(index / 100) * 5_000 };
        index++;
      }
    })();
    const res = await importSessionFrames(sourceFrames, gameId);
    expect(res.laps.length).toBeGreaterThan(0);

    const sids = [...new Set(res.laps.map((l) => l.sessionId))];
    seededSessions.push(...sids);
    return sids;
  }

  test("a lap exported from a real session imports back with the same lap time", async () => {
    const { rows } = await seedSession();
    const exported = rows[0];

    const { bytes: zip } = await buildLapsZip([exported.id]);
    const result = await importLapsZip(zip);

    expect(result.errors).toEqual([]);
    expect(result.imported).toBeGreaterThan(0);
    for (const l of result.laps) createdSessions.push(l.sessionId);

    const match = result.laps.find((l) => Math.abs(l.lapTime - exported.lapTime) < 0.001);
    expect(match).toBeDefined();
  }, 120000);

  test("iRacing single-lap bundle opening with parser context imports its lap", async () => {
    const { rows } = await seedSession({ capture: IRACING_CAPTURE, gameId: "iracing", minimumLaps: 1 });
    const exported = rows.at(-1)!;
    const { bytes: zip, manifest } = await buildLapsZip([exported.id]);
    const member = Buffer.from(gunzipSync(Buffer.from((await readZip(zip))[manifest.entries[0]!.file]!)));
    // Rebuild the /export-bin per-lap bundle shape: no boundary, previous-lap frames as leading context.
    const game = getServerGame("iracing");
    const parserState = game.createParserState?.() ?? null;
    const records = [...iterateSessionCaptureRecords(member)];
    const boundary = records.find((record) => record.kind === "segment-boundary")!;
    const lapStart = records.find((record) =>
      record.kind === "frame" && game.tryParse(record.frame, parserState)?.LapNumber === exported.lapNumber,
    )!;
    expect(lapStart.offset).toBeGreaterThan(boundary.endOffset);
    const bundle = Buffer.concat([
      member.subarray(0, boundary.offset),
      encodeSegmentContextFrame(),
      member.subarray(boundary.endOffset, lapStart.offset),
      encodeSegmentContextEndFrame(),
      member.subarray(lapStart.offset),
    ]);

    const result = await importSessionBin(bundle, "iracing");
    for (const lap of result.laps) createdSessions.push(lap.sessionId);
    expect(result.laps.map((lap) => [lap.lapNumber, lap.lapTime])).toEqual([[exported.lapNumber, exported.lapTime]]);
  }, 120000);
  test("IBT ZIP export and import retain original source bytes", async () => {
    const rows = drivenRows();
    const recording = createRecording("archive-source.ibt", [...rows, ...rows.slice(3).map(row => ({
      ...row, lap: row.lap! + 1, sessionTick: row.sessionTick + 3600, sessionTime: row.sessionTime + 60,
    }))]);
    try {
      const sourceBytes = readFileSync(recording.path);
      const staged = await stageIbtUpload(new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(sourceBytes);
          controller.close();
        },
      }), "archive-source.ibt", sourceBytes.byteLength);
      expect(staged.token).not.toBeNull();
      const imported = await commitStagedIbt(staged.token!);
      createdSessions.push(...new Set(imported.laps.map((lap) => lap.sessionId)));
      const session = await db.select({ rawFile: sessions.rawFile }).from(sessions)
        .where(eq(sessions.id, imported.laps[0]!.sessionId)).get();
      if (session?.rawFile) tmpFiles.push(session.rawFile);

      const lapIds = imported.laps.map(lap => lap.lapId);
      expect(lapIds.length).toBeGreaterThan(1);
      await expect(buildLapsZip(lapIds.slice(1))).rejects.toThrow("Select all laps");
      const exported = await buildLapsZip(lapIds);
      const members = await readZip(exported.bytes);
      const ibtName = Object.keys(members).find((name) => name.toLowerCase().endsWith(".ibt"));
      expect(ibtName).toBeDefined();
      expect(Buffer.from(members[ibtName!]!)).toEqual(sourceBytes);
      expect(await detectLapsZip(exported.bytes)).toMatchObject({ captureCount: 1, gameIds: ["iracing"] });


      const roundTrip = await importLapsZip(exported.bytes);
      expect(roundTrip.errors).toEqual([]);
      expect(roundTrip.imported).toBeGreaterThan(0);
      createdSessions.push(...new Set(roundTrip.laps.map((lap) => lap.sessionId)));
      for (const sessionId of new Set(roundTrip.laps.map((lap) => lap.sessionId))) {
        const row = await db.select({ rawFile: sessions.rawFile }).from(sessions)
          .where(eq(sessions.id, sessionId)).get();
        if (row?.rawFile) tmpFiles.push(row.rawFile);
      }
      const { rows: binRows } = await seedSession({ minimumLaps: 1 });
      const mixed = await buildLapsZip([...lapIds, binRows[0]!.id]);
      const mixedMembers = await readZip(mixed.bytes);
      mixedMembers["notes.txt"] = new TextEncoder().encode("not telemetry");
      const mixedBytes = await createZip(mixedMembers);
      expect((await detectLapsZip(mixedBytes)).captureCount).toBe(2);
      const mixedImport = await importLapsZip(mixedBytes);
      createdSessions.push(...new Set(mixedImport.laps.map((lap) => lap.sessionId)));
      for (const sessionId of new Set(mixedImport.laps.map((lap) => lap.sessionId))) {
        const row = await db.select({ rawFile: sessions.rawFile }).from(sessions)
          .where(eq(sessions.id, sessionId)).get();
        if (row?.rawFile) tmpFiles.push(row.rawFile);
      }
      expect(mixedImport.errors).toEqual([]);
      const restoredSessions = await db.select({ gameId: sessions.gameId }).from(sessions)
        .where(inArray(sessions.id, mixedImport.laps.map((lap) => lap.sessionId))).all();
      expect(restoredSessions.map((session) => session.gameId)).toEqual(expect.arrayContaining(["iracing", "fm-2023"]));
      await expect(importLapsZip(await createZip({
        ...mixedMembers, "orphan.opponents.bin.gz": new Uint8Array([1]),
      }))).rejects.toThrow("Archive contains an unassociated opponent companion");
      truncateSync(session!.rawFile!, LAPS_ZIP_LIMITS.maxEntryBytes + 1);
      await expect(buildLapsZip(lapIds)).rejects.toThrow("ZIP entry size limit");
    } finally {
      recording.cleanup();
    }
  }, 120000);

  test("AMS2 native invalid finish and pit timer clear preserve saved timing and replay", async () => {
    const capture = await materializeRawFixture("packages/test-fixtures/artifacts/sessions/ams2-invalid-finish-pit-timer-clear/fixture.json");
    const { rows } = await seedSession({ gameId: "ams2", capture, minimumLaps: 4 });
    expect(rows.map(row => row.lapTime.toFixed(3))).toEqual(["53.881", "53.682", "54.957", "52.909"]);
    expect(rows[2]).toMatchObject({ isValid: false, invalidReason: "game-invalidated" });
    const inlap = rows[3]!;
    expect(inlap).toMatchObject({ isValid: false, classification: "in_lap" });
    const original = await queryLapTelemetryBySemanticId(inlap.id, ["motion.speed"]);
    expect(original?.envelopes.length).toBeGreaterThan(100);
    const { bytes } = await buildLapsZip([inlap.id]);
    const result = await importLapsZip(bytes);
    createdSessions.push(...result.laps.map(lap => lap.sessionId));
    expect(result.errors).toEqual([]);
    expect(result.laps).toHaveLength(1);
    expect(result.laps[0]!.lapTime).toBeCloseTo(52.9088134765625, 5);
    expect((await queryLapTelemetryBySemanticId(result.laps[0]!.lapId, ["motion.speed"]))?.envelopes.length).toBe(original?.envelopes.length);
  }, 120000);

  test("AMS2 race cooldown has unavailable timing and survives capture and ZIP round-trip", async () => {
    const { sid, rows } = await seedSession({
      gameId: "ams2", capture: "packages/test-fixtures/artifacts/sessions/ams2-race-pit-stop.bin.gz", minimumLaps: 6,
    });
    const finish = rows.find(row => row.lapNumber === 5)!;
    const cooldown = rows.find(row => row.lapNumber === 6)!;
    expect(finish.lapTime.toFixed(3)).toBe("66.820");
    expect(cooldown).toMatchObject({ lapTime: 0, isValid: false, classification: "in_lap", sectorTimes: null });
    expect(cooldown.rawFrameCount).toBeGreaterThan(100);
    const summary = (await getSessions("ams2")).find(session => session.id === sid);
    expect(summary?.bestLapTime?.toFixed(3)).toBe("66.820");
    expect(summary?.lapCount).toBe(6);

    const original = await queryLapTelemetryBySemanticId(cooldown.id, ["motion.speed"]);
    expect(original?.envelopes.length).toBeGreaterThan(100);
    const { bytes, manifest } = await buildLapsZip([cooldown.id]);
    expect(manifest.entries[0]?.laps).toEqual([{ lapNumber: 6, lapTime: 0, isValid: false, sectorTimes: null }]);
    const imported = await importLapsZip(bytes);
    createdSessions.push(...imported.laps.map(lap => lap.sessionId));
    expect(imported.errors).toEqual([]);
    expect(imported.laps).toHaveLength(1);
    const importedRow = await db.select().from(laps).where(eq(laps.id, imported.laps[0]!.lapId)).get();
    expect(importedRow).toMatchObject({ lapTime: 0, isValid: false, classification: "in_lap", sectorTimes: null });
    expect((await queryLapTelemetryBySemanticId(importedRow!.id, ["motion.speed"]))?.envelopes.length).toBe(original?.envelopes.length);
  }, 120000);

  test("shared F1 archive becomes a separate local practice reference", async () => {
    const { sid, rows } = await seedSession({ capture: "packages/test-fixtures/artifacts/sessions/f1-2025-2026-04-09T21-34-10-190Z.bin.gz", gameId: "f1-2025", minimumLaps: 1 });
    const exported = rows.filter((lap) => lap.isValid && lap.classification === "pace").sort((a, b) => a.lapTime - b.lapTime)[0];
    expect(exported).toBeDefined();
    const source = await db.select().from(sessions).where(eq(sessions.id, sid)).get();
    const archive = await buildLapsZip([exported!.id]);
    const imported = await importLapsZip(archive.bytes, { ownership: "others" });
    expect(imported.errors).toEqual([]);
    expect(imported.laps).toHaveLength(1);
    createdSessions.push(imported.laps[0]!.sessionId);
    const importedSession = await db.select().from(sessions).where(eq(sessions.id, imported.laps[0]!.sessionId)).get();
    if (importedSession?.rawFile) tmpFiles.push(importedSession.rawFile);
    expect(importedSession?.ownership).toBe("others");
    const importedRow = await db.select().from(laps).where(eq(laps.id, imported.laps[0]!.lapId)).get();
    const packets = await parseRawLapFrames(captureSource(importedSession!), importedRow!.rawByteOffset!, importedRow!.rawFrameCount!);
    expect(packets.length).toBeGreaterThan(0);
    // This test does not start the background split worker; simulate its
    // completed queue after confirming the imported capture is readable.
    await db.delete(sessionCaptureSplitJobs).where(inArray(sessionCaptureSplitJobs.sessionId, [sid, importedSession!.id])).run();
    // Give the shared lap a faster stored time, so an ownership regression
    // would surface through both the reference catalog and the live loader.
    await db.update(laps).set({ lapTime: exported!.lapTime * 0.996 }).where(eq(laps.id, importedRow!.id)).run();
    const trackId = source!.trackId;
    const carId = source!.carId;
    const candidates = await getPracticeReferenceLaps("f1-2025", { trackId, carId });
    const catalog = selectPracticeReferences(candidates, "f1-2025", source!.trackId, source!.carId);
    expect(catalog.candidates.some((lap) => lap.sessionId === importedSession!.id && lap.ownership === "others")).toBe(true);
    expect(catalog.personalBest?.ownership).toBe("mine");
    expect(catalog.fastest?.id).toBe(importedRow!.id);
    const trackLength = getTrackLengthMeters("f1-2025", trackId);
    expect(trackLength).toBeGreaterThan(0);
    const identity = { gameId: "f1-2025", trackIdentity: trackId, carIdentity: carId } as const;
    const liveBest = await loadAllTimeBestMarkerLap(identity, trackLength!);
    expect(liveBest?.lapTimeS).toBe(catalog.personalBest?.lapTime);
    const livePractice = await loadPracticeMarkerLaps(identity, trackLength!);
    expect(livePractice["fastest-local"]?.lapTimeS).toBe(catalog.fastest?.lapTime);
    expect(livePractice["next-step"]?.lapTimeS).toBe(catalog.nextStep?.lapTime);
    const fallback = await extractSavedMarkerLap({
      candidates: [
        { id: Number.MAX_SAFE_INTEGER, lapTimeS: 80 },
        { id: importedRow!.id, lapTimeS: catalog.fastest!.lapTime },
      ],
      trackLengthM: trackLength!,
    });
    expect(fallback?.lapTimeS).toBe(catalog.fastest?.lapTime);

    expect((await loadPinnedMarkerLap(identity, trackLength!, importedRow!.id))?.lapTimeS).toBe(catalog.fastest?.lapTime);
    expect(await loadPinnedMarkerLap({ ...identity, carIdentity: "wrong-car" }, trackLength!, importedRow!.id)).toBeNull();
  }, 120000);

  for (const gameId of KNOWN_GAME_IDS) {
    if (gameId === "gt7") continue; // Only a packet fixture is available for GT7.
    const { capture, label } = GAME_CAPTURES[gameId];
    test(`${label} selected lap preserves source telemetry through export and import`, async () => {
      const { sid, rows } = await seedSession({
        capture, gameId, minimumLaps: 1,
        frameTimeStartMs: gameId === "fm-2023" ? 1_745_000_000_000 : undefined,
      });
      // Committed iRacing captures do not produce complete persisted sector times.
      // Keep their timing/telemetry coverage; other games require actual sector values.
      const exported = gameId === "iracing" ? rows.at(-1) : rows.findLast((lap) =>
        lap.sectorTimes !== null && lap.sectorTimes.length >= 2 &&
        lap.sectorTimes.every((time) => time > 0),
      );
      expect(exported).toBeDefined();
      if (!exported) throw new Error(`${label} fixture has no lap with complete sector times`);
      const sourceSession = await db.select().from(sessions).where(eq(sessions.id, sid)).get();
      expect(sourceSession?.captureFormatVersion).toBe(1);
      const sourcePackets = await parseRawLapFrames(
        captureSource(sourceSession!),
        exported.rawByteOffset!,
        exported.rawFrameCount!,
      );
      expect(sourcePackets.length).toBeGreaterThan(0);

      const { bytes: zip } = await buildLapsZip([exported.id]);
      const result = await importLapsZip(zip);
      expect(result.errors).toEqual([]);
      expect(result.laps).toHaveLength(1);
      const imported = result.laps[0]!;
      createdSessions.push(imported.sessionId);
      const importedSession = await db.select().from(sessions).where(eq(sessions.id, imported.sessionId)).get();
      expect(importedSession?.captureFormatVersion).toBe(1);
      expect(importedSession).toMatchObject({
        gameId: sourceSession!.gameId,
        carId: sourceSession!.carId,
        trackId: sourceSession!.trackId,
      });
      if (importedSession?.rawFile) tmpFiles.push(importedSession.rawFile);
      const importedRow = (await db.select().from(laps).where(eq(laps.sessionId, imported.sessionId)).all())
        .find((lap) => lap.lapNumber === exported.lapNumber);
      expect(importedRow).toBeDefined();
      const importedPackets = await parseRawLapFrames(
        captureSource(importedSession!),
        importedRow!.rawByteOffset!,
        importedRow!.rawFrameCount!,
      );

      expect(imported.lapNumber).toBe(exported.lapNumber);
      expect(imported.lapTime).toBe(exported.lapTime);
      expect(importedRow!.lapTime).toBe(exported.lapTime);
      expect(importedRow!.isValid).toBe(exported.isValid);
      expect(importedRow!.sectorTimes).toEqual(exported.sectorTimes);
      expect(importedPackets.length).toBe(sourcePackets.length);
      expect(importedPackets.map(({ TimestampMS: _timestamp, ...packet }) => packet))
        .toEqual(sourcePackets.map(({ TimestampMS: _timestamp, ...packet }) => packet));
      if (gameId === "fm-2023") {
        const reexported = await buildLapsZip([importedRow!.id]);
        const reexportFiles = await readZip(reexported.bytes);
        const captureBytes = reexportFiles[reexported.manifest.entries[0]!.file]!;
        const reexportFrames = [...iterateSessionCaptureRecords(gunzipSync(Buffer.from(captureBytes)))]
          .filter((record) => record.kind === "frame");
        expect(reexportFrames.length).toBeGreaterThan(importedRow!.rawFrameCount!);
      }
      if (gameId === "fm-2023") {
        expect(sourcePackets[0]?.extendedRaceIQ?.frameTimeMs).toBeDefined();
        expect(sourcePackets.some((packet, index) =>
          index > 0 && packet.extendedRaceIQ!.frameTimeMs! - sourcePackets[index - 1]!.extendedRaceIQ!.frameTimeMs! > 5_000,
        )).toBe(true);
        expect(importedPackets.map((packet) => packet.extendedRaceIQ?.frameTimeMs))
          .toEqual(sourcePackets.map((packet) => packet.extendedRaceIQ?.frameTimeMs));
        const replay = await queryLapTelemetryBySemanticId(importedRow!.id, ["motion.speed"]);
        expect(replay?.envelopes.map((envelope) => envelope.observedAt))
          .toEqual(importedPackets.map((packet) => ({ domain: "wall-clock", milliseconds: packet.extendedRaceIQ!.frameTimeMs! })));
      }
    }, 120000);

    test(`${label} selected laps preserve telemetry and metadata in one imported session`, async () => {
      const { sid, rows } = await seedSession({ capture, gameId, minimumLaps: 2 });
      const ordered = rows.filter((lap) => lap.invalidReason !== "incomplete")
        .toSorted((a, b) => a.lapNumber - b.lapNumber);
      expect(ordered.length).toBeGreaterThanOrEqual(2);
      const selected = [ordered[0]!, ordered.at(-1)!];
      const sourceSession = await db.select().from(sessions).where(eq(sessions.id, sid)).get();
      const { bytes } = await buildLapsZip(selected.map((lap) => lap.id));
      const result = await importLapsZip(bytes);
      result.laps.forEach((lap) => createdSessions.push(lap.sessionId));
      expect(result.errors).toEqual([]);
      expect(result.laps).toHaveLength(selected.length);
      expect(new Set(result.laps.map((lap) => lap.sessionId)).size).toBe(1);
      const importedSid = result.laps[0]!.sessionId;
      const importedSession = await db.select().from(sessions).where(eq(sessions.id, importedSid)).get();
      if (importedSession?.rawFile) tmpFiles.push(importedSession.rawFile);
      expect(importedSession).toMatchObject({
        gameId: sourceSession!.gameId,
        carId: sourceSession!.carId,
        trackId: sourceSession!.trackId,
      });
      const importedRows = await db.select().from(laps).where(eq(laps.sessionId, importedSid)).all();
      expect(importedRows.map((lap) => lap.lapNumber).sort((a, b) => a - b))
        .toEqual(selected.map((lap) => lap.lapNumber));
      for (const sourceLap of selected) {
        const importedLap = importedRows.find((lap) => lap.lapNumber === sourceLap.lapNumber)!;
        expect(importedLap).toMatchObject({
          lapTime: sourceLap.lapTime,
          sectorTimes: sourceLap.sectorTimes,
          isValid: sourceLap.isValid,
        });
        const sourcePackets = await parseRawLapFrames(
          captureSource(sourceSession!), sourceLap.rawByteOffset!, sourceLap.rawFrameCount!,
        );
        const importedPackets = await parseRawLapFrames(
          captureSource(importedSession!), importedLap.rawByteOffset!, importedLap.rawFrameCount!,
        );
        expect(sourcePackets.length).toBeGreaterThan(0);
        expect(importedPackets.map(({ TimestampMS: _timestamp, ...packet }) => packet))
          .toEqual(sourcePackets.map(({ TimestampMS: _timestamp, ...packet }) => packet));
      }
    }, 120000);

  }
  test("mixed BIN and MoTeC selection keeps BIN sliced and MoTeC whole-session", async () => {
    const { rows: binRows } = await seedSession({ minimumLaps: 1 });
    const { spec, beacons } = syntheticStint({ laps: 3, lapSeconds: 120, hz: 60 });
    const ldBytes = buildLd(spec);
    const ldxBytes = Buffer.from(buildLdx(beacons));
    const motecImport = await importMotec(ldBytes, ldxBytes, {
      gameId: "ac-evo", carId: getAllAcEvoCars()[0]!.id, trackId: '["Brands Hatch","GP"]',
    });
    const motecSessionId = motecImport.laps[0]!.sessionId;
    createdSessions.push(motecSessionId);
    const motecSession = await db.select().from(sessions).where(eq(sessions.id, motecSessionId)).get();
    if (motecSession?.rawFile) tmpFiles.push(motecSession.rawFile);
    const motecRows = await db.select().from(laps).where(eq(laps.sessionId, motecSessionId)).all();
    const { bytes, manifest } = await buildLapsZip([binRows[0]!.id, motecRows[0]!.id]);

    expect(manifest.entries).toHaveLength(2);
    expect(manifest.entries.map((entry) => entry.file)).toEqual(expect.arrayContaining([
      expect.stringMatching(/\.bin\.gz$/),
      expect.stringMatching(/\.motec\.zip$/),
    ]));
    expect(manifest.entries.find((entry) => entry.file.endsWith(".bin.gz"))!.laps).toHaveLength(1);
    expect(manifest.entries.find((entry) => entry.file.endsWith(".motec.zip"))!.laps).toHaveLength(motecRows.length);
    const member = manifest.entries.find((entry) => entry.file.endsWith(".motec.zip"))!.file;
    const exportedSource = (await readZip(bytes))[member]!;
    expect(Buffer.from(exportedSource)).toEqual(readFileSync(motecSession!.rawFile!));
    const sourceFiles = Object.values(await readZip(exportedSource));
    expect(sourceFiles.map((file) => Buffer.from(file))).toEqual(expect.arrayContaining([ldBytes, ldxBytes]));

    const result = await importLapsZip(bytes);
    expect(result.errors).toEqual([]);
    expect(result.skipped).toBe(0);
    expect(result.imported).toBe(1 + motecRows.length);
    result.laps.forEach((lap) => createdSessions.push(lap.sessionId));
    const importedSession = await db.select().from(sessions).where(and(
      eq(sessions.gameId, "ac-evo"), inArray(sessions.id, result.laps.map((lap) => lap.sessionId)),
    )).get();
    tmpFiles.push(importedSession!.rawFile!);
    expect(Object.values(await readZip(readFileSync(importedSession!.rawFile!))).map((file) => Buffer.from(file)))
      .toEqual(expect.arrayContaining([ldBytes, ldxBytes]));
  }, 120_000);

  test("MoTeC ZIP assignment repairs missing identities without rewriting source content", async () => {
    const { spec, beacons } = syntheticStint({ laps: 2, lapSeconds: 120, hz: 60 });
    const ldBytes = buildLd(spec);
    const ldxBytes = Buffer.from(buildLdx(beacons));
    const member = "ac-evo-session42.motec.zip";
    const sourceBytes = await createZip({ "source.ld": ldBytes, "source.ldx": ldxBytes });
    const manifestBytes = Buffer.from(JSON.stringify({
      version: 4, entries: [{ file: member, gameId: "ac-evo", laps: [] }],
    }));
    const bytes = await createZip({ [member]: sourceBytes, "manifest.json": manifestBytes });
    const rejected = await importLapsZip(bytes);
    expect(rejected.imported).toBe(0);
    expect(rejected.errors).toEqual([`${member}: MoTeC car and track must resolve in current game catalogs`]);
    const identity = { carId: getAllAcEvoCars()[0]!.id, trackId: '["Brands Hatch","GP"]' };
    const result = await importLapsZip(bytes, { identityOverrides: { [member]: identity } });
    expect(result.errors).toEqual([]);
    result.laps.forEach((lap) => createdSessions.push(lap.sessionId));
    const saved = await db.select().from(sessions).where(eq(sessions.id, result.laps[0]!.sessionId)).get();
    tmpFiles.push(saved!.rawFile!);
    expect({ carId: saved!.carId, trackId: saved!.trackId }).toEqual(identity);
    expect(Object.values(await readZip(readFileSync(saved!.rawFile!))).map((file) => Buffer.from(file)))
      .toEqual(expect.arrayContaining([ldBytes, ldxBytes]));
    const untouched = await readZip(bytes);
    expect(Buffer.from(untouched[member]!)).toEqual(Buffer.from(sourceBytes));
    expect(Buffer.from(untouched["manifest.json"]!)).toEqual(manifestBytes);
  });

  test("first and last selected laps round-trip as compact segments", async () => {
    const { sid, rows } = await seedSession();
    const exportable = rows.sort((a, b) => a.lapNumber - b.lapNumber);
    expect(exportable.length).toBeGreaterThanOrEqual(2);
    const [first, last] = exportable;
    const { bytes: zip, manifest } = await buildLapsZip([first.id, last.id]);
    expect(manifest.version).toBe(4);
    expect(manifest.entries).toHaveLength(1);
    expect(manifest.entries[0]?.laps.map((l) => l.lapNumber)).toEqual([first.lapNumber, last.lapNumber]);
    expect(manifest.entries[0]?.laps.map((l) => l.lapTime)).toEqual([first.lapTime, last.lapTime]);
    const result = await importLapsZip(zip);
    expect(result.errors).toEqual([]);
    expect(result.laps).toHaveLength(2);
    result.laps.forEach((l) => createdSessions.push(l.sessionId));
    expect(new Set(result.laps.map((l) => l.sessionId)).size).toBe(1);
    expect(result.laps.map((l) => l.lapNumber).sort((a, b) => a - b)).toEqual([first.lapNumber, last.lapNumber]);
    const importedSid = result.laps[0]!.sessionId;
    const importedRows = await db.select().from(laps).where(eq(laps.sessionId, importedSid)).all();
    expect(importedRows).toHaveLength(2);
    expect(importedRows.every((l) => l.lapNumber === first.lapNumber || l.lapNumber === last.lapNumber)).toBe(true);
    const importedSession = await db.select().from(sessions).where(eq(sessions.id, importedSid)).get();
    const rawFile = importedSession!.rawFile!;
    const raw = readFileSync(rawFile);
    expect([...iterateSessionCaptureRecords(raw)].filter((r) => r.kind === "segment-boundary")).toHaveLength(1);
    const sourceSession = await db.select().from(sessions).where(eq(sessions.id, sid)).get();
    expect(raw.length).toBeLessThan(readFileSync(sourceSession!.rawFile!).length);
    expect(readRecordedTelemetry("fm-2023", rawFile).packets.length).toBeGreaterThan(0);
    const metas = importedRows.map((l) => ({ id: l.id, rawByteOffset: l.rawByteOffset!, rawFrameCount: l.rawFrameCount! }));
    const batch = await parseSessionLapsBatched(captureSource(importedSession!), metas);
    for (const meta of metas) {
      const individual = await parseRawLapFrames(captureSource(importedSession!), meta.rawByteOffset, meta.rawFrameCount);
      expect(individual.length).toBeGreaterThan(0);
      expect(batch.get(meta.id)).toEqual(individual);
    }
    await reprocessSession(importedSid);
    expect(await db.select().from(laps).where(eq(laps.sessionId, importedSid)).all()).toHaveLength(2);
  }, 120000);

  test("non-contiguous iRacing laps preserve source telemetry through export, import, replay, and reprocess", async () => {
    const { sid, rows } = await seedSession({
      capture: IRACING_CAPTURE,
      gameId: "iracing",
      minimumLaps: 4,
    });
    const exportable = rows.sort((a, b) => a.lapNumber - b.lapNumber);
    const selected = [exportable[0]!, exportable.at(-1)!];
    const selectedNumbers = selected.map((lap) => lap.lapNumber);
    const omittedNumbers = exportable.slice(1, -1).map((lap) => lap.lapNumber);
    expect(omittedNumbers.length).toBeGreaterThan(0);

    const { bytes: zip, manifest } = await buildLapsZip(selected.map((lap) => lap.id));
    expect(manifest.entries[0]?.laps.map((lap) => lap.lapNumber)).toEqual(selectedNumbers);

    const archived = await readZip(zip);
    const exportedCapture = Buffer.from(gunzipSync(archived[manifest.entries[0]!.file]!));
    const records = [...iterateSessionCaptureRecords(exportedCapture)];
    const boundaryIndexes = records.flatMap((record, index) =>
      record.kind === "segment-boundary" ? [index] : [],
    );
    expect(boundaryIndexes).toHaveLength(2);
    for (const boundaryIndex of boundaryIndexes) {
      const record = records[boundaryIndex + 1];
      expect(record?.kind === "frame" && isIRacingSessionFrame(record.frame)).toBe(true);
    }

    const result = await importLapsZip(zip);
    expect(result.errors).toEqual([]);
    expect(result.laps.map((lap) => lap.lapNumber).sort((a, b) => a - b)).toEqual(selectedNumbers);
    expect(result.laps.some((lap) => omittedNumbers.includes(lap.lapNumber))).toBe(false);
    expect(new Set(result.laps.map((lap) => lap.sessionId)).size).toBe(1);
    result.laps.forEach((lap) => createdSessions.push(lap.sessionId));

    const importedSid = result.laps[0]!.sessionId;
    const importedSession = await db.select().from(sessions).where(eq(sessions.id, importedSid)).get();
    const sourceSession = await db.select().from(sessions).where(eq(sessions.id, sid)).get();
    const importedRawFile = importedSession!.rawFile!;
    const sourceRawFile = sourceSession!.rawFile!;
    tmpFiles.push(importedRawFile);
    const importedRows = await db.select().from(laps).where(eq(laps.sessionId, importedSid)).all();

    for (const sourceLap of selected) {
      const importedLap = importedRows.find((lap) => lap.lapNumber === sourceLap.lapNumber)!;
      const sourcePackets = await parseRawLapFrames(
        captureSource(sourceSession!),
        sourceLap.rawByteOffset!,
        sourceLap.rawFrameCount!,
      );
      const importedPackets = await parseRawLapFrames(
        captureSource(importedSession!),
        importedLap.rawByteOffset!,
        importedLap.rawFrameCount!,
      );
      expect(importedPackets).toEqual(sourcePackets);
      expect((await queryLapTelemetryBySemanticId(importedLap.id, ["motion.speed"]))?.envelopes.length).toBeGreaterThan(0);
    }

    const batchMetas = importedRows.map((lap) => ({
      id: lap.id,
      rawByteOffset: lap.rawByteOffset!,
      rawFrameCount: lap.rawFrameCount!,
    }));
    const batch = await parseSessionLapsBatched(captureSource(importedSession!), batchMetas);
    for (const meta of batchMetas) {
      const individual = await parseRawLapFrames(
        captureSource(importedSession!),
        meta.rawByteOffset,
        meta.rawFrameCount,
      );
      expect(batch.get(meta.id)).toEqual(individual);
    }

    const streamedReprocess = async () => {
      setCaptureFileFactoryForTest((path) => {
        const file = Bun.file(path);
        return {
          size: file.size,
          lastModified: file.lastModified,
          slice: (start, end) => file.slice(start, end),
          stream: () => file.stream(),
          arrayBuffer: () => { throw new Error("Reprocessing must stream captures"); },
        };
      });
      try {
        return await reprocessSession(importedSid);
      } finally {
        setCaptureFileFactoryForTest(null);
      }
    };
    const staleLap = importedRows[0]!;
    const originalTime = staleLap.lapTime;
    await db.update(laps).set({ lapTime: 1 }).where(eq(laps.id, staleLap.id)).run();
    await db.update(sessions).set({ lapDetectorVersion: "stale" }).where(eq(sessions.id, importedSid)).run();
    const reprocessResult = await streamedReprocess();
    const reprocessed = await db.select().from(laps).where(eq(laps.sessionId, importedSid)).all();
    expect(reprocessResult.lapsDetected).toBe(selectedNumbers.length);
    expect(reprocessed.map((lap) => lap.lapNumber).sort((a, b) => a - b)).toEqual(selectedNumbers);
    expect(reprocessed.find((lap) => lap.id === staleLap.id)?.lapTime).toBe(originalTime);
    expect((await db.select().from(sessions).where(eq(sessions.id, importedSid)).get())?.lapDetectorVersion).not.toBe("stale");
    await db.update(laps).set({ lapNumber: 999, notes: "keep this lap", isFavorite: true })
      .where(eq(laps.id, staleLap.id)).run();
    await streamedReprocess();
    const restored = await db.select().from(laps).where(eq(laps.sessionId, importedSid)).all();
    expect(restored.map((lap) => lap.lapNumber).sort((a, b) => a - b)).toEqual(selectedNumbers);
    expect(restored.find((lap) => lap.rawByteOffset === staleLap.rawByteOffset))
      .toMatchObject({ lapNumber: staleLap.lapNumber, notes: "keep this lap", isFavorite: true });
  }, 120000);

  test("imports legacy v2 manifest for a single segment", async () => {
    const { rows } = await seedSession();
    const { bytes: zip } = await buildLapsZip([rows[0]!.id]);
    const entries = await readZip(zip);
    const manifest = JSON.parse(new TextDecoder().decode(entries["manifest.json"])) as LapsZipManifest;
    const memberName = manifest.entries[0]!.file;
    const capture = Buffer.from(gunzipSync(entries[memberName]!));
    const firstFrame = [...iterateSessionCaptureRecords(capture)].find(
      (record) => record.kind === "frame",
    );
    expect(firstFrame).toBeDefined();
    entries[memberName] = gzipSync(
      Buffer.concat([
        capture.subarray(0, META_FRAME_BYTES),
        capture.subarray(firstFrame!.offset),
      ]),
    );
    manifest.version = 2;
    const legacyZip = await createZip({ ...entries, "manifest.json": new TextEncoder().encode(JSON.stringify(manifest)) });
    const result = await importLapsZip(legacyZip);
    expect(result.errors).toEqual([]);
    expect(result.laps.some((l) => Math.abs(l.lapTime - rows[0]!.lapTime) < 0.001)).toBe(true);
    for (const l of result.laps) createdSessions.push(l.sessionId);
  }, 120000);

  for (const [label, tampered] of [
    ["an empty sectorTimes array", (_lapTime: number) => [] as number[]],
    ["sectorTimes that do not add up to the lap time", (lapTime: number) => [lapTime, lapTime]],
  ] as const) {
    test(`${label} in the manifest keeps the detected sector times`, async () => {
      const { rows } = await seedSession();
      const exported = rows.findLast((lap) =>
        lap.sectorTimes !== null && lap.sectorTimes.length >= 2 && lap.sectorTimes.every((time) => time > 0));
      if (!exported) throw new Error("fixture has no lap with complete sector times");
      const { bytes: zip } = await buildLapsZip([exported.id]);
      const entries = await readZip(zip);
      const manifest = JSON.parse(new TextDecoder().decode(entries["manifest.json"])) as LapsZipManifest;
      for (const lap of manifest.entries[0]!.laps) lap.sectorTimes = tampered(lap.lapTime);
      const tamperedZip = await createZip({ ...entries, "manifest.json": new TextEncoder().encode(JSON.stringify(manifest)) });
      const result = await importLapsZip(tamperedZip);
      expect(result.errors).toEqual([]);
      for (const lap of result.laps) createdSessions.push(lap.sessionId);
      const imported = result.laps.find((lap) => lap.lapNumber === exported.lapNumber)!;
      const importedRows = await db.select().from(laps).where(eq(laps.sessionId, imported.sessionId)).all();
      const importedRow = importedRows.find((lap) => lap.lapNumber === exported.lapNumber);
      expect(importedRow!.sectorTimes).toEqual(exported.sectorTimes);
    }, 120000);
  }

  test("a corrupt capture member does not prevent importing later valid members", async () => {
    const { rows } = await seedSession({ minimumLaps: 1 });
    const exported = rows[0]!;
    const { bytes } = await buildLapsZip([exported.id]);
    const result = await importLapsZip(await createZip({
      "fm-2023-corrupt.bin.gz": new Uint8Array([0x1f, 0x8b, 0x08]),
      ...await readZip(bytes),
    }));
    result.laps.forEach((lap) => createdSessions.push(lap.sessionId));

    expect(result.skipped).toBe(1);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]).toStartWith("fm-2023-corrupt.bin.gz:");
    expect(result.laps.map(({ lapNumber, lapTime, isValid }) => ({ lapNumber, lapTime, isValid })))
      .toEqual([{ lapNumber: exported.lapNumber, lapTime: exported.lapTime, isValid: exported.isValid }]);
  }, 120000);


  test("a whole session round-trips every lap that has a raw capture", async () => {
    const { rows } = await seedSession();
    const exportable = rows;
    expect(exportable.length).toBeGreaterThan(1);

    const { bytes: zip } = await buildLapsZip(exportable.map((r) => r.id));
    const result = await importLapsZip(zip);
    for (const l of result.laps) createdSessions.push(l.sessionId);

    expect(result.errors).toEqual([]);
    const got = result.laps.map((l) => Math.round(l.lapTime * 1000)).sort((a, b) => a - b);
    const want = exportable.map((r) => Math.round(r.lapTime * 1000)).sort((a, b) => a - b);
    expect(got).toEqual(want);
    const importedRows = await db.select().from(laps).where(inArray(laps.id, result.laps.map((l) => l.lapId))).all();
    expect(importedRows).toHaveLength(result.laps.length);
    expect(importedRows.every((l) => l.rawFrameCount !== null && l.rawFrameCount > 0)).toBe(true);
    expect(importedRows.map((l) => l.isValid).sort()).toEqual(exportable.map((l) => l.isValid).sort());
  }, 120000);
});
