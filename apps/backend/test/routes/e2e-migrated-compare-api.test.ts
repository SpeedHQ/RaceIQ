import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { or, eq } from "drizzle-orm";

import { db } from "@raceiq/db";
import { saveCompareAnalysis } from "@raceiq/db/analysis-queries";
import { compareAnalyses } from "@raceiq/db/schema";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { decodeAlignedLapSet } from "@raceiq/analysis-core/racing/laps/alignment/codec";
import type { EncodedAlignedLapSet } from "@raceiq/analysis-core/racing/laps/alignment/types";
import { deleteSession, insertSession, updateSessionRawFile } from "@raceiq/backend-core/db/session-queries";
import { cacheDelete, cacheSet } from "@raceiq/backend-core/db/telemetry-replay-storage";
import { insertLap } from "@raceiq/backend-core/db/lap-mutation-queries";
import { runDecodeJobsInline } from "@raceiq/lap-replay/server/scene-engine/decode-pool";
import { sceneDecoders } from "@raceiq/lap-replay/server/scene-engine/decoders";
import { packet } from "@raceiq/telemetry-core/test-support/telemetry/resolver";
import { lapRoutes } from "../../src/routes/laps/index";

initGameAdapters();

const RAW_DIR = join(tmpdir(), `raceiq-e2e-migrated-compare-${process.pid}`);
beforeAll(() => runDecodeJobsInline(sceneDecoders));
afterAll(() => {
  runDecodeJobsInline(null);
  rmSync(RAW_DIR, { recursive: true, force: true });
});

const ALIGNED = "/api/laps/aligned-telemetry";
const post = (path: string, body: unknown) => lapRoutes.request(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

function lapTelemetry(speedBase: number, secondsPerMetre: number, wearBase: number) {
  return Array.from({ length: 300 }, (_, index) => packet("acc", {
    DistanceTraveled: index,
    CurrentLap: index * secondsPerMetre,
    TimestampMS: index * secondsPerMetre * 1_000,
    PositionX: index,
    PositionZ: index,
    Speed: speedBase + (index % 17),
    TireWearFL: wearBase + index / 1_000,
    TireWearFR: wearBase + index / 1_000,
    TireWearRL: wearBase + index / 1_000,
    TireWearRR: wearBase + index / 1_000,
  }));
}

async function withLapPair(run: (lapA: number, lapB: number) => Promise<void>) {
  const sessionId = await insertSession("10", "20", "acc");
  await updateSessionRawFile(sessionId, join(RAW_DIR, "compare-api.bin"), "test");
  const lapA = await insertLap(sessionId, 1, 30, true, 12, 3, null, null, null, [10, 10, 10], null);
  const lapB = await insertLap(sessionId, 2, 33, true, 1_012, 3, null, null, null, [11, 11, 11], null);
  cacheSet(lapA, lapTelemetry(30, 0.1, 0));
  cacheSet(lapB, lapTelemetry(35, 0.11, 0.1));
  try {
    await run(lapA, lapB);
  } finally {
    cacheDelete(lapA);
    cacheDelete(lapB);
    await deleteSession(sessionId);
  }
}

describe("POST /api/laps/aligned-telemetry comparison", () => {
  test("two distinct laps align to one distance axis with distinct speeds, deltas and symmetric wear", async () => {
    await withLapPair(async (lapA, lapB) => {
      const response = await post(ALIGNED, { ids: [lapA, lapB], step: 1 });
      expect(response.status).toBe(200);
      const body = await response.text();
      const set = decodeAlignedLapSet(JSON.parse(body) as EncodedAlignedLapSet);
      const [traceA, traceB] = set.laps;
      expect(set.distanceMeters.length).toBeGreaterThan(10);
      for (const trace of [traceA!, traceB!]) {
        expect(trace.speedMps).toHaveLength(set.distanceMeters.length);
        expect(trace.elapsedTimeS).toHaveLength(set.distanceMeters.length);
        expect(trace.throttle).toHaveLength(set.distanceMeters.length);
        expect(trace.brake).toHaveLength(set.distanceMeters.length);
        expect(trace.rpm).toHaveLength(set.distanceMeters.length);
        expect(trace.sourceIndices).toHaveLength(set.distanceMeters.length);
      }
      expect(traceA!.speedMps.some((speed, index) => Math.abs(speed - traceB!.speedMps[index]!) > 0.0001)).toBe(true);
      expect(traceA!.elapsedTimeS.some((time, index) => Math.abs(time - traceB!.elapsedTimeS[index]!) > 0.0001)).toBe(true);
      expect(traceA!.tireWear).not.toBeNull();
      expect(traceB!.tireWear).not.toBeNull();
      expect(traceA!.tireWear!.FL).toHaveLength(traceB!.tireWear!.FL.length);

      const repeated = await post(ALIGNED, { ids: [lapA, lapB], step: 1 });
      expect(repeated.headers.get("X-RaceIQ-Cache")).toBe("HIT");
      expect(await repeated.text()).toBe(body);
    });
  });

  test("rejects a lap compared with itself", async () => {
    await withLapPair(async (lapA) => {
      expect((await post(ALIGNED, { ids: [lapA, lapA], step: 1 })).status).toBe(400);
    });
  });

  test("high-fidelity ranges return 0.1 m steps within the sample budget and reject invalid ranges", async () => {
    await withLapPair(async (lapA, lapB) => {
      const detail = await post(ALIGNED, { ids: [lapA, lapB], step: 0.1, start: 100, end: 200 });
      expect(detail.status).toBe(200);
      const set = decodeAlignedLapSet((await detail.json()) as EncodedAlignedLapSet);
      expect(set.stepMeters).toBeCloseTo(0.1, 3);
      expect(set.distanceMeters.length).toBeLessThanOrEqual(50_000);

      expect((await post(ALIGNED, { ids: [lapA, lapB], step: 0.1, start: 200, end: 100 })).status).toBe(400);
      expect((await post(ALIGNED, { ids: [lapA, lapB], step: 0.1, start: -1, end: 100 })).status).toBe(400);
      expect((await post(ALIGNED, { ids: [lapA, lapB], step: 0.1 })).status).toBe(400);
      expect((await post(ALIGNED, { ids: [lapA, lapB], step: 0.5 })).status).toBe(400);
    });
  });
});

describe("POST /api/laps/:a/compare/:b/inputs-analyse cacheOnly", () => {
  test("serves a re-detected comparison report as outdated with its reason", async () => {
    await withLapPair(async (lapA, lapB) => {
      const usage = { inputTokens: 0, outputTokens: 0, durationMs: 1, costUsd: 0, model: "fixture" };
      const read = async () => (await lapRoutes.request(`/api/laps/${lapA}/compare/${lapB}/inputs-analyse?cacheOnly=true`, { method: "POST" })).json();
      await saveCompareAnalysis(lapA, lapB, JSON.stringify({ segments: [], coaching: [] }), usage);
      const fresh = await read();
      expect(fresh).toMatchObject({ cached: true });
      expect(fresh).not.toHaveProperty("outdated");

      await db.update(compareAnalyses).set({ staleReason: "lap-redetected" }).where(or(eq(compareAnalyses.lapAId, lapA), eq(compareAnalyses.lapAId, lapB)));
      expect(await read()).toMatchObject({ cached: true, outdated: true, staleReason: "lap-redetected" });
    });
  });
});
