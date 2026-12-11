import { afterEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@raceiq/db";
import { laps, sessions } from "@raceiq/db/schema";
import { setLapMetrics } from "@raceiq/backend-core/db/lap-mutation-queries";
import { getSessionLaps } from "@raceiq/backend-core/db/lap-read-queries";
import { backfillTyreCompounds } from "@raceiq/backend-core/lap-analysis/tyre-compound-backfill";
import { trackRoutes } from "@raceiq/tracks-catalogue/server";
import type { GameId } from "@raceiq/shared/games/ids";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { initServerGameAdapters } from "../../src/games/init";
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

  async function insertSession(gameId: GameId): Promise<number> {
    const session = await db.insert(sessions).values({ carId: "1", trackId: TRACK_ID, gameId, rawFile: null }).returning({ id: sessions.id }).get();
    sessionIds.push(session!.id);
    return session!.id;
  }

  async function insertLap(lapNumber: number, sessionId?: number): Promise<number> {
    const target = sessionId ?? sessionIds[0] ?? await insertSession("acc");
    const lap = await db.insert(laps).values({ sessionId: target, lapNumber, lapTime: 90 + lapNumber, isValid: true }).returning({ id: laps.id }).get();
    return lap!.id;
  }

  async function compoundsFromRoute(): Promise<Map<number, string | null>> {
    const response = await trackRoutes.request(`/api/tracks/${TRACK_ID}/all-laps?gameId=acc`);
    expect(response.status).toBe(200);
    const body = await response.json() as { lapId: number; tyreCompound: string | null }[];
    return new Map(body.map((lap) => [lap.lapId, lap.tyreCompound]));
  }

  const telemetryByLap = (compounds: Record<number, string | undefined>) => {
    const requested: number[] = [];
    const load = async (ids: number[]) => {
      requested.push(...ids);
      return ids.map((id) => ({
        id,
        telemetry: id in compounds ? [{ acc: compounds[id] ? { tireCompound: compounds[id] } : undefined } as TelemetryPacket] : [],
      }));
    };
    return { requested, load };
  };

  test("backfill stores the compound from telemetry for track and session laps", async () => {
    const dry = await insertLap(1);
    const none = await insertLap(2);
    expect((await compoundsFromRoute()).get(dry)).toBeNull();

    await backfillTyreCompounds(telemetryByLap({ [dry]: "dry_compound", [none]: undefined }).load);

    const compounds = await compoundsFromRoute();
    expect(compounds.get(dry)).toBe("dry_compound");
    expect(compounds.get(none)).toBeNull();
    const sessionLaps = await getSessionLaps("acc", sessionIds[0]);
    expect(sessionLaps.find((lap) => lap.id === dry)?.tyreCompound).toBe("dry_compound");
    expect(sessionLaps.find((lap) => lap.id === none)?.tyreCompound).toBeNull();
  });

  test("games without a compound channel are marked without decoding telemetry", async () => {
    const forzaLap = await insertLap(1, await insertSession("fm-2023"));
    const source = telemetryByLap({});
    await backfillTyreCompounds(source.load);

    expect(source.requested).not.toContain(forzaLap);
    const stored = await db.select({ tyreCompound: laps.tyreCompound }).from(laps).where(eq(laps.id, forzaLap)).get();
    expect(stored?.tyreCompound).toBe("");
  });

  test("derives each lap once and retries laps whose telemetry was unavailable", async () => {
    const derived = await insertLap(1);
    const noChannel = await insertLap(2);
    const unavailable = await insertLap(3);
    await backfillTyreCompounds(telemetryByLap({ [derived]: "wet_compound", [noChannel]: undefined }).load);

    const second = telemetryByLap({ [unavailable]: "dry_compound" });
    await backfillTyreCompounds(second.load);

    expect(second.requested).toContain(unavailable);
    expect(second.requested).not.toContain(derived);
    expect(second.requested).not.toContain(noChannel);
    expect((await compoundsFromRoute()).get(unavailable)).toBe("dry_compound");
  });

  test("concurrent runs share a single derivation", async () => {
    const lapId = await insertLap(1);
    const source = telemetryByLap({ [lapId]: "dry_compound" });
    await Promise.all([backfillTyreCompounds(source.load), backfillTyreCompounds(source.load)]);
    expect(source.requested.filter((id) => id === lapId)).toEqual([lapId]);
  });

  test("the fuel and wear fill keeps a stored compound", async () => {
    const lapId = await insertLap(1);
    await setLapMetrics(lapId, 2.5, 12, "dry_compound");
    await setLapMetrics(lapId, 2.7, 20);
    expect((await compoundsFromRoute()).get(lapId)).toBe("dry_compound");
  });
});
