import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { lapWorkerJobs } from "../../server/lap-worker-jobs";
import { runWorkerJobsInline } from "@raceiq/worker-pool/client";
import { decodeWorkerServerAdapters } from "../../server/scene-engine/server-adapters";
import { registerServerGame } from "@raceiq/game-sdk/games/registry";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { deleteSession, insertSession } from "@raceiq/backend-core/db/session-queries";
import { cacheDelete, cacheSet } from "@raceiq/backend-core/db/telemetry-replay-storage";
import { insertLap } from "@raceiq/backend-core/db/lap-mutation-queries";
import { packet } from "@raceiq/telemetry-core/test-support/telemetry/resolver";
import { replayRoutes } from "../../server";

initGameAdapters();
decodeWorkerServerAdapters.forEach(registerServerGame);
beforeAll(() => runWorkerJobsInline(lapWorkerJobs));
afterAll(() => runWorkerJobsInline(null));

const MISSING_LAP_ID = 2_147_483_647;
const headers = { "X-Game-Id": "f1-2025" };

describe("replay API responses", () => {
  let sessionId = 0;
  let lapId = 0;

  beforeAll(async () => {
    sessionId = await insertSession("0", "0", "f1-2025");
    lapId = await insertLap(sessionId, 1, 80.9, true, null, 0, null, null, null, null, null);
    cacheSet(lapId, [
      packet("f1-2025", { TimestampMS: 1_000, Speed: 10 }),
      packet("f1-2025", { TimestampMS: 1_017, Speed: 20 }),
    ]);
  });

  afterAll(async () => {
    cacheDelete(lapId);
    await deleteSession(sessionId);
  });

  for (const endpoint of ["semantic-telemetry", "insights"]) {
    describe(endpoint, () => {
      test("returns insights for the lap's own game", async () => {
        const response = await replayRoutes.request(`/api/laps/${lapId}/${endpoint}`, { headers });
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual(expect.objectContaining({ insights: expect.any(Array) }));
      });

      test("rejects a missing or unknown X-Game-Id", async () => {
        for (const invalidHeaders of [{}, { "X-Game-Id": "not-a-game" }]) {
          const response = await replayRoutes.request(`/api/laps/${lapId}/${endpoint}`, { headers: invalidHeaders });
          expect(response.status).toBe(400);
          expect(await response.json()).toEqual({ error: "Missing or invalid X-Game-Id header" });
        }
      });

      test("returns 404 for another game's lap and for an unknown lap", async () => {
        for (const response of [
          await replayRoutes.request(`/api/laps/${lapId}/${endpoint}`, { headers: { "X-Game-Id": "acc" } }),
          await replayRoutes.request(`/api/laps/${MISSING_LAP_ID}/${endpoint}`, { headers }),
        ]) {
          expect(response.status).toBe(404);
          expect(await response.json()).toEqual({ error: "Lap not found" });
        }
      });

      test("rejects a non-numeric lap id", async () => {
        const response = await replayRoutes.request(`/api/laps/not-an-id/${endpoint}`, { headers });
        expect(response.status).toBe(400);
      });
    });
  }

  test("insights rerun stores what the insights endpoint then returns", async () => {
    const rerun = await replayRoutes.request(`/api/laps/${lapId}/insights/rerun`, { method: "POST" });
    expect(rerun.status).toBe(200);
    const stored = await replayRoutes.request(`/api/laps/${lapId}/insights`, { headers });
    expect(stored.status).toBe(200);
    expect(await stored.json()).toEqual(await rerun.json());
  });

  test("insights rerun reports an unknown lap", async () => {
    const response = await replayRoutes.request(`/api/laps/${MISSING_LAP_ID}/insights/rerun`, { method: "POST" });
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "Lap not found or has no telemetry" });
  });
});
