import { expect, test } from "bun:test";
import { z } from "zod";
import { RacePlanSchema, type RacePlan } from "@raceiq/race-strategy-core/contracts/race-plan";
import { RaceStrategySnapshotSchema, type RaceStrategySnapshot } from "@raceiq/race-strategy-core/contracts/race-time-strategy";
import { getTireCompoundOptions } from "@raceiq/shared/racing/live/tire-thresholds";
import { ingestAccRace } from "../e2e/acc-source";
import { ingestFmFrames, liveMonacoPlan } from "../support/live-plan";
import { apiRequest, eventually, withStrategyServer } from "../support/server";

const sessionsSchema = z.array(z.object({ id: z.number().int(), carId: z.string(), trackId: z.string() }));
const planListSchema = z.object({ plans: z.array(z.object({ id: z.string() })) });

async function get(apiURL: string, path: string, gameId: string): Promise<string> {
  const response = await apiRequest(apiURL, path, { headers: { "X-Game-Id": gameId } });
  expect(response.ok, response.text).toBe(true);
  return response.text;
}

async function saveAndActivatePlan(apiURL: string, plan: object): Promise<RacePlan> {
  const created = await apiRequest(apiURL, "/api/race-plans", { method: "POST", json: plan });
  expect(created.status, created.text).toBe(201);
  const saved = RacePlanSchema.parse(JSON.parse(created.text));
  const { gameId, carId, trackId, id: planId } = saved;
  const activated = await apiRequest(apiURL, "/api/race-plans/active", { method: "PUT", json: { gameId, carId, trackId, planId } });
  expect(activated.ok, activated.text).toBe(true);
  return saved;
}

async function latestSession(apiURL: string, gameId: string) {
  let latest: z.infer<typeof sessionsSchema>[number] | undefined;
  await eventually(async () => {
    latest = sessionsSchema.parse(JSON.parse(await get(apiURL, `/api/sessions?gameId=${gameId}`, gameId))).sort((a, b) => a.id - b.id).at(-1);
  }, () => expect(latest).toBeDefined(), 30_000);
  return latest!;
}

async function listedPlanIds(apiURL: string): Promise<string[]> {
  return planListSchema.parse(JSON.parse(await get(apiURL, "/api/race-plans", "acc"))).plans.map((plan) => plan.id);
}

async function snapshotWhen(apiURL: string, gameId: string, check: (snapshot: RaceStrategySnapshot) => void): Promise<RaceStrategySnapshot> {
  const { id } = await latestSession(apiURL, gameId);
  let snapshot!: RaceStrategySnapshot;
  await eventually(async () => {
    snapshot = RaceStrategySnapshotSchema.parse(JSON.parse(await get(apiURL, `/api/race-strategy/snapshot?sessionId=${id}`, gameId)));
    return snapshot;
  }, check, 30_000);
  return snapshot;
}

test("E4 stop one lap early re-anchors the plan without creating a new plan", () => withStrategyServer(async ({ apiURL, udpPort }) => {
  const plan = await saveAndActivatePlan(apiURL, liveMonacoPlan);
  await ingestAccRace(udpPort, 9, [{ completedLaps: 6, kind: "service", addFuel: 30, compound: "dry_compound" }]);
  const snapshot = await snapshotWhen(apiURL, "acc", ({ pitStops }) => expect(pitStops).toHaveLength(1));
  expect(snapshot.pitStops[0]?.lap).toBe(7);
  expect(snapshot.execution?.remainingStopLaps).toEqual([]);
  expect(snapshot.execution?.currentPlanStintIndex).toBe(1);
  expect(snapshot.execution?.replacement).toBeNull();
  expect(snapshot.execution?.planId).toBe(plan.id);
  expect(await listedPlanIds(apiURL)).toEqual([plan.id]);
}), 180_000);

test("E5 skipped stop creates a replacement plan while the original stays unchanged", () => withStrategyServer(async ({ apiURL, udpPort }) => {
  const plan = await saveAndActivatePlan(apiURL, liveMonacoPlan);
  const before = await get(apiURL, `/api/race-plans/${plan.id}`, "acc");
  await ingestAccRace(udpPort, 11);
  const snapshot = await snapshotWhen(apiURL, "acc", ({ execution }) => expect(execution?.replacement?.reason).toBe("skipped-stop"));
  expect(snapshot.execution?.originalPlanId).toBe(plan.id);
  expect(snapshot.execution?.replacement?.planId).not.toBe(plan.id);
  expect((await listedPlanIds(apiURL)).length).toBeGreaterThan(1);
  expect(await get(apiURL, `/api/race-plans/${plan.id}`, "acc")).toBe(before);
}), 180_000);

test("E6 Forza tyre change against a no-tyre-change plan marks every wheel off-plan and creates a replacement", () => withStrategyServer(async ({ apiURL, udpPort }) => {
  const lap = { fuelUsed: 0.05, wear: [0.01, 0.01, 0.01, 0.01] as [number, number, number, number] };
  const base = { carId: 7_641, trackId: 7, pi: 800 };
  await ingestFmFrames(udpPort, { ...base, laps: [lap, lap] }, 0);
  const session = await latestSession(apiURL, "fm-2023");
  const compound = getTireCompoundOptions("fm-2023")[0]!;
  const stint = { startFuel: 0.9, compounds: [compound, compound, compound, compound], sourceSessionId: null, sourceStintId: null };
  await saveAndActivatePlan(apiURL, {
    name: "Forza no tyre change", gameId: "fm-2023", carId: session.carId, trackId: session.trackId, pi: base.pi, totalLaps: 10, fuelUnit: "tankFraction", notes: "",
    stints: [{ endLap: 4, ...stint }, { endLap: 10, changeTires: false, ...stint }],
  });
  await ingestFmFrames(udpPort, {
    ...base, firstLap: 3, timestampMs: 121_250, initialFuel: 0.8, initialWear: [0.12, 0.12, 0.12, 0.12],
    laps: [{ ...lap, serviceBefore: { fuel: 0.9, wear: [0.02, 0.02, 0.02, 0.02] } }, lap, lap],
  }, 20);
  const snapshot = await snapshotWhen(apiURL, "fm-2023", ({ pitStops }) => expect(pitStops.length).toBeGreaterThan(0));
  expect(snapshot.pitStops[0]!.tyreVerdict).toEqual(Array.from({ length: 4 }, () => ({ change: "off-plan", compound: "not-checked" })));
  expect(snapshot.execution?.replacement?.reason).toBe("tyres");
}), 180_000);

test("E22 drive-through, fuel-only stop and tyre stop give three pit-lane entries and two stops", () => withStrategyServer(async ({ apiURL, udpPort }) => {
  await saveAndActivatePlan(apiURL, liveMonacoPlan);
  await ingestAccRace(udpPort, 9, [
    { completedLaps: 2, kind: "drive-through", penaltySeconds: 5 },
    { completedLaps: 4, kind: "service", addFuel: 20 },
    { completedLaps: 6, kind: "service", addFuel: 20, compound: "Dry2" },
  ]);
  const snapshot = await snapshotWhen(apiURL, "acc", ({ pitLaneEntries }) => expect(pitLaneEntries).toHaveLength(3));
  expect(snapshot.pitLaneEntries.map((entry) => entry.kind)).toEqual(["drive-through", "pit-stop", "pit-stop"]);
  expect(snapshot.pitLaneEntries[0]?.penaltySeconds).toBeGreaterThan(0);
  expect(snapshot.pitStops).toHaveLength(2);
  expect(snapshot.pitStops[0]?.service.tyresChanged.every((changed) => changed !== true)).toBe(true);
  expect(snapshot.pitStops[1]?.service.tyresChanged).toEqual([true, true, true, true]);
}), 180_000);
