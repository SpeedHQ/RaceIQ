import { afterEach, describe, test, expect, beforeEach } from "bun:test";
import { eq, inArray } from "drizzle-orm";
import { db } from "@raceiq/db";
import { tunes, tuneAssignments, laps, sessions } from "@raceiq/db/schema";
import {
  insertTune,
  getTunes,
  getTuneById,
  updateTune,
  deleteTune,
  setTuneAssignment,
  getTuneAssignment,
  getTuneAssignments,
  deleteTuneAssignment,
  getTuneUsage,
} from "@raceiq/db/tune-queries";

const TEST_SETTINGS = JSON.stringify({
  tires: { frontPressure: 30.5, rearPressure: 31.0 },
  gearing: { finalDrive: 3.42 },
  alignment: { frontCamber: -1.2, rearCamber: -0.8, frontToe: 0, rearToe: 0.1 },
  antiRollBars: { front: 22.4, rear: 18.6 },
  springs: { frontRate: 750, rearRate: 680, frontHeight: 5.2, rearHeight: 5.4 },
  damping: { frontRebound: 8.2, rearRebound: 7.4, frontBump: 5.1, rearBump: 4.8 },
  aero: { frontDownforce: 185, rearDownforce: 220 },
  differential: { rearAccel: 72, rearDecel: 45 },
  brakes: { balance: 54, pressure: 95 },
});

beforeEach(async () => {
  await db.delete(tuneAssignments).run();
  await db.delete(tunes).run();
});

describe("tune CRUD", () => {
  test("getTunes filters by carId", async () => {
    await insertTune({ gameId: "fm-2023", name: "A", author: "t", carId: "100", category: "circuit", description: "", settings: TEST_SETTINGS });
    await insertTune({ gameId: "fm-2023", name: "B", author: "t", carId: "200", category: "wet", description: "", settings: TEST_SETTINGS });
    const filtered = await getTunes({ carId: "100" });
    expect(filtered.length).toBe(1);
    expect(filtered[0].name).toBe("A");
  });

  test("getTunes reports fastest valid lap for exact setup and matching session identity", async () => {
    const data = { gameId: "ac-evo", name: "Recorded setup", author: "t", carId: "100", category: "race", description: "", settings: "{}" };
    const tuneId = await insertTune(data);
    const otherTuneId = await insertTune({ ...data, name: "Unused setup" });
    const fixtures = await db.insert(sessions).values([
      { gameId: "ac-evo", carId: "100", trackId: "1" },
      { gameId: "ac-evo", carId: "100", trackId: "2" },
      { gameId: "acc", carId: "100", trackId: "1" },
      { gameId: "ac-evo", carId: "200", trackId: "1" },
    ]).returning({ id: sessions.id }).all();
    const sessionIds = fixtures.map((session) => session.id);
    try {
      await db.insert(laps).values([
        { sessionId: sessionIds[0], tuneId, lapNumber: 1, lapTime: 101.2, isValid: true },
        { sessionId: sessionIds[1], tuneId, lapNumber: 1, lapTime: 92.345, isValid: true },
        { sessionId: sessionIds[0], tuneId, lapNumber: 2, lapTime: 80, isValid: false },
        { sessionId: sessionIds[0], tuneId, lapNumber: 3, lapTime: 0, isValid: true },
        { sessionId: sessionIds[0], tuneId, lapNumber: 4, lapTime: -1, isValid: true },
        { sessionId: sessionIds[0], tuneId: null, lapNumber: 5, lapTime: 50, isValid: true },
        { sessionId: sessionIds[2], tuneId, lapNumber: 1, lapTime: 60, isValid: true },
        { sessionId: sessionIds[3], tuneId, lapNumber: 1, lapTime: 70, isValid: true },
      ]).run();
      const listed = await getTunes({ gameId: "ac-evo", carId: "100" });
      expect(listed.find((tune) => tune.id === tuneId)?.bestLapTime).toBe(92.345);
      expect(listed.find((tune) => tune.id === otherTuneId)?.bestLapTime).toBeNull();
      await updateTune(tuneId, { trackId: "1" });
      expect((await getTuneById(tuneId))?.trackId).toBe("1");
      expect((await getTunes()).find((tune) => tune.id === tuneId)?.bestLapTime).toBe(101.2);
      await updateTune(tuneId, { trackId: "3" });
      expect((await getTunes()).find((tune) => tune.id === tuneId)?.bestLapTime).toBeNull();
      await updateTune(tuneId, { trackId: null });
      expect((await getTuneById(tuneId))?.trackId).toBeNull();
      expect((await getTunes()).find((tune) => tune.id === tuneId)?.bestLapTime).toBe(92.345);
      await db.delete(laps).where(eq(laps.tuneId, tuneId)).run();
      expect((await getTunes()).find((tune) => tune.id === tuneId)?.bestLapTime).toBeNull();
    } finally {
      await db.delete(sessions).where(inArray(sessions.id, sessionIds)).run();
    }
  });

  describe("lapStats", () => {
    const data = { gameId: "ac-evo", name: "Setup", author: "t", carId: "100", category: "race", description: "", settings: "{}" };
    const sessionIds: number[] = [];

    afterEach(async () => {
      await db.delete(sessions).where(inArray(sessions.id, sessionIds.splice(0))).run();
    });

    async function addLaps(
      tuneId: number,
      session: { trackId: string; gameId?: string; carId?: string },
      recorded: Pick<typeof laps.$inferInsert, "lapTime" | "isValid" | "classification" | "sectorTimes">[],
    ) {
      const { id } = await db.insert(sessions).values({ gameId: "ac-evo", carId: "100", ...session }).returning({ id: sessions.id }).get();
      sessionIds.push(id);
      await db.insert(laps).values(recorded.map((lap, index) => ({ sessionId: id, tuneId, lapNumber: index + 1, ...lap }))).run();
    }

    const statsOf = async (tuneId: number) => (await getTunes()).find((tune) => tune.id === tuneId)?.lapStats;

    test("counts every lap but takes the best from eligible laps", async () => {
      const tuneId = await insertTune(data);
      await addLaps(tuneId, { trackId: "1" }, [
        { lapTime: 90, isValid: true },
        { lapTime: 80, isValid: false },
        { lapTime: 70, isValid: true, classification: "out_lap" },
        { lapTime: 0, isValid: true },
      ]);
      expect(await statsOf(tuneId)).toEqual({ lapCount: 4, tracks: [{ trackId: "1", lapCount: 4, bestLapTime: 90, sectorTimes: null }] });
    });

    test("orders tracks by laps then id and sums them across sessions", async () => {
      const tuneId = await insertTune(data);
      await addLaps(tuneId, { trackId: "c" }, [{ lapTime: 90 }]);
      await addLaps(tuneId, { trackId: "a" }, [{ lapTime: 91 }]);
      await addLaps(tuneId, { trackId: "b" }, [{ lapTime: 92 }]);
      await addLaps(tuneId, { trackId: "b" }, [{ lapTime: 89 }]);
      const stats = await statsOf(tuneId);
      expect(stats?.tracks.map(({ trackId, lapCount, bestLapTime }) => [trackId, lapCount, bestLapTime])).toEqual([["b", 2, 89], ["a", 1, 91], ["c", 1, 90]]);
      expect(stats?.lapCount).toBe(4);
    });

    test("returns the sectors of the best lap, the lowest lap id on equal times", async () => {
      const tuneId = await insertTune(data);
      await addLaps(tuneId, { trackId: "1" }, [
        { lapTime: 95, sectorTimes: [20, 75] },
        { lapTime: 90, sectorTimes: [20, 20, 25, 25] },
        { lapTime: 90, sectorTimes: [45, 45] },
        { lapTime: 80, isValid: false, sectorTimes: [40, 40] },
      ]);
      expect((await statsOf(tuneId))?.tracks[0]).toEqual({ trackId: "1", lapCount: 4, bestLapTime: 90, sectorTimes: [20, 20, 25, 25] });
    });

    test("leaves out laps of another car, game or track and laps without a track", async () => {
      const anyTrack = await insertTune(data);
      const oneTrack = await insertTune({ ...data, trackId: "1" });
      for (const tuneId of [anyTrack, oneTrack]) {
        await addLaps(tuneId, { trackId: "1" }, [{ lapTime: 90 }]);
        await addLaps(tuneId, { trackId: "2" }, [{ lapTime: 60 }]);
        await addLaps(tuneId, { trackId: "1", carId: "200" }, [{ lapTime: 61 }]);
        await addLaps(tuneId, { trackId: "1", gameId: "acc" }, [{ lapTime: 62 }]);
        await addLaps(tuneId, { trackId: "" }, [{ lapTime: 63 }]);
        await addLaps(tuneId, { trackId: "-1" }, [{ lapTime: 64 }]);
      }
      const first = { trackId: "1", lapCount: 1, bestLapTime: 90, sectorTimes: null };
      expect(await statsOf(anyTrack)).toEqual({ lapCount: 2, tracks: [first, { trackId: "2", lapCount: 1, bestLapTime: 60, sectorTimes: null }] });
      expect(await statsOf(oneTrack)).toEqual({ lapCount: 1, tracks: [first] });
    });

    test("gives zero without laps and null without an eligible lap", async () => {
      const unused = await insertTune(data);
      const invalidOnly = await insertTune(data);
      await addLaps(invalidOnly, { trackId: "1" }, [{ lapTime: 90, isValid: false, sectorTimes: [45, 45] }]);
      expect(await statsOf(unused)).toEqual({ lapCount: 0, tracks: [] });
      expect(await statsOf(invalidOnly)).toEqual({ lapCount: 1, tracks: [{ trackId: "1", lapCount: 1, bestLapTime: null, sectorTimes: null }] });
    });

    test("keeps the car and game filters", async () => {
      const wanted = await insertTune(data);
      const otherCar = await insertTune({ ...data, carId: "200" });
      const otherGame = await insertTune({ ...data, gameId: "acc" });
      await addLaps(wanted, { trackId: "1" }, [{ lapTime: 90 }]);
      await addLaps(otherCar, { trackId: "1", carId: "200" }, [{ lapTime: 91 }, { lapTime: 92 }]);
      await addLaps(otherGame, { trackId: "1", gameId: "acc" }, [{ lapTime: 93 }]);
      const listed = await getTunes({ gameId: "ac-evo", carId: "100" });
      expect(listed.map(({ id, lapStats }) => [id, lapStats.lapCount])).toEqual([[wanted, 1]]);
      expect((await getTunes({ gameId: "ac-evo" })).map(({ id, lapStats }) => [id, lapStats.lapCount])).toEqual([[otherCar, 2], [wanted, 1]]);
    });
  });

  test("updateTune modifies fields", async () => {
    const id = await insertTune({ gameId: "fm-2023", name: "Old", author: "t", carId: "100", category: "circuit", description: "", settings: TEST_SETTINGS });
    const updated = await updateTune(id, { name: "New" });
    expect(updated).toBe(true);
    expect((await getTuneById(id))!.name).toBe("New");
  });


  test("getTuneUsage groups linked laps and reports defaults; deleting tune preserves recordings", async () => {
    const data = { gameId: "ac-evo", name: "Referenced setup", author: "t", carId: "100", category: "race", description: "", settings: "{}" };
    const tuneId = await insertTune(data);
    const unrelatedTuneId = await insertTune({ ...data, name: "Other setup" });
    const sessionRows = await db.insert(sessions).values([
      { gameId: "ac-evo", carId: "car-a", trackId: "track-a", createdAt: "2026-01-01" },
      { gameId: "ac-evo", carId: "car-a", trackId: "track-b", createdAt: "2026-01-02" },
      { gameId: "ac-evo", carId: "car-b", trackId: "track-c" },
    ]).returning({ id: sessions.id }).all();
    const [first, second, unrelated] = sessionRows.map((row) => row.id);
    try {
      const lapRows = await db.insert(laps).values([
        { sessionId: first, tuneId, lapNumber: 3, lapTime: 100, isValid: true },
        { sessionId: first, tuneId, lapNumber: 4, lapTime: 99, isValid: true },
        { sessionId: second, tuneId, lapNumber: 1, lapTime: 98, isValid: true },
        { sessionId: unrelated, tuneId: unrelatedTuneId, lapNumber: 2, lapTime: 97, isValid: true },
      ]).returning({ id: laps.id }).all();
      await setTuneAssignment("ac-evo", "100", "1", tuneId);
      const usage = await getTuneUsage(tuneId);
      expect(usage).toEqual({
        sessions: [
          { sessionId: first, gameId: "ac-evo", createdAt: "2026-01-01", carId: "car-a", trackId: "track-a", laps: [{ id: lapRows[0].id, lapNumber: 3 }, { id: lapRows[1].id, lapNumber: 4 }] },
          { sessionId: second, gameId: "ac-evo", createdAt: "2026-01-02", carId: "car-a", trackId: "track-b", laps: [{ id: lapRows[2].id, lapNumber: 1 }] },
        ],
        assignments: [{ gameId: "ac-evo", carId: "100", trackId: "1" }],
      });
      expect(await deleteTune(tuneId)).toBe(true);
      expect(await getTuneUsage(tuneId)).toBeNull();
      expect(await getTuneById(tuneId)).toBeNull();
      const persisted = await db.select({ id: laps.id, sessionId: laps.sessionId, tuneId: laps.tuneId }).from(laps).where(inArray(laps.id, lapRows.slice(0, 3).map((row) => row.id))).all();
      expect(persisted).toEqual(lapRows.slice(0, 3).map((row, index) => ({ id: row.id, sessionId: [first, first, second][index], tuneId: null })));
      expect((await db.select({ id: sessions.id }).from(sessions).where(inArray(sessions.id, [first, second, unrelated])).all()).map((row) => row.id)).toEqual([first, second, unrelated]);
      expect((await getTuneUsage(unrelatedTuneId))?.sessions).toHaveLength(1);
      expect(await getTuneUsage(-1)).toBeNull();
    } finally {
      await db.delete(sessions).where(inArray(sessions.id, sessionRows.map((row) => row.id))).run();
    }
  });
});

describe("tune assignments", () => {
  test("setTuneAssignment creates assignment", async () => {
    const tuneId = await insertTune({ gameId: "fm-2023", name: "T", author: "t", carId: "100", category: "circuit", description: "", settings: TEST_SETTINGS });
    await setTuneAssignment("fm-2023", "100", "500", tuneId);
    const assignment = await getTuneAssignment("fm-2023", "100", "500");
    expect(assignment).not.toBeNull();
    expect(assignment!.tuneId).toBe(tuneId);
  });

  test("setTuneAssignment upserts on same car+track", async () => {
    const id1 = await insertTune({ gameId: "fm-2023", name: "T1", author: "t", carId: "100", category: "circuit", description: "", settings: TEST_SETTINGS });
    const id2 = await insertTune({ gameId: "fm-2023", name: "T2", author: "t", carId: "100", category: "wet", description: "", settings: TEST_SETTINGS });
    await setTuneAssignment("fm-2023", "100", "500", id1);
    await setTuneAssignment("fm-2023", "100", "500", id2);
    const assignment = await getTuneAssignment("fm-2023", "100", "500");
    expect(assignment!.tuneId).toBe(id2);
  });
  test("empty identity upserts remain multiple because partial unique excludes blanks", async () => {
    const tuneId = await insertTune({ gameId: "fm-2023", name: "T", author: "t", carId: "100", category: "circuit", description: "", settings: TEST_SETTINGS });
    await setTuneAssignment("fm-2023", "", "", tuneId);
    await setTuneAssignment("fm-2023", "", "", tuneId);
    expect((await getTuneAssignments()).filter((assignment) => assignment.carId === "")).toHaveLength(2);
  });

  test("setTuneAssignment scopes by gameId — same car+track, different games coexist", async () => {
    const id1 = await insertTune({ gameId: "fm-2023", name: "T1", author: "t", carId: "100", category: "circuit", description: "", settings: TEST_SETTINGS });
    const id2 = await insertTune({ gameId: "acc", name: "T2", author: "t", carId: "100", category: "circuit", description: "", settings: TEST_SETTINGS });
    await setTuneAssignment("fm-2023", "100", "500", id1);
    await setTuneAssignment("acc", "100", "500", id2);
    expect((await getTuneAssignment("fm-2023", "100", "500"))!.tuneId).toBe(id1);
    expect((await getTuneAssignment("acc", "100", "500"))!.tuneId).toBe(id2);
  });

  test("deleteTuneAssignment removes assignment", async () => {
    const tuneId = await insertTune({ gameId: "fm-2023", name: "T", author: "t", carId: "100", category: "circuit", description: "", settings: TEST_SETTINGS });
    await setTuneAssignment("fm-2023", "100", "500", tuneId);
    expect(await deleteTuneAssignment("fm-2023", "100", "500")).toBe(true);
    expect(await getTuneAssignment("fm-2023", "100", "500")).toBeNull();
  });

  test("getTuneAssignments filters by carId", async () => {
    const id1 = await insertTune({ gameId: "fm-2023", name: "T1", author: "t", carId: "100", category: "circuit", description: "", settings: TEST_SETTINGS });
    const id2 = await insertTune({ gameId: "fm-2023", name: "T2", author: "t", carId: "200", category: "circuit", description: "", settings: TEST_SETTINGS });
    await setTuneAssignment("fm-2023", "100", "500", id1);
    await setTuneAssignment("fm-2023", "200", "600", id2);
    const all = await getTuneAssignments();
    expect(all.length).toBe(2);
    const filtered = await getTuneAssignments({ carId: "100" });
    expect(filtered.length).toBe(1);
    expect(filtered[0].tuneName).toBe("T1");
  });

  test("getTuneAssignments filters by gameId", async () => {
    const id1 = await insertTune({ gameId: "fm-2023", name: "T1", author: "t", carId: "100", category: "circuit", description: "", settings: TEST_SETTINGS });
    const id2 = await insertTune({ gameId: "acc", name: "T2", author: "t", carId: "100", category: "circuit", description: "", settings: TEST_SETTINGS });
    await setTuneAssignment("fm-2023", "100", "500", id1);
    await setTuneAssignment("acc", "100", "500", id2);
    const filtered = await getTuneAssignments({ gameId: "acc" });
    expect(filtered.length).toBe(1);
    expect(filtered[0].tuneName).toBe("T2");
  });
});
