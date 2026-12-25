import { afterEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@raceiq/db";
import { laps, sessions, sessionCaptureSplitJobs } from "@raceiq/db/schema";
import { alignedTelemetryCacheGet, alignedTelemetryCacheSet, cacheDelete } from "@raceiq/backend-core/db/telemetry-replay-storage";
import { beginRequestAuthorization } from "../../../src/runtime/http-access";
import { lapRoutes } from "../../../src/routes/laps/index";
import { initServerGameAdapters } from "../../../src/games/init";
initServerGameAdapters();

describe("GET /api/laps/:id game context", () => {
  const sessionIds: number[] = [];

  afterEach(async () => {
    for (const sessionId of sessionIds) {
      const lapRows = await db.select({ id: laps.id }).from(laps).where(eq(laps.sessionId, sessionId)).all();
      for (const lap of lapRows) cacheDelete(lap.id);
      await db.delete(laps).where(eq(laps.sessionId, sessionId)).run();
      await db.delete(sessionCaptureSplitJobs).where(eq(sessionCaptureSplitJobs.sessionId, sessionId)).run();
      await db.delete(sessions).where(eq(sessions.id, sessionId)).run();
    }
    sessionIds.length = 0;
  });

  test("blocks cached aligned telemetry after capture becomes queued", async () => {
    const lapId = await insertLap();
    alignedTelemetryCacheSet([lapId], "{\"cached\":true}");
    expect(alignedTelemetryCacheGet([lapId])).toBe("{\"cached\":true}");
    await db.insert(sessionCaptureSplitJobs).values({
      sessionId: sessionIds.at(-1)!,
      jobId: `lap-route-${lapId}`,
      pendingSourceRevision: "test-source-revision",
      sourcePath: "lap-route-capture.bin",
      status: "queued",
    });

    const response = await lapRoutes.request("/api/laps/aligned-telemetry", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ids: [lapId], step: 1 }),
    });

    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ code: "RECORDING_PROCESSING", error: "Recording is queued or processing" });
  });

  async function insertLap(): Promise<number> {
    const session = await db
      .insert(sessions)
      .values({
        carId: "1",
        trackId: "1",
        gameId: "iracing",
        rawFile: null,
      })
      .returning({ id: sessions.id })
      .get();
    sessionIds.push(session!.id);
    const lap = await db
      .insert(laps)
      .values({
        sessionId: session!.id,
        lapNumber: 1,
        lapTime: 90,
        isValid: true,
      })
      .returning({ id: laps.id })
      .get();
    return lap!.id;
  }

  test("requires X-Game-Id", async () => {
    const lapId = await insertLap();

    const response = await lapRoutes.request(`/api/laps/${lapId}`);

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: "Missing or invalid X-Game-Id header",
    });
  });

  test("practice references use game header and exact car and track scope", async () => {
    const own = await insertLap();
    await db.update(sessions).set({ rawFile: "capture.bin" }).where(eq(sessions.id, sessionIds.at(-1)!));
    await db.update(laps).set({ classification: "pace", rawByteOffset: 0, rawFrameCount: 60 }).where(eq(laps.id, own));
    const missingHeader = await lapRoutes.request("/api/practice/references?trackId=1&carId=1");
    expect(missingHeader.status).toBe(400);
    const response = await lapRoutes.request("/api/practice/references?trackId=1&carId=1", { headers: { "X-Game-Id": "iracing" } });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ scope: "local", personalBest: { id: own }, fastest: { id: own }, nextStep: null, targetSeconds: 89.64 });
    const unmatched = await lapRoutes.request("/api/practice/references?trackId=other&carId=1", { headers: { "X-Game-Id": "iracing" } });
    expect(await unmatched.json()).toMatchObject({ personalBest: null, candidates: [] });
  });

  test("practice pin rejects an untrusted host and never claims a marker without a live session", async () => {
    const json = JSON.stringify({ trackId: "1", carId: "1", lapId: 1 });
    const listener = { port: 3117, requestIP: () => ({ address: "127.0.0.1", family: "IPv4" as const, port: 50000 }) };
    const request = (origin: string) => {
      const req = new Request("http://127.0.0.1:3117/api/practice/references/pin", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Game-Id": "iracing", Origin: origin, Host: "127.0.0.1:3117" },
        body: json,
      });
      beginRequestAuthorization(req, listener);
      return lapRoutes.request(req);
    };
    expect((await request("https://outside.example")).status).toBe(403);
    const local = await request("http://127.0.0.1:3117");
    expect(local.status).toBe(200);
    expect(await local.json()).toEqual({ ready: false });
  });

  test("rejects game context that does not own the lap", async () => {
    const lapId = await insertLap();

    const response = await lapRoutes.request(`/api/laps/${lapId}`, {
      headers: { "X-Game-Id": "acc" },
    });

    expect(response.status).toBe(404);
  });

  test("loads the lap in its requested game context", async () => {
    const lapId = await insertLap();

    const response = await lapRoutes.request(`/api/laps/${lapId}`, {
      headers: { "X-Game-Id": "iracing" },
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      id: lapId,
      gameId: "iracing",
    });
  });
});
