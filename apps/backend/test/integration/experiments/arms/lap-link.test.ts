import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { inArray } from "drizzle-orm";
import { db } from "@raceiq/db";
import { laps, sessions, experiments } from "@raceiq/db/schema";
import { getLapsForExperiment } from "@raceiq/backend-core/db/experiment-lap-queries";
import { insertLap, setLapMetrics } from "@raceiq/backend-core/db/lap-mutation-queries";
import { insertSession } from "@raceiq/backend-core/db/session-queries";
import { createExperiment } from "@raceiq/db/experiment-queries";
import { endRun, getOpenRunView, observeLiveSession, pauseOpenRunOnStartup, startRun } from "@raceiq/backend-core/experiments/run-service";
import { createSetupsRoutes } from "@raceiq/setups/server";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { getSetupsBaseDir, resolveGuardedSetupFile } from "../../../../src/setups/file-guard";
import { captureF1SetupFromLaps } from "../../../../src/experiments/setup-lineage";
import { loadArmComparison } from "../../../../src/experiments/comparison/load";
import { selectCleanLaps } from "../../../../src/experiments/lap-evidence/selection";
import { resolveLapCorners } from "../../../../src/tracks/corner-resolution";

const setupsRoutes = createSetupsRoutes({ getSetupsBaseDir, resolveGuardedSetupFile, captureF1SetupFromLaps, loadArmComparison, selectCleanLaps, resolveLapCorners });

/**
 * Explicit lap ↔ experiment link (migration v25). Tests the DB layer +
 * run service directly — importing the composed app would bind the
 * UDP socket as a side effect (EADDRINUSE). Creates only its own rows and
 * cleans them up so the dev DB's real laps/sessions are left untouched.
 */
describe("lap ↔ experiment explicit link", () => {
  const createdSessionIds: number[] = [];
  const createdExperimentIds: number[] = [];

  const endOpenRun = async () => {
    const open = await getOpenRunView();
    if (open) await endRun(open.id);
  };

  const liveSession = async () => {
    const sessionId = await insertSession("1", "2", "acc", "practice");
    createdSessionIds.push(sessionId);
    await observeLiveSession({ sessionId, gameId: "acc", carId: "1", trackId: "2" }, { gameId: "acc", LapNumber: 1, CurrentLap: 0 } as TelemetryPacket);
    return sessionId;
  };

  const createLinkExperiment = async (name: string) => {
    const id = await createExperiment({ gameId: "acc", name, carId: "1", trackId: "2" });
    createdExperimentIds.push(id);
    return id;
  };

  beforeEach(async () => {
    await endOpenRun();
    await pauseOpenRunOnStartup();
    createdSessionIds.length = 0;
    createdExperimentIds.length = 0;
  });

  afterEach(async () => {
    await endOpenRun();
    // Delete only the rows this test created (laps cascade from their sessions).
    if (createdSessionIds.length) {
      await db.delete(laps).where(inArray(laps.sessionId, createdSessionIds)).run();
      await db.delete(sessions).where(inArray(sessions.id, createdSessionIds)).run();
    }
    if (createdExperimentIds.length) {
      await db.delete(experiments).where(inArray(experiments.id, createdExperimentIds)).run();
    }
  });

  test("an open run stamps matching laps across race sessions and nothing outside it", async () => {
    const experimentId = await createLinkExperiment("Link test");

    const raceA = await liveSession();
    const unlinkedLap = await insertLap(raceA, 1, 90000, true, null, 0, null, null, null, null, null);

    const run = await startRun(experimentId, {});
    const linkedA = await insertLap(raceA, 2, 89000, true, null, 0, null, null, null, null, null);
    const raceB = await liveSession();
    const linkedB = await insertLap(raceB, 1, 88000, true, null, 0, null, null, null, null, null);

    await endRun(run.id);
    const afterLap = await insertLap(raceB, 2, 91000, true, null, 0, null, null, null, null, null);

    const linked = await getLapsForExperiment(experimentId);
    const ids = linked.map((l) => l.id).sort((a, b) => a - b);

    expect(ids).toEqual([linkedA, linkedB].sort((a, b) => a - b));
    expect(new Set(linked.map((l) => l.sessionId)).size).toBe(2);
    expect(ids).not.toContain(unlinkedLap);
    expect(ids).not.toContain(afterLap);
    expect(linked.every((l) => l.experimentId === experimentId)).toBe(true);
  });

  test("serves persisted fuel and tyre metrics without raw telemetry", async () => {
    const experimentId = await createLinkExperiment("Stored metrics");
    const sessionId = await liveSession();
    await startRun(experimentId, {});
    const lapId = await insertLap(sessionId, 1, 90, true, null, 0, null, null, null, null, null);
    await setLapMetrics(lapId, 2.7, 20);

    const response = await setupsRoutes.request(`/api/experiments/${experimentId}/lap-metrics`);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual([{ lapId, fuelPerLap: 2.7, tyreWear: 20 }]);
  });

  test("LMU history uses canonical string identities instead of matching every car and track", async () => {
    const experimentId = await createExperiment({
      gameId: "lmu",
      name: "LMU history",
      carId: "bmw_m_hybrid_v8_2023",
      trackId: "monza_2023/monzawec",
      carName: "BMW M Hybrid V8 2023",
      trackName: "Autodromo Nazionale Monza",
    });
    createdExperimentIds.push(experimentId);
    const ids: number[] = [];
    for (const [carId, trackId] of [
      ["bmw_m_hybrid_v8_2023", "monza_2023/monzawec"],
      ["other-car", "monza_2023/monzawec"],
      ["bmw_m_hybrid_v8_2023", "monza_2023/monzawec_grande"],
    ]) {
      const sessionId = await insertSession(carId, trackId, "lmu");
      createdSessionIds.push(sessionId);
      ids.push(await insertLap(sessionId, 1, 90, true, null, 0, null, null, null, null, null));
    }
    const response = await setupsRoutes.request(`/api/experiments/${experimentId}/importable-laps`);
    expect(response.status).toBe(200);
    expect((await response.json() as { id: number }[]).map((lap) => lap.id)).toEqual([ids[0]!]);
    const refused = await setupsRoutes.request(`/api/experiments/${experimentId}/import-laps`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ lapIds: [ids[1]!] }),
    });
    expect(refused.status).toBe(409);
    expect(await getLapsForExperiment(experimentId)).toEqual([]);
  });

  test("a session with no laps recorded while active returns an empty pool", async () => {
    const tsId = await createExperiment({ gameId: "ac-evo", name: "Empty" });
    createdExperimentIds.push(tsId);
    expect(await getLapsForExperiment(tsId)).toHaveLength(0);
  });
});
