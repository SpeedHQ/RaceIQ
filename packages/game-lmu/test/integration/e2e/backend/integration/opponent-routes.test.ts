import { createHash } from "node:crypto";
import { MessageChannel } from "node:worker_threads";
import { deleteSession } from "@raceiq/backend-core/db/session-queries";
import { getLapById, getLapsByIds } from "@raceiq/backend-core/db/lap-read-queries";
import { _telemetryCacheForTest, cacheDelete, getLapReplaySource, parseRawLapFrames } from "@raceiq/backend-core/db/telemetry-replay-storage";
import { readdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { importSessionBin } from "@raceiq/backend-core/session-capture/import-capture";
import { importSessionFrames } from "@raceiq/backend-core/session-capture/import-pipeline";
import { startSessionOpponentRemoval, getSessionOpponentRemovalStatus, recoverPendingOpponentRemovalCleanup } from "@raceiq/backend-core/session-capture/opponent-removal";
import { getRecordingMaintenanceController } from "@raceiq/backend-core/session-capture/maintenance-runtime";
import { getLmuOpponentIndexStatus, reconcileLmuOpponentIndexes, setLmuOpponentIndexTestPortForTest } from "@raceiq/backend-core/session-capture/lmu-opponent-index-runtime";
import { registerActiveLmuOpponentSource } from "@raceiq/backend-core/session-capture/storage-activity";
import {
  enableLmuOpponentIndexInstrumentation, enableParserInstrumentation, getLmuOpponentIndexInstrumentation, getParserInstrumentation,
  resetLmuOpponentIndexInstrumentation, resetParserInstrumentation, type LmuOpponentIndexInstrumentation,
} from "@raceiq/backend-core/session-capture/test-instrumentation";
import { fixtureFrames } from "@raceiq/backend/test-support/fixture-frames";
import { decodeLMUSourceFrame, encodeLMUSourceFrame } from "@raceiq/capture-formats/lmu/source-frame";
import { makeLmuOpponentCapture } from "@raceiq/game-lmu/test-support/opponents";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { lmuServerAdapter } from "@raceiq/game-lmu";
import { registerServerGame } from "@raceiq/game-sdk/games/registry";
import { encodeLmuResolvedValue } from "@raceiq/shared/telemetry/lmu-context";
import { LMU_SCORING_INFO, LMU_SCORING_INFO_OFFSET, LMU_SESSION_EVENT_OFFSET } from "@raceiq/capture-formats/lmu/layout";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { lapWorkerJobs } from "@raceiq/lap-replay/server/lap-worker-jobs";
import { runWorkerJobsInline } from "@raceiq/worker-pool/client";
import type { OpponentLapCatalog, OpponentSemanticLapTelemetry, OpponentSessionSummary, SemanticLapTelemetry } from "@raceiq/lap-replay-contracts";
import type { LmuCompetitor } from "@raceiq/shared/telemetry/lmu";
import type { ResolvedValue } from "@raceiq/shared/telemetry/resolver/contracts";
import { replayRoutes } from "@raceiq/lap-replay/server";
import { prepareSpectateLap } from "@raceiq/lap-replay/test-support/spectate-replay";
import { estimatedRaceLineSegments } from "@raceiq/lap-replay/test-support/spectate-scene-runtime";
import { alignLmuOpponentPositionTraces, buildLmuOpponentSemanticFrames } from "@raceiq/lap-replay/test-support/opponents";
import { indexLmuOpponentLaps, readLmuOpponentCaptureFrames, type LmuOpponentLapInterval } from "@raceiq/backend-core/lap-analysis/lmu-opponent-laps";
import { decodeLmuOpponentLapBin, projectLmuOpponentContext } from "@raceiq/backend-core/lap-analysis/lmu-opponent-lap-bin";
import { loadLmuOpponentInterval, loadLmuPlayerScoringRows, readLmuOpponentCatalogSummary, readLmuOpponentIndex } from "@raceiq/backend-core/lap-analysis/lmu-opponent-index";
import { groupLmuOpponentSessions, sortLmuOpponentLapSummaries, summarizeLmuOpponentInterval } from "@raceiq/backend-core/lap-analysis/lmu-opponent-summary";
import { fixturePath } from "../../../../support/fixtures";

beforeAll(() => runWorkerJobsInline(lapWorkerJobs));
afterAll(() => runWorkerJobsInline(null));

async function captureSourceForLap(lapId: number) {
  const source = (await getLapReplaySource(lapId))!;
  return {
    rawFile: source.captureManifestFile ?? source.rawFile!, source: source.source, gameId: "lmu" as const,
    carId: source.carId ?? "", trackId: source.trackId ?? "", captureFormatVersion: source.captureFormatVersion,
  };
}

async function readyIndexForLap(lapId: number) {
  const source = await captureSourceForLap(lapId);
  const { publicationPath, retention, sourceDependencies } = await getLmuOpponentIndexStatus(source);
  if (!publicationPath) throw new Error("Ready opponent index has no publication path");
  const index = await readLmuOpponentIndex(publicationPath, { sourceRevision: retention.sourceRevision, sourceDependencies });
  const artifactPath = (opponentLapId: string) => join(dirname(publicationPath),
    index.manifest.intervals.find((entry) => entry.opponentLapId === opponentLapId)!.artifact.file);
  return { source, index, publicationPath, artifactPath, sourceFrames: await readLmuOpponentCaptureFrames(source, retention.sourceRevision, { retainSourceFrames: false }) };
}

type ReadyIndex = Awaited<ReturnType<typeof readyIndexForLap>>;

/** The player's packets paired with the scoring entry of the same acquired frame, taken from the source recording. */
async function sourcePlayerRows(lapId: number, sourceFrames: ReadyIndex["sourceFrames"]) {
  const scoring = new Map(sourceFrames.flatMap(({ lmuContext }) => {
    const player = lmuContext?.competitors?.find((entry) => entry.isPlayer);
    return lmuContext && player ? [[`${lmuContext.key.sessionKey} ${lmuContext.key.captureSequence}`, player] as const] : [];
  }));
  return (await getLapById(lapId))!.telemetry.flatMap((packet) => {
    const key = packet.lmuContext!.key;
    const competitor = scoring.get(`${key.sessionKey} ${key.captureSequence}`);
    return competitor ? [{ packet, competitor, captureSequence: key.captureSequence }] : [];
  });
}

/** What a lap file must hold for an interval cut from the source recording. */
function storedInterval(interval: LmuOpponentLapInterval): LmuOpponentLapInterval {
  return {
    ...interval,
    frames: interval.frames.map(({ sessionKey, captureSequence, frameTime, competitors, lmuContext }) => ({
      sessionKey, captureSequence, frameTime,
      competitors: competitors.filter((entry) => entry.vehicleId === interval.vehicleId && entry.incarnation === interval.incarnation),
      ...(lmuContext ? { lmuContext: projectLmuOpponentContext(lmuContext, interval) } : {}),
    })),
  };
}

/** Every indexed lap has its own file, and that file holds exactly the lap cut from the source recording. */
async function expectStoredLapsMatchSource(lapId: number) {
  const ready = await readyIndexForLap(lapId);
  const { index, publicationPath, sourceFrames } = ready;
  const intervals = indexLmuOpponentLaps(sourceFrames);
  expect(index.manifest.intervals.map((entry) => entry.opponentLapId).sort()).toEqual(intervals.map((entry) => entry.opponentLapId).sort());
  expect((await readdir(join(dirname(publicationPath), "laps"))).map((name) => `laps/${name}`).sort())
    .toEqual(index.manifest.intervals.map((entry) => entry.artifact.file).sort());
  for (const interval of intervals) {
    const { stats: _stats, ...loaded } = await loadLmuOpponentInterval(index, interval.opponentLapId);
    expect(loaded).toEqual(storedInterval(interval));
  }
  return { ...ready, intervals };
}

async function measureOpponentReads(run: () => Promise<void>): Promise<LmuOpponentIndexInstrumentation> {
  enableLmuOpponentIndexInstrumentation(true);
  resetLmuOpponentIndexInstrumentation();
  try {
    await run();
    return getLmuOpponentIndexInstrumentation();
  } finally {
    enableLmuOpponentIndexInstrumentation(false);
  }
}

const requestSemanticTelemetry = (lapId: number, opponentLapId: string, sourceRevision: string) => replayRoutes.request(
  `/api/laps/${lapId}/opponent-laps/${opponentLapId}/semantic-telemetry?sourceRevision=${sourceRevision}`,
  { headers: { "X-Game-Id": "lmu" } },
);

const requestComparison = (lapId: number, opponentLapId: string, sourceRevision: string) => replayRoutes.request(
  `/api/laps/${lapId}/opponent-comparison`,
  {
    method: "POST", headers: { "X-Game-Id": "lmu", "Content-Type": "application/json" },
    body: JSON.stringify({ opponentLapId, sourceRevision, step: 1 }),
  },
);

describe("opponent route serialization", () => {
  let defaultImport: ReturnType<typeof importSessionBin> | undefined;
  const importDefaultCapture = async () => {
    defaultImport ??= importSessionBin(makeLmuOpponentCapture(), "lmu", { notifyDriverProfile: false });
    const imported = await defaultImport;
    return { imported, sessionIds: [...new Set(imported.laps.map((lap) => lap.sessionId))] };
  };
  afterAll(async () => {
    if (!defaultImport) return;
    const { sessionIds } = await importDefaultCapture();
    await Promise.all(sessionIds.map(deleteSession));
  });

  test("compares partial opponent telemetry when player scoring trails the selected lap boundary", async () => {
    initGameAdapters();
    registerServerGame(lmuServerAdapter);
    function* delayedPlayerScoring() {
      let previousPlayer: LmuCompetitor | undefined;
      for (const { bytes } of fixtureFrames(makeLmuOpponentCapture(), "lmu").slice(0, 500)) {
        const native = decodeLMUSourceFrame(bytes);
        if (!native?.rawSharedMemory || !native.lmuContext) throw new Error("Missing native LMU fixture context");
        const player = native.lmuContext.competitors?.find((entry) => entry.isPlayer);
        const crossed = previousPlayer && player &&
          previousPlayer.channels["race.competitor.current-lap-number"]?.value !== player.channels["race.competitor.current-lap-number"]?.value;
        const encoded = encodeLMUSourceFrame(native.rawSharedMemory, native.captureTimestampMs, {
          context: {
            ...native.lmuContext,
            competitors: native.lmuContext.competitors?.map((entry) => entry.isPlayer && crossed ? previousPlayer! : entry),
          },
        });
        if (!encoded) throw new Error("Unable to encode delayed player scoring");
        previousPlayer = player;
        yield encoded;
      }
    }
    const imported = await importSessionFrames(delayedPlayerScoring(), "lmu", {
      opponentRetention: "retained", notifyDriverProfile: false,
    });
    const sessionIds = [...new Set(imported.laps.map((lap) => lap.sessionId))];
    try {
      await reconcileLmuOpponentIndexes({ awaitPreparation: true });
      const selected = imported.laps[1]!;
      const { sourceFrames } = await readyIndexForLap(selected.lapId);
      const { packet: firstPacket, competitor: firstPlayer } = (await sourcePlayerRows(selected.lapId, sourceFrames))[0]!;
      expect(firstPlayer.channels["race.competitor.lap-start-time"]?.value as number)
        .toBeLessThan(firstPacket.CurrentRaceTime - firstPacket.CurrentLap);
      const catalogResponse = await replayRoutes.request(`/api/laps/${selected.lapId}/opponent-laps`, {
        headers: { "X-Game-Id": "lmu" },
      });
      const catalog = await catalogResponse.json() as {
        sourceRevision: string;
        laps: { opponentLapId: string; lapTime: { state: string; value: number | null }; coverage: string }[];
      };
      const partial = catalog.laps.find((lap) => lap.coverage === "partial" && lap.lapTime.value === null);
      expect(partial).toBeDefined();
      const response = await replayRoutes.request(`/api/laps/${selected.lapId}/opponent-comparison`, {
        method: "POST", headers: { "X-Game-Id": "lmu", "Content-Type": "application/json" },
        body: JSON.stringify({ opponentLapId: partial!.opponentLapId, sourceRevision: catalog.sourceRevision, step: 1 }),
      });
      expect(response.status, await response.clone().text()).toBe(200);
      const comparison = await response.json() as {
        mode: string; lapDeltaSeconds: { value: number | null };
        traces: { semanticId: string; distanceMeters: number[]; player: { value: number | null }[] }[];
      };
      expect(comparison.mode).toBe("telemetry");
      expect(comparison.lapDeltaSeconds.value).toBeNull();
      const position = comparison.traces.find((trace) => trace.semanticId === "motion.position-x")!;
      expect(position.distanceMeters[0]).toBeLessThan(100);
      expect(position.distanceMeters.at(-1)).toBeGreaterThan(100);
      expect(position.player.some((value) => value.value !== null)).toBe(true);
    } finally {
      await Promise.all(sessionIds.map(deleteSession));
    }
  }, { timeout: 60_000 });

  test("a late opponent lap comes from its own file and leaves ordinary laps player-only", async () => {
    initGameAdapters();
    registerServerGame(lmuServerAdapter);
    const imported = await importSessionBin(
      makeLmuOpponentCapture({ identity: `lap-files-${crypto.randomUUID()}`, durationSeconds: 80, opponentCount: 2 }), "lmu", { notifyDriverProfile: false },
    );
    const sessionIds = [...new Set(imported.laps.map((lap) => lap.sessionId))];
    try {
      await reconcileLmuOpponentIndexes({ awaitPreparation: true });
      const lapId = imported.laps[0]!.lapId;
      const { source, index, intervals, artifactPath } = await expectStoredLapsMatchSource(lapId);
      const { sourceRevision } = index.manifest;
      const complete = intervals.filter((interval) => interval.vehicleId === 7 && interval.coverage === "complete");
      expect(complete.length).toBeGreaterThanOrEqual(3);
      for (const [position, interval] of complete.entries()) {
        const next = complete[position + 1];
        if (next) expect(next.startSequence).toBe(interval.endSequence!);
      }

      expect(() => readLmuOpponentCatalogSummary(index, 0)).toThrow("no facts for this player lap");
      const withoutRows = {
        ...index, manifest: { ...index.manifest, playerLapFacts: index.manifest.playerLapFacts.map((facts) => ({ ...facts, artifact: null })) },
      };
      expect(await loadLmuPlayerScoringRows(withoutRows, lapId)).toEqual([]);

      const late = complete.at(-1)!;
      const alone = decodeLmuOpponentLapBin(await readFile(artifactPath(late.opponentLapId)));
      expect(alone.frames).toEqual(storedInterval(late).frames);
      const replayReads = await measureOpponentReads(async () => {
        const response = await requestSemanticTelemetry(lapId, late.opponentLapId, sourceRevision);
        expect(response.status, await response.clone().text()).toBe(200);
      });
      expect(replayReads).toMatchObject({
        artifactsRead: 1, playerArtifactsRead: 0, companionOpens: 0, sourceFramesScanned: 0, framesDecoded: late.frames.length,
      });

      cacheDelete(lapId);
      const ordinaryReads = await measureOpponentReads(async () => {
        const lap = await getLapById(lapId);
        expect(lap!.telemetry.length).toBeGreaterThan(0);
        expect(lap!.telemetry.every((packet) => packet.lmuContext && !packet.lmuContext.competitors)).toBe(true);
      });
      expect(ordinaryReads).toMatchObject({ artifactsRead: 0, playerArtifactsRead: 0, companionOpens: 0 });

      cacheDelete(lapId);
      const comparisonReads = await measureOpponentReads(async () => {
        const response = await requestComparison(lapId, late.opponentLapId, sourceRevision);
        expect(response.status, await response.clone().text()).toBe(200);
        expect(await response.json()).toMatchObject({ mode: "telemetry", opponent: { opponentLapId: late.opponentLapId } });
      });
      expect(comparisonReads).toMatchObject({ artifactsRead: 1, playerArtifactsRead: 1, companionOpens: 0 });

      const saved = (await getLapById(lapId))!.telemetry;
      const { rawByteOffset, rawFrameCount } = (await getLapReplaySource(lapId))!;
      const joined = await parseRawLapFrames(source, rawByteOffset!, rawFrameCount!);
      expect(joined.some((packet) => packet.lmuContext!.competitors?.some((entry) => !entry.isPlayer))).toBe(true);
      const playerFields = (packets: typeof saved) => packets.map(({ lmu, lmuContext, ...player }, position) => {
        const { competitors: _competitors, ...context } = lmuContext!;
        const present = Object.keys(saved[position]!.lmu!) as (keyof NonNullable<typeof lmu>)[];
        return { ...player, context, lmu: Object.fromEntries(present.map((field) => [field, lmu![field]])) };
      });
      expect(playerFields(saved)).toEqual(playerFields(joined));
    } finally {
      await Promise.all(sessionIds.map(deleteSession));
    }
  }, { timeout: 120_000 });

  test("loading several laps at once gives the same player-only laps as loading each one", async () => {
    initGameAdapters();
    registerServerGame(lmuServerAdapter);
    const { imported } = await importDefaultCapture();
    const lapIds = imported.laps.map((lap) => lap.lapId);
    _telemetryCacheForTest.clear();
    const together = (await getLapsByIds(lapIds)).map(({ telemetry }) => telemetry);
    _telemetryCacheForTest.clear();
    expect(together).toEqual(await Promise.all(lapIds.map(async (id) => (await getLapById(id))!.telemetry)));
    for (const telemetry of together) {
      expect(telemetry.length).toBeGreaterThan(0);
      expect(telemetry.every((packet) => packet.lmuContext && !packet.lmuContext.competitors)).toBe(true);
    }
  }, { timeout: 60_000 });

  test("keeps opponent laps continuous across acquisition session-key generations", async () => {
    initGameAdapters();
    registerServerGame(lmuServerAdapter);
    const source = makeLmuOpponentCapture();
    const nativeFrames = [...fixtureFrames(source, "lmu")].map(({ bytes }) => Buffer.from(bytes));
    const originalsDigest = createHash("sha256");
    let frameIndex = 0;
    function* rotateAcquisitionKeys() {
      for (const bytes of nativeFrames) {
        originalsDigest.update(bytes);
        const native = decodeLMUSourceFrame(bytes);
        if (!native?.rawSharedMemory || !native.lmuContext) throw new Error("Missing native LMU fixture context");
        const encoded = encodeLMUSourceFrame(native.rawSharedMemory, native.captureTimestampMs, {
          context: { ...native.lmuContext, key: { ...native.lmuContext.key, sessionKey: `acquisition-${Math.floor(frameIndex++ / 100)}` } },
        });
        if (!encoded) throw new Error("Unable to encode acquisition-key transition");
        yield encoded;
      }
    }
    const imported = await importSessionFrames(rotateAcquisitionKeys(), "lmu", {
      opponentRetention: "retained", notifyDriverProfile: false,
    });
    const sessionIds = [...new Set(imported.laps.map((lap) => lap.sessionId))];
    try {
      await reconcileLmuOpponentIndexes({ awaitPreparation: true });
      const lapId = imported.laps[0]!.lapId;
      const response = await replayRoutes.request(`/api/laps/${lapId}/opponent-laps`, { headers: { "X-Game-Id": "lmu" } });
      const catalog = await response.json() as {
        sourceRevision: string;
        laps: { opponentLapId: string; vehicleId: number; incarnation: number; lapNumber: number | null; coverage: "complete" | "partial" }[];
      };
      expect(catalog.laps.some((lap) => lap.vehicleId !== 0 && lap.coverage === "complete")).toBe(true);
      expect(catalog.laps.length).toBeGreaterThan(0);
      const lapsByOpponentAndSourceLap = new Map<string, number>();
      for (const lap of catalog.laps) {
        const key = `${lap.vehicleId}:${lap.incarnation}:${lap.lapNumber}`;
        lapsByOpponentAndSourceLap.set(key, (lapsByOpponentAndSourceLap.get(key) ?? 0) + 1);
      }
      expect([...lapsByOpponentAndSourceLap.values()].every((count) => count === 1)).toBe(true);
      const unchangedDigest = createHash("sha256");
      for (const bytes of nativeFrames) unchangedDigest.update(bytes);
      expect(originalsDigest.digest("hex")).toBe(unchangedDigest.digest("hex"));
      const replaySource = (await getLapReplaySource(lapId))!;
      const captureSource = {
        rawFile: replaySource.captureManifestFile ?? replaySource.rawFile!, source: replaySource.source,
        gameId: "lmu" as const, carId: replaySource.carId ?? "", trackId: replaySource.trackId ?? "",
        captureFormatVersion: replaySource.captureFormatVersion,
      };
      const indexedFrames = await readLmuOpponentCaptureFrames(captureSource, catalog.sourceRevision);
      const intervals = indexLmuOpponentLaps(indexedFrames);
      const selected = catalog.laps.find((lap) => lap.vehicleId !== 0)!;
      const interval = intervals.find((entry) => entry.opponentLapId === selected.opponentLapId);
      if (!interval) throw new Error("Catalog lap has no authoritative source interval");
      const originalKeys = new Set(interval.frames.map((entry) => entry.lmuContext?.key.sessionKey));
      expect(originalKeys.size).toBeGreaterThan(1);
      const semantic = await replayRoutes.request(
        `/api/laps/${lapId}/opponent-laps/${selected.opponentLapId}/semantic-telemetry?sourceRevision=${catalog.sourceRevision}`,
        { headers: { "X-Game-Id": "lmu" } },
      );
      expect(semantic.status, await semantic.clone().text()).toBe(200);
      const replay = await semantic.json() as { envelopes: { sequence: number; values: ResolvedValue<unknown>[] }[] };
      const expected = buildLmuOpponentSemanticFrames(interval)
        .map((envelope) => ({ ...envelope, values: envelope.values.map(encodeLmuResolvedValue) }));
      expect(replay.envelopes).toEqual(JSON.parse(JSON.stringify(expected)));
      expect(replay.envelopes.map((envelope) => envelope.sequence)).toEqual(
        buildLmuOpponentSemanticFrames(interval).map((envelope) => envelope.sequence),
      );
      const { sourceFrames } = await expectStoredLapsMatchSource(lapId);
      const comparison = await requestComparison(lapId, selected.opponentLapId, catalog.sourceRevision);
      expect(comparison.status, await comparison.clone().text()).toBe(200);
      const { traces } = await comparison.json() as { traces: { semanticId: string; player: unknown[] }[] };
      const paired = alignLmuOpponentPositionTraces(await sourcePlayerRows(lapId, sourceFrames), interval, { step: 1 });
      if (!paired || "error" in paired) throw new Error("Rotated acquisition keys left no paired trace");
      expect(traces.map((trace) => trace.player)).toEqual(paired.traces.map((trace) => trace.player.map(encodeLmuResolvedValue)));
      for (const entry of interval.frames) {
        expect(entry.competitors.flatMap((competitor) => [
          competitor.channels["motion.competitor.position.x"],
          competitor.channels["motion.competitor.speed"],
          competitor.channels["motion.competitor.orientation"],
        ])).toEqual(expect.arrayContaining([
          expect.objectContaining({ provenance: expect.objectContaining({ sourceObservation: expect.any(Object) }) }),
        ]));
      }
    } finally {
      await Promise.all(sessionIds.map(deleteSession));
    }
  }, { timeout: 60_000 });

  test("separates native identity changes, clock resets, and vehicle reincarnation", async () => {
    initGameAdapters();
    registerServerGame(lmuServerAdapter);
    const baseFrames = [...fixtureFrames(makeLmuOpponentCapture(), "lmu")].slice(0, 450).map(({ bytes }) => Buffer.from(bytes));
    const scenarios = ["event", "session", "track", "clock", "incarnation"] as const;
    for (const scenario of scenarios) {
      let index = 0;
      function* transitionedFrames() {
        for (const bytes of baseFrames) {
          const native = decodeLMUSourceFrame(bytes);
          if (!native?.rawSharedMemory || !native.lmuContext) throw new Error("Missing native LMU fixture context");
          const segment = Math.floor(index / Math.ceil(baseFrames.length / 3));
          const memory = Buffer.from(native.rawSharedMemory);
          const scoring = memory.subarray(LMU_SCORING_INFO_OFFSET, LMU_SCORING_INFO_OFFSET + native.scoringInfo.length);
          let context = native.lmuContext;
          if (scenario === "event" && segment > 0) memory.writeInt32LE(segment === 1 ? 2 : 1, LMU_SESSION_EVENT_OFFSET);
          if (scenario === "session" && segment > 0) scoring.writeInt32LE(segment === 1 ? 2 : 1, LMU_SCORING_INFO.session);
          if (scenario === "track" && segment > 0) {
            scoring.fill(0, LMU_SCORING_INFO.trackName, LMU_SCORING_INFO.session);
            scoring.write(segment === 1 ? "Track B" : "Track A", LMU_SCORING_INFO.trackName);
          }
          if (scenario === "clock" && segment === 1) {
            const competitor = context.competitors?.find((entry) => !entry.isPlayer);
            const channel = competitor?.channels["race.competitor.scoring-time"];
            const rollback = typeof channel?.value === "number" ? channel.value - 10_000 : 0;
            scoring.writeDoubleLE(rollback, LMU_SCORING_INFO.currentElapsedTime);
            if (competitor && channel) {
              const competitors = context.competitors!.map((entry) => entry === competitor ? {
                ...entry, channels: { ...entry.channels, "race.competitor.scoring-time": { ...channel, value: rollback } },
              } : entry);
              context = { ...context, competitors };
            }
          }
          if (scenario === "incarnation" && segment > 0) {
            context = {
              ...context,
              competitors: context.competitors?.map((entry) => !entry.isPlayer
                ? { ...entry, incarnation: segment === 1 ? entry.incarnation + 1 : entry.incarnation }
                : entry),
            };
          }
          const frameBytes = encodeLMUSourceFrame(memory, native.captureTimestampMs, { context });
          if (!frameBytes) throw new Error("Unable to encode native identity transition");
          index++;
          yield frameBytes;
        }
      }
      const imported = await importSessionFrames(transitionedFrames(), "lmu", {
        opponentRetention: "retained", notifyDriverProfile: false,
      });
      const sessionIds = [...new Set(imported.laps.map((lap) => lap.sessionId))];
      try {
        await reconcileLmuOpponentIndexes({ awaitPreparation: true });
        const catalogs = await Promise.all(imported.laps.map(async (playerLap) => {
          const response = await replayRoutes.request(`/api/laps/${playerLap.lapId}/opponent-laps`, {
            headers: { "X-Game-Id": "lmu" },
          });
          expect(response.status, `${scenario} catalog status`).toBe(200);
          return await response.json() as {
            sessions: { sessionKey: string; vehicleId: number; incarnation: number }[];
            laps: { vehicleId: number; incarnation: number; opponentLapId: string }[];
          };
        }));
        for (const { lapId } of imported.laps) {
          const { intervals } = await expectStoredLapsMatchSource(lapId);
          expect(intervals.some((interval) => interval.coverage === "partial"), scenario).toBe(true);
        }
        if (scenario === "incarnation") {
          const incarnations = new Set(catalogs.flatMap((catalog) => catalog.laps
            .filter((lap) => lap.vehicleId !== 0).map((lap) => lap.incarnation)));
          expect(incarnations.size, scenario).toBeGreaterThan(1);
        } else {
          const nativeSessions = new Set(catalogs.flatMap((catalog) => catalog.sessions
            .map((session) => session.sessionKey)));
          expect(nativeSessions.size, scenario).toBeGreaterThan(1);
        }
      } finally {
        await Promise.all(sessionIds.map(deleteSession));
      }
    }
  }, { timeout: 120_000 });

  test("keeps a prepared empty opponent catalog ready", async () => {
    initGameAdapters();
    registerServerGame(lmuServerAdapter);
    function* playerOnlyFrames() {
      for (const { bytes } of fixtureFrames(makeLmuOpponentCapture(), "lmu").slice(0, 300)) {
        const native = decodeLMUSourceFrame(bytes);
        if (!native?.rawSharedMemory || !native.lmuContext) throw new Error("Fixture frame lacks decoded LMU source context");
        const encoded = encodeLMUSourceFrame(native.rawSharedMemory, native.captureTimestampMs, {
          context: {
            ...native.lmuContext,
            competitors: native.lmuContext.competitors?.filter((competitor) => competitor.isPlayer) ?? [],
          },
        });
        if (!encoded) throw new Error("Unable to encode player-only LMU fixture frame");
        yield encoded;
      }
    }
    const imported = await importSessionFrames(playerOnlyFrames(), "lmu", {
      opponentRetention: "retained", notifyDriverProfile: false,
    });
    const sessionIds = [...new Set(imported.laps.map((lap) => lap.sessionId))];
    try {
      await reconcileLmuOpponentIndexes({ awaitPreparation: true });
      const lapId = imported.laps[0]?.lapId;
      if (!lapId) throw new Error("Player-only LMU import produced no laps");
      const response = await replayRoutes.request(`/api/laps/${lapId}/opponent-laps`, { headers: { "X-Game-Id": "lmu" } });
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({
        opponentRetention: "retained", indexState: "ready", sessions: [], laps: [],
      });
    } finally {
      await Promise.all(sessionIds.map(deleteSession));
    }
  });
  test("keeps pending and failed index states readable without request-time preparation", async () => {
    initGameAdapters();
    registerServerGame(lmuServerAdapter);
    const { imported } = await importDefaultCapture();
    await reconcileLmuOpponentIndexes({ awaitPreparation: true });
    const lapId = imported.laps[0]!.lapId;
    const readyResponse = await replayRoutes.request(`/api/laps/${lapId}/opponent-laps`, { headers: { "X-Game-Id": "lmu" } });
    expect(readyResponse.status).toBe(200);
    const ready = await readyResponse.json() as { sourceRevision: string; indexState: string; sessions: unknown[]; laps: { opponentLapId: string }[] };
    expect(ready.indexState).toBe("ready");
    const source = await getLapReplaySource(lapId);
    const sourcePath = source!.captureManifestFile ?? source!.rawFile!;
    const statePath = `${sourcePath}.opponent-index/state.json`;
    const originalState = await readFile(statePath);
    const baseState = JSON.parse(originalState.toString("utf8")) as Record<string, unknown>;
    try {
      const queuedState = {
        ...baseState, indexState: "queued", sourceRevision: ready.sourceRevision,
        publicationPath: null, error: null,
      };
      await writeFile(statePath, JSON.stringify(queuedState));
      const expectNotReadyRoutes = async (indexState: "queued" | "waiting-finalization" | "building") => {
        const pendingCatalog = await replayRoutes.request(`/api/laps/${lapId}/opponent-laps`, { headers: { "X-Game-Id": "lmu" } });
        expect(pendingCatalog.status).toBe(200);
        expect(await pendingCatalog.json()).toMatchObject({ indexState, sessions: [], laps: [] });
        const pendingComparison = await replayRoutes.request(`/api/laps/${lapId}/opponent-comparison`, {
          method: "POST", headers: { "X-Game-Id": "lmu", "Content-Type": "application/json" },
          body: JSON.stringify({ opponentLapId: "missing", sourceRevision: ready.sourceRevision, step: 1 }),
        });
        expect(pendingComparison.status).toBe(409);
        expect(await pendingComparison.json()).toMatchObject({ code: "OPPONENT_INDEX_NOT_READY" });
        const pendingReplay = await replayRoutes.request(
          `/api/laps/${lapId}/opponent-laps/missing/semantic-telemetry?sourceRevision=${ready.sourceRevision}`,
          { headers: { "X-Game-Id": "lmu" } },
        );
        expect(pendingReplay.status).toBe(409);
        expect(await pendingReplay.json()).toMatchObject({ code: "OPPONENT_INDEX_NOT_READY" });
      };
      await expectNotReadyRoutes("queued");
      expect(JSON.parse(await readFile(statePath, "utf8")).indexState).toBe("queued");

      const releaseActive = registerActiveLmuOpponentSource(sourcePath, "live");
      try {
        await expectNotReadyRoutes("waiting-finalization");
      } finally {
        releaseActive();
      }

      const channel = new MessageChannel();
      const releaseTestPort = setLmuOpponentIndexTestPortForTest(channel.port1);
      const buildingBarrier = Promise.withResolvers<string>();
      channel.port2.on("message", (event: { type?: string; name?: string; id?: string }) => {
        if (event.type !== "barrier") return;
        if (event.name === "admission-granted") buildingBarrier.resolve(event.id!);
        else channel.port2.postMessage({ type: "release", id: event.id });
      });
      channel.port2.start();
      try {
        const preparation = reconcileLmuOpponentIndexes({ awaitPreparation: true });
        const barrierId = await buildingBarrier.promise;
        try {
          await expectNotReadyRoutes("building");
        } finally {
          channel.port2.postMessage({ type: "release", id: barrierId });
        }
        await preparation;
      } finally {
        releaseTestPort();
        channel.port2.close();
      }

      const failedState = { ...queuedState, indexState: "failed", error: "Controlled index failure" };
      await writeFile(statePath, JSON.stringify(failedState));
      const failedCatalog = await replayRoutes.request(`/api/laps/${lapId}/opponent-laps`, { headers: { "X-Game-Id": "lmu" } });
      expect(await failedCatalog.json()).toMatchObject({ indexState: "failed", sessions: [], laps: [] });
      const failedComparison = await replayRoutes.request(`/api/laps/${lapId}/opponent-comparison`, {
        method: "POST", headers: { "X-Game-Id": "lmu", "Content-Type": "application/json" },
        body: JSON.stringify({ opponentLapId: ready.laps[0]!.opponentLapId, sourceRevision: ready.sourceRevision, step: 1 }),
      });
      expect(failedComparison.status).toBe(422);
      expect(await failedComparison.json()).toMatchObject({ code: "OPPONENT_INDEX_FAILED" });
      const failedReplay = await replayRoutes.request(
        `/api/laps/${lapId}/opponent-laps/${ready.laps[0]!.opponentLapId}/semantic-telemetry?sourceRevision=${ready.sourceRevision}`,
        { headers: { "X-Game-Id": "lmu" } },
      );
      expect(failedReplay.status).toBe(422);
      expect(await failedReplay.json()).toMatchObject({ code: "OPPONENT_INDEX_FAILED" });
      expect(JSON.parse(await readFile(statePath, "utf8")).indexState).toBe("failed");
    } finally {
      await writeFile(statePath, originalState);
    }
    const restored = await replayRoutes.request(`/api/laps/${lapId}/opponent-laps`, { headers: { "X-Game-Id": "lmu" } });
    expect(await restored.json()).toEqual(ready);
  }, { timeout: 60_000 });
  test("revokes selected-file failures and repairs through reconciliation without request backfill", async () => {
    initGameAdapters();
    registerServerGame(lmuServerAdapter);
    const { imported } = await importDefaultCapture();
    await reconcileLmuOpponentIndexes({ awaitPreparation: true });
    const lapId = imported.laps[0]!.lapId;
    const catalogResponse = await replayRoutes.request(`/api/laps/${lapId}/opponent-laps`, { headers: { "X-Game-Id": "lmu" } });
    expect(catalogResponse.status).toBe(200);
    const catalog = await catalogResponse.json() as {
      sourceRevision: string; indexState: string; sessions: unknown[];
      laps: { opponentLapId: string }[];
    };
    expect(catalog.indexState).toBe("ready");
    const source = await getLapReplaySource(lapId);
    const captureSource = {
      rawFile: source!.captureManifestFile ?? source!.rawFile!, source: source!.source, gameId: "lmu" as const,
      carId: source!.carId ?? "", trackId: source!.trackId ?? "", captureFormatVersion: source!.captureFormatVersion,
    };
    const status = await getLmuOpponentIndexStatus(captureSource);
    const statePath = `${captureSource.rawFile}.opponent-index/state.json`;
    if (!status.publicationPath) throw new Error("Ready opponent index has no publication path");
    const index = await readLmuOpponentIndex(status.publicationPath, {
      sourceRevision: status.retention.sourceRevision, sourceDependencies: status.sourceDependencies,
    });
    const opponentLapId = catalog.laps[0]?.opponentLapId;
    if (!opponentLapId) throw new Error("Prepared opponent catalog has no laps");
    const interval = index.manifest.intervals.find((entry) => entry.opponentLapId === opponentLapId);
    if (!interval) throw new Error("Selected opponent interval is not in the index");
    const lapPath = join(dirname(status.publicationPath), interval.artifact.file);
    const damaged = await readFile(lapPath);
    damaged[damaged.length - 1] = damaged[damaged.length - 1]! ^ 1;
    await writeFile(lapPath, damaged);
    const metadataOnly = await replayRoutes.request(`/api/laps/${lapId}/opponent-laps`, { headers: { "X-Game-Id": "lmu" } });
    expect(metadataOnly.status).toBe(200);
    expect(await metadataOnly.json()).toMatchObject({ indexState: "ready", sessions: catalog.sessions, laps: catalog.laps });

    const selectedComparison = await replayRoutes.request(`/api/laps/${lapId}/opponent-comparison`, {
      method: "POST", headers: { "X-Game-Id": "lmu", "Content-Type": "application/json" },
      body: JSON.stringify({ opponentLapId, sourceRevision: catalog.sourceRevision, step: 1 }),
    });
    expect(selectedComparison.status).toBe(422);
    expect(await selectedComparison.json()).toMatchObject({ code: "OPPONENT_DATA_UNAVAILABLE" });
    expect(await reconcileLmuOpponentIndexes({ awaitPreparation: true })).toBe("ready");
    const repairedStatus = await getLmuOpponentIndexStatus(captureSource);
    expect(repairedStatus.indexState).toBe("ready");
    expect(repairedStatus.publicationPath).not.toBe(status.publicationPath);
    const repairedCatalog = await replayRoutes.request(`/api/laps/${lapId}/opponent-laps`, { headers: { "X-Game-Id": "lmu" } });
    expect(await repairedCatalog.json()).toMatchObject({ indexState: "ready", sessions: catalog.sessions, laps: catalog.laps });
    const repairedIndex = await readLmuOpponentIndex(repairedStatus.publicationPath!, {
      sourceRevision: repairedStatus.retention.sourceRevision, sourceDependencies: repairedStatus.sourceDependencies,
    });
    const repairedInterval = repairedIndex.manifest.intervals.find((entry) => entry.opponentLapId === opponentLapId);
    if (!repairedInterval || !repairedStatus.publicationPath) throw new Error("Repaired opponent interval has no lap file");
    await rm(join(dirname(repairedStatus.publicationPath), repairedInterval.artifact.file));
    const selectedReplay = await replayRoutes.request(
      `/api/laps/${lapId}/opponent-laps/${opponentLapId}/semantic-telemetry?sourceRevision=${catalog.sourceRevision}`,
      { headers: { "X-Game-Id": "lmu" } },
    );
    expect(selectedReplay.status).toBe(422);
    expect(await selectedReplay.json()).toMatchObject({ code: "OPPONENT_DATA_UNAVAILABLE" });
    expect(await reconcileLmuOpponentIndexes({ awaitPreparation: true })).toBe("ready");
    const finalStatus = await getLmuOpponentIndexStatus(captureSource);
    expect(finalStatus.indexState).toBe("ready");
    expect(finalStatus.publicationPath).not.toBe(repairedStatus.publicationPath);
    const restoredReplay = await replayRoutes.request(
      `/api/laps/${lapId}/opponent-laps/${opponentLapId}/semantic-telemetry?sourceRevision=${catalog.sourceRevision}`,
      { headers: { "X-Game-Id": "lmu" } },
    );
    expect(restoredReplay.status).toBe(200);
    const readyState = await readFile(statePath);

    const indexBytes = await readFile(finalStatus.publicationPath!);
    const incompatibleManifest = JSON.parse(indexBytes.toString("utf8")) as { schemaVersion: number };
    incompatibleManifest.schemaVersion = 999;
    const incompatibleBytes = Buffer.from(JSON.stringify(incompatibleManifest));
    await writeFile(finalStatus.publicationPath!, incompatibleBytes);
    const incompatibleCatalog = await replayRoutes.request(`/api/laps/${lapId}/opponent-laps`, { headers: { "X-Game-Id": "lmu" } });
    expect(incompatibleCatalog.status).toBe(200);
    expect(await incompatibleCatalog.json()).toMatchObject({ indexState: "queued", sessions: [], laps: [] });
    const incompatibleReplay = await replayRoutes.request(
      `/api/laps/${lapId}/opponent-laps/${opponentLapId}/semantic-telemetry?sourceRevision=${catalog.sourceRevision}`,
      { headers: { "X-Game-Id": "lmu" } },
    );
    expect(incompatibleReplay.status).toBe(409);
    expect(await incompatibleReplay.json()).toMatchObject({ code: "OPPONENT_INDEX_NOT_READY" });
    expect(await readFile(finalStatus.publicationPath!)).toEqual(incompatibleBytes);
    expect(await readFile(statePath)).toEqual(readyState);

    await reconcileLmuOpponentIndexes({ awaitPreparation: true });
    const preparedAgain = await replayRoutes.request(`/api/laps/${lapId}/opponent-laps`, { headers: { "X-Game-Id": "lmu" } });
    expect(preparedAgain.status).toBe(200);
    expect(await preparedAgain.json()).toMatchObject({
      indexState: "ready", sessions: catalog.sessions, laps: catalog.laps,
    });
  }, { timeout: 60_000 });
  test("swapped lap files and damaged player rows are rebuilt instead of served", async () => {
    initGameAdapters();
    registerServerGame(lmuServerAdapter);
    const { imported } = await importDefaultCapture();
    await reconcileLmuOpponentIndexes({ awaitPreparation: true });
    const lapId = imported.laps[0]!.lapId;
    const { publicationPath, index } = await readyIndexForLap(lapId);
    const { sourceRevision } = index.manifest;
    const [first, second] = index.manifest.intervals;
    if (!first || !second) throw new Error("Fixture needs two opponent laps");
    const expected = await (await requestSemanticTelemetry(lapId, first.opponentLapId, sourceRevision)).json();

    // Both files are intact and match their recorded hashes; only their own headers show the exchange.
    const manifest = JSON.parse(await readFile(publicationPath, "utf8")) as { intervals: { opponentLapId: string; artifact: unknown }[] };
    const entry = (opponentLapId: string) => manifest.intervals.find((interval) => interval.opponentLapId === opponentLapId)!;
    entry(first.opponentLapId).artifact = second.artifact;
    entry(second.opponentLapId).artifact = first.artifact;
    await writeFile(publicationPath, JSON.stringify(manifest));
    const swapped = await requestSemanticTelemetry(lapId, first.opponentLapId, sourceRevision);
    expect(swapped.status).toBe(422);
    expect(await swapped.json()).toMatchObject({ code: "OPPONENT_DATA_UNAVAILABLE" });
    expect(await reconcileLmuOpponentIndexes({ awaitPreparation: true })).toBe("ready");
    const rebuilt = await requestSemanticTelemetry(lapId, first.opponentLapId, sourceRevision);
    expect(rebuilt.status).toBe(200);
    expect(await rebuilt.json()).toEqual(expected);

    const current = await readyIndexForLap(lapId);
    const playerArtifact = current.index.manifest.playerLapFacts.find((facts) => facts.playerLapId === lapId)!.artifact!;
    await writeFile(join(dirname(current.publicationPath), playerArtifact.file), "not a lap file");
    const damaged = await requestComparison(lapId, first.opponentLapId, sourceRevision);
    expect(damaged.status).toBe(422);
    expect(await damaged.json()).toMatchObject({ code: "OPPONENT_DATA_UNAVAILABLE" });
    expect(await reconcileLmuOpponentIndexes({ awaitPreparation: true })).toBe("ready");
    expect((await requestComparison(lapId, first.opponentLapId, sourceRevision)).status).toBe(200);
  }, { timeout: 60_000 });
  test("rejects changed native identities and requires explicit preparation after restoration", async () => {
    initGameAdapters();
    registerServerGame(lmuServerAdapter);
    const { imported } = await importDefaultCapture();
    await reconcileLmuOpponentIndexes({ awaitPreparation: true });
    const lapId = imported.laps[0]!.lapId;
    const response = await replayRoutes.request(`/api/laps/${lapId}/opponent-laps`, { headers: { "X-Game-Id": "lmu" } });
    expect(response.status).toBe(200);
    const body = await response.json() as {
      sourceRevision: string; indexState: string; opponentAvailability: string | null;
      sessions: unknown[]; laps: { opponentLapId: string }[];
    };
    expect(body.indexState).toBe("ready");
    const source = await getLapReplaySource(lapId);
    const manifestPath = source!.captureManifestFile!;
    const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
    const companionPath = join(dirname(manifestPath), manifest.opponentCompanion.file);
    const companion = await readFile(companionPath);
    const damaged = Buffer.from(companion);
    damaged[damaged.length - 1] = damaged[damaged.length - 1]! ^ 1;
    await writeFile(companionPath, damaged);
    const changed = await replayRoutes.request(`/api/laps/${lapId}/opponent-laps`, { headers: { "X-Game-Id": "lmu" } });
    expect(changed.status).toBe(200);
    const changedBody = await changed.json() as typeof body;
    expect(changedBody.indexState).not.toBe("ready");
    expect(changedBody.sessions).toEqual([]);
    expect(changedBody.laps).toEqual([]);

    await writeFile(companionPath, companion);
    const restoredBeforePreparation = await replayRoutes.request(`/api/laps/${lapId}/opponent-laps`, { headers: { "X-Game-Id": "lmu" } });
    const staleBody = await restoredBeforePreparation.json() as typeof body;
    expect(staleBody.indexState).not.toBe("ready");
    expect(staleBody.sessions).toEqual([]);
    expect(staleBody.laps).toEqual([]);

    await reconcileLmuOpponentIndexes({ awaitPreparation: true });
    const repaired = await replayRoutes.request(`/api/laps/${lapId}/opponent-laps`, { headers: { "X-Game-Id": "lmu" } });
    const repairedBody = await repaired.json() as typeof body;
    expect(repairedBody).toMatchObject({ indexState: "ready", sessions: body.sessions, laps: body.laps });

    await rm(companionPath);
    const missingResponse = await replayRoutes.request(`/api/laps/${lapId}/opponent-laps`, { headers: { "X-Game-Id": "lmu" } });
    const missing = await missingResponse.json() as typeof body;
    expect(missing).toMatchObject({
      indexState: "not-required", opponentAvailability: "missing", sessions: [], laps: [],
    });
    const unavailableComparison = await replayRoutes.request(`/api/laps/${lapId}/opponent-comparison`, {
      method: "POST", headers: { "X-Game-Id": "lmu", "Content-Type": "application/json" },
      body: JSON.stringify({ opponentLapId: body.laps[0]!.opponentLapId, sourceRevision: missing.sourceRevision, step: 1 }),
    });
    expect(unavailableComparison.status).toBe(422);
    expect(await unavailableComparison.json()).toMatchObject({ code: "OPPONENT_DATA_UNAVAILABLE" });
    const unavailableReplay = await replayRoutes.request(
      `/api/laps/${lapId}/opponent-laps/${body.laps[0]!.opponentLapId}/semantic-telemetry?sourceRevision=${missing.sourceRevision}`,
      { headers: { "X-Game-Id": "lmu" } },
    );
    expect(unavailableReplay.status).toBe(422);
    expect(await unavailableReplay.json()).toMatchObject({ code: "OPPONENT_DATA_UNAVAILABLE" });

    await writeFile(companionPath, companion);
    await reconcileLmuOpponentIndexes({ awaitPreparation: true });
    const finalResponse = await replayRoutes.request(`/api/laps/${lapId}/opponent-laps`, { headers: { "X-Game-Id": "lmu" } });
    expect(await finalResponse.json()).toMatchObject({ indexState: "ready", sessions: body.sessions, laps: body.laps });
  }, { timeout: 60_000 });
  test("estimates only bounded race-line connectors for both sides of an imported comparison", async () => {
    initGameAdapters();
    registerServerGame(lmuServerAdapter);
    const imported = await importSessionBin(makeLmuOpponentCapture({ raceLineBoundaryFixture: true }), "lmu", { notifyDriverProfile: false });
    const sessionIds = [...new Set(imported.laps.map((lap) => lap.sessionId))];
    try {
      await reconcileLmuOpponentIndexes({ awaitPreparation: true });
      const headers = { "X-Game-Id": "lmu" };
      const lapId = imported.laps[0]!.lapId;
      const catalogResponse = await replayRoutes.request(`/api/laps/${lapId}/opponent-laps`, { headers });
      expect(catalogResponse.status).toBe(200);
      const catalog = await catalogResponse.json() as OpponentLapCatalog;
      const candidate = catalog.laps.find((lap) => lap.mode === "telemetry" && lap.coverage === "complete");
      if (!candidate) throw new Error("No completed opponent interval spans the recorded boundary gaps");
      const [playerResponse, opponentResponse] = await Promise.all([
        replayRoutes.request(`/api/laps/${lapId}/semantic-telemetry`, { headers }),
        replayRoutes.request(
          `/api/laps/${lapId}/opponent-laps/${candidate.opponentLapId}/semantic-telemetry?sourceRevision=${catalog.sourceRevision}`,
          { headers },
        ),
      ]);
      expect(playerResponse.status, await playerResponse.clone().text()).toBe(200);
      expect(opponentResponse.status, await opponentResponse.clone().text()).toBe(200);
      const player = prepareSpectateLap(await playerResponse.json() as SemanticLapTelemetry, undefined, "a", { preserveLapDistance: true });
      const opponent = prepareSpectateLap(await opponentResponse.json() as OpponentSemanticLapTelemetry, undefined, "b", { preserveLapDistance: true });
      const coordinatesPerSegment = 6;
      expect(estimatedRaceLineSegments(player.samples, false, player.maximumGapSeconds)).toHaveLength(2 * coordinatesPerSegment);
      expect(estimatedRaceLineSegments(opponent.samples, true, opponent.maximumGapSeconds)).toHaveLength(2 * coordinatesPerSegment);
    } finally {
      await Promise.all(sessionIds.map(deleteSession));
    }
  }, { timeout: 60_000 });
  const readOpponents = async (lapId: number) => {
    const response = await replayRoutes.request(`/api/laps/${lapId}/opponent-laps`, { headers: { "X-Game-Id": "lmu" } });
    expect(response.status, await response.clone().text()).toBe(200);
    const catalog = await response.json() as OpponentLapCatalog;
    expect(catalog).toMatchObject({ indexState: "ready", opponentRetention: "retained" });
    return catalog;
  };
  const readOpponentReplay = async (lapId: number, catalog: OpponentLapCatalog, opponentLapId: string) => {
    const response = await replayRoutes.request(
      `/api/laps/${lapId}/opponent-laps/${opponentLapId}/semantic-telemetry?sourceRevision=${encodeURIComponent(catalog.sourceRevision)}`, { headers: { "X-Game-Id": "lmu" } },
    );
    expect(response.status, await response.clone().text()).toBe(200);
    return await response.json() as OpponentSemanticLapTelemetry;
  };

  test("opponent replay keeps the native 200 ms scoring cadence up to a real source gap", async () => {
    initGameAdapters();
    registerServerGame(lmuServerAdapter);
    const imported = await importSessionBin(makeLmuOpponentCapture({ frequencyHz: 20, opponentScoringHz: 5, raceLineBoundaryFixture: true }), "lmu", { notifyDriverProfile: false });
    try {
      await reconcileLmuOpponentIndexes({ awaitPreparation: true });
      const lapId = imported.laps[0]!.lapId;
      const catalog = await readOpponents(lapId);
      const { envelopes } = await readOpponentReplay(lapId, catalog, catalog.laps.find((lap) => lap.mode === "telemetry")!.opponentLapId);
      const steps = envelopes.slice(1).map((frame, index) => ({
        sequence: frame.sequence - envelopes[index]!.sequence, milliseconds: Math.round(frame.observedAt.milliseconds - envelopes[index]!.observedAt.milliseconds),
      }));
      const gap = steps.findIndex((step) => step.sequence > 1 || step.milliseconds > 300);
      expect(gap).toBeGreaterThan(0);
      expect(steps[gap]!.milliseconds).toBe(1000);
      expect(steps.slice(0, gap).filter((step) => step.sequence !== 1 || step.milliseconds !== 200)).toEqual([]);
    } finally {
      await Promise.all([...new Set(imported.laps.map((lap) => lap.sessionId))].map(deleteSession));
    }
  }, { timeout: 120_000 });

  test("a real recording replays an opponent from its first native sample and compares it", async () => {
    initGameAdapters();
    registerServerGame(lmuServerAdapter);
    const imported = await importSessionBin(await readFile(fixturePath("sessions/lmu-real-opponents-2026-10-22.bin.gz")), "lmu", { notifyDriverProfile: false });
    try {
      await reconcileLmuOpponentIndexes({ awaitPreparation: true });
      const { lapId } = imported.laps.find((lap) => lap.lapNumber === 3)!;
      const catalog = await readOpponents(lapId);
      const candidate = catalog.laps.find((lap) => lap.mode === "telemetry" && lap.coverage === "partial")!;
      expect(catalog.sessions.find((session) => session.lapIds.includes(candidate.opponentLapId))).toMatchObject({ driverName: "Monsieur PTITRAIN", vehicleId: 16 });
      const { envelopes } = await readOpponentReplay(lapId, catalog, candidate.opponentLapId);
      const values = (semanticId: string) => envelopes.map((frame) => frame.values.find((value) => value.semanticId === semanticId)?.value);
      expect(envelopes[0]!.receivedAt).toEqual({ domain: "wall-clock", milliseconds: 1792706591752 });
      expect(values("motion.position-x").slice(0, 2)).toEqual([-205.96434020996094, -204.44955444335938]);
      expect(values("motion.speed")[0]).toBeCloseTo(66.98654314993927);
      const heights = values("motion.position-y").filter((height) => typeof height === "number");
      expect(heights.some((height) => height !== 0)).toBe(true);
      expect(new Set(heights).size).toBeGreaterThan(1);
      const sequenceSteps = envelopes.slice(1).map((frame, index) => frame.sequence - envelopes[index]!.sequence);
      expect(Math.min(...sequenceSteps)).toBeGreaterThan(0);
      expect(Math.max(...sequenceSteps)).toBeGreaterThan(1);
      const comparison = await replayRoutes.request(`/api/laps/${lapId}/opponent-comparison`, {
        method: "POST", headers: { "X-Game-Id": "lmu", "Content-Type": "application/json" },
        body: JSON.stringify({ opponentLapId: candidate.opponentLapId, sourceRevision: catalog.sourceRevision, step: 1 }),
      });
      expect(comparison.status, await comparison.clone().text()).toBe(200);
      const { traces } = await comparison.json() as { traces: { semanticId: string; player: unknown[]; opponent: unknown[] }[] };
      expect(traces.map((trace) => trace.semanticId)).toEqual(expect.arrayContaining(["motion.position-x", "motion.position-z"]));
      expect(traces.every((trace) => trace.player.length === trace.opponent.length)).toBe(true);
    } finally {
      await Promise.all([...new Set(imported.laps.map((lap) => lap.sessionId))].map(deleteSession));
    }
  }, { timeout: 120_000 });

  test("all 15 opponents of a real grid are listed apart from the player, each with its own laps", async () => {
    initGameAdapters();
    registerServerGame(lmuServerAdapter);
    const imported = await importSessionBin(await readFile(fixturePath("sessions/lmu-real-opponents-grid-2026-10-22.bin.gz")), "lmu", { notifyDriverProfile: false });
    try {
      await reconcileLmuOpponentIndexes({ awaitPreparation: true });
      const catalog = await readOpponents(imported.laps[0]!.lapId);
      expect(catalog.sessions.map((session) => session.vehicleId).sort((a, b) => a - b)).toEqual([16, 17, 18, 20, 22, 24, 30, 32, 34, 35, 37, 47, 50, 51, 53]);
      const names = new Map(catalog.sessions.map((session) => [session.vehicleId, session.driverName]));
      expect([names.get(16), names.get(17)]).toEqual(["Monsieur PTITRAIN", "cleverson santos"]);
      expect([...names.values()]).not.toContain("A Cooper#3593");
      expect(new Set(catalog.sessions.map((session) => session.opponentSessionId)).size).toBe(15);
      for (const session of catalog.sessions) {
        expect(session.lapIds).toEqual(catalog.laps.filter((lap) => lap.vehicleId === session.vehicleId && lap.incarnation === session.incarnation).map((lap) => lap.opponentLapId));
      }
      const comparable = catalog.laps.filter((lap) => lap.mode === "telemetry");
      expect(comparable.length).toBeGreaterThan(0);
      expect(comparable.filter((lap) => lap.validity !== "unknown" || lap.coverage !== "partial")).toEqual([]);
    } finally {
      await Promise.all([...new Set(imported.laps.map((lap) => lap.sessionId))].map(deleteSession));
    }
  }, { timeout: 120_000 });

  test("opponents with timing only stay comparable, and opponents without comparable data are marked unavailable", async () => {
    initGameAdapters();
    registerServerGame(lmuServerAdapter);
    const modesOf = async (capture: Buffer) => {
      const imported = await importSessionBin(capture, "lmu", { notifyDriverProfile: false });
      try {
        await reconcileLmuOpponentIndexes({ awaitPreparation: true });
        return await readOpponents(imported.laps[0]!.lapId);
      } finally {
        await Promise.all([...new Set(imported.laps.map((lap) => lap.sessionId))].map(deleteSession));
      }
    };
    const mixed = await modesOf(makeLmuOpponentCapture({ identity: "timing-only", timingOnlyOpponent: true }));
    expect(mixed.laps.some((lap) => lap.mode === "timing-only" && lap.lapTime.value === 18)).toBe(true);
    expect(mixed.laps.some((lap) => lap.mode === "telemetry" && lap.coverage === "partial")).toBe(true);
    expect(mixed.laps.some((lap) => lap.mode === "unavailable")).toBe(true);
    const unavailable = await modesOf(makeLmuOpponentCapture({ identity: "unavailable", opponentMode: "unavailable" }));
    expect(unavailable.sessions).toHaveLength(1);
    expect(unavailable.laps.length).toBeGreaterThan(0);
    expect(unavailable.laps.filter((lap) => lap.mode !== "unavailable" || lap.lapTime.state === "ok" || !lap.reasons.includes("no-comparable-data"))).toEqual([]);
  }, { timeout: 120_000 });

  test("compares lap times only when the player lap has no scoring rows", async () => {
    initGameAdapters();
    registerServerGame(lmuServerAdapter);
    function* withoutScoringRows() {
      for (const { bytes } of fixtureFrames(makeLmuOpponentCapture(), "lmu").slice(0, 500)) {
        const native = decodeLMUSourceFrame(bytes);
        if (!native?.rawSharedMemory || !native.lmuContext) throw new Error("Missing native LMU fixture context");
        const { competitors: _competitors, ...context } = native.lmuContext;
        const encoded = encodeLMUSourceFrame(native.rawSharedMemory, native.captureTimestampMs, { context });
        if (!encoded) throw new Error("Unable to encode frame without scoring rows");
        yield encoded;
      }
    }
    const imported = await importSessionFrames(withoutScoringRows(), "lmu", { opponentRetention: "retained", notifyDriverProfile: false });
    const sessionIds = [...new Set(imported.laps.map((lap) => lap.sessionId))];
    try {
      await reconcileLmuOpponentIndexes({ awaitPreparation: true });
      const { lapId } = imported.laps[1]!;
      const { index } = await readyIndexForLap(lapId);
      expect(index.manifest.playerLapFacts.find((facts) => facts.playerLapId === lapId)).toMatchObject({ artifact: null, comparableChannelIds: [] });
      const timed = (await readOpponents(lapId)).laps.find((lap) => lap.lapTime.state === "ok")!;
      expect(timed).toMatchObject({ mode: "timing-only", lapTime: { value: 18 } });
      const reads = await measureOpponentReads(async () => {
        const response = await requestComparison(lapId, timed.opponentLapId, index.manifest.sourceRevision);
        expect(response.status, await response.clone().text()).toBe(200);
        const { lapTime } = (await getLapById(lapId))!;
        expect(await response.json()).toMatchObject({ mode: "timing-only", traces: [], lapDeltaSeconds: { state: "ok", value: lapTime - 18 } });
      });
      expect(reads).toMatchObject({ artifactsRead: 1, playerArtifactsRead: 0, companionOpens: 0 });
    } finally {
      await Promise.all(sessionIds.map(deleteSession));
    }
  }, { timeout: 60_000 });

  // Removes the shared capture's opponents, so it must run last.
  test("imports native capture and returns completed/partial timing through HTTP", async () => {
    initGameAdapters();
    registerServerGame(lmuServerAdapter);
    const { imported, sessionIds } = await importDefaultCapture();
    const lapId = imported.laps[0]!.lapId;
    await reconcileLmuOpponentIndexes({ awaitPreparation: true });
    enableParserInstrumentation(true);
    resetParserInstrumentation();
    let response: Response;
    try {
      response = await replayRoutes.request(`/api/laps/${lapId}/opponent-laps`, { headers: { "X-Game-Id": "lmu" } });
    } finally {
      const instrumentation = getParserInstrumentation();
      enableParserInstrumentation(false);
      expect(instrumentation).toMatchObject({
        sourceFramesScanned: 0, parserStatePrimes: 0, indexSamplesMaterialized: 0, fullPacketsMaterialized: 0,
      });
    }
    expect(response.status).toBe(200);
    const body = await response.json() as {
      indexState: string;
      sourceRevision: string;
      sessions: readonly OpponentSessionSummary[];
      laps: { opponentLapId: string; sessionKey: string; vehicleId: number; incarnation: number;
        lapNumber: number | null; lapTime: { value: number | null; state: string }; coverage: string }[];
    };
    expect(body.indexState).toBe("ready");
    const replaySource = (await getLapReplaySource(lapId))!;
    const captureSource = {
      rawFile: replaySource.captureManifestFile ?? replaySource.rawFile!, source: replaySource.source,
      gameId: "lmu" as const, carId: replaySource.carId ?? "", trackId: replaySource.trackId ?? "",
      captureFormatVersion: replaySource.captureFormatVersion,
    };
    const indexStatus = await getLmuOpponentIndexStatus(captureSource);
    expect(indexStatus.indexState).toBe("ready");
    const index = await readLmuOpponentIndex(indexStatus.publicationPath!, {
      sourceRevision: indexStatus.retention.sourceRevision, sourceDependencies: indexStatus.sourceDependencies,
    });
    const playerFacts = index.manifest.playerLapFacts.find((facts) => facts.playerLapId === lapId);
    expect(playerFacts).toBeDefined();
    const sourceFrames = await readLmuOpponentCaptureFrames(captureSource, indexStatus.retention.sourceRevision);
    const intervals = indexLmuOpponentLaps(sourceFrames);
    const referenceLaps = sortLmuOpponentLapSummaries(intervals.map((interval) => {
      const summary = summarizeLmuOpponentInterval(interval, new Set(playerFacts!.comparableChannelIds));
      return {
        ...summary,
        lapTime: encodeLmuResolvedValue(summary.lapTime),
        sectors: summary.sectors.map((sector) => ({ ...sector, duration: encodeLmuResolvedValue(sector.duration) })),
      };
    }));
    expect(body.laps).toEqual(referenceLaps);
    expect(body.sessions).toEqual(groupLmuOpponentSessions(referenceLaps));
    const repeated = await replayRoutes.request(`/api/laps/${lapId}/opponent-laps`, { headers: { "X-Game-Id": "lmu" } });
    const repeatedBody = await repeated.json() as typeof body;
    expect(body.sessions).toEqual(repeatedBody.sessions);
    expect(body.sessions.length).toBeGreaterThan(0);
    expect(new Set(body.sessions.map((session) => session.opponentSessionId)).size).toBe(body.sessions.length);
    for (const session of body.sessions) {
      const grouped = body.laps.filter((lap) => lap.sessionKey === session.sessionKey &&
        lap.vehicleId === session.vehicleId && lap.incarnation === session.incarnation)
        .sort((a, b) => (a.lapNumber ?? 0) - (b.lapNumber ?? 0) || a.opponentLapId.localeCompare(b.opponentLapId))
        .map((lap) => lap.opponentLapId);
      expect(session.lapIds).toEqual(grouped);
    }
    expect(body.laps.every((lap) => body.sessions.some((session) => session.lapIds.includes(lap.opponentLapId)))).toBe(true);
    const completed = body.laps.find((lap) => lap.coverage === "complete");
    const partial = body.laps.findLast((lap) => lap.coverage === "partial");
    expect(completed?.lapTime.value).toBe(18);
    expect(partial?.lapTime).toMatchObject({ value: null, state: "missing" });
    const unauthenticated = await replayRoutes.request(`/api/laps/${lapId}/opponent-laps`);
    expect(unauthenticated.status).toBe(400);
    const wrongGame = await replayRoutes.request(`/api/laps/${lapId}/opponent-laps`, { headers: { "X-Game-Id": "ac-evo" } });
    expect(wrongGame.status).toBe(404);
    expect(await wrongGame.json()).toMatchObject({ code: "LAP_NOT_FOUND" });
    const missingLap = await replayRoutes.request("/api/laps/999999999/opponent-laps", { headers: { "X-Game-Id": "lmu" } });
    expect(missingLap.status).toBe(404);
    expect(await missingLap.json()).toMatchObject({ code: "LAP_NOT_FOUND" });
    const missingOpponentComparison = await replayRoutes.request(`/api/laps/${lapId}/opponent-comparison`, {
      method: "POST", headers: { "X-Game-Id": "lmu", "Content-Type": "application/json" },
      body: JSON.stringify({ opponentLapId: "missing-opponent", sourceRevision: body.sourceRevision, step: 1 }),
    });
    expect(missingOpponentComparison.status).toBe(404);
    expect(await missingOpponentComparison.json()).toMatchObject({ code: "OPPONENT_LAP_NOT_FOUND" });
    const missingOpponentReplay = await replayRoutes.request(
      `/api/laps/${lapId}/opponent-laps/missing-opponent/semantic-telemetry?sourceRevision=${body.sourceRevision}`,
      { headers: { "X-Game-Id": "lmu" } },
    );
    expect(missingOpponentReplay.status).toBe(404);
    expect(await missingOpponentReplay.json()).toMatchObject({ code: "OPPONENT_LAP_NOT_FOUND" });
    expect(JSON.stringify(body)).not.toContain("BigInt");
    enableParserInstrumentation(true);
    resetParserInstrumentation();
    let semantic: Response;
    try {
      semantic = await replayRoutes.request(
        `/api/laps/${lapId}/opponent-laps/${completed!.opponentLapId}/semantic-telemetry?sourceRevision=${body.sourceRevision}`,
        { headers: { "X-Game-Id": "lmu" } },
      );
    } finally {
      const instrumentation = getParserInstrumentation();
      enableParserInstrumentation(false);
      expect(instrumentation).toMatchObject({
        sourceFramesScanned: 0, parserStatePrimes: 0, indexSamplesMaterialized: 0, fullPacketsMaterialized: 0,
      });
    }
    expect(semantic.status, await semantic.clone().text()).toBe(200);
    const replay = await semantic.json() as {
      requestedSemanticIds: string[];
      envelopes: { sequence: number; values: { semanticId: string }[] }[];
    };
    const completedInterval = intervals.find((interval) => interval.opponentLapId === completed!.opponentLapId);
    if (!completedInterval) throw new Error("Completed catalog summary has no authoritative interval");
    const referenceEnvelopes = buildLmuOpponentSemanticFrames(completedInterval)
      .map((envelope) => ({ ...envelope, values: envelope.values.map(encodeLmuResolvedValue) }));
    expect(replay.envelopes).toEqual(JSON.parse(JSON.stringify(referenceEnvelopes)));
    expect(replay.requestedSemanticIds).toEqual(
      [...new Set(referenceEnvelopes.flatMap((envelope) => envelope.values.map((value) => value.semanticId)))].sort(),
    );
    const playerRows = await sourcePlayerRows(lapId, sourceFrames);
    const expectedTraces = alignLmuOpponentPositionTraces(playerRows, completedInterval, { step: 1 });
    if (!expectedTraces || "error" in expectedTraces) throw new Error("Completed opponent interval has no expected paired trace");
    const comparisonResponse = await replayRoutes.request(`/api/laps/${lapId}/opponent-comparison`, {
      method: "POST", headers: { "X-Game-Id": "lmu", "Content-Type": "application/json" },
      body: JSON.stringify({ opponentLapId: completed!.opponentLapId, sourceRevision: body.sourceRevision, step: 1 }),
    });
    expect(comparisonResponse.status, await comparisonResponse.clone().text()).toBe(200);
    const comparison = await comparisonResponse.json() as {
      opponent: unknown; traces: { semanticId: string; unit: string; distanceMeters: number[]; player: unknown[]; opponent: unknown[] }[];
    };
    expect(comparison.opponent).toEqual(completed);
    expect(comparison.traces).toEqual(expectedTraces.traces.map((trace) => ({
      ...trace,
      player: trace.player.map(encodeLmuResolvedValue),
      opponent: trace.opponent.map(encodeLmuResolvedValue),
    })));
    const racingRead = replayRoutes.request(
      `/api/laps/${lapId}/opponent-laps/${completed!.opponentLapId}/semantic-telemetry?sourceRevision=${body.sourceRevision}`,
      { headers: { "X-Game-Id": "lmu" } },
    );
    const maintenance = getRecordingMaintenanceController();
    const fibersBeforeRemoval = new Set(maintenance.fibers);
    await startSessionOpponentRemoval({ sessionIds });
    const removalFibers = [...maintenance.fibers].filter((fiber) => !fibersBeforeRemoval.has(fiber));
    expect(removalFibers).toHaveLength(1);
    const removalFiberCompletion = removalFibers.map((fiber) => {
      const { promise, resolve } = Promise.withResolvers<void>();
      fiber.addObserver(() => resolve());
      return promise;
    });
    await Promise.all(removalFiberCompletion);
    const removalStatus = getSessionOpponentRemovalStatus();
    expect(["success", "partial"]).toContain(removalStatus.status);
    expect(removalStatus).toMatchObject({ removedSessionIds: sessionIds, skipped: [], failed: [] });
    if (removalStatus.status === "partial") {
      expect(removalStatus.cleanupPendingSessionIds).toEqual(sessionIds);
    } else {
      expect(removalStatus.cleanupPendingSessionIds).toEqual([]);
    }
    const removedCatalog = await replayRoutes.request(`/api/laps/${lapId}/opponent-laps`, { headers: { "X-Game-Id": "lmu" } });
    expect(removedCatalog.status).toBe(200);
    const raced = await racingRead;
    expect([200, 409, 410]).toContain(raced.status);
    if (raced.status === 409) expect(await raced.json()).toMatchObject({ code: "SOURCE_CHANGED" });
    if (raced.status === 410) expect(await raced.json()).toMatchObject({ code: "OPPONENT_DATA_REMOVED" });
    await recoverPendingOpponentRemovalCleanup();
    const cleanupStatus = getSessionOpponentRemovalStatus();
    const removedSource = (await getLapReplaySource(lapId))!;
    const removedManifestPath = removedSource.captureManifestFile!;
    const removedManifest = JSON.parse(await readFile(removedManifestPath, "utf8")) as {
      opponentRetention: string;
      opponentCompanion?: { file: string } | null;
      cleanupPending?: string[];
    };
    expect(removedManifest.opponentCompanion?.file).toBeTruthy();
    const opponentCompanionPath = join(dirname(removedManifestPath), removedManifest.opponentCompanion!.file);
    const pendingCleanup = removedManifest.cleanupPending ?? [];
    expect(removedManifest.opponentRetention).toBe("removed");
    await expect(readdir(dirname(indexStatus.publicationPath!))).rejects.toMatchObject({ code: "ENOENT" });
    expect(cleanupStatus).toMatchObject({
      status: pendingCleanup.length ? "partial" : "success",
      removedSessionIds: sessionIds,
      cleanupPendingSessionIds: pendingCleanup.length ? sessionIds : [],
      skipped: [], failed: [],
    });
    if (pendingCleanup.length) {
      for (const pendingPath of pendingCleanup) {
        expect(await readFile(join(dirname(removedManifestPath), pendingPath))).toBeInstanceOf(Buffer);
      }
      expect(await readFile(opponentCompanionPath)).toBeInstanceOf(Buffer);
    } else {
      await expect(readFile(opponentCompanionPath)).rejects.toMatchObject({ code: "ENOENT" });
    }
    const stale = await replayRoutes.request(
      `/api/laps/${lapId}/opponent-laps/${completed!.opponentLapId}/semantic-telemetry?sourceRevision=${body.sourceRevision}`,
      { headers: { "X-Game-Id": "lmu" } },
    );
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({ code: "SOURCE_CHANGED" });
    const removedBody = await removedCatalog.json() as { sourceRevision: string; indexState: string };
    expect(removedBody).toMatchObject({
      opponentRetention: "removed", indexState: "not-required", sessions: [], laps: [],
    });
    const removedComparison = await replayRoutes.request(`/api/laps/${lapId}/opponent-comparison`, {
      method: "POST", headers: { "X-Game-Id": "lmu", "Content-Type": "application/json" },
      body: JSON.stringify({ opponentLapId: completed!.opponentLapId, sourceRevision: removedBody.sourceRevision, step: 1 }),
    });
    expect(removedComparison.status).toBe(410);
    expect(await removedComparison.json()).toMatchObject({ code: "OPPONENT_DATA_REMOVED" });
    const removedReplay = await replayRoutes.request(
      `/api/laps/${lapId}/opponent-laps/${completed!.opponentLapId}/semantic-telemetry?sourceRevision=${removedBody.sourceRevision}`,
      { headers: { "X-Game-Id": "lmu" } },
    );
    expect(removedReplay.status).toBe(410);
    expect(await removedReplay.json()).toMatchObject({ code: "OPPONENT_DATA_REMOVED" });
    const player = await replayRoutes.request(`/api/laps/${lapId}/semantic-telemetry`, { headers: { "X-Game-Id": "lmu" } });
    expect(player.status, await player.clone().text()).toBe(200);
  }, { timeout: 60_000 });
});

describe("opponent Hono request validation", () => {
  test("rejects malformed IDs, unknown body fields, and incomplete ranges with contract error", async () => {
    const malformedId = await replayRoutes.request("/api/laps/0/opponent-laps", { headers: { "X-Game-Id": "lmu" } });
    expect(malformedId.status).toBe(400);
    expect(await malformedId.json()).toMatchObject({ code: "INVALID_OPPONENT_COMPARISON" });

    const unknownField = await replayRoutes.request("/api/laps/1/opponent-comparison", {
      method: "POST", headers: { "X-Game-Id": "lmu", "Content-Type": "application/json" },
      body: JSON.stringify({ opponentLapId: "lap", sourceRevision: "revision", step: 1, extra: true }),
    });
    expect(unknownField.status).toBe(400);
    expect(await unknownField.json()).toMatchObject({ code: "INVALID_OPPONENT_COMPARISON" });

    const badRange = await replayRoutes.request("/api/laps/1/opponent-comparison", {
      method: "POST", headers: { "X-Game-Id": "lmu", "Content-Type": "application/json" },
      body: JSON.stringify({ opponentLapId: "lap", sourceRevision: "revision", step: 0.1, start: 4, end: 4 }),
    });
    expect(badRange.status).toBe(400);
    expect(await badRange.json()).toMatchObject({ code: "INVALID_OPPONENT_COMPARISON" });

    const unknownQuery = await replayRoutes.request(
      "/api/laps/1/opponent-laps/opaque/semantic-telemetry?sourceRevision=revision&unexpected=1",
      { headers: { "X-Game-Id": "lmu" } },
    );
    expect(unknownQuery.status).toBe(400);
    expect(await unknownQuery.json()).toMatchObject({ code: "INVALID_OPPONENT_COMPARISON" });
  });
});
