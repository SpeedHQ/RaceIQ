import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { db } from "@raceiq/db";
import { gzipSync, gunzipSync } from "node:zlib";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { eq, inArray } from "drizzle-orm";
import { createZip, readZip } from "@raceiq/backend-core/archive/bounded-unzip";
import { sessions, laps } from "@raceiq/db/schema";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { initServerGameAdapters } from "@raceiq/backend/test-support/games";
import { fixtureFrames } from "@raceiq/backend/test-support/fixture-frames";
import { importSessionFrames } from "@raceiq/backend-core/session-capture/import-pipeline";
import { getLapReplaySource, parseRawLapFrames } from "@raceiq/backend-core/db/telemetry-replay-storage";
import { queryLapTelemetryBySemanticId } from "@raceiq/backend-core/telemetry/replay";
import { buildLapsZip, importLapsZip } from "@raceiq/backend/test-support/lap-archive";
import { LMU_MAX_SOURCE_FRAME_SIZE } from "@raceiq/capture-formats/lmu/frame-header";
import { decodeLMUSourceFrame, encodeLMUSourceFrame, encodeLMUScoringSourceFrame } from "@raceiq/capture-formats/lmu/source-frame";
import { decodeLmuSparseFrame, encodeLmuSparseFrame, isLmuSparseFrame } from "@raceiq/capture-formats/session/lmu-sparse";
import { LMU_SHARED_MEMORY_SIZE, LMU_GAME_VERSION_OFFSET, LMU_SESSION_EVENT_OFFSET, LMU_TELEMETRY_HEADER_OFFSET, LMU_TELEMETRY_INFO_OFFSET, LMU_TELEMETRY, LMU_SCORING_INFO, LMU_SCORING_INFO_OFFSET, LMU_SCORING_VEHICLE, LMU_SCORING_VEHICLES_OFFSET } from "@raceiq/capture-formats/lmu/layout";
import type { LmuLiveContext } from "@raceiq/shared/telemetry/lmu";
import { encodeLmuContext, encodeLmuResolvedValue } from "@raceiq/shared/telemetry/lmu-context";
import { importSessionBin } from "@raceiq/backend-core/session-capture/import-capture";
import { makeLmuOpponentCapture } from "@raceiq/game-lmu/test-support/opponents";
import { loadSettings, saveSettings } from "@raceiq/runtime-config/settings";
import { getLmuOpponentLapForExport, readLmuOpponentCaptureFrames, indexLmuOpponentLaps } from "@raceiq/backend-core/lap-analysis/lmu-opponent-laps";
import { readLmuOpponentRetention } from "@raceiq/backend-core/session-capture/lmu-companion";
import { getLmuOpponentIndexStatus, reconcileLmuOpponentIndexes } from "@raceiq/backend-core/session-capture/lmu-opponent-index-runtime";
import { registerDriverProfileLapNotifier } from "@raceiq/backend-core/driver-profile/lap-notifier";
import { replayRoutes } from "@raceiq/lap-replay/server";
import { lapWorkerJobs } from "@raceiq/lap-replay/server/lap-worker-jobs";
import { runWorkerJobsInline } from "@raceiq/worker-pool/client";
import { decodeSemanticLapTelemetry, SEMANTIC_REPLAY_MEDIA_TYPE } from "@raceiq/lap-replay-contracts";
import { buildLmuOpponentSemanticFrames } from "@raceiq/lap-replay/test-support/opponents";
import type { OpponentLapSummary, OpponentSessionSummary } from "@raceiq/shared/racing/sessions/opponent-laps";
import { iterateSessionCaptureRecords } from "@raceiq/capture-formats/session/framing";
import { resolveLapCaptureArtifact } from "@raceiq/backend-core/session-capture/source-loader";
import { buildLmuOpponentIndex, describeLmuOpponentSource, loadLmuOpponentInterval, readLmuOpponentIndex } from "@raceiq/backend-core/lap-analysis/lmu-opponent-index";
import { createHash } from "node:crypto";

initGameAdapters();
initServerGameAdapters();
beforeAll(() => runWorkerJobsInline(lapWorkerJobs));
afterAll(() => runWorkerJobsInline(null));
registerDriverProfileLapNotifier(() => {});

describe("LMU lap export/import round-trip", () => {
  const createdSessions: number[] = [];
  const tmpFiles: string[] = [];
  afterEach(async () => {
    if (createdSessions.length) {
      await db.delete(laps).where(inArray(laps.sessionId, createdSessions)).run();
      await db.delete(sessions).where(inArray(sessions.id, createdSessions)).run();
    }
    createdSessions.length = 0;
    for (const file of tmpFiles) rmSync(file, { force: true });
    tmpFiles.length = 0;
  });

  test("finalized legacy LMU native sources remain indexable after strict full-source scans", async () => {
    const root = mkdtempSync(join(tmpdir(), "raceiq-lmu-legacy-index-"));
    const sources = [
      ["legacy.bin.gz", makeLmuOpponentCapture({ durationSeconds: 25 })],
      ["legacy.bin", gunzipSync(makeLmuOpponentCapture({ durationSeconds: 25 }))],
    ] as const;
    try {
      for (const [file, contents] of sources) {
        const rawFile = join(root, file);
        writeFileSync(rawFile, contents);
        const source = {
          rawFile, source: null, gameId: "lmu" as const, carId: "legacy", trackId: "legacy",
          captureFormatVersion: 1,
        };
        const identity = await describeLmuOpponentSource(source);
        const result = await buildLmuOpponentIndex({
          source, ...identity, playerLapFacts: [], indexRoot: join(root, `${file}.index`),
          admission: async () => true, publish: async () => true,
        });
        expect(result.published).toBe(true);
        expect(result.stats.sourceFramesScanned).toBeGreaterThan(0);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 120_000);

  test("a build that cannot write its lap files publishes nothing and leaves the source alone", async () => {
    const root = mkdtempSync(join(tmpdir(), "raceiq-lmu-failed-lap-files-"));
    const rawFile = join(root, "legacy.bin");
    const contents = gunzipSync(makeLmuOpponentCapture({ durationSeconds: 25 }));
    const indexRoot = join(root, "legacy.index");
    let blocked = false;
    let published = false;
    try {
      writeFileSync(rawFile, contents);
      const source = { rawFile, source: null, gameId: "lmu" as const, carId: "legacy", trackId: "legacy", captureFormatVersion: 1 };
      const identity = await describeLmuOpponentSource(source);
      await expect(buildLmuOpponentIndex({
        source, ...identity, indexRoot,
        playerLapFacts: {
          observe() {
            if (!blocked) {
              const staging = readdirSync(indexRoot).find((name) => name.startsWith(".staging-"))!;
              for (let lap = 0; lap < 8; lap++) writeFileSync(join(indexRoot, staging, "laps", `${String(lap).padStart(8, "0")}.bin`), "occupied");
              blocked = true;
            }
            return [];
          },
          facts: () => [],
        },
        admission: async () => true,
        publish: async () => {
          published = true;
          return true;
        },
      })).rejects.toMatchObject({ code: "EEXIST" });
      expect(blocked).toBe(true);
      expect(published).toBe(false);
      expect(readdirSync(indexRoot)).toEqual([]);
      expect(readFileSync(rawFile)).toEqual(contents);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 60_000);

  test("compact replay preserves every 100 Hz native sample and leaves split capture bytes unchanged", async () => {
    const imported = await importSessionBin(makeLmuOpponentCapture({ frequencyHz: 100, durationSeconds: 25 }), "lmu", { notifyDriverProfile: false });
    createdSessions.push(...new Set(imported.laps.map((lap) => lap.sessionId)));
    await reconcileLmuOpponentIndexes({ awaitPreparation: true });
    const player = imported.laps.find((lap) => lap.lapNumber === 2)!;
    const session = (await db.select().from(sessions).where(eq(sessions.id, player.sessionId)).get())!;
    const row = (await db.select().from(laps).where(eq(laps.id, player.lapId)).get())!;
    const artifact = await resolveLapCaptureArtifact(session.captureManifestFile!, row.captureChunkId!, row.id);
    const before = createHash("sha256").update(await Bun.file(artifact.path).bytes()).digest("hex");
    const expandedResponse = await replayRoutes.request(`/api/laps/${row.id}/semantic-telemetry`, { headers: { "X-Game-Id": "lmu" } });
    expect(expandedResponse.status, expandedResponse.ok ? undefined : await expandedResponse.clone().text()).toBe(200);
    const expanded = decodeSemanticLapTelemetry(await expandedResponse.json());
    const compactResponse = await replayRoutes.request(`/api/laps/${row.id}/semantic-telemetry`, {
      headers: { "X-Game-Id": "lmu", Accept: SEMANTIC_REPLAY_MEDIA_TYPE },
    });
    expect(compactResponse.status).toBe(200);
    expect(compactResponse.headers.get("Content-Type")).toContain(SEMANTIC_REPLAY_MEDIA_TYPE);
    const decoded = decodeSemanticLapTelemetry(await compactResponse.json());
    expect(decoded).toEqual(expanded);
    expect(decoded.envelopes.length).toBe(row.rawFrameCount!);
    for (let index = 1; index < decoded.envelopes.length; index++) {
      expect(decoded.envelopes[index]!.observedAt.milliseconds - decoded.envelopes[index - 1]!.observedAt.milliseconds).toBe(10);
    }
    expect(createHash("sha256").update(await Bun.file(artifact.path).bytes()).digest("hex")).toBe(before);
  }, 120_000);

  test("retained LMU ordinary and selected opponent exports preserve exact companion-backed intervals", async () => {
    const sourceImport = await importSessionBin(makeLmuOpponentCapture(), "lmu", { notifyDriverProfile: false });
    const sessionIds = [...new Set(sourceImport.laps.map((lap) => lap.sessionId))];
    createdSessions.push(...sessionIds);
    await reconcileLmuOpponentIndexes({ awaitPreparation: true });
    const player = sourceImport.laps.find((lap) => lap.lapNumber === 3)!;
    expect(player).toBeDefined();
    const session = await db.select().from(sessions).where(eq(sessions.id, player.sessionId)).get();
    expect(session?.rawFile).toBeTruthy();
    const source = { rawFile: session!.captureManifestFile ?? session!.rawFile!, source: session!.source, gameId: "lmu" as const, carId: session!.carId ?? "", trackId: session!.trackId ?? "" };
    const retention = await readLmuOpponentRetention(source.rawFile);
    const frames = await readLmuOpponentCaptureFrames(source, retention.sourceRevision);
    const opponent = indexLmuOpponentLaps(frames).find((interval) => interval.lapNumber === 2 && interval.coverage === "complete")!;
    expect(opponent).toBeDefined();
    await reconcileLmuOpponentIndexes({ awaitPreparation: true });
    const exportedOpponent = await getLmuOpponentLapForExport(player.lapId, opponent.opponentLapId, retention.sourceRevision);
    const exportedFrames = exportedOpponent.interval.frames;
    const exportedSequences = exportedFrames.map((frame) => frame.captureSequence);
    const selectedSequences = opponent.frames.map((frame) => frame.captureSequence);
    expect(exportedSequences.slice(-selectedSequences.length)).toEqual(selectedSequences);
    expect(exportedSequences.length - selectedSequences.length).toBeLessThanOrEqual(1);
    expect(new Set(exportedFrames.map((frame) => `${frame.sessionKey}:${frame.captureSequence}`)).size).toBe(exportedFrames.length);
    expect(exportedFrames.every((frame, index) => index === 0 || exportedFrames[index - 1]!.frameTime <= frame.frameTime)).toBe(true);
    expect(exportedOpponent.interval.frames.every((frame) => frame.sourceFrame !== undefined)).toBe(true);
    expect(exportedOpponent.interval.frames.length).toBeLessThan(frames.length);
    const sourceCatalogResponse = await replayRoutes.request(`/api/laps/${player.lapId}/opponent-laps`, { headers: { "X-Game-Id": "lmu" } });
    expect(sourceCatalogResponse.status).toBe(200);
    const sourceCatalog = await sourceCatalogResponse.json() as {
      indexState: string;
      sessions: OpponentSessionSummary[];
      laps: OpponentLapSummary[];
    };
    expect(sourceCatalog.indexState).toBe("ready");
    const ordinary = await buildLapsZip([player.lapId]);
    expect(ordinary.manifest.entries.some((entry) => entry.opponentCompanionFile)).toBe(true);
    const ordinaryImport = await importLapsZip(ordinary.bytes);
    await reconcileLmuOpponentIndexes({ awaitPreparation: true });
    const ordinaryRows = await db.select().from(laps).where(eq(laps.sessionId, ordinaryImport.laps[0]!.sessionId)).all();
    expect(ordinaryRows).toHaveLength(1);
    expect(ordinaryImport.errors).toEqual([]);
    expect(ordinaryImport.laps).toHaveLength(1);
    createdSessions.push(ordinaryImport.laps[0]!.sessionId);
    const selected = await buildLapsZip([player.lapId], { opponentLap: opponent.opponentLapId, opponentRevision: retention.sourceRevision });
    const selectedArchive = await readZip(selected.bytes);
    const selectedEntry = selected.manifest.entries[0]!;
    const primaryKeys = new Set<string>();
    let previousPrimary: Buffer | null = null;
    for (const record of iterateSessionCaptureRecords(gunzipSync(selectedArchive[selectedEntry.file]!))) {
      if (record.kind !== "frame") {
        previousPrimary = null;
        continue;
      }
      const frame: Buffer | null = isLmuSparseFrame(record.frame)
        ? previousPrimary ? decodeLmuSparseFrame(record.frame, previousPrimary) : null
        : record.frame;
      if (!frame) {
        previousPrimary = null;
        continue;
      }
      previousPrimary = frame;
      const decoded = decodeLMUSourceFrame(frame);
      if (decoded?.lmuContext?.key) {
        primaryKeys.add(`${decoded.lmuContext.key.sessionKey}:${decoded.lmuContext.key.captureSequence}`);
      }
    }
    const withoutPairing = { ...selectedArchive };
    const manifest = JSON.parse(new TextDecoder().decode(withoutPairing["manifest.json"]!));
    delete manifest.entries[0].opponentCompanionFile;
    delete withoutPairing[selected.manifest.entries[0]!.opponentCompanionFile!];
    withoutPairing["manifest.json"] = new TextEncoder().encode(JSON.stringify(manifest));
    const unpaired = await importLapsZip(await createZip(withoutPairing));
    expect(unpaired.imported).toBe(0);
    expect(unpaired.skipped).toBe(1);
    await expect(importLapsZip(await createZip({ ...selectedArchive, "unowned.opponents.bin.gz": gzipSync(Buffer.from("not a companion")) }))).rejects.toThrow(/unassociated opponent companion/i);
    for (const opponentRetention of ["removed", "not-recorded"] as const) {
      manifest.entries[0].opponentRetention = opponentRetention;
      withoutPairing["manifest.json"] = new TextEncoder().encode(JSON.stringify(manifest));
      const playerOnly = await importLapsZip(await createZip(withoutPairing));
      await reconcileLmuOpponentIndexes({ awaitPreparation: true });
      expect(playerOnly.errors).toEqual([]);
      expect(playerOnly.laps).toHaveLength(1);
      const restored = playerOnly.laps[0]!;
      createdSessions.push(restored.sessionId);
      expect(restored.lapTime).toBe(player.lapTime);
      const restoredCatalogResponse = await replayRoutes.request(`/api/laps/${restored.lapId}/opponent-laps`, { headers: { "X-Game-Id": "lmu" } });
      expect(restoredCatalogResponse.status).toBe(200);
      expect(await restoredCatalogResponse.json()).toMatchObject({ opponentRetention, opponentAvailability: null, indexState: "not-required", laps: [] });
      const restoredSession = await db.select().from(sessions).where(eq(sessions.id, restored.sessionId)).get();
      expect(restoredSession?.rawFile).toBeTruthy();
      const restoredSource = { rawFile: restoredSession!.captureManifestFile ?? restoredSession!.rawFile!, source: restoredSession!.source, gameId: "lmu" as const, carId: restoredSession!.carId ?? "", trackId: restoredSession!.trackId ?? "" };
      const restoredRetention = await readLmuOpponentRetention(restoredSource.rawFile);
      const restoredFrames = await readLmuOpponentCaptureFrames(restoredSource, restoredRetention.sourceRevision);
      expect(restoredFrames.every((frame) => frame.competitors.every((competitor) => competitor.isPlayer))).toBe(true);
      expect(restoredFrames.every((frame) => frame.lmuContext?.competitors?.every((competitor) => competitor.isPlayer) ?? true)).toBe(true);
      const contradictory = JSON.parse(new TextDecoder().decode(selectedArchive["manifest.json"]!));
      contradictory.entries[0].opponentRetention = opponentRetention;
      await expect(importLapsZip(await createZip({ ...selectedArchive, "manifest.json": new TextEncoder().encode(JSON.stringify(contradictory)) }))).rejects.toThrow(/cannot include an opponent companion/i);
    }
    const result = await importLapsZip(selected.bytes);
    await reconcileLmuOpponentIndexes({ awaitPreparation: true });
    expect(result.errors).toEqual([]);
    expect(result.laps).toHaveLength(1);
    expect(result.laps[0]!.lapNumber).toBe(3);
    await reconcileLmuOpponentIndexes({ awaitPreparation: true });
    const importedCatalogResponse = await replayRoutes.request(`/api/laps/${result.laps[0]!.lapId}/opponent-laps`, { headers: { "X-Game-Id": "lmu" } });
    expect(importedCatalogResponse.status).toBe(200);
    const importedCatalog = await importedCatalogResponse.json() as typeof sourceCatalog;
    expect(importedCatalog.indexState).toBe("ready");
    const importedSession = await db.select().from(sessions).where(eq(sessions.id, result.laps[0]!.sessionId)).get();
    expect(importedSession?.rawFile).toBeTruthy();
    const importedSource = { rawFile: importedSession!.captureManifestFile ?? importedSession!.rawFile!, source: importedSession!.source, gameId: "lmu" as const, carId: importedSession!.carId ?? "", trackId: importedSession!.trackId ?? "" };
    const importedRetention = await readLmuOpponentRetention(importedSource.rawFile);
    const importedFrames = await readLmuOpponentCaptureFrames(importedSource, importedRetention.sourceRevision);
    const importedIntervals = indexLmuOpponentLaps(importedFrames);
    const importedOpponent = importedIntervals.find((interval) =>
      interval.lapNumber === opponent.lapNumber &&
      interval.incarnation === opponent.incarnation &&
      interval.coverage === opponent.coverage);
    expect(importedOpponent).toBeDefined();
    const importedSelectedFrames = importedOpponent?.frames.filter((frame) => selectedSequences.includes(frame.captureSequence)) ?? [];
    expect(importedSelectedFrames.map((frame) => frame.captureSequence)).toEqual(selectedSequences);
    expect(importedSelectedFrames.map((frame) => frame.frameTime)).toEqual(opponent.frames.map((frame) => frame.frameTime));
    expect(importedSelectedFrames.map((frame) => frame.competitors)).toEqual(opponent.frames.map((frame) => frame.competitors));
    expect((importedOpponent?.frames.length ?? 0) - selectedSequences.length).toBeLessThanOrEqual(1);
    expect(importedOpponent?.frames.slice(0, -selectedSequences.length).every((frame) => frame.captureSequence < selectedSequences[0]!)).toBe(true);
    expect(importedOpponent?.frames.every((frame, index) => index === 0 || importedOpponent.frames[index - 1]!.frameTime <= frame.frameTime)).toBe(true);
    const importedPrimaryKeys = importedFrames.flatMap((frame) => {
      const key = decodeLMUSourceFrame(frame.sourceFrame)?.lmuContext?.key;
      return key ? [`${key.sessionKey}:${key.captureSequence}`] : [];
    });
    expect(new Set(importedPrimaryKeys)).toEqual(primaryKeys);
    expect(new Set(importedPrimaryKeys).size).toBe(importedPrimaryKeys.length);
    expect(importedFrames.every((frame, index) => index === 0 || importedFrames[index - 1]!.frameTime <= frame.frameTime)).toBe(true);
    expect(importedOpponent?.coverage).toBe("complete");
    expect(importedOpponent?.frames.every((frame) => frame.sourceFrame !== undefined)).toBe(true);
    expect(importedCatalog.laps.some((lap) =>
      lap.lapNumber === opponent.lapNumber &&
      lap.incarnation === opponent.incarnation &&
      lap.coverage === opponent.coverage)).toBe(true);
    expect(importedOpponent).toBeDefined();
    const duration = importedOpponent!.frames.at(-1)!.frameTime - importedOpponent!.frames[0]!.frameTime;
    expect(duration).toBeGreaterThan(17_000);
    expect(duration).toBeLessThan(19_000);
    expect(importedOpponent!.endSequence).toBeTruthy();
    expect(importedOpponent!.frames.length).toBeGreaterThan(1);
    expect(importedOpponent!.frames[0]!.captureSequence).toBe(importedOpponent!.startSequence);
    expect(importedOpponent!.frames.at(-1)!.captureSequence).toBe(importedOpponent!.endSequence!);
  }, 120_000);

  test("importing a recording keeps its opponents while opponent recording is off", async () => {
    const original = loadSettings({ syncLaunchOnLogin: false });
    saveSettings({ ...original, recordLmuOpponents: false });
    try {
      const imported = await importSessionBin(makeLmuOpponentCapture(), "lmu", { notifyDriverProfile: false });
      createdSessions.push(...new Set(imported.laps.map((lap) => lap.sessionId)));
      await reconcileLmuOpponentIndexes({ awaitPreparation: true });
      const response = await replayRoutes.request(`/api/laps/${imported.laps[0]!.lapId}/opponent-laps`, { headers: { "X-Game-Id": "lmu" } });
      const catalog = await response.json() as { laps: OpponentLapSummary[] };
      expect(catalog).toMatchObject({ opponentRetention: "retained", indexState: "ready" });
      expect(catalog.laps.some((lap) => lap.mode === "telemetry" && lap.coverage === "complete")).toBe(true);
    } finally {
      saveSettings(original);
    }
  }, 120_000);

  test("LMU changing supplemental values and original nanoseconds survive selected-lap export, import and historical replay", async () => {
    const frames = fixtureFrames(makeLmuOpponentCapture(), "lmu");
    const natives = frames.map(({ bytes }) => decodeLMUSourceFrame(bytes)!);
    const fixtureIntervals = indexLmuOpponentLaps(natives.map((native, index) => {
      const context = native.lmuContext!;
      if (!context.competitors) throw new Error("LMU opponent fixture requires competitor observations");
      const distance = [400, 990, 4, 500, 990, 4][index % 6]!;
      const lap = Math.floor((index + 1) / 3) + 1;
      const competitors = context.competitors.map((competitor) => competitor.isPlayer ? competitor : ({
        ...competitor,
        channels: {
          ...competitor.channels,
          "race.competitor.lap-distance": { ...competitor.channels["race.competitor.lap-distance"]!, value: distance },
          "race.competitor.current-lap-number": { ...competitor.channels["race.competitor.current-lap-number"]!, value: lap },
        },
      }));
      return {
        sessionKey: context.key.sessionKey,
        captureSequence: context.key.captureSequence,
        frameTime: native.captureTimestampMs,
        trackLengthMeters: 1_000,
        competitors,
        lmuContext: { ...context, competitors },
      };
    }));
    const completeFixtureLap = fixtureIntervals.find((interval) => interval.coverage === "complete");
    if (!completeFixtureLap) throw new Error("Controlled LMU fixture lacks a complete opponent lap");
    const partialFixtureLap = fixtureIntervals.find((interval) =>
      interval.coverage === "partial" && BigInt(interval.startSequence) < BigInt(completeFixtureLap.startSequence));
    if (!partialFixtureLap) throw new Error("LMU fixture lacks a leading partial opponent lap");
    const contextStart = Math.floor(completeFixtureLap.frames.length / 2) - 1;
    const [emptyPlayerChannelsIndex, noPlayerIndex] = completeFixtureLap.frames
      .slice(contextStart, contextStart + 2)
      .map((frame) => Number(frame.captureSequence) - 1);
    const noCompetitorsIndex = Number(partialFixtureLap.frames[Math.floor(partialFixtureLap.frames.length / 2)]!.captureSequence) - 1;
    if ([emptyPlayerChannelsIndex, noCompetitorsIndex, noPlayerIndex].some((index) => !Number.isInteger(index))) {
      throw new Error("Fixture intervals lack required context frames");
    }
    const oversizedFrameIndex = frames.length - 2;
    let oversizedDeltaExercised = false;
    function* sourceFrames() {
      let index = 0;
      let previous: Buffer | null = null;
      for (const native of natives) {
        const memory = Buffer.alloc(LMU_SHARED_MEMORY_SIZE);
        if (native.rawSharedMemory) native.rawSharedMemory.copy(memory);
        else {
          memory.writeInt32LE(native.gameVersion, LMU_GAME_VERSION_OFFSET);
          memory.writeUInt32LE(native.sessionEvent, LMU_SESSION_EVENT_OFFSET);
          memory.writeUInt8(1, LMU_TELEMETRY_HEADER_OFFSET);
          memory.writeUInt8(1, LMU_TELEMETRY_HEADER_OFFSET + 2);
          native.telemetry.copy(memory, LMU_TELEMETRY_INFO_OFFSET);
          native.scoringInfo.copy(memory, LMU_SCORING_INFO_OFFSET);
          native.playerScoring?.copy(memory, LMU_SCORING_VEHICLES_OFFSET);
        }
        const sessionKey = `phase1-retention:${native.sessionEvent}`;
        const timestamp = { domain: "monotonic" as const, nanoseconds: 9_007_199_254_740_993_123n + BigInt(index) * 1_000_000n };
        const state = index % 7 === 0 ? "error" as const : "ok" as const;
        const sourceCompetitors = native.lmuContext?.competitors ?? [];
        const playerVehicleId = native.telemetry.readInt32LE(LMU_TELEMETRY.id);
        const noCompetitors = index === noCompetitorsIndex;
        const noPlayer = index === noPlayerIndex;
        const competitors = noCompetitors ? [] : sourceCompetitors.flatMap((competitor) => {
          if (noPlayer && competitor.isPlayer) return [];
          if (competitor.isPlayer && index === emptyPlayerChannelsIndex) return [{ ...competitor, channels: {} }];
          return [competitor];
        });
        const context: LmuLiveContext = {
          schemaVersion: 1, status: "active", playerVehicleId: noPlayer || noCompetitors ? null : playerVehicleId,
          key: { sessionKey, captureSequence: String(index), frameTime: { domain: "wall-clock", milliseconds: native.captureTimestampMs } },
          supplemental: [{ semanticId: "lmu.rest.session.time-scale", endpoint: "/rest/sessions", method: "GET", sessionKey,
            vehicleId: null, applicability: "session", acquiredAt: timestamp, responseVersion: "fixture-v1",
            observation: { semanticId: "lmu.rest.session.time-scale", value: state === "ok" ? index % 5 : null, unit: "ratio", mappingStatus: "direct", state, confidence: null, freshness: "unknown",
              confidenceComponents: { semanticFidelity: 1, freshness: null, inputCompleteness: state === "ok" ? 1 : 0 },
              provenance: { simulator: "lmu", parserId: "lmu-rest", parserVersion: "1", resolverVersion: "1", catalogVersion: "fixture-v1", catalogHash: "fixture-v1", observedAt: timestamp,
                sourceObservation: { timestamp, updateSequence: 9_007_199_254_740_993n + BigInt(index) } }, schemaVersion: "1", limitations: ["Controlled storage integration fixture"] } }],
          competitors,
        };
        let frame: Buffer;
        if (index === oversizedFrameIndex) {
          for (let offset = 63; offset < memory.length; offset += 64) memory[offset] ^= 1;
          for (const offset of [LMU_TELEMETRY.elapsedTime, LMU_TELEMETRY.lapStartElapsedTime]) native.telemetry.copy(memory, LMU_TELEMETRY_INFO_OFFSET + offset, offset, offset + 8);
          for (const [offset, size] of [[LMU_TELEMETRY.vehicleName, 64], [LMU_TELEMETRY.trackName, 64], [LMU_TELEMETRY.vehicleModel, 30]]) native.telemetry.copy(memory, LMU_TELEMETRY_INFO_OFFSET + offset, offset, offset + size);
          native.scoringInfo.copy(memory, LMU_SCORING_INFO_OFFSET, 0, 64);
          native.scoringInfo.copy(memory, LMU_SCORING_INFO_OFFSET + LMU_SCORING_INFO.lapDistance, LMU_SCORING_INFO.lapDistance, LMU_SCORING_INFO.lapDistance + 8);
          native.playerScoring!.copy(memory, LMU_SCORING_VEHICLES_OFFSET + LMU_SCORING_VEHICLE.lapDistance, LMU_SCORING_VEHICLE.lapDistance, LMU_SCORING_VEHICLE.lapDistance + 8);
          native.telemetry.copy(memory, LMU_TELEMETRY_INFO_OFFSET + LMU_TELEMETRY.lapNumber, LMU_TELEMETRY.lapNumber, LMU_TELEMETRY.lapNumber + 4);
          const largeContext = { ...context, supplemental: [{ ...context.supplemental[0]!, responseVersion: "" }] };
          const base = encodeLMUSourceFrame(memory, native.captureTimestampMs, { context: largeContext });
          if (!base) throw new Error(`Could not encode oversized LMU fixture base at frame ${index} (${memory.length} bytes)`);
          largeContext.supplemental[0]!.responseVersion = "x".repeat(LMU_MAX_SOURCE_FRAME_SIZE - base.length);
          const encoded = encodeLMUSourceFrame(memory, native.captureTimestampMs, { context: largeContext });
          if (!encoded) throw new Error(`Could not encode oversized LMU fixture frame ${index}: ${base.length} base bytes, ${largeContext.supplemental[0]!.responseVersion.length} added bytes`);
          frame = encoded;
          expect(decodeLMUSourceFrame(frame)).not.toBeNull();
          if (!previous) throw new Error(`Missing prior LMU fixture frame before oversized delta at ${index}`);
          expect(encodeLmuSparseFrame(frame, previous, 0).length).toBeGreaterThan(LMU_MAX_SOURCE_FRAME_SIZE);
          oversizedDeltaExercised = true;
        } else if (noPlayer || noCompetitors) {
          memory.writeUInt8(0, LMU_TELEMETRY_HEADER_OFFSET + 2);
          const encoded = encodeLMUScoringSourceFrame(memory, native.captureTimestampMs, { context });
          if (!encoded) throw new Error(`Could not encode scoring-only LMU fixture frame ${index} (${memory.length} bytes)`);
          frame = encoded;
        } else {
          const encoded = encodeLMUSourceFrame(memory, native.captureTimestampMs, { context });
          if (!encoded) throw new Error(`Could not encode LMU fixture frame ${index} (${memory.length} bytes)`);
          frame = encoded;
        }
        index++;
        previous = frame;
        yield frame;
      }
    }
    const seeded = await importSessionFrames(sourceFrames(), "lmu");
    await reconcileLmuOpponentIndexes({ awaitPreparation: true });
    createdSessions.push(...seeded.laps.map((lap) => lap.sessionId));
    expect(oversizedDeltaExercised).toBe(true);
    const exportedLap = seeded.laps.find((lap) => lap.isValid)!;
    expect(exportedLap).toBeDefined();
    const originalSession = (await db.select().from(sessions).where(eq(sessions.id, exportedLap.sessionId)).get())!;
    if (originalSession.rawFile) tmpFiles.push(originalSession.rawFile);
    const originalRow = (await db.select().from(laps).where(eq(laps.id, exportedLap.lapId)).get())!;
    const original = await parseRawLapFrames({ rawFile: originalSession.rawFile!, source: originalSession.source, gameId: "lmu", carId: originalSession.carId ?? "", trackId: originalSession.trackId ?? "" }, originalRow.rawByteOffset!, originalRow.rawFrameCount!);
    expect(new Set(original.map((packet) => packet.lmuContext?.supplemental[0]?.observation.value)).size).toBe(6);
    await reconcileLmuOpponentIndexes({ awaitPreparation: true });
    const catalogResponse = await replayRoutes.request(`/api/laps/${originalRow.id}/opponent-laps`, { headers: { "X-Game-Id": "lmu" } });
    expect(catalogResponse.status).toBe(200);
    const catalog = await catalogResponse.json() as {
      indexState: string; sourceRevision: string; laps: { opponentLapId: string }[];
    };
    expect(catalog.indexState).toBe("ready");
    const replaySource = await getLapReplaySource(originalRow.id);
    if (!replaySource) throw new Error("Imported player lap has no replay source");
    const captureSource = {
      rawFile: replaySource.captureManifestFile ?? replaySource.rawFile!, source: replaySource.source, gameId: "lmu" as const,
      carId: replaySource.carId ?? "", trackId: replaySource.trackId ?? "", captureFormatVersion: replaySource.captureFormatVersion,
    };
    const retention = await readLmuOpponentRetention(captureSource.rawFile);
    const nativeIntervals = indexLmuOpponentLaps(await readLmuOpponentCaptureFrames(captureSource, retention.sourceRevision));
    const targetInterval = nativeIntervals.find((interval) =>
      catalog.laps.some((lap) => lap.opponentLapId === interval.opponentLapId) &&
      interval.coverage === "complete" &&
      interval.frames.some((frame) => frame.lmuContext?.competitors?.some((competitor) =>
        competitor.isPlayer && Object.keys(competitor.channels).length === 0)) &&
      interval.frames.some((frame) => frame.lmuContext?.playerVehicleId === null &&
        !frame.lmuContext?.competitors?.some((competitor) => competitor.isPlayer)) &&
      interval.frames.some((frame) => frame.lmuContext?.supplemental.some((entry) => entry.applicability === "session")));
    if (!targetInterval) throw new Error("Persisted native fixture lacks a complete interval with required context cases");
    const semanticResponse = await replayRoutes.request(
      `/api/laps/${originalRow.id}/opponent-laps/${targetInterval.opponentLapId}/semantic-telemetry?sourceRevision=${catalog.sourceRevision}`,
      { headers: { "X-Game-Id": "lmu" } },
    );
    expect(semanticResponse.status, await semanticResponse.clone().text()).toBe(200);
    const semantic = await semanticResponse.json() as {
      requestedSemanticIds: string[];
      envelopes: { sequence: number; values: { semanticId: string }[] }[];
    };
    const expectedEnvelopes = JSON.parse(JSON.stringify(
      buildLmuOpponentSemanticFrames(targetInterval)
        .map((envelope) => ({ ...envelope, values: envelope.values.map(encodeLmuResolvedValue) })),
    )) as typeof semantic.envelopes;
    expect(semantic.envelopes).toEqual(expectedEnvelopes);
    expect(semantic.requestedSemanticIds).toEqual(
      [...new Set(expectedEnvelopes.flatMap((envelope) => envelope.values.map((value) => value.semanticId)))].sort(),
    );
    const exported = await buildLapsZip([originalRow.id]);
    const archive = await readZip(exported.bytes);
    const entry = exported.manifest.entries.find(({ file }) => file.endsWith(".bin.gz"))!;
    expect(entry.opponentRetention).toBe("retained");
    expect(entry.opponentCompanionFile).toBeDefined();
    expect(archive[entry.opponentCompanionFile!]).toBeDefined();
    const sparseCapture = gunzipSync(archive[entry.file]!);
    expect(sparseCapture.length).toBeLessThan(original.length * LMU_SHARED_MEMORY_SIZE * 0.75);
    const withoutCompanion = { ...archive };
    delete withoutCompanion[entry.opponentCompanionFile!];
    const missing = await importLapsZip(await createZip(withoutCompanion));
    expect(missing.imported).toBe(0);
    expect(missing.skipped).toBe(1);
    const corruptCompanion = Buffer.from(archive[entry.opponentCompanionFile!]!);
    corruptCompanion[corruptCompanion.length - 1] ^= 0xff;
    const corrupt = await importLapsZip(await createZip({ ...archive, [entry.opponentCompanionFile!]: corruptCompanion }));
    expect(corrupt.imported).toBe(0);
    expect(corrupt.skipped).toBe(1);
    const imported = await importLapsZip(exported.bytes);
    await reconcileLmuOpponentIndexes({ awaitPreparation: true });
    expect(imported.errors).toEqual([]);
    expect(imported.laps).toHaveLength(1);
    createdSessions.push(imported.laps[0]!.sessionId);
    const importedSession = (await db.select().from(sessions).where(eq(sessions.id, imported.laps[0]!.sessionId)).get())!;
    if (importedSession.rawFile) tmpFiles.push(importedSession.rawFile);
    const importedRow = (await db.select().from(laps).where(eq(laps.id, imported.laps[0]!.lapId)).get())!;
    const restored = await parseRawLapFrames({ rawFile: importedSession.rawFile!, source: importedSession.source, gameId: "lmu", carId: importedSession.carId ?? "", trackId: importedSession.trackId ?? "" }, importedRow.rawByteOffset!, importedRow.rawFrameCount!);
    expect(restored.map((packet) => packet.lmu)).toEqual(original.map((packet) => packet.lmu));
    expect(restored.map((packet) => packet.lmuContext)).toEqual(original.map((packet) => packet.lmuContext));
    const historical = await queryLapTelemetryBySemanticId(importedRow.id, ["fuel.virtual-energy"]);
    expect(historical!.envelopes[0]!.observedAt).toEqual(restored[0]!.lmuContext!.key.frameTime);
    expect(historical!.envelopes.map((envelope) => envelope.lmu)).toEqual(restored.map((packet) => {
      const { competitors: _competitors, ...playerContext } = encodeLmuContext(packet.lmuContext!);
      return playerContext;
    }));
    expect(historical!.envelopes[0]!.lmu!.supplemental[0]!.observation.provenance.sourceObservation!.updateSequence).toMatch(/^9007199254/);

    const { publicationPath, retention: importedRetention, sourceDependencies } = await getLmuOpponentIndexStatus({
      rawFile: importedSession.captureManifestFile ?? importedSession.rawFile!, source: importedSession.source, gameId: "lmu",
      carId: importedSession.carId ?? "", trackId: importedSession.trackId ?? "", captureFormatVersion: importedSession.captureFormatVersion,
    });
    const importedIndex = await readLmuOpponentIndex(publicationPath!, { sourceRevision: importedRetention.sourceRevision, sourceDependencies });
    const storedObservations = new Map<string, unknown>();
    for (const { opponentLapId } of importedIndex.manifest.intervals) {
      const interval = await loadLmuOpponentInterval(importedIndex, opponentLapId);
      for (const { captureSequence, competitors, lmuContext } of interval.frames) {
        for (const competitor of competitors) {
          storedObservations.set(`${captureSequence} ${competitor.vehicleId}`, { competitor, supplemental: lmuContext!.supplemental });
        }
      }
    }
    const restoredObservations = restored.flatMap(({ lmuContext }) => lmuContext!.competitors!
      .filter((competitor) => !competitor.isPlayer)
      .map((competitor) => ({ key: `${lmuContext!.key.captureSequence} ${competitor.vehicleId}`, observation: { competitor, supplemental: lmuContext!.supplemental } })));
    expect(restoredObservations.length).toBeGreaterThan(0);
    expect(restoredObservations.map(({ key }) => storedObservations.get(key))).toEqual(restoredObservations.map(({ observation }) => observation));
  }, 120_000);
});
