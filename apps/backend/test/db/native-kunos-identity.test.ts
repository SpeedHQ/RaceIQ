import { afterEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { db } from "@raceiq/backend-core/db/index";
import { sessions } from "@raceiq/backend-core/db/schema";
import { insertSession, deleteSession, getSessions } from "@raceiq/backend-core/db/session-queries";
import { insertLap } from "@raceiq/backend-core/db/lap-mutation-queries";
import { getLapById } from "@raceiq/backend-core/db/lap-read-queries";
import { backfillNativeKunosSessionIdentity } from "@raceiq/backend-core/db/telemetry-replay-storage";
import { initServerGameAdapters } from "../../src/games/init";

initGameAdapters();
initServerGameAdapters();

const ACC_CAPTURE = "test/artifacts/sessions/acc-2026-04-23T16-42-16-158Z/acc-2026-04-23T16-42-16-158Z.bin.gz";
const ownedSessions: number[] = [];

afterEach(async () => {
  for (const id of ownedSessions.splice(0)) await deleteSession(id);
});

describe("historical Kunos native identity", () => {
  test("recovers a committed ACC capture through session and lap metadata without overwriting resolved text", async () => {
    const id = await insertSession("-1", "-1", "acc", "race");
    ownedSessions.push(id);
    await db.update(sessions).set({ rawFile: ACC_CAPTURE }).where(eq(sessions.id, id)).run();
    const lapId = await insertLap(id, 1, 95, true, null, 1, null, null, null, null, null);

    await backfillNativeKunosSessionIdentity();
    const session = await db.select().from(sessions).where(eq(sessions.id, id)).get();
    expect(session).toMatchObject({ carId: "34", trackId: "2" });
    expect(await getLapById(lapId)).toMatchObject({ carId: "34", trackId: "2" });
    expect((await getSessions("acc")).find((row) => row.id === id)).toMatchObject({ carId: "34", trackId: "2" });

    await backfillNativeKunosSessionIdentity();
    const again = await db.select({ carId: sessions.carId, trackId: sessions.trackId }).from(sessions).where(eq(sessions.id, id)).get();
    expect(again).toEqual({ carId: "34", trackId: "2" });
  });

  test("missing old capture stays addressable as unresolved decimal identity", async () => {
    const id = await insertSession("321", "654", "ac-evo");
    ownedSessions.push(id);
    await db.update(sessions).set({ rawFile: "/missing/legacy-ac-evo.bin.gz" }).where(eq(sessions.id, id)).run();
    await backfillNativeKunosSessionIdentity();
    const session = await db.select({ carId: sessions.carId, trackId: sessions.trackId }).from(sessions).where(eq(sessions.id, id)).get();
    expect(session).toEqual({ carId: "321", trackId: "654" });
  });
});
