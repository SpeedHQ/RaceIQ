import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { deleteSession, insertSession, updateSessionRawFile } from "@raceiq/backend-core/db/session-queries";
import { insertLap } from "@raceiq/backend-core/db/lap-mutation-queries";
import { getLapById } from "@raceiq/backend-core/db/lap-read-queries";
import { cacheSet } from "@raceiq/backend-core/db/telemetry-replay-storage";
import { db } from "@raceiq/db";
import { lapMetrics } from "@raceiq/db/schema";
import { loadDriverProfile } from "../../../src/driver-profile/load";
import { driverRoutes } from "../../../src/routes/driver-routes";
import { STATIC_LAP_ANALYSIS_VERSION } from "@raceiq/backend-core/lap-analysis/insights";
import { getOrComputeLapMetrics, getOrComputeLapMetricsBatch, getOrAnalyzeLapInsights, analyzeLap, recomputeLapInsights } from "@raceiq/backend-core/lap-analysis/metrics-store";
import { initServerGameAdapters } from "../../../src/games/init";
import { createBackendWorkerPool } from "../../../src/worker-pool/create";
import { installWorkerPool } from "@raceiq/worker-pool/client";
import { recordFmSession } from "../../support/driver-profile/fm-recording";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { attributeSessionToSelf } from "@raceiq/backend-core/test-support/self-attribution";

const workerPool = createBackendWorkerPool({ size: 1 });
beforeAll(() => installWorkerPool(workerPool));
afterAll(async () => {
  installWorkerPool(null);
  await workerPool.close();
});

const sessions: number[] = [];
afterEach(async () => {
  for (const id of sessions.splice(0)) await deleteSession(id);
});

test("explicit profile request restores missing and stale detector evidence without computing during background refresh", async () => {
  initServerGameAdapters();
  const { sessionId, lapIds } = await recordFmSession([{ frames: 60, coastFrames: 60 }]);
  const lapId = lapIds[0]!;
  sessions.push(sessionId);
  await attributeSessionToSelf(sessionId);

  const background = await loadDriverProfile({ gameId: "fm-2023" });
  expect(background.detectors.some((detector) => detector.id === "driving-coasting")).toBe(false);
  expect(await db.select().from(lapMetrics).where(eq(lapMetrics.lapId, lapId)).get()).toBeUndefined();

  const response = await driverRoutes.request("/api/drivers/profile", { headers: { "X-Game-Id": "fm-2023" } });
  expect(response.status).toBe(200);
  const result = await response.json() as { fingerprint: { detectors: { id: string }[] } };
  expect(result.fingerprint.detectors.some((detector) => detector.id === "driving-coasting")).toBe(true);
  const current = await db.select().from(lapMetrics).where(eq(lapMetrics.lapId, lapId)).get();
  expect(current?.insightVersion).toBe(STATIC_LAP_ANALYSIS_VERSION);

  await db.update(lapMetrics).set({ insightVersion: STATIC_LAP_ANALYSIS_VERSION - 1, insights: "[]" }).where(eq(lapMetrics.lapId, lapId));
  const refreshed = await loadDriverProfile({ gameId: "fm-2023", computeMissingInsights: true });
  expect(refreshed.detectors.some((detector) => detector.id === "driving-coasting")).toBe(true);
  expect((await db.select().from(lapMetrics).where(eq(lapMetrics.lapId, lapId)).get())?.insightVersion).toBe(STATIC_LAP_ANALYSIS_VERSION);
});

test("concurrent metric reads and forced insight reruns leave current evidence persisted", async () => {
  initServerGameAdapters();
  const sessionId = await insertSession("1", "2", "fm-2023");
  sessions.push(sessionId);
  await updateSessionRawFile(sessionId, "/virtual/profile-capture.bin", "test");
  const lapId = await insertLap(sessionId, 1, 90, true, 12, 60, null, null, null, null, null);
  cacheSet(lapId, Array.from({ length: 60 }, (_, i) => ({
    gameId: "fm-2023", TimestampMS: i * 1000 / 30, IsRaceOn: 1,
    Speed: 25, Steer: 0, Accel: 0, Brake: 0, Clutch: 0, HandBrake: 0,
    Gear: 3, AccelerationX: 0, AngularVelocityY: 0,
  } as TelemetryPacket)));

  const [metrics, rerun, batchMetrics, analyzed] = await Promise.all([
    getOrComputeLapMetrics(lapId),
    recomputeLapInsights(lapId),
    getOrComputeLapMetricsBatch([lapId]),
    getOrAnalyzeLapInsights([lapId], async ([request]) => new Map([[lapId, await analyzeLap((await getLapById(lapId))!, request!.includeMetrics)]])),
  ]);
  expect(metrics?.insights.some((item) => item.id === "driving-coasting")).toBe(true);
  expect(rerun?.some((item) => item.id === "driving-coasting")).toBe(true);
  expect(batchMetrics.get(lapId)?.insights.some((item) => item.id === "driving-coasting")).toBe(true);
  expect(analyzed.get(lapId)?.some((item) => item.id === "driving-coasting")).toBe(true);
  const row = await db.select().from(lapMetrics).where(eq(lapMetrics.lapId, lapId)).get();
  expect(row?.insightVersion).toBe(STATIC_LAP_ANALYSIS_VERSION);
  expect(JSON.parse(row!.insights).some((item: { id: string }) => item.id === "driving-coasting")).toBe(true);
});


test("AMS2 and iRacing Driver requests retain their game scope and recorded lap totals", async () => {
  initServerGameAdapters();
  for (const gameId of ["ams2", "iracing"] as const) {
    const sessionId = await insertSession("101", "202", gameId);
    sessions.push(sessionId);
    await insertLap(sessionId, 1, 90, true, null, 0, null, null, null, null, null);
    await attributeSessionToSelf(sessionId);
    const response = await driverRoutes.request("/api/drivers/profile", { headers: { "X-Game-Id": gameId } });
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.fingerprint.scope.gameId).toBe(gameId);
    expect(body.fingerprint.trend.recent.total).toBe(1);
  }
});
