import { afterEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@raceiq/db";
import { laps, sessions } from "@raceiq/db/schema";
import { setLapMetrics } from "@raceiq/backend-core/db/lap-mutation-queries";
import { getSessionLaps } from "@raceiq/backend-core/db/lap-read-queries";
import { trackRoutes } from "@raceiq/tracks-catalogue/server";
import { initServerGameAdapters } from "../../../src/games/init";
initServerGameAdapters();

const TRACK_ID = "990017";

describe("lap tyre compound", () => {
  const sessionIds: number[] = [];

  afterEach(async () => {
    for (const sessionId of sessionIds) {
      await db.delete(laps).where(eq(laps.sessionId, sessionId)).run();
      await db.delete(sessions).where(eq(sessions.id, sessionId)).run();
    }
    sessionIds.length = 0;
  });

  async function insertLap(lapNumber: number): Promise<number> {
    if (sessionIds.length === 0) {
      const session = await db.insert(sessions).values({ carId: "1", trackId: TRACK_ID, gameId: "acc", rawFile: null }).returning({ id: sessions.id }).get();
      sessionIds.push(session!.id);
    }
    const lap = await db.insert(laps).values({ sessionId: sessionIds[0]!, lapNumber, lapTime: 90 + lapNumber, isValid: true }).returning({ id: laps.id }).get();
    return lap!.id;
  }

  async function compoundsFromRoute(): Promise<Map<number, string | null>> {
    const response = await trackRoutes.request(`/api/tracks/${TRACK_ID}/all-laps?gameId=acc`);
    expect(response.status).toBe(200);
    const body = await response.json() as { lapId: number; tyreCompound: string | null }[];
    return new Map(body.map((lap) => [lap.lapId, lap.tyreCompound]));
  }

  test("a stored compound is exposed for track and session laps", async () => {
    const lapId = await insertLap(1);
    const bare = await insertLap(2);
    await setLapMetrics(lapId, 2.5, 12, "dry_compound");

    const compounds = await compoundsFromRoute();
    expect(compounds.get(lapId)).toBe("dry_compound");
    expect(compounds.get(bare)).toBeNull();
    const sessionLaps = await getSessionLaps("acc", sessionIds[0]);
    expect(sessionLaps.find((lap) => lap.id === lapId)?.tyreCompound).toBe("dry_compound");
  });

  test("the fuel and wear fill keeps a stored compound", async () => {
    const lapId = await insertLap(1);
    await setLapMetrics(lapId, 2.5, 12, "dry_compound");
    await setLapMetrics(lapId, 2.7, 20);
    expect((await compoundsFromRoute()).get(lapId)).toBe("dry_compound");
  });
});
