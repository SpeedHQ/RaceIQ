import { expect, test } from "bun:test";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import { RacePlanGenerationEvidenceResponseSchema, RacePlanRecalculationResponseSchema, RacePlanSchema, type RacePlan, type RacePlanInput } from "@raceiq/shared/racing/strategy/race-plan";
import { StintsResponseSchema } from "@raceiq/shared/racing/strategy/strategy-schemas";
import type { StintSummary } from "@raceiq/shared/racing/live/strategy";
import { ingestF1Laps } from "@raceiq/e2e-support/server/f1-laps";
import type { IsolatedServer } from "@raceiq/e2e-support/server/isolated-server";
import { processedMs, withLiveMessages } from "../support/live-session";
import { apiRequest, eventually, withStrategyServer } from "../support/server";

const sessionsSchema = z.array(z.object({ id: z.number().int(), carId: z.string() }));
const importSchema = z.object({ laps: z.array(z.object({ sessionId: z.number().int() })).min(1) });

const measured = (source: StintSummary) => source.status !== "active" && source.fuel.value != null && source.fuel.eligibleLaps > 0 && source.averageLapSeconds != null && source.tires.every((rate) => rate.value != null && rate.eligibleLaps > 0);

async function get(apiURL: string, path: string, gameId: string): Promise<unknown> {
  const response = await apiRequest(apiURL, path, { headers: { "X-Game-Id": gameId } });
  expect(response.ok, response.text).toBe(true);
  return JSON.parse(response.text);
}
async function summaries(apiURL: string, sessionId: number, gameId: string): Promise<StintSummary[]> {
  return StintsResponseSchema.parse(await get(apiURL, `/api/sessions/${sessionId}/stints`, gameId)).stints;
}
async function sessionAfter(apiURL: string, previousId: number) {
  let latest: z.infer<typeof sessionsSchema>[number] | undefined;
  await eventually(async () => {
    latest = sessionsSchema.parse(await get(apiURL, "/api/sessions?gameId=f1-2025", "f1-2025")).sort((a, b) => a.id - b.id).at(-1);
  }, () => expect(latest?.id).toBeGreaterThan(previousId), 90_000);
  return latest!;
}
async function measuredPair(apiURL: string, sessionId: number): Promise<StintSummary[]> {
  let found: StintSummary[] = [];
  await eventually(async () => { found = (await summaries(apiURL, sessionId, "f1-2025")).filter(measured); }, () => expect(found).toHaveLength(2), 90_000);
  return found;
}
async function createPlan(apiURL: string, plan: RacePlanInput): Promise<RacePlan> {
  const created = await apiRequest(apiURL, "/api/race-plans", { method: "POST", json: plan });
  expect(created.status, created.text).toBe(201);
  return RacePlanSchema.parse(JSON.parse(created.text));
}
const recalculate = (apiURL: string, planId: string, generation: RacePlan["generation"]) =>
  apiRequest(apiURL, `/api/race-plans/${planId}/recalculate`, { method: "POST", json: { generation } });
async function proposal(apiURL: string, planId: string, generation: RacePlan["generation"]) {
  const response = await recalculate(apiURL, planId, generation);
  expect(response.status, response.text).toBe(200);
  return RacePlanRecalculationResponseSchema.parse(JSON.parse(response.text));
}

test("C1/R1-R3/S1 recalculates saved strategy from newer improved sealed driving", () => withStrategyServer(({ apiURL, udpPort }) => withLiveMessages(apiURL, async (messages) => {
  const paced = { processedMs: () => processedMs(messages) };
  await ingestF1Laps(udpPort, 6, 1101n, 0.8, 4, 1, paced);
  const oldSession = await sessionAfter(apiURL, 0);
  await ingestF1Laps(udpPort, 1, 1102n, 0.8, null, 1, paced);
  const oldSources = await measuredPair(apiURL, oldSession.id);
  const source = oldSources[0]!;
  const capacity = 0.6;
  const generation = { fuelCapacity: capacity, fuelReserve: 0.01, energyReserveFraction: 0 };
  const maxWear = Math.max(...oldSources.flatMap((item) => item.tires.map((tire) => tire.value!)));
  const thresholds = Object.fromEntries([...new Set(oldSources.flatMap((item) => item.compounds))].map((compound) => [compound!, { cliffPct: 100 - maxWear * 525, deadPct: 1 }]));
  const settings = await apiRequest(apiURL, "/api/settings", { method: "PUT", json: { tireThresholdOverrides: { "f1-2025": thresholds } } });
  expect(settings.ok, settings.text).toBe(true);
  const original = await createPlan(apiURL, {
    name: "Original timed strategy", gameId: "f1-2025", carId: source.carId, trackId: source.trackId, pi: source.pi,
    totalLaps: 20, raceLength: { mode: "time", durationSeconds: 1200, averageLapSeconds: 60 },
    fuelUnit: source.fuelUnit, notes: "", generation,
    stints: [5, 10, 15, 20].map((endLap, index) => ({
      endLap, startFuel: capacity - index * 5 * source.fuel.value!, compounds: [...source.compounds],
      sourceSessionId: source.sessionId, sourceStintId: source.id,
    })),
  });
  const activated = await apiRequest(apiURL, "/api/race-plans/active", { method: "PUT", json: {
    gameId: original.gameId, carId: original.carId, trackId: original.trackId, planId: original.id,
  } });
  expect(activated.ok, activated.text).toBe(true);
  expect(original.generation).toEqual(generation);
  expect(original.totalLaps).toBe(20);
  expect(original.stints.map((stint) => stint.endLap)).toEqual([5, 10, 15, 20]);

  await ingestF1Laps(udpPort, 6, 1103n, 0.4, 4, 1, { ...paced, lapSeconds: 50, fuelPerLap: 1.2 });
  const improved = await sessionAfter(apiURL, oldSession.id);
  // The older capture is evidence only once it is sealed.
  await eventually(() => recalculate(apiURL, original.id, generation), (response) => expect(response.status, response.text).toBe(200), 90_000);
  expect((await proposal(apiURL, original.id, generation)).sources.every((item) => item.sessionId !== improved.id)).toBe(true);
  await ingestF1Laps(udpPort, 3, 1104n, 0.1, null, 1, { ...paced, lapSeconds: 40, fuelPerLap: 0.6, teamId: 2 });
  const incompatible = await sessionAfter(apiURL, improved.id);
  expect(incompatible.carId).not.toBe(original.carId);
  // Seals the incompatible recording without creating a newer measured baseline.
  await ingestF1Laps(udpPort, 0, 1105n);
  await measuredPair(apiURL, improved.id);

  const mixedInput: RacePlanInput = { name: "Mixed compound strategy", gameId: original.gameId, carId: original.carId, trackId: original.trackId, pi: original.pi,
    totalLaps: 20, raceLength: { mode: "time", durationSeconds: 1200, averageLapSeconds: 60 }, fuelUnit: original.fuelUnit, notes: "", generation: null,
    stints: oldSources.map((item, index) => ({ endLap: (index + 1) * 10, startFuel: capacity - index * 10 * source.fuel.value!, compounds: [...item.compounds], sourceSessionId: item.sessionId, sourceStintId: item.id })) };
  const mixed = await createPlan(apiURL, mixedInput);
  let mixedProposal!: Awaited<ReturnType<typeof proposal>>;
  // The improved capture becomes eligible once it is sealed.
  await eventually(async () => { mixedProposal = await proposal(apiURL, mixed.id, generation); },
    () => expect(mixedProposal.sources.every((item) => item.sessionId === improved.id)).toBe(true), 90_000);
  expect(mixedProposal.draft.stints.map((stint) => stint.endLap)).toEqual([10, 17, 24]);
  expect(mixedProposal.draft.stints[0]!.compounds).toEqual(oldSources[0]!.compounds);
  expect(mixedProposal.draft.stints[1]!.compounds).toEqual(oldSources[1]!.compounds);
  let remainingInitialFuel = capacity;
  let previousEnd = 0;
  for (const stint of mixedProposal.draft.stints) {
    expect(stint.startFuel).toBeCloseTo(remainingInitialFuel, 8);
    const phaseSource = mixedProposal.sources.find((item) => item.id === stint.sourceStintId)!;
    remainingInitialFuel -= (stint.endLap - previousEnd) * phaseSource.fuel.value!;
    previousEnd = stint.endLap;
  }
})), 420_000);

async function importEnergy(runtime: IsolatedServer, directory: string, mode: string): Promise<number> {
  const target = join(directory, `${mode}.bin`);
  await promisify(execFile)("bun", [resolve(runtime.root, "apps/backend/test/support/convert-lmu-fixture.ts"), resolve(runtime.root, "packages/test-fixtures/artifacts/sessions/lmu-spa-iron-lynx-gte.bin.gz"), target, mode]);
  const form = new FormData();
  form.append("ownership", "mine");
  form.append("file", new Blob([await readFile(target)], { type: "application/octet-stream" }), `${mode}.bin`);
  const response = await fetch(`${runtime.apiURL}/api/laps/import`, { method: "POST", body: form, signal: AbortSignal.timeout(120_000) });
  const text = await response.text();
  expect(response.ok, text).toBe(true);
  await runtime.restart();
  await runtime.waitForStrategyBackfill();
  return importSchema.parse(JSON.parse(text)).laps[0]!.sessionId;
}
async function energySource(apiURL: string, sessionId: number): Promise<StintSummary> {
  const usable = (item: StintSummary) => measured(item) && item.virtualEnergy?.value != null && item.virtualEnergy.value > 0;
  let found: StintSummary | undefined;
  await eventually(async () => { found = (await summaries(apiURL, sessionId, "lmu")).find(usable); }, () => expect(found).toBeDefined(), 90_000);
  return found!;
}

test("E1 native LMU recalculation accepts low and zero energy and refuses missing energy", () => withStrategyServer(async (runtime) => {
  const { apiURL } = runtime;
  const directory = await mkdtemp(join(tmpdir(), "raceiq-test-energy-"));
  try {
    const highId = await importEnergy(runtime, directory, "strategy-energy");
    const high = await energySource(apiURL, highId);
    const generation = { fuelCapacity: 200, fuelReserve: 1, energyReserveFraction: 0.1, safetyMarginFraction: 0.03 };
    const query = `/api/race-plans/generation-evidence?gameId=lmu&carId=${encodeURIComponent(high.carId)}&trackId=${encodeURIComponent(high.trackId)}&weather=any`;
    const baseline = RacePlanGenerationEvidenceResponseSchema.parse(await get(apiURL, query, "lmu")).baseline!;
    const plan: RacePlanInput = { name: "Native energy strategy", gameId: "lmu", carId: high.carId, trackId: high.trackId, pi: high.pi,
      totalLaps: 18, raceLength: { mode: "laps" }, weather: "any", fuelUnit: high.fuelUnit, notes: "", generation,
      stints: [{ endLap: 18, startFuel: 100, compounds: [...baseline.compounds], sourceSessionId: null, sourceStintId: null,
        sourceStints: baseline.sources.map((item) => ({ sessionId: item.sessionId, stintId: item.id })) }] };
    const aggregate = await createPlan(apiURL, plan);
    const single = await createPlan(apiURL, { ...plan, name: "Single source energy strategy",
      stints: [{ endLap: 18, startFuel: 100, compounds: [...high.compounds], sourceSessionId: high.sessionId, sourceStintId: high.id }] });

    const lowId = await importEnergy(runtime, directory, "strategy-low-energy");
    const low = await energySource(apiURL, lowId);
    expect(low.fuel.value).toBeCloseTo(high.fuel.value!, 5);
    expect(low.virtualEnergy!.value).toBeLessThan(high.virtualEnergy!.value!);
    const zeroId = await importEnergy(runtime, directory, "strategy-zero-energy");
    const zeroProposal = await proposal(apiURL, aggregate.id, generation);
    expect(zeroProposal.sources[0]!.sessionId).toBe(zeroId);
    expect(zeroProposal.sources[0]!.virtualEnergy?.value).toBe(0);
    expect(zeroProposal.draft.stints.map((stint) => stint.endLap)).toEqual([18]);

    const missingId = await importEnergy(runtime, directory, "strategy-missing-energy");
    expect((await summaries(apiURL, missingId, "lmu")).every((item) => item.virtualEnergy?.value == null)).toBe(true);
    expect((await proposal(apiURL, single.id, generation)).sources.map((item) => item.sessionId)).toEqual([zeroId]);
    const deletion = await apiRequest(apiURL, "/api/sessions/bulk-delete", { method: "POST", json: { ids: [highId, lowId, zeroId] } });
    expect(deletion.ok, deletion.text).toBe(true);
    for (const saved of [single, aggregate]) {
      const refused = await apiRequest(apiURL, `/api/race-plans/${saved.id}/recalculate`, { method: "POST", json: { generation } });
      expect(refused.status, refused.text).toBe(422);
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}), 420_000);
