import { afterAll, beforeAll, expect, test } from "bun:test";
import { RequestContext } from "@mastra/core/request-context";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { insertLap } from "@raceiq/backend-core/db/lap-mutation-queries";
import { deleteSession, getSessions, insertSession } from "@raceiq/backend-core/db/session-queries";
import type { EngineerLapInfo } from "@raceiq/backend-core/live-strategy/engineer-queries";
import { otherCarRecords } from "@raceiq/backend-core/live-strategy/lap-records";
import { getLapMetaForProfileScope } from "@raceiq/backend-core/db/lap-read-queries";
import { runWorkerJobsInline } from "@raceiq/worker-pool/client";
import { lapEvidenceWorkerJob } from "../../../src/worker-pool/jobs/lap-evidence";
import { initServerGameAdapters } from "../../../src/games/init";
import { createLiveEngineerTools } from "../../../src/mastra/tools/live-engineer-extras";
import { bindEarlierLaps, bindSessionLaps } from "../../../src/runtime/race-engineer-laps";

initGameAdapters();
initServerGameAdapters();

const infoOf = (sessionId: number, over: Partial<EngineerLapInfo> = {}) => async () => ({
  sessionId, gameId: "acc", carId: "10", trackId: "4", currentLap: { lap: 7, timeS: 12, valid: true }, lapNumberOffset: 2, totalLaps: 20, fuelCapacity: 120, ...over,
}) as EngineerLapInfo;
const run = (tool: unknown, input: unknown, requestContext = new RequestContext()) => (tool as { execute(input: unknown, context: unknown): Promise<Record<string, unknown>> }).execute(input, { requestContext });
const rate = (value: number, unit: string) => ({ value, unit, eligibleLaps: 8, source: "current-stint", provisional: false, unavailableReason: null });
const stats = (value: number) => ({ p50: value, p95: value });
const baseline = {
  gameId: "acc", carId: "10", trackId: "4", pi: null, fuelUnit: "L", compounds: ["Dry", "Dry", "Dry", "Dry"],
  fuel: rate(3, "L/lap"), tires: [0, 1, 2, 3].map(() => rate(0.001, "wearFraction/lap")), averageLapSeconds: 90, paceLaps: 8, weather: "dry",
  sources: [{
    id: 5, sessionId: 2, stintIndex: 0, startLap: 1, endLap: 8, eligibleLaps: 8, compounds: ["Dry", "Dry", "Dry", "Dry"], averageLapSeconds: 90, paceLaps: 8, weather: "dry", createdAt: "2026-07-01",
    fuel: rate(3, "L/lap"), tires: [0, 1, 2, 3].map(() => rate(0.001, "wearFraction/lap")), fuelStats: stats(3), tireStats: [0, 1, 2, 3].map(() => stats(0.001)), cleanPaceSeconds: 90, degradationSecondsPerLap: 0.05, excludedLaps: {},
  }],
} as never;

beforeAll(() => runWorkerJobsInline([lapEvidenceWorkerJob]));
afterAll(() => runWorkerJobsInline(null));

test("spoken notes add to the session's notes and keep the earlier ones", async () => {
  const sessionId = await insertSession("10", "4", "acc");
  try {
    const { save_note } = createLiveEngineerTools(infoOf(sessionId));
    expect(await run(save_note, { note: "Front slides in turn 3" })).toEqual({ ok: true, lap: 7 });
    await run(save_note, { note: "Box earlier" });
    expect((await getSessions("acc")).find(({ id }) => id === sessionId)?.notes).toBe("Lap 7: Front slides in turn 3\nLap 7: Box earlier");
  } finally {
    await deleteSession(sessionId);
  }
});

test("a what-if plans the live race, and says so when its length is unknown", async () => {
  const withRace = createLiveEngineerTools(infoOf(1), async () => baseline);
  expect(await run(withRace.simulate_plan, { generation: { fuelCapacity: 30 } })).toMatchObject({ ok: true, totalLaps: 20, stops: 2 });
  expect(await run(withRace.simulate_plan, {})).toMatchObject({ ok: true, stops: 0 });
  const practice = createLiveEngineerTools(infoOf(1, { totalLaps: null }), async () => baseline);
  expect(await run(practice.simulate_plan, {})).toMatchObject({ ok: false, message: "The race length is not known yet." });
  const unmeasured = createLiveEngineerTools(infoOf(1), async () => null);
  expect(await run(unmeasured.simulate_plan, {})).toMatchObject({ ok: false, reason: "evidence-unavailable" });
});

test("the strategy of a race without a plan is readable", async () => {
  const sessionId = await insertSession("10", "4", "acc");
  try {
    expect(await run(createLiveEngineerTools(infoOf(sessionId)).get_race_strategy, {})).toMatchObject({ ok: true, plan: null, options: [], remainingStopLaps: null });
  } finally {
    await deleteSession(sessionId);
  }
});

test("lap comparison reads only laps the driver's question may use, and consistency needs two clean laps", async () => {
  const context = new RequestContext();
  const sessionId = await insertSession("10", "4", "acc");
  const earlier = await insertSession("10", "4", "acc");
  try {
    const ids = await Promise.all([1, 2].map((lap) => insertLap(sessionId, lap, 90, true, null, 0, null, null, null, null, null)));
    const old = await insertLap(earlier, 1, 88, true, null, 0, null, null, null, null, null);
    const live = { gameId: "acc" as const, sessionId, carId: "10", trackId: "4" };
    await bindSessionLaps(context, live, "Compare my laps", 0);
    const tools = createLiveEngineerTools(infoOf(sessionId));
    expect(await run(tools.compare_laps, { lapId1: ids[1], lapId2: old }, context)).toMatchObject({ ok: false, error: `Lap ${old} is not in this session.` });
    await bindEarlierLaps(context, live);
    expect((await run(tools.compare_laps, { lapId1: ids[1], lapId2: old }, context)).error).not.toContain("is not in this session");
    expect(await run(tools.compare_lap_consistency, {}, context)).toMatchObject({ available: false });
    expect(await run(tools.get_setup_issues, { lapId: 999_999 }, context)).toMatchObject({ ok: false });
  } finally {
    await deleteSession(sessionId);
    await deleteSession(earlier);
  }
});

test("best laps in other cars leave out the live car", async () => {
  const mine = await insertSession("10", "4", "acc");
  const other = await insertSession("20", "4", "acc");
  try {
    await insertLap(mine, 1, 80, true, null, 0, null, null, null, null, null);
    for (const [lap, time] of [[1, 86], [2, 85]] as const) await insertLap(other, lap, time, true, null, 0, null, null, null, null, null);
    expect(otherCarRecords(await getLapMetaForProfileScope("acc", undefined, "4"), "10")).toMatchObject([{ carId: "20", bestValidS: 85, fastestS: 85 }]);
  } finally {
    await deleteSession(mine);
    await deleteSession(other);
  }
});
