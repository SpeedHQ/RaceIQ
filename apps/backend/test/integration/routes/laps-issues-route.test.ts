/**
 * GET /api/laps/:id/issues — per-lap tune issue feed route. Uses the real
 * (test) SQLite DB directly, same convention as lap-legacy-detection.test.ts,
 * since getLapById reads through the raw session file rather than a mockable
 * layer.
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { db } from "@raceiq/db";
import { sessions, laps } from "@raceiq/db/schema";
import { eq } from "drizzle-orm";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { initServerGameAdapters } from "../../../src/games/init";
import { installWorkerPool, runWorkerJobsInline } from "@raceiq/worker-pool/client";
import { lapCausesJob } from "../../../src/ai/lap-causes-analysis";
import { tuneChatRoutes } from "../../../src/routes/tune-chat-routes";

initGameAdapters();
initServerGameAdapters();

const TRACK_ID = "434343";

async function insertSession(rawFile: string | null): Promise<number> {
  const row = await db
    .insert(sessions)
    .values({ carId: "1", trackId: TRACK_ID, gameId: "fm-2023", rawFile })
    .returning({ id: sessions.id })
    .get();
  return row!.id;
}

async function insertLap(sessionId: number, lapNumber: number): Promise<number> {
  const row = await db
    .insert(laps)
    .values({
      sessionId,
      lapNumber,
      lapTime: 90.0,
      isValid: true,
      rawByteOffset: null,
      rawFrameCount: null,
    })
    .returning({ id: laps.id })
    .get();
  return row!.id;
}

describe("GET /api/laps/:id/issues and /causes", () => {
  beforeAll(() => runWorkerJobsInline([lapCausesJob]));
  afterAll(() => runWorkerJobsInline(null));

  const sessionIds: number[] = [];

  afterEach(async () => {
    for (const sid of sessionIds) {
      await db.delete(laps).where(eq(laps.sessionId, sid)).run();
      await db.delete(sessions).where(eq(sessions.id, sid)).run();
    }
    sessionIds.length = 0;
  });

  test("legacy lap with no stored telemetry returns an empty feed", async () => {
    const sid = await insertSession(null); // no rawFile → legacy, telemetry === []
    sessionIds.push(sid);
    const lapId = await insertLap(sid, 1);

    const res = await tuneChatRoutes.request(`/api/laps/${lapId}/issues`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([]);
  });

  test("unknown lap id returns 404", async () => {
    const res = await tuneChatRoutes.request("/api/laps/999999999/issues");
    expect(res.status).toBe(404);
  });

  test("a lap without telemetry has no cause trees and says why", async () => {
    const sid = await insertSession(null);
    sessionIds.push(sid);
    const res = await tuneChatRoutes.request(`/api/laps/${await insertLap(sid, 1)}/causes`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ available: false, reason: "not-enough-telemetry" });
  });

  test("a request that is given up drops its analysis", async () => {
    const sid = await insertSession(null);
    sessionIds.push(sid);
    const lapId = await insertLap(sid, 1);
    const controller = new AbortController();
    let dropped = false;
    runWorkerJobsInline(null);
    installWorkerPool({
      run: (_token, _input, options) => new Promise((_resolve, reject) => {
        options?.signal?.addEventListener("abort", () => {
          dropped = true;
          reject(new Error("dropped"));
        });
        controller.abort();
      }),
      retireArchives() {},
    });
    try {
      const res = await tuneChatRoutes.request(`/api/laps/${lapId}/causes`, { signal: controller.signal });
      expect(res.status).toBe(408);
      expect(dropped).toBe(true);
    } finally {
      installWorkerPool(null);
      runWorkerJobsInline([lapCausesJob]);
    }
  });

  test("causes of an unknown lap return 404", async () => {
    expect((await tuneChatRoutes.request("/api/laps/999999999/causes")).status).toBe(404);
  });
});
