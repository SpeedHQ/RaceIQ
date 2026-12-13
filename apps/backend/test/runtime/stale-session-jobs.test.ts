import { afterEach, describe, expect, test, spyOn } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@raceiq/db";
import { sessions, sessionResults } from "@raceiq/db/schema";
import { insertSession, countStaleSessions } from "@raceiq/backend-core/db/session-queries";
import { upsertSessionResult, type SessionResultInput } from "@raceiq/db/session-result-queries";
import { RACE_RESULT_PROCESSOR_ID } from "@raceiq/backend-core/race-results/reconcile";
import { LAP_DETECTOR_ID } from "@raceiq/game-sdk/lap-detection/detector";
import { LAP_DETECTOR_ACC_ID } from "@raceiq/game-acc/lap-detector";
import { LAP_DETECTOR_AC_EVO_ID } from "@raceiq/game-ac-evo/lap-detector";
import { LAP_DETECTOR_IRACING_ID } from "@raceiq/game-iracing/lap-detector";
import type { RaceResultEvidence, RaceResultProvenance } from "@raceiq/shared/racing/results/types";
import { wsManager } from "@raceiq/backend-core/runtime/websocket-manager";
import { runMainStartupJob, STARTUP_QUEUE } from "../../src/runtime/startup-jobs";
import { holdManualStaleReprocess, reprocessStaleSessions, reprocessStaleSessionsAfterStartup } from "@raceiq/backend-core/session-capture/reprocess-stale";
import { isLapReprocessProgressNotification } from "@raceiq/shared/racing/laps/lap-reprocess";
import { getAllServerGames } from "@raceiq/game-sdk/games/registry";


const NOOP_STARTUP_JOBS = {
  getStaleSessions: async () => [],
  isSessionCaptureLive: async () => false,
};
const provenance: RaceResultProvenance = {
  catalogVersion: "catalog-7",
  catalogHash: "sha256:catalog",
  catalogSchemaVersion: "schema-2",
  parserVersion: "f1-parser-3",
  resolverVersion: "resolver-4",
  derivationId: "race-result-derivation",
  derivationVersion: "3",
  derivationCodeHash: "sha256:derivation",
  rawInput: { objectId: "session.bin", contentHash: "sha256:raw", byteOffset: 64, byteLength: 128 },
  authorityPolicyId: "race-result-outcome-authority",
  authorityPolicyVersion: "1",
};
const evidence: RaceResultEvidence = {
  fieldStatus: {
    sessionType: "direct",
    classification: "direct",
    finishingPosition: "direct",
    qualifyingPosition: "direct",
    isPodium: "derived",
    isFastestLap: "derived",
    pitEvents: "derived",
    tyreStrategy: "simplified",
    fuelStrategy: "unavailable",
  },
  conflicts: [],
};

async function waitForStartupChecks() {
  await Promise.resolve();
  await Promise.resolve();
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
}

async function insertDetectorSession(rawFile: string | null, version: string | null) {
  return db.insert(sessions).values({ carId: "1", trackId: "1", gameId: "fm-2023", rawFile, lapDetectorVersion: version }).returning({ id: sessions.id }).get();
}

async function insertResult(sessionId: number, processorVersion: string) {
  const input: SessionResultInput = {
    sessionId, processorVersion, sessionType: "race", classification: "finished", outcomeStatus: "confirmed",
    finishingPosition: 1, qualifyingPosition: null, isPodium: true, isFastestLap: null, pitCount: 0,
    tyreStrategy: null, fuelStrategy: null, provenance, evidence, reasons: [],
  };
  await upsertSessionResult(input);
}

describe("startup stale-session notifications", () => {
  const sessionIds: number[] = [];
  let staleSessionsSpy: ReturnType<typeof spyOn>;
  let staleResultsSpy: ReturnType<typeof spyOn>;

  afterEach(async () => {
    staleSessionsSpy?.mockRestore();
    staleResultsSpy?.mockRestore();
    if (sessionIds.length) {
      for (const id of sessionIds) await db.delete(sessionResults).where(eq(sessionResults.sessionId, id)).run();
      for (const id of sessionIds) await db.delete(sessions).where(eq(sessions.id, id)).run();
      sessionIds.length = 0;
    }
  });

  test("publishes stale detector and race-result payloads with resultless rows", async () => {
    const oldRaw = await insertDetectorSession("old.bin", "old-detector");
    const nullRaw = await insertDetectorSession("null.bin", null);
    const currentDetector = await insertDetectorSession("current.bin", LAP_DETECTOR_ID);
    const noRaw = await insertDetectorSession(null, null);
    const oldResult = await insertSession("2", "3", "f1-2025", "race");
    const resultless = await insertSession("2", "4", "f1-2025", "race");
    const currentResult = await insertSession("2", "5", "f1-2025", "race");
    sessionIds.push(oldRaw.id, nullRaw.id, currentDetector.id, noRaw.id, oldResult, resultless, currentResult);
    await insertResult(oldRaw.id, RACE_RESULT_PROCESSOR_ID);
    await insertResult(nullRaw.id, RACE_RESULT_PROCESSOR_ID);
    await insertResult(noRaw.id, RACE_RESULT_PROCESSOR_ID);
    await insertResult(currentDetector.id, RACE_RESULT_PROCESSOR_ID);
    await insertResult(oldResult, "old-processor");
    await insertResult(currentResult, RACE_RESULT_PROCESSOR_ID);

    staleSessionsSpy = spyOn(wsManager, "setStaleSessionsNotification").mockImplementation(() => {});
    staleResultsSpy = spyOn(wsManager, "setStaleRaceResultsNotification").mockImplementation(() => {});
    const jobs = {
      ...NOOP_STARTUP_JOBS,
      countStaleSessions: async () => 2,
      countStaleRaceResults: async () => 2,
    };
    await runMainStartupJob("stale-laps", jobs);
    await runMainStartupJob("stale-race-results", jobs);

    expect(staleSessionsSpy).toHaveBeenCalledWith({ type: "stale-lap-detection", sessionCount: 2, currentVersion: [LAP_DETECTOR_ID, LAP_DETECTOR_ACC_ID, LAP_DETECTOR_AC_EVO_ID, LAP_DETECTOR_IRACING_ID].join(",") });
    expect(staleResultsSpy).toHaveBeenCalledWith({ type: "stale-race-results", sessionCount: 2, currentVersion: RACE_RESULT_PROCESSOR_ID });
  });
  test("re-detects every stale session without a prompt and reports progress and failures", async () => {
    const events: string[] = [];
    staleSessionsSpy = spyOn(wsManager, "setStaleSessionsNotification").mockImplementation(() => {});
    staleResultsSpy = spyOn(wsManager, "setStaleRaceResultsNotification").mockImplementation(() => {});
    const broadcastSpy = spyOn(wsManager, "broadcastNotification").mockImplementation(() => {});
    try {
      await runMainStartupJob("stale-laps", {
        ...NOOP_STARTUP_JOBS,
        getStaleSessions: async (_ids, games) => {
          events.push(`stale:${games.length}`);
          return [7, 8, 9];
        },
        reprocessSession: async (id) => {
          events.push(`reprocess:${id}`);
          if (id === 8) throw new Error("replay detected no laps");
          return { sessionId: id, lapsDetected: 3, lapsUpdated: 3, strategy: "in-place" };
        },
        countStaleSessions: async () => {
          events.push("count");
          return 1;
        },
      });

      const payloads = broadcastSpy.mock.calls.map(([payload]) => payload);
      expect(events).toEqual([`stale:${getAllServerGames().length}`, "reprocess:7", "reprocess:8", "reprocess:9", "count"]);
      expect(payloads.filter(isLapReprocessProgressNotification).map(({ done, total, failed }) => [done, total, failed]))
        .toEqual([[0, 3, 0], [1, 3, 0], [2, 3, 1], [3, 3, 1]]);
      expect(payloads.filter((payload) => payload.type === "lap-reprocessed").map((payload) => payload.sessionId)).toEqual([7, 9]);
      expect(staleSessionsSpy).toHaveBeenCalledWith(expect.objectContaining({ type: "stale-lap-detection", sessionCount: 1 }));
      expect(staleSessionsSpy).not.toHaveBeenCalledWith(null);
    } finally {
      broadcastSpy.mockRestore();
    }
  });
  test("publishes no notification for all-current detector IDs and non-raw sessions", async () => {
    const currentDetectorSessions: Array<{ id: number }> = [];
    for (const detectorVersion of [LAP_DETECTOR_ID, LAP_DETECTOR_ACC_ID, LAP_DETECTOR_AC_EVO_ID, LAP_DETECTOR_IRACING_ID]) {
      currentDetectorSessions.push(await insertDetectorSession(`${detectorVersion}.bin`, detectorVersion));
    }
    const noRaw = await insertDetectorSession(null, null);
    const currentResult = await insertSession("2", "6", "f1-2025", "race");
    sessionIds.push(...currentDetectorSessions.map(({ id }) => id), noRaw.id, currentResult);
    for (const { id } of currentDetectorSessions) await insertResult(id, RACE_RESULT_PROCESSOR_ID);
    await insertResult(noRaw.id, RACE_RESULT_PROCESSOR_ID);
    await insertResult(currentResult, RACE_RESULT_PROCESSOR_ID);

    staleSessionsSpy = spyOn(wsManager, "setStaleSessionsNotification").mockImplementation(() => {});
    staleResultsSpy = spyOn(wsManager, "setStaleRaceResultsNotification").mockImplementation(() => {});
    const jobs = {
      ...NOOP_STARTUP_JOBS,
      countStaleSessions: async () => 0,
      countStaleRaceResults: async () => 0,
    };
    await runMainStartupJob("stale-laps", jobs);
    await runMainStartupJob("stale-race-results", jobs);

    expect(staleSessionsSpy).toHaveBeenCalledWith(null);
    expect(staleResultsSpy).not.toHaveBeenCalled();
  });
  test("runs stale lap re-detection after historical reconciliation, never alongside it", () => {
    const order = STARTUP_QUEUE.map(({ id }) => id);
    expect(order.indexOf("stale-laps")).toBe(order.indexOf("historical") + 1);
    expect(new Set(order).size).toBe(order.length);
  });
  test("a manual request during startup waits for the hold instead of running alongside the queue", async () => {
    staleSessionsSpy = spyOn(wsManager, "setStaleSessionsNotification").mockImplementation(() => {});
    const broadcastSpy = spyOn(wsManager, "broadcastNotification").mockImplementation(() => {});
    try {
      const events: string[] = [];
      const deps = {
        ...NOOP_STARTUP_JOBS,
        getStaleSessions: async () => { events.push("list"); return [1]; },
        reprocessSession: async (id: number) => ({ sessionId: id, lapsDetected: 1, lapsUpdated: 1, strategy: "in-place" as const }),
        countStaleSessions: async () => 0,
      };
      const release = holdManualStaleReprocess();
      const manual = reprocessStaleSessionsAfterStartup([LAP_DETECTOR_ID], deps);
      await waitForStartupChecks();
      expect(events).toEqual([]);
      release();
      expect((await manual).results.map((result) => result.sessionId)).toEqual([1]);
      expect(events).toEqual(["list"]);
    } finally {
      broadcastSpy.mockRestore();
    }
  });
  test("a request arriving after the run chose its sessions gets one follow-up run", async () => {
    staleSessionsSpy = spyOn(wsManager, "setStaleSessionsNotification").mockImplementation(() => {});
    const broadcastSpy = spyOn(wsManager, "broadcastNotification").mockImplementation(() => {});
    try {
      const gate = Promise.withResolvers<void>();
      const lists: number[][] = [[7], [8]];
      const reprocessed: number[] = [];
      const deps = {
        ...NOOP_STARTUP_JOBS,
        getStaleSessions: async () => lists.shift() ?? [],
        reprocessSession: async (id: number) => {
          reprocessed.push(id);
          if (id === 7) await gate.promise;
          return { sessionId: id, lapsDetected: 1, lapsUpdated: 1, strategy: "in-place" as const };
        },
        countStaleSessions: async () => 0,
      };
      const first = reprocessStaleSessions([LAP_DETECTOR_ID], deps);
      await waitForStartupChecks();
      const second = reprocessStaleSessions([LAP_DETECTOR_ID], deps);
      const third = reprocessStaleSessions([LAP_DETECTOR_ID], deps);
      expect(third).toBe(second);
      expect(reprocessed).toEqual([7]);
      gate.resolve();
      expect((await first).results.map((result) => result.sessionId)).toEqual([7]);
      expect((await second).results.map((result) => result.sessionId)).toEqual([8]);
      expect(reprocessed).toEqual([7, 8]);
    } finally {
      broadcastSpy.mockRestore();
    }
  });
  test("defers a live-recording session instead of counting it failed", async () => {
    staleSessionsSpy = spyOn(wsManager, "setStaleSessionsNotification").mockImplementation(() => {});
    const broadcastSpy = spyOn(wsManager, "broadcastNotification").mockImplementation(() => {});
    try {
      const reprocessed: number[] = [];
      const summary = await reprocessStaleSessions([LAP_DETECTOR_ID], {
        ...NOOP_STARTUP_JOBS,
        getStaleSessions: async () => [3, 4],
        isSessionCaptureLive: async (id) => id === 3,
        reprocessSession: async (id) => {
          reprocessed.push(id);
          return { sessionId: id, lapsDetected: 1, lapsUpdated: 1, strategy: "in-place" };
        },
        countStaleSessions: async () => 1,
      });
      expect(summary.deferred).toEqual([3]);
      expect(summary.failed).toEqual([]);
      expect(reprocessed).toEqual([4]);
    } finally {
      broadcastSpy.mockRestore();
    }
  });
  test("counts sessions with non-null outdated detector versions as remaining stale", async () => {
    const old = await insertDetectorSession("packages/test-fixtures/artifacts/sessions/fm-2023-2026-04-09T21-55-03-186Z.bin.gz", "obsolete-detector");
    sessionIds.push(old.id);
    await db.update(sessions)
      .set({ captureFormatVersion: 1 })
      .where(eq(sessions.id, old.id))
      .run();
    expect(await countStaleSessions(
      [LAP_DETECTOR_ID, LAP_DETECTOR_ACC_ID, LAP_DETECTOR_AC_EVO_ID, LAP_DETECTOR_IRACING_ID],
      ["fm-2023"],
    )).toBeGreaterThan(0);
  });

});
