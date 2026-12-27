import { describe, expect, test } from "bun:test";
import { newMigratedClient, runMigrations } from "@raceiq/db/test-support/migrations";
import { getSessions, insertSession } from "@raceiq/backend-core/db/session-queries";
import { RealDbAdapter } from "@raceiq/backend-core/telemetry/pipeline-ports";
import { LapDetector } from "@raceiq/game-sdk/lap-detection/detector";
import { normalizeIRacingFrame } from "@raceiq/game-iracing/normalizer";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { createSessionRoutes } from "@raceiq/sessions-page/server";
import { sampleFrameV3 } from "@raceiq/game-iracing/test-support/games/iracing-sdk";
import { initServerGameAdapters } from "../../../src/games/init";
import { isSessionIdentityInCatalog } from "../../../src/games/session-identity";

initGameAdapters();
initServerGameAdapters();
const routes = createSessionRoutes(isSessionIdentityInCatalog);

const stored = async (id: number) => (await getSessions()).find((session) => session.id === id)!;

function iracingPacket(subSessionId: number) {
  const frame = sampleFrameV3("SessionInfo:\n  Sessions:\n  - SessionNum: 2\n    SessionType: Race\n");
  return normalizeIRacingFrame({ ...frame, session: { ...frame.session, subSessionId } });
}

describe("session event identity", () => {
  test("migrating an existing database keeps rows and leaves both fields null", async () => {
    const client = await newMigratedClient(101);
    try {
      await client.execute("INSERT INTO sessions (id, car_id, track_id, game_id, notes) VALUES (7, '1', '2', 'iracing', 'keep')");
      await runMigrations(client);
      const rows = await client.execute("SELECT id, notes, source_event_id, event_boundary FROM sessions");
      expect(rows.rows).toMatchObject([{ id: 7, notes: "keep", source_event_id: null, event_boundary: null }]);
      await expect(client.execute("UPDATE sessions SET event_boundary = 'split'")).rejects.toThrow();
    } finally {
      client.close();
    }
  });

  test("PATCH sets, repeats and clears the boundary and rejects bad requests", async () => {
    const id = await insertSession("1", "2", "iracing");
    const patch = (target: number | string, body: unknown) => routes.request(`/api/sessions/${target}/event-boundary`, {
      method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    for (const boundary of ["start", "join", "join", null] as const) {
      const response = await patch(id, { boundary });
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ ok: true, sessionId: id, boundary });
      expect((await stored(id)).eventBoundary).toBe(boundary);
    }
    for (const body of [{}, { boundary: "split" }, { boundary: null, extra: 1 }]) {
      expect((await patch(id, body)).status).toBe(400);
    }
    expect((await patch("abc", { boundary: null })).status).toBe(400);
    const missing = await patch(999_999, { boundary: "start" });
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ error: "Session not found" });
  });

  test("an iRacing recording stores its session type and event ID", async () => {
    const detector = new LapDetector({ db: new RealDbAdapter(), bypassPacketRateFilter: true });
    await detector.feed(iracingPacket(456));
    expect(await stored(detector.session!.sessionId)).toMatchObject({ sessionType: "race", sourceEventId: "456" });
  });

  test("an event ID of 0 is null, and a late ID fills once", async () => {
    const detector = new LapDetector({ db: new RealDbAdapter(), bypassPacketRateFilter: true });
    const offline = iracingPacket(0);
    await detector.feed(offline);
    const id = detector.session!.sessionId;
    expect((await stored(id)).sourceEventId).toBeNull();

    const late = { ...offline, iracing: { ...offline.iracing!, subSessionId: 789 } };
    await detector.feed(late);
    expect((await stored(id)).sourceEventId).toBe("789");

    await new RealDbAdapter().fillSessionSourceEventId(id, "1000");
    expect((await stored(id)).sourceEventId).toBe("789");
  });
});
