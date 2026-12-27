import { expect, test, type APIRequestContext, type Locator, type Page } from "@playwright/test";
import { execFile } from "node:child_process";
import { readFile, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { z } from "zod";
import { RacePlanGenerationEvidenceResponseSchema, RacePlansResponseSchema } from "@raceiq/shared/racing/strategy/race-plan";
import { StintsResponseSchema } from "@raceiq/shared/racing/strategy/strategy-schemas";
import type { StintSummary } from "@raceiq/shared/racing/live/strategy";
import { planningRate } from "@raceiq/race-strategy-core/contracts/planning-rate";
import { IsolatedServer } from "@raceiq/e2e-support/server/isolated-server";

const sessionSchema = z.object({ id: z.number().int(), carId: z.string(), trackId: z.string() });
async function newestSession(api: APIRequestContext, gameId: string) {
  const response = await api.get(`/api/sessions?gameId=${gameId}`);
  expect(response.ok(), await response.text()).toBe(true);
  return z.array(sessionSchema).parse(await response.json()).sort((a, b) => b.id - a.id)[0]!;
}
async function summaries(api: APIRequestContext, sessionId: number, gameId: string) {
  const response = await api.get(`/api/sessions/${sessionId}/stints`, { headers: { "X-Game-Id": gameId } });
  expect(response.ok(), await response.text()).toBe(true);
  return StintsResponseSchema.parse(await response.json()).stints;
}
async function plans(api: APIRequestContext, gameId: string) {
  return RacePlansResponseSchema.parse(await (await api.get("/api/race-plans", { headers: { "X-Game-Id": gameId } })).json()).plans;
}
const measured = (source: StintSummary) => source.status !== "active" && source.fuel.value != null && source.fuel.eligibleLaps > 0 && source.averageLapSeconds != null && source.tires.every((rate) => rate.value != null && rate.eligibleLaps > 0);

test("E1 native LMU energy independently limits stops", async ({ browser, playwright }, testInfo) => {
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
      const compoundThresholds = Object.fromEntries([...new Set(baseline.compounds)].filter((compound): compound is string => compound != null)
        .map((compound) => [compound, { cliffPct: 5, deadPct: 1 }]));
      expect((await api.put("/api/settings", { data: { tireThresholdOverrides: { lmu: compoundThresholds } } })).ok()).toBe(true);

      const reserve = 2;
      const totalLaps = 12;
      const capacity = Number((reserve + planningRate(baseline, "fuel", 0.03)! * 4.2).toFixed(3));

      await page.goto(`${runtime.baseURL}/lmu/strategy?sessionId=${source.id}`);
      const generator = page.getByTestId("race-strategy-generator");
      await expect(generator.getByLabel("Safety margin (%)")).toHaveValue("3");
      await generator.getByLabel("Plan name").fill("p95 bound");
      await generator.getByLabel("Total laps").fill(String(totalLaps));
      await expect(generator.getByLabel("Fuel tank capacity (L)")).toBeEnabled();
      await generator.getByLabel("Fuel tank capacity (L)").fill(String(capacity));
      await generator.getByLabel("Fuel reserve at each stop (L)").fill(String(reserve));
      await generator.getByLabel("Safety margin (%)").fill("10");
      await generator.getByRole("button", { name: "Generate race plan", exact: true }).click();
      const stintEnds = page.getByTestId("race-strategy-planner").getByLabel("Pit / finish lap");
      // Sized on the mean, or without the margin, the same tank gives [4, 8, 12].
      const expected = ["3", "6", "9", "12"];
      await expect(stintEnds).toHaveCount(expected.length);
      for (const [index, endLap] of expected.entries()) await expect(stintEnds.nth(index)).toHaveValue(endLap);
    } finally {
      await context.close();
      await api.dispose();
      await runtime.stop();
    }
  });
});
