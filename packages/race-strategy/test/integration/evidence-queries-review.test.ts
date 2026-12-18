import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { insertSession, deleteSession } from "@raceiq/backend-core/db/session-queries";
import { client, db } from "@raceiq/db";
import { laps } from "@raceiq/db/schema";
import { backfillSessionStrategies, createRacePlan, deleteRacePlan, getRacePlanGenerationEvidence, recalculateRacePlan } from "@raceiq/race-strategy-core/server";
import type { StintSummary } from "@raceiq/shared/racing/live/strategy";
import { needsStrategyBackfill } from "@raceiq/race-strategy-core/server/strategy-backfill";
import { initStrategyTestAdapters } from "../support/init";

initStrategyTestAdapters();

const sessions: number[] = [];
const plans: string[] = [];
const directories: string[] = [];
afterEach(async () => {
  for (const id of plans.splice(0)) await deleteRacePlan(id);
  for (const id of sessions.splice(0)) await deleteSession(id);
  for (const directory of directories.splice(0)) await rm(directory, { recursive: true, force: true });
});

function evidence(id: string, sessionId: number, startedAt: string, ordinal = 1, pace = 60): StintSummary {
  return {
    id, sessionId, driverKey: "local-player", ordinal, status: "completed", gameId: "fm-2023",
    trackId: "5", carId: "642", pi: 800, compounds: ["medium", "medium", "medium", "medium"],
    compatibility: { fuelSemanticVersion: "fuel-v1", tireSemanticVersions: ["tire-v1", "tire-v1", "tire-v1", "tire-v1"], virtualEnergySemanticVersion: null, setupKey: "setup", conditions: { weather: null, airTemperatureC: null, trackTemperatureC: null } },
    startedAt, endedAt: startedAt, firstLapNumber: 1, lastLapNumber: 10, boundary: { reason: "pit", confidence: "observed" }, completedLaps: 10,
    fuel: { value: 0.1, unit: "L/lap", eligibleLaps: 10, source: "history", provisional: false, unavailableReason: null },
    tires: [0, 1, 2, 3].map(() => ({ value: 0.001, unit: "wearFraction/lap" as const, eligibleLaps: 10, source: "history" as const, provisional: false, unavailableReason: null })) as StintSummary["tires"],
    measuredFuelUsed: 1, fuelUnit: "L", fuelCoverage: "complete", averageLapSeconds: pace, paceLaps: 10, exclusions: [], algorithmVersion: "test", revision: 1,
  };
}

async function addSession(startedAt: string): Promise<number> {
  const sessionId = await insertSession("642", "5", "fm-2023", undefined, undefined, "mine");
  sessions.push(sessionId);
  await client.execute({ sql: "UPDATE sessions SET created_at=? WHERE id=?", args: [startedAt, sessionId] });
  return sessionId;
}

async function addStint(sessionId: number, startedAt: string, ordinal = 1, pace = 60): Promise<StintSummary> {
  const source = evidence(`review-${sessionId}-${ordinal}`, sessionId, startedAt, ordinal, pace);
  await client.execute({ sql: "INSERT INTO strategy_stints(id,session_id,driver_key,ordinal,status,payload) VALUES(?,?,?,?,?,?)", args: [source.id, sessionId, "local-player", ordinal, "completed", JSON.stringify(source)] });
  return source;
}

describe("evidence query bounds", () => {
  test("recalculation keeps older eligible evidence behind more than 500 newer ineligible stints", async () => {
    const oldStart = "2026-01-01T00:00:00.000Z";
    const original = await addStint(await addSession(oldStart), oldStart);
    const saved = await createRacePlan({ name: "Saved", gameId: "fm-2023", carId: "642", trackId: "5", pi: 800, totalLaps: 20,
      raceLength: { mode: "laps" }, fuelUnit: "L", notes: "", generation: null,
      stints: [{ endLap: 20, compounds: [...original.compounds], sourceSessionId: original.sessionId, sourceStintId: original.id, startFuel: 5 }] });
    plans.push(saved.id);
    const newStart = "2026-02-01T00:00:00.000Z";
    const newer = await addSession(newStart);
    for (let ordinal = 1; ordinal <= 501; ordinal++) await addStint(newer, newStart, ordinal, 0);
    const result = await recalculateRacePlan(saved.id, { generation: { fuelCapacity: 10, fuelReserve: 1, energyReserveFraction: 0 } });
    expect(result.sources.map((item) => item.id)).toEqual([original.id]);
  });
});

describe("strategy backfill failure marker", () => {
  test("a failed rebuild is not replayed for the same algorithm version", async () => {
    const directory = await mkdtemp(join(tmpdir(), "raceiq-backfill-"));
    directories.push(directory);
    const rawFile = join(directory, "corrupt.motec.zip");
    await writeFile(rawFile, "not a zip");
    const sessionId = await addSession("2026-03-01T00:00:00.000Z");
    await client.execute({ sql: "UPDATE sessions SET raw_file=? WHERE id=?", args: [rawFile, sessionId] });
    await db.insert(laps).values({ sessionId, lapNumber: 1, lapTime: 60, isValid: true }).run();

    expect(await needsStrategyBackfill(sessionId)).toBe(true);
    const first = await backfillSessionStrategies();
    expect(first.failed).toBeGreaterThanOrEqual(1);
    expect(await needsStrategyBackfill(sessionId)).toBe(false);
    const second = await backfillSessionStrategies();
    expect(second.failed).toBe(first.failed - 1);
  });
});
