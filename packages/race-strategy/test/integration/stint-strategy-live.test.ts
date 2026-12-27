import { expect, test } from "bun:test";
import { z } from "zod";
import type { StintSummary } from "@raceiq/shared/racing/live/strategy";
import { PitEstimatePageSchema, StintsResponseSchema, StrategyLapMetricsResponseSchema } from "@raceiq/shared/racing/strategy/strategy-schemas";
import { ingestNativeRun, type NativeLap } from "../e2e/native-source";
import { apiRequest, eventually, waitForPublishedLaps, withStrategyServer } from "../support/server";

const headers = { "X-Game-Id": "fm-2023" };
const measuredLap: NativeLap = { fuelUsed: 0.02, wear: [0.008, 0.01, 0.006, 0.004] };
const sessions = z.array(z.object({ id: z.number().int(), carId: z.string() }));

async function read(apiURL: string, path: string): Promise<unknown> {
  const response = await apiRequest(apiURL, path, { headers });
  expect(response.ok, response.text).toBe(true);
  return JSON.parse(response.text);
}
async function stints(apiURL: string, id: number) {
  return StintsResponseSchema.parse(await read(apiURL, `/api/sessions/${id}/stints`)).stints;
}
async function lapMetrics(apiURL: string, id: number) {
  return StrategyLapMetricsResponseSchema.parse(await read(apiURL, `/api/sessions/${id}/stint-lap-metrics`)).laps;
}
async function estimates(apiURL: string, id: number, query = "") {
  return PitEstimatePageSchema.parse(await read(apiURL, `/api/sessions/${id}/pit-estimates${query}`));
}
function measurements({ id, fuel, tires, rateStatistics, completedLaps, measuredFuelUsed, fuelCoverage, averageLapSeconds, paceLaps, compounds, compatibility }: StintSummary) {
  return { id, fuel, tires, rateStatistics, completedLaps, measuredFuelUsed, fuelCoverage, averageLapSeconds, paceLaps, compounds, compatibility };
}
const durable = ({ fuel, tires, rateStatistics, completedLaps }: StintSummary) => ({ fuel, tires, rateStatistics, completedLaps });

test("E1/E2/E6/E7/E8/E9 native ingestion persists stint metrics and estimate history across clear, crash and rebuild", () => withStrategyServer(async (runtime) => {
  const { apiURL } = runtime;
  await ingestNativeRun({ carId: 642, laps: [measuredLap, measuredLap, measuredLap, measuredLap, { ...measuredLap, serviceBefore: { fuel: 0.9, wear: [0.02, 0.02, 0.02, 0.02] } }, measuredLap, measuredLap, measuredLap, { ...measuredLap, missingWheel: 1 }, { fuelUsed: 0, wear: [0, 0, 0, 0] }] }, runtime.udpPort);
  await ingestNativeRun({ carId: 642, firstLap: 11, timestampMs: 601_250, initialFuel: 0.9, initialWear: [0.02, 0.02, 0.02, 0.02], laps: [measuredLap] }, runtime.udpPort);
  await eventually(async () => sessions.parse(await read(apiURL, "/api/sessions?gameId=fm-2023")), (rows) => expect(rows.length).toBeGreaterThan(0));
  const session = sessions.parse(await read(apiURL, "/api/sessions?gameId=fm-2023")).find((row) => row.carId === "642")!;
  await eventually(() => stints(apiURL, session.id), (rows) => {
    expect(rows.length).toBeGreaterThanOrEqual(3);
    expect(rows.reduce((total, row) => total + row.completedLaps, 0)).toBe(11);
  });
  const summaries = await stints(apiURL, session.id);
  const measured = summaries.find((summary) => summary.fuel.eligibleLaps >= 2)!;
  expect(measured, "at least two eligible native fuel intervals").toBeTruthy();
  expect(measured.fuel.unit).toBe("tankFraction/lap");
  expect(measured.fuel.value).toBeCloseTo(0.02, 5);
  expect(measured.tires[0].value).toBeCloseTo(0.008, 5);
  expect(measured.tires[1].value).toBeCloseTo(0.01, 5);
  expect(measured.averageLapSeconds).toBeCloseTo(60, 5);
  // Startup packet filtering can leave incomplete coverage; refills must never count as use.
  expect(measured.measuredFuelUsed).toBeGreaterThan(0.039);
  expect(measured.measuredFuelUsed).toBeLessThanOrEqual(0.08001);
  expect(summaries.some((summary) => summary.tires[1].eligibleLaps < summary.tires[0].eligibleLaps)).toBe(true);
  expect((await lapMetrics(apiURL, session.id)).some((lap) => lap.fuel.value === 0)).toBe(true);

  const ledger = await estimates(apiURL, session.id, "?limit=1");
  expect(ledger.estimates[0]?.sourceOrder).toBeDefined();
  expect(ledger.nextCursor).not.toBeNull();
  const next = await estimates(apiURL, session.id, `?limit=1&before=${encodeURIComponent(ledger.nextCursor!)}`);
  expect(next.estimates[0]?.id).not.toBe(ledger.estimates[0]?.id);
  for (const path of ["pit-estimates?limit=0", "pit-estimates?before=garbage", "stints?driverKey=", "strategy-baseline?stintId="]) {
    const invalid = await apiRequest(apiURL, `/api/sessions/${session.id}/${path}`, { headers });
    expect(invalid.status, path).toBe(400);
    expect(JSON.parse(invalid.text).code).toBe("INVALID_STRATEGY_REQUEST");
  }
  const wrongGame = await apiRequest(apiURL, `/api/sessions/${session.id}/stints`, { headers: { "X-Game-Id": "acc" } });
  expect(wrongGame.status).toBe(404);

  const cleared = await apiRequest(apiURL, `/api/sessions/${session.id}/pit-estimates`, { method: "DELETE", headers, json: { driverKey: "local-player" } });
  expect(cleared.ok, cleared.text).toBe(true);
  expect((await estimates(apiURL, session.id)).estimates).toEqual([]);
  const beforeCrash = await stints(apiURL, session.id);
  expect(beforeCrash.map(measurements)).toEqual(summaries.map(measurements));
  expect(beforeCrash.some((stint) => stint.status === "active")).toBe(true);
  const stale = await apiRequest(apiURL, `/api/sessions/${session.id}/pit-estimates?before=${encodeURIComponent(ledger.nextCursor!)}`, { headers });
  expect(stale.status).toBe(400);

  await waitForPublishedLaps(runtime, session.id, 11);
  await runtime.crash();
  await runtime.restart();
  await runtime.waitForStrategyBackfill();
  expect((await estimates(apiURL, session.id)).estimates).toEqual([]);
  const afterRestart = await stints(apiURL, session.id);
  expect(afterRestart.some((stint) => stint.status === "interrupted")).toBe(true);
  expect(afterRestart.map(durable)).toEqual(summaries.map(durable));
  for (let attempt = 0; attempt < 2; attempt++) {
    const rebuilt = await apiRequest(apiURL, `/api/sessions/${session.id}/reprocess`, { method: "POST", timeoutMs: 60_000 });
    expect(rebuilt.ok, rebuilt.text).toBe(true);
    expect((await stints(apiURL, session.id)).reduce((total, row) => total + row.completedLaps, 0)).toBe(11);
    expect((await estimates(apiURL, session.id)).estimates).toEqual([]);
  }
}), 240_000);
