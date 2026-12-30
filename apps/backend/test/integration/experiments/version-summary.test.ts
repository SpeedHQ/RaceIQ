import { afterEach, describe, expect, test } from "bun:test";
import { eq, inArray } from "drizzle-orm";
import { db } from "@raceiq/db";
import { experiments, laps, sessions } from "@raceiq/db/schema";
import { insertLap, setLapMetrics } from "@raceiq/backend-core/db/lap-mutation-queries";
import { insertSession } from "@raceiq/backend-core/db/session-queries";
import { cacheDelete, cacheSet } from "@raceiq/backend-core/db/telemetry-replay-storage";
import { createExperiment } from "@raceiq/db/experiment-queries";
import { createExperimentVersion } from "@raceiq/db/experiment-version-queries";
import { createSetupsRoutes } from "@raceiq/setups/server";
import type { ExperimentVersionSummary } from "@raceiq/shared/racing/experiments/summary";
import type { LapClassification } from "@raceiq/shared/racing/lap-classification";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { packet } from "@raceiq/telemetry-core/test-support/telemetry/resolver";
import { loadArmComparison } from "../../../src/experiments/comparison/load";
import { selectCleanLaps } from "../../../src/experiments/lap-evidence/selection";
import { captureF1SetupFromLaps } from "../../../src/experiments/setup-lineage";
import { initServerGameAdapters } from "../../../src/games/init";
import { getSetupsBaseDir, resolveGuardedSetupFile } from "../../../src/setups/file-guard";
import { resolveLapCorners } from "../../../src/tracks/corner-resolution";

initServerGameAdapters();

const setupsRoutes = createSetupsRoutes({ getSetupsBaseDir, resolveGuardedSetupFile, captureF1SetupFromLaps, loadArmComparison, selectCleanLaps, resolveLapCorners });
const NO_VALUES = { wearPerLap: null, coreTempC: null, pressurePsi: null, peakBrakeTempC: null };

describe("GET /api/experiments/:id/versions/:versionId/summary", () => {
  const experimentIds: number[] = [];
  const sessionIds: number[] = [];
  const cachedLapIds: number[] = [];

  async function experiment(gameId: "ac-evo" | "acc") {
    const id = await createExperiment({ gameId, name: "Summary", carId: "1", trackId: "2" });
    experimentIds.push(id);
    const versionId = await createExperimentVersion({ experimentId: id, version: 1, label: "v1", kind: "drill" });
    const sessionId = await insertSession("1", "2", gameId, "practice");
    sessionIds.push(sessionId);
    return { id, versionId, sessionId };
  }

  async function addLap(
    { id, versionId, sessionId }: Awaited<ReturnType<typeof experiment>>,
    lapTime: number,
    { sectors = null, invalidReason = null, classification = null, frames }: { sectors?: number[] | null; invalidReason?: string | null; classification?: LapClassification | null; frames?: TelemetryPacket[] },
  ) {
    const lapId = await insertLap(sessionId, 1, lapTime, invalidReason === null, 0, frames?.length ?? 0, null, null, invalidReason, sectors, classification);
    await db.update(laps).set({ experimentId: id, experimentVersionId: versionId }).where(eq(laps.id, lapId));
    if (frames) {
      cacheSet(lapId, frames);
      cachedLapIds.push(lapId);
    }
    return lapId;
  }

  const request = (id: number, versionId: number) => setupsRoutes.request(`/api/experiments/${id}/versions/${versionId}/summary`);
  const summary = async (id: number, versionId: number) => {
    const response = await request(id, versionId);
    expect(response.status).toBe(200);
    return await response.json() as ExperimentVersionSummary;
  };

  afterEach(async () => {
    for (const lapId of cachedLapIds.splice(0)) cacheDelete(lapId);
    if (sessionIds.length) {
      await db.delete(laps).where(inArray(laps.sessionId, sessionIds));
      await db.delete(sessions).where(inArray(sessions.id, sessionIds.splice(0)));
    }
    if (experimentIds.length) await db.delete(experiments).where(inArray(experiments.id, experimentIds.splice(0)));
  });

  test("averages the clean laps only, and a repeated request needs no telemetry", async () => {
    const target = await experiment("ac-evo");
    const frame = (values: Partial<TelemetryPacket>) => packet("ac-evo", values);
    const first = await addLap(target, 90, {
      sectors: [30, 29, 31],
      frames: [
        frame({ Speed: 50, TireWearFL: 0.1, TireCarcassTempFL: 80, TirePressureFrontLeft: 26, BrakeTempFrontLeft: 300 }),
        frame({ Speed: 60, TireWearFL: 0.12, TireCarcassTempFL: 90, TirePressureFrontLeft: 27, BrakeTempFrontLeft: 500 }),
      ],
    });
    const second = await addLap(target, 92, {
      sectors: [31, 30, 31],
      frames: [
        frame({ Speed: 70, TireWearFL: 0.12, TireCarcassTempFL: 95, TirePressureFrontLeft: 28, BrakeTempFrontLeft: 600 }),
        frame({ Speed: 55, TireWearFL: 0.16, TireCarcassTempFL: 95, TirePressureFrontLeft: 28, BrakeTempFrontLeft: 400 }),
      ],
    });
    await setLapMetrics(first, 2, null);
    await setLapMetrics(second, 2.5, null);
    await addLap(target, 70, { invalidReason: "track limits" });
    await addLap(target, 71, { classification: "out_lap" });
    const excluded = await addLap(target, 72, {});
    await db.update(laps).set({ experimentExcluded: 1, experimentExcludedSource: "manual" }).where(eq(laps.id, excluded));

    const result = await summary(target.id, target.versionId);
    expect(result).toMatchObject({
      versionId: target.versionId, lapIds: [first, second], bestLapSec: 90, averageLapSec: 91,
      sectorAveragesSec: [30.5, 29.5, 31], fuelPerLap: 2.25, topSpeedMps: 65,
      corners: { FL: { coreTempC: 90, pressurePsi: 27.25, peakBrakeTempC: 550 } },
    });
    expect(result.corners.FL.wearPerLap).toBeCloseTo(3, 6);

    for (const lapId of [first, second]) cacheDelete(lapId);
    expect(await summary(target.id, target.versionId)).toEqual(result);
  });

  test("values the game does not send are null, never zero", async () => {
    const target = await experiment("acc");
    const silent = packet("acc", {
      Speed: 40, TireWearFL: -1, TireWearFR: -1, TireWearRL: -1, TireWearRR: -1,
      BrakeTempFrontLeft: 0, TireCarcassTempFL: 0, TirePressureFrontLeft: Number.NaN,
    });
    const lapId = await addLap(target, 88, { frames: [silent, silent] });
    const result = await summary(target.id, target.versionId);
    expect(result).toMatchObject({ lapIds: [lapId], bestLapSec: 88, sectorAveragesSec: null, fuelPerLap: null, topSpeedMps: 40 });
    expect(result.corners.FL).toEqual(NO_VALUES);
  });

  test("a version without clean laps answers with empty values", async () => {
    const { id, versionId } = await experiment("ac-evo");
    expect(await summary(id, versionId)).toEqual({
      versionId, lapIds: [], bestLapSec: null, averageLapSec: null, sectorAveragesSec: null, fuelPerLap: null, topSpeedMps: null,
      corners: { FL: NO_VALUES, FR: NO_VALUES, RL: NO_VALUES, RR: NO_VALUES },
    });
  });

  test("an unknown experiment or version, or one of another experiment, is not found", async () => {
    const mine = await experiment("ac-evo");
    const other = await experiment("ac-evo");
    for (const [id, versionId] of [[987_654, mine.versionId], [mine.id, 987_654], [mine.id, other.versionId]] as const) {
      const response = await request(id, versionId);
      expect(response.status).toBe(404);
      expect(await response.json()).toEqual({ error: expect.any(String) });
    }
  });
});
