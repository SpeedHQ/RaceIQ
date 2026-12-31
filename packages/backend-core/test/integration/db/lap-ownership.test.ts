import { afterEach, expect, test } from "bun:test";
import type { GameId } from "@raceiq/shared/games/ids";
import { eq, sql } from "drizzle-orm";
import { getLapStats, getLapMetaForProfileScope, getLaps, getPracticeReferenceLaps } from "@raceiq/backend-core/db/lap-read-queries";
import { deleteSession, getSessions, insertSession } from "@raceiq/backend-core/db/session-queries";
import { extractSavedMarkerLap, loadAllTimeBestMarkerLap, setMarkerLapRunner, type MarkerLapJob } from "@raceiq/backend-core/live-strategy/input-marker-tracker";
import { insertLap } from "@raceiq/backend-core/db/lap-mutation-queries";
import { replaceLapsForSession } from "@raceiq/backend-core/db/lap-reprocessing-queries";
import { client, db } from "@raceiq/db";
import { withDatabaseTransaction } from "@raceiq/db/write-coordination";
import { laps, sessions } from "@raceiq/db/schema";
import { attributeSessionToSelf } from "../../support/self-attribution";

const sessionIds: number[] = [];
const testGameId = "lap-ownership-test" as GameId;
afterEach(async () => {
  for (const id of sessionIds.splice(0)) await deleteSession(id);
});

test("owned stats and profile pool exclude others while general reads preserve ownership", async () => {
  const mine = await insertSession("1", "2", testGameId, "race", undefined, "mine");
  const others = await insertSession("1", "2", testGameId, "race", undefined, "others");
  sessionIds.push(mine, others);
  await insertLap(mine, 1, 90_000, true, null, 0, null, null, null, null, null);
  await insertLap(others, 1, 80_000, true, null, 0, null, null, null, null, null);
  await attributeSessionToSelf(mine);
  await attributeSessionToSelf(others);

  const stats = await getLapStats(testGameId);
  expect(stats.totalLaps).toBe(1);
  expect(stats.totalTimeSec).toBe(90_000);
  const profile = await getLapMetaForProfileScope(testGameId);
  expect(profile.map((lap) => lap.sessionId)).toEqual([mine]);
  expect(profile[0]?.ownership).toBe("mine");

  const laps = await getLaps(testGameId);
  expect(laps.map((lap) => lap.ownership).sort()).toEqual(["mine", "others"]);
  const sessionsRead = await getSessions(testGameId);
  expect(sessionsRead.map((session) => session.ownership).sort()).toEqual(["mine", "others"]);
});

test("a replacement that fails partway leaves every lap of the session as it was", async () => {
  const id = await insertSession("5", "6", testGameId);
  sessionIds.push(id);
  const kept = await insertLap(id, 1, 100, true, null, 0, null, null, null, null, null);
  await insertLap(id, 2, 101, true, null, 0, null, null, null, null, null);
  const stored = async () => (await db.select({ id: laps.id, lapNumber: laps.lapNumber, lapTime: laps.lapTime }).from(laps).where(eq(laps.sessionId, id)).all());
  const before = await stored();
  const lap = { isValid: true, isFavorite: false, rawByteOffset: 0, rawFrameCount: 1, tuneId: null, notes: null, invalidReason: null, sectors: null, classification: null };

  await expect(withDatabaseTransaction(client, (transaction) => replaceLapsForSession(id, [
    { ...lap, lapId: kept, lapNumber: 7, lapTime: 90 },
    { ...lap, lapId: null, lapNumber: 8, lapTime: 91, lapGuid: "not-a-guid" },
  ], undefined, transaction))).rejects.toThrow("Authoritative lap GUID is not canonical UUID");
  expect(await stored()).toEqual(before);
});

test("legacy null ownership normalizes to mine at read boundary", async () => {
  const id = await insertSession("3", "4", testGameId);
  sessionIds.push(id);
  await db.update(sessions).set({ ownership: sql`'legacy'` }).where(eq(sessions.id, id)).run();
  await insertLap(id, 1, 100_000, true, null, 0, null, null, null, null, null);
  expect((await getSessions(testGameId)).find((session) => session.id === id)?.ownership).toBe("mine");
  expect((await getLaps(testGameId)).find((lap) => lap.sessionId === id)?.ownership).toBe("mine");
});

test("practice metadata includes shared laps but rejects non-pace and foreign scopes", async () => {
  const mine = await insertSession("1", "2", testGameId, "practice", undefined, "mine");
  const others = await insertSession("1", "2", testGameId, "practice", undefined, "others");
  const wrongTrack = await insertSession("1", "3", testGameId, "practice");
  sessionIds.push(mine, others, wrongTrack);

  const ownPace = await insertLap(mine, 1, 90, true, null, 0, null, null, null, null, "pace");
  const sharedPace = await insertLap(others, 1, 80, true, null, 0, null, null, null, null, "pace");
  await insertLap(mine, 2, 80, false, null, 0, null, null, null, null, "pace");
  await insertLap(mine, 3, 10, true, null, 0, null, null, null, null, "out_lap");
  await insertLap(wrongTrack, 1, 75, true, null, 0, null, null, null, null, "pace");

  const candidates = await getPracticeReferenceLaps(testGameId, { carId: "1", trackId: "2" });
  expect(candidates.map(({ id, ownership }) => [id, ownership])).toEqual([[sharedPace, "others"], [ownPace, "mine"]]);
});

test("practice keeps other drivers and accounts available without counting them as personal laps", async () => {
  const local = await insertSession("1", "2", testGameId, "practice", undefined, "mine");
  const foreign = await insertSession("1", "2", testGameId, "practice", undefined, "mine");
  sessionIds.push(local, foreign);
  const otherDriver = await insertLap(local, 1, 80, true, null, 0, null, null, null, null, "pace");
  const otherAccount = await insertLap(foreign, 1, 85, true, null, 0, null, null, null, null, "pace");
  await db.update(laps).set({ driverAttribution: "Other" }).where(eq(laps.id, otherDriver));
  await db.update(sessions).set({ ownerUserId: "other-account" }).where(eq(sessions.id, foreign));

  const candidates = await getPracticeReferenceLaps(testGameId, { carId: "1", trackId: "2" });
  expect(candidates.map(({ id, ownership }) => [id, ownership])).toEqual([[otherAccount, "others"], [otherDriver, "others"]]);
  expect(await getLapMetaForProfileScope(testGameId, "1", "2")).toEqual([]);
});

test("existing all-time markers preserve legacy personal laps independently of practice eligibility", async () => {
  const mine = await insertSession("1", "2", testGameId, "practice", undefined, "mine");
  const others = await insertSession("1", "2", testGameId, "practice", undefined, "others");
  sessionIds.push(mine, others);
  const legacy = await insertLap(mine, 1, 90, true, null, 0, null, null, null, null, null);
  await insertLap(others, 1, 80, true, null, 0, null, null, null, null, "pace");
  const requests: MarkerLapJob[] = [];
  setMarkerLapRunner(async (job) => { requests.push(job); return null; });
  try {
    await loadAllTimeBestMarkerLap({ gameId: testGameId, carIdentity: "1", trackIdentity: "2" }, 1000);
    expect(requests[0]?.candidates).toEqual([{ id: legacy, lapTimeS: 90 }]);
    expect((await getPracticeReferenceLaps(testGameId, { carId: "1", trackId: "2" })).some(({ id }) => id === legacy)).toBe(false);
  } finally {
    setMarkerLapRunner(extractSavedMarkerLap);
  }
});
