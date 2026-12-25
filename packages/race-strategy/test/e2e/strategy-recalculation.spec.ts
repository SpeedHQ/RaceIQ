import { expect, test, type APIRequestContext, type Locator, type Page } from "@playwright/test";
import { execFile } from "node:child_process";
import { readFile, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { z } from "zod";
import { ActiveRacePlansResponseSchema, RacePlanGenerationEvidenceResponseSchema, RacePlanRecalculationResponseSchema, RacePlanSchema, RacePlansResponseSchema, type RacePlanCombo, type RacePlanInput } from "@raceiq/race-strategy-core/contracts/race-plan";
import { StintsResponseSchema } from "@raceiq/race-strategy-core/contracts/strategy-schemas";
import type { StintSummary } from "@raceiq/shared/racing/live/strategy";
import { generateRacePlanStints } from "@raceiq/race-strategy-core/contracts/generate-race-plan";
import { planningRate } from "@raceiq/race-strategy-core/contracts/planning-rate";
import { ingestF1Laps } from "@raceiq/e2e-support/server/f1-laps";
import { IsolatedServer } from "@raceiq/e2e-support/server/isolated-server";

const sessionSchema = z.object({ id: z.number().int(), carId: z.string(), trackId: z.string() });
async function newestSession(api: APIRequestContext, gameId: string) {
  const response = await api.get(`/api/sessions?gameId=${gameId}`);
  expect(response.ok(), await response.text()).toBe(true);
  return z.array(sessionSchema).parse(await response.json()).sort((a, b) => b.id - a.id)[0]!;
}
async function summaries(api: APIRequestContext, sessionId: number, gameId = "f1-2025") {
  const response = await api.get(`/api/sessions/${sessionId}/stints`, { headers: { "X-Game-Id": gameId } });
  expect(response.ok(), await response.text()).toBe(true);
  return StintsResponseSchema.parse(await response.json()).stints;
}
async function plans(api: APIRequestContext, gameId = "f1-2025") {
  return RacePlansResponseSchema.parse(await (await api.get("/api/race-plans", { headers: { "X-Game-Id": gameId } })).json()).plans;
}
async function active(api: APIRequestContext, combo: RacePlanCombo) {
  const response = await api.get("/api/race-plans/active");
  expect(response.ok(), await response.text()).toBe(true);
  return ActiveRacePlansResponseSchema.parse(await response.json()).plans.find((plan) =>
    plan.gameId === combo.gameId && plan.carId === combo.carId && plan.trackId === combo.trackId) ?? null;
}
const measured = (source: StintSummary) => source.status !== "active" && source.fuel.value != null && source.fuel.eligibleLaps > 0 && source.averageLapSeconds != null && source.tires.every((rate) => rate.value != null && rate.eligibleLaps > 0);

test("C1/R1-R3/S1 recalculates saved strategy from newer improved sealed driving", async ({ playwright }, testInfo) => {
  test.setTimeout(420_000);
  const runtime = await IsolatedServer.start(testInfo.outputPath("test-data-recalculation"));
  const api = await playwright.request.newContext({ baseURL: runtime.apiURL });
  try {
    await ingestF1Laps(runtime.udpPort, 6, 1101n, 0.8, 4);
    const oldSession = await newestSession(api, "f1-2025");
    await ingestF1Laps(runtime.udpPort, 1, 1102n);
    await expect.poll(async () => (await summaries(api, oldSession.id)).filter(measured).length).toBe(2);
    const oldSources = (await summaries(api, oldSession.id)).filter(measured);
    const source = oldSources[0]!;
    const reserve = 0.01;
    const capacity = 0.6;
    const generation = { fuelCapacity: capacity, fuelReserve: reserve, energyReserveFraction: 0 };
    const maxWear = Math.max(...oldSources.flatMap((item) => item.tires.map((tire) => tire.value!)));
    const thresholds = Object.fromEntries([...new Set(oldSources.flatMap((item) => item.compounds))].map((compound) => [compound!, { cliffPct: 100 - maxWear * 525, deadPct: 1 }]));
    expect((await api.put("/api/settings", { data: { tireThresholdOverrides: { "f1-2025": thresholds } } })).ok()).toBe(true);
    const created = await api.post("/api/race-plans", { data: {
      name: "Original timed strategy", gameId: "f1-2025", carId: source.carId, trackId: source.trackId, pi: source.pi,
      totalLaps: 20, raceLength: { mode: "time", durationSeconds: 1200, averageLapSeconds: 60 },
      fuelUnit: source.fuelUnit, notes: "", generation,
      stints: [5, 10, 15, 20].map((endLap, index) => ({
        endLap, startFuel: capacity - index * 5 * source.fuel.value!, compounds: source.compounds,
        sourceSessionId: source.sessionId, sourceStintId: source.id,
      })),
    } });
    expect(created.status(), await created.text()).toBe(201);
    const original = RacePlanSchema.parse(await created.json());
    expect((await api.put("/api/race-plans/active", { data: {
      gameId: original.gameId, carId: original.carId, trackId: original.trackId, planId: original.id,
    } })).ok()).toBe(true);
    expect(original.generation).toEqual(generation);
    expect(original.totalLaps).toBe(20);
    expect(original.stints.map((stint) => stint.endLap)).toEqual([5, 10, 15, 20]);
    await ingestF1Laps(runtime.udpPort, 6, 1103n, 0.4, 4, 1, { lapSeconds: 50, fuelPerLap: 1.2 });
    const improved = await newestSession(api, "f1-2025");
    const provisional = await api.post(`/api/race-plans/${original.id}/recalculate`, { data: { generation } });
    expect(provisional.status(), await provisional.text()).toBe(200);
    expect(RacePlanRecalculationResponseSchema.parse(await provisional.json()).sources.every((item) => item.sessionId !== improved.id)).toBe(true);
    await ingestF1Laps(runtime.udpPort, 3, 1104n, 0.1, null, 1, { lapSeconds: 40, fuelPerLap: 0.6, teamId: 2 });
    const incompatible = await newestSession(api, "f1-2025");
    expect(incompatible.carId).not.toBe(original.carId);
    // Seal the incompatible recording without creating a newer measured baseline after restart.
    await ingestF1Laps(runtime.udpPort, 0, 1105n);
    await expect.poll(async () => (await summaries(api, improved.id)).filter(measured).length).toBe(2);
    const expectedImproved = (await summaries(api, improved.id)).find(measured)!;
    const originalRows = z.array(z.object({ id: z.string(), payload: z.string() })).parse(
      await runtime.databaseStatement("SELECT id,payload FROM strategy_stints WHERE session_id=?", [improved.id]),
    );
    const recorded = z.array(z.object({ raw_file: z.string() })).parse(await runtime.databaseStatement("SELECT raw_file FROM sessions WHERE id=?", [improved.id]))[0]!;
    // Freeze this runner-owned recording while intentionally corrupting its derived fixtures.
    // Offline writes cannot race the backend; detaching the source prevents startup repair from masking the fault.
    await runtime.crash();
    await runtime.databaseStatement("UPDATE sessions SET raw_file=NULL WHERE id=?", [improved.id], true);
    await runtime.restart();
    for (const [path, value] of [
      ["$.gameId", "acc"], ["$.carId", "incompatible"], ["$.trackId", "incompatible"],
      ["$.driverKey", "other-driver"], ["$.pi", 800], ["$.fuelUnit", "L"],
      ["$.compounds[0]", "incompatible"], ["$.compatibility.setupKey", "known-other-setup"],
      ["$.compatibility.fuelSemanticVersion", "different-fuel"],
      ["$.compatibility.tireSemanticVersions[0]", "different-wear"],
    ] as const) {
      await runtime.crash();
      await runtime.databaseStatement("UPDATE strategy_stints SET payload=json_set(payload,?,?) WHERE session_id=?", [path, value, improved.id], true);
      await runtime.restart();
      try {
        const isolated = await api.post(`/api/race-plans/${original.id}/recalculate`, { data: { generation } });
        expect(isolated.status(), `isolation ${path}: ${await isolated.text()}`).toBe(200);
        expect(RacePlanRecalculationResponseSchema.parse(await isolated.json()).sources.every((item) => item.sessionId !== improved.id), path).toBe(true);
      } finally {
        await runtime.crash();
        for (const row of originalRows) await runtime.databaseStatement("UPDATE strategy_stints SET payload=? WHERE id=?", [row.payload, row.id], true);
        await runtime.restart();
      }
    }
    for (const status of ["recording", "finalizing", "recovering", "failed"]) {
      await runtime.crash();
      await runtime.databaseStatement("INSERT INTO live_captures(session_id,capture_epoch,attempt,source_path,archive_path,status) VALUES(?,?,?,?,?,?)",
        [improved.id, `excluded-${status}`, "fixture", recorded.raw_file, `${recorded.raw_file}.archive`, status], true);
      await runtime.restart();
      try {
        const isolated = await api.post(`/api/race-plans/${original.id}/recalculate`, { data: { generation } });
        expect(isolated.status(), await isolated.text()).toBe(200);
        expect(RacePlanRecalculationResponseSchema.parse(await isolated.json()).sources.every((item) => item.sessionId !== improved.id), status).toBe(true);
      } finally {
        await runtime.crash();
        await runtime.databaseStatement("DELETE FROM live_captures WHERE session_id=?", [improved.id], true);
        await runtime.restart();
      }
    }
    await runtime.crash();
    await runtime.databaseStatement("UPDATE sessions SET raw_file=? WHERE id=?", [recorded.raw_file, improved.id], true);
    await runtime.restart();

    const mixedInput: RacePlanInput = { name: "Mixed compound strategy", gameId: original.gameId, carId: original.carId, trackId: original.trackId, pi: original.pi,
      totalLaps: 20, raceLength: { mode: "time", durationSeconds: 1200, averageLapSeconds: 60 }, fuelUnit: original.fuelUnit, notes: "", generation: null,
      stints: oldSources.map((item, index) => ({ endLap: (index + 1) * 10, startFuel: capacity - index * 10 * source.fuel.value!, compounds: [...item.compounds], sourceSessionId: item.sessionId, sourceStintId: item.id })) };
    const mixedResponse = await api.post("/api/race-plans", { data: mixedInput });
    expect(mixedResponse.status(), await mixedResponse.text()).toBe(201);
    const mixed = RacePlanSchema.parse(await mixedResponse.json());
    const response = await api.post(`/api/race-plans/${mixed.id}/recalculate`, { data: { generation } });
    expect(response.status(), await response.text()).toBe(200);
    const mixedProposal = RacePlanRecalculationResponseSchema.parse(await response.json());
    expect(mixedProposal.draft.stints.map((stint) => stint.endLap)).toEqual([10, 17, 24]);
    expect(mixedProposal.draft.stints[0]!.compounds).toEqual(oldSources[0]!.compounds);
    expect(mixedProposal.draft.stints[1]!.compounds).toEqual(oldSources[1]!.compounds);
    expect(mixedProposal.sources.every((item) => item.sessionId === improved.id)).toBe(true);
    let remainingInitialFuel = capacity;
    let previousEnd = 0;
    for (const stint of mixedProposal.draft.stints) {
      expect(stint.startFuel).toBeCloseTo(remainingInitialFuel, 8);
      const phaseSource = mixedProposal.sources.find((item) => item.id === stint.sourceStintId)!;
      remainingInitialFuel -= (stint.endLap - previousEnd) * phaseSource.fuel.value!;
      previousEnd = stint.endLap;
    }
    const shortResponse = await api.post("/api/race-plans", { data: { ...mixedInput, name: "Infeasible anchor", raceLength: { mode: "time", durationSeconds: 400, averageLapSeconds: 20 } } });
    expect(shortResponse.status()).toBe(201);
    const short = RacePlanSchema.parse(await shortResponse.json());
    const longResponse = await api.post("/api/race-plans", { data: { ...mixedInput, name: "Too many resource stops", totalLaps: 101, raceLength: { mode: "laps" },
      stints: mixedInput.stints.map((stint, index) => ({ ...stint, endLap: index === 0 ? 10 : 101 })) } });
    expect(longResponse.status()).toBe(201);
    const long = RacePlanSchema.parse(await longResponse.json());
    const beforeErrors = await plans(api);
    const activeBeforeErrors = (await active(api, original))?.id;
    expect((await api.post(`/api/race-plans/${short.id}/recalculate`, { data: { generation } })).status()).toBe(422);
    expect((await api.post(`/api/race-plans/${original.id}/recalculate`, { data: { generation: { ...generation, fuelCapacity: 2 } } })).status()).toBe(400);
    expect((await api.post("/api/race-plans/missing/recalculate", { data: { generation } })).status()).toBe(404);
    expect((await api.post(`/api/race-plans/${original.id}/recalculate`, { data: { generation: { fuelCapacity: 0.000001, fuelReserve: 0, energyReserveFraction: 0 } } })).status()).toBe(422);
    expect((await api.post(`/api/race-plans/${long.id}/recalculate`, { data: { generation: { ...generation, fuelCapacity: expectedImproved.fuel.value! + reserve + 0.000001 } } })).status()).toBe(422);
    expect(await plans(api)).toEqual(beforeErrors);
    expect((await active(api, original))?.id).toBe(activeBeforeErrors);
  } finally {
    await api.dispose();
    await runtime.stop();
  }
});

test("E1 native LMU energy independently limits stops and missing energy refuses recalculation", async ({ browser, playwright }, testInfo) => {
  test.setTimeout(420_000);
  const runtime = await IsolatedServer.start(testInfo.outputPath("test-data-native-energy"));
  const api = await playwright.request.newContext({ baseURL: runtime.apiURL });
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  const split = page.getByRole("button", { name: "Split recordings", exact: true });
  await page.addLocatorHandler(split, () => split.click());
  const splitComplete = page.getByRole("dialog", { name: "Sparse recordings split", exact: true }).getByRole("button", { name: "Close", exact: true });
  await page.addLocatorHandler(splitComplete, () => splitComplete.click());
  const importEnergy = async (mode: string) => {
    const target = testInfo.outputPath(`${mode}.bin`);
    await promisify(execFile)("bun", [resolve(runtime.root, "apps/backend/test/support/convert-lmu-fixture.ts"), resolve(runtime.root, "packages/test-fixtures/artifacts/sessions/lmu-spa-iron-lynx-gte.bin.gz"), target, mode]);
    const response = await api.post("/api/laps/import", { multipart: { ownership: "mine", file: { name: `${mode}.bin`, mimeType: "application/octet-stream", buffer: await readFile(target) } }, timeout: 120_000 });
    expect(response.ok(), await response.text()).toBe(true);
    const result = z.object({ laps: z.array(z.object({ sessionId: z.number().int() })).min(1) }).parse(await response.json());
    await runtime.restart();
    await runtime.waitForStrategyBackfill();
    return result.laps[0]!.sessionId;
  };
  try {
    const highId = await importEnergy("strategy-energy");
    await expect.poll(async () => (await summaries(api, highId, "lmu")).some((item) => measured(item) && item.virtualEnergy?.value != null && item.virtualEnergy.value > 0), { timeout: 90_000 }).toBe(true);
    const high = (await summaries(api, highId, "lmu")).find((item) => measured(item) && item.virtualEnergy?.value != null && item.virtualEnergy.value > 0)!;
    expect(high.fuel.unit).toBe("L/lap");
    expect(high.virtualEnergy!.unit).toBe("energyFraction/lap");
    const capacity = 200;
    const reserve = 1;
    const energyReserve = 0.1;
    const margin = 0.03;
    const evidenceQuery = `/api/race-plans/generation-evidence?gameId=lmu&carId=${encodeURIComponent(high.carId)}&trackId=${encodeURIComponent(high.trackId)}&weather=any`;
    const baseline = RacePlanGenerationEvidenceResponseSchema.parse(await (await api.get(evidenceQuery)).json()).baseline!;
    const energyLimit = Math.floor((1 - energyReserve) / planningRate(baseline, "energy", margin)!);
    expect(energyLimit).toBeLessThan(Math.floor((capacity - reserve) / planningRate(baseline, "fuel", margin)!));
    const totalLaps = 18;
    const stintCount = Math.ceil(totalLaps / energyLimit);
    expect(stintCount).toBeGreaterThan(1);
    const firstStintLaps = Math.floor(totalLaps / stintCount) + (totalLaps % stintCount > 0 ? 1 : 0);
    await page.goto(`${runtime.baseURL}/lmu/strategy?sessionId=${highId}`);
    const generator = page.getByTestId("race-strategy-generator");
    await generator.getByLabel("Plan name").fill("Native energy strategy");
    await generator.getByLabel("Total laps").fill(String(totalLaps));
    await generator.getByLabel("Fuel tank capacity (L)").fill(String(capacity));
    await generator.getByLabel("Fuel reserve at each stop (L)").fill(String(reserve));
    await generator.getByLabel("Virtual energy reserve (%)").fill("10");
    await generator.getByRole("button", { name: "Generate race plan", exact: true }).click();
    const planner = page.getByTestId("race-strategy-planner");
    await expect(planner.getByLabel("Pit / finish lap").first()).toHaveValue(String(firstStintLaps));
    await expect(planner.getByTestId("race-plan-required-energy").first()).toContainText((firstStintLaps * high.virtualEnergy!.value! * 100).toFixed(1));
    const displayedFuel = (await planner.getByTestId("race-plan-required-fuel").first().innerText()).match(/(\d+(?:\.\d+)?)\sL\b/);
    expect(displayedFuel).not.toBeNull();
    expect(Math.abs(Number(displayedFuel![1]) - firstStintLaps * high.fuel.value!)).toBeLessThanOrEqual(0.1);
    await planner.getByRole("button", { name: "Save plan", exact: true }).click();
    await expect(planner.getByRole("status").filter({ hasText: "Plan saved" })).toBeVisible();
    const original = (await plans(api, "lmu"))[0]!;
    expect(original.generation).toEqual({ fuelCapacity: capacity, fuelReserve: reserve, energyReserveFraction: energyReserve, safetyMarginFraction: margin });
    const lowId = await importEnergy("strategy-low-energy");
    const low = (await summaries(api, lowId, "lmu")).find((item) => measured(item) && item.virtualEnergy?.value != null && item.virtualEnergy.value > 0)!;
    expect(low.fuel.value).toBeCloseTo(high.fuel.value!, 5);
    expect(low.virtualEnergy!.value).toBeLessThan(high.virtualEnergy!.value!);
    const zeroId = await importEnergy("strategy-zero-energy");
    const zeroResponse = await api.post(`/api/race-plans/${original.id}/recalculate`, { data: { generation: original.generation } });
    expect(zeroResponse.status(), await zeroResponse.text()).toBe(200);
    const zeroProposal = RacePlanRecalculationResponseSchema.parse(await zeroResponse.json());
    expect(zeroProposal.sources[0]!.sessionId).toBe(zeroId);
    expect(zeroProposal.sources[0]!.virtualEnergy?.value).toBe(0);
    expect(zeroProposal.draft.stints.map((stint) => stint.endLap)).toEqual([18]);
    const missingId = await importEnergy("strategy-missing-energy");
    expect((await summaries(api, missingId, "lmu")).every((item) => item.virtualEnergy?.value == null)).toBe(true);
    const deletion = await api.post("/api/sessions/bulk-delete", { data: { ids: [highId, lowId, zeroId] } });
    expect(deletion.ok(), await deletion.text()).toBe(true);
  } finally {
    await context.close();
    await api.dispose();
    await runtime.stop();
  }
});

const root = fileURLToPath(new URL("../../../../", import.meta.url));
const liveBinary = resolve(root, "dist", `lmu-live-af-e2e-${process.pid}${process.platform === "win32" ? ".exe" : ""}`);

function optionByLabel(page: Page, label: string) {
  return page.getByRole("option").filter({ has: page.getByText(label, { exact: true }) });
}
async function pickOtherOption(page: Page, generator: Locator, label: "Track" | "Car") {
  const input = generator.getByLabel(label);
  const current = await input.inputValue();
  await input.click();
  const texts = (await page.getByRole("option").allInnerTexts()).map((text) => text.split("\n")[0]!.trim());
  const other = texts.find((text) => text !== "" && text !== current);
  expect(other, `${label} catalogue offers an alternative`).toBeTruthy();
  const option = optionByLabel(page, other!).first();
  await expect(option).toBeVisible();
  await option.click();
}
async function restoreOption(page: Page, generator: Locator, label: "Track" | "Car", visibleLabel: string) {
  const input = generator.getByLabel(label);
  await input.click();
  const option = optionByLabel(page, visibleLabel).first();
  await expect(option).toBeVisible();
  await option.click();
}

test.describe("AF live LMU generator", () => {
  test.beforeAll(async () => {
    await promisify(execFile)("bun", ["build", "--compile", "--root", ".", "--external", "@duckdb/node-bindings-*",
      "--define", 'process.env.NODE_ENV="production"', "--define", 'process.env.RACEIQ_FEATURE_F1_EXPERIMENTS="true"',
      "--define", 'process.env.RACEIQ_FEATURE_IRACING_ADAPTER="true"',
      "apps/backend/test/support/lmu-live-entry.ts", "packages/experiments/lap-issues-worker.ts",
      "apps/backend/src/runtime/startup-worker-entry.ts", "apps/backend/src/live-worker/entry.ts", "apps/backend/src/radio-worker/entry.ts", "packages/capture-splitting/src/worker.ts",
      "packages/capture-formats/src/session/source-writer-worker.ts", "packages/lap-replay/server/scene-worker.ts",
      "apps/backend/src/worker-pool/entry.ts", "apps/backend/src/session-capture/live-worker-entry.ts",
      "packages/backend-core/session-capture/lmu-opponent-index-worker.ts", "--outfile", liveBinary], { cwd: root });
  });
  test.afterAll(async () => { await rm(liveBinary, { force: true }); });

  test("AF4 generator capacity is prefilled from live capacity, survives weather, and resets when car or track changes", async ({ browser, playwright }, testInfo) => {
    test.setTimeout(300_000);
    const runtime = await IsolatedServer.start(testInfo.outputPath("test-data-capacity-prefill"), { binaryPath: liveBinary });
    const api = await playwright.request.newContext({ baseURL: runtime.apiURL, extraHTTPHeaders: { "X-Game-Id": "lmu" } });
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const page = await context.newPage();
    const liveCapacity = "100";
    try {
      await runtime.nativeInput({ laps: 6, rainIntensity: 0 });
      await runtime.nativeInput({ sessionEvent: 2, laps: 6, rainIntensity: 0 });
      const latest = await newestSession(api, "lmu");
      await page.goto(`${runtime.baseURL}/lmu/strategy?sessionId=${latest.id}`);
      const generator = page.getByTestId("race-strategy-generator");
      const capacity = generator.getByLabel("Fuel tank capacity (L)");
      const weather = generator.getByLabel("Weather", { exact: true });
      await runtime.nativeInput({ laps: 1, rainIntensity: 0 });
      await expect(capacity).toHaveValue(liveCapacity);
      await weather.selectOption("dry");
      await expect(capacity).toBeEnabled();
      await expect(capacity).toHaveValue(liveCapacity);
      await capacity.fill("80");
      await weather.selectOption("any");
      await expect(weather).toHaveValue("any");
      await expect(capacity).toHaveValue("80");

      const carLabel = await generator.getByLabel("Car").inputValue();
      const trackLabel = await generator.getByLabel("Track").inputValue();
      await pickOtherOption(page, generator, "Car");
      await expect(capacity).toHaveValue("");
      await restoreOption(page, generator, "Car", carLabel);
      await expect(capacity).toHaveValue(liveCapacity);
      await expect(capacity).toBeEnabled();
      await capacity.fill("75");
      await pickOtherOption(page, generator, "Track");
      await expect(capacity).toHaveValue("");
      await restoreOption(page, generator, "Track", trackLabel);
      await expect(capacity).toHaveValue(liveCapacity);
    } finally {
      await context.close();
      await api.dispose();
      await runtime.stop();
    }
  });

  test("AF8 generated stint length is bounded by the p95 fuel rate times one plus the safety margin", async ({ browser, playwright }, testInfo) => {
    test.setTimeout(300_000);
    const runtime = await IsolatedServer.start(testInfo.outputPath("test-data-p95-bound"), { binaryPath: liveBinary });
    const api = await playwright.request.newContext({ baseURL: runtime.apiURL, extraHTTPHeaders: { "X-Game-Id": "lmu" } });
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const page = await context.newPage();
    try {
      for (const fuelPerLap of [2, 2, 2, 2, 2, 2, 2.6, 3.2]) await runtime.nativeInput({ laps: 1, fuelPerLap, energyPerLap: 0.001, rainIntensity: 0 });
      await runtime.nativeInput({ sessionEvent: 2, laps: 2, rainIntensity: 0 });
      const sources = z.array(sessionSchema).parse(await (await api.get("/api/sessions?gameId=lmu")).json()).sort((a, b) => a.id - b.id);
      const source = sources[0]!;
      const query = `/api/race-plans/generation-evidence?gameId=lmu&carId=${encodeURIComponent(source.carId)}&trackId=${encodeURIComponent(source.trackId)}&weather=any`;
      const readBaseline = async () => RacePlanGenerationEvidenceResponseSchema.parse(await (await api.get(query)).json()).baseline;
      await expect.poll(async () => (await readBaseline())?.fuel.eligibleLaps ?? 0).toBeGreaterThanOrEqual(5);
      const baseline = (await readBaseline())!;
      const meanFuelRate = baseline.fuel.value!;
      const compoundThresholds = Object.fromEntries([...new Set(baseline.compounds)].filter((compound): compound is string => compound != null)
        .map((compound) => [compound, { cliffPct: 5, deadPct: 1 }]));
      expect((await api.put("/api/settings", { data: { tireThresholdOverrides: { lmu: compoundThresholds } } })).ok()).toBe(true);
      const thresholds = (compound: string) => compoundThresholds[compound]!;

      const defaultMargin = 0.03;
      const explicitMargin = 0.1;
      const reserve = 2;
      const totalLaps = 12;
      const p95FuelRateDefault = planningRate(baseline, "fuel", defaultMargin)!;
      expect(p95FuelRateDefault, "spread makes p95 exceed the mean").toBeGreaterThan(meanFuelRate * (1 + defaultMargin));
      const capacity = Number((reserve + p95FuelRateDefault * 4.2).toFixed(3));
      const meanBoundLapsDefault = Math.floor((capacity - reserve) / (meanFuelRate * (1 + defaultMargin)));
      const p95BoundLapsDefault = Math.floor((capacity - reserve) / p95FuelRateDefault);
      const p95BoundLapsExplicit = Math.floor((capacity - reserve) / planningRate(baseline, "fuel", explicitMargin)!);
      expect(meanBoundLapsDefault).toBeGreaterThan(p95BoundLapsDefault);
      expect(p95BoundLapsDefault).toBe(4);
      expect(p95BoundLapsExplicit).toBe(3);
      const endLaps = (margin: number) => generateRacePlanStints(baseline, totalLaps, capacity, reserve, thresholds, 0, margin)!.map((stint) => stint.endLap);
      expect(endLaps(defaultMargin)).toEqual([4, 8, 12]);
      expect(endLaps(explicitMargin)).toEqual([3, 6, 9, 12]);

      for (const [margin, typedMargin] of [[defaultMargin, null], [explicitMargin, "10"]] as const) {
        await page.goto(`${runtime.baseURL}/lmu/strategy?sessionId=${source.id}`);
        const generator = page.getByTestId("race-strategy-generator");
        await expect(generator.getByLabel("Safety margin (%)")).toHaveValue("3");
        await generator.getByLabel("Plan name").fill(`p95 bound ${margin}`);
        await generator.getByLabel("Total laps").fill(String(totalLaps));
        await expect(generator.getByLabel("Fuel tank capacity (L)")).toBeEnabled();
        await generator.getByLabel("Fuel tank capacity (L)").fill(String(capacity));
        await generator.getByLabel("Fuel reserve at each stop (L)").fill(String(reserve));
        if (typedMargin) await generator.getByLabel("Safety margin (%)").fill(typedMargin);
        await generator.getByRole("button", { name: "Generate race plan", exact: true }).click();
        const stintEnds = page.getByTestId("race-strategy-planner").getByLabel("Pit / finish lap");
        const expected = endLaps(margin);
        await expect(stintEnds).toHaveCount(expected.length);
        for (const [index, endLap] of expected.entries()) await expect(stintEnds.nth(index)).toHaveValue(String(endLap));
      }
    } finally {
      await context.close();
      await api.dispose();
      await runtime.stop();
    }
  });
});
