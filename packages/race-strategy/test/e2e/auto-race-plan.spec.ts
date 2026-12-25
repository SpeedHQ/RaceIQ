import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { z } from "zod";
import { RacePlanSchema, RacePlansResponseSchema } from "@raceiq/race-strategy-core/contracts/race-plan";
import { RaceStrategySnapshotSchema } from "@raceiq/race-strategy-core/contracts/race-time-strategy";
import { ingestAcEvoRace, type AcEvoRaceOptions } from "./ac-evo-source";
import { IsolatedServer } from "@raceiq/e2e-support/server/isolated-server";

const headers = { "X-Game-Id": "ac-evo" };
const sessionsSchema = z.array(z.object({ id: z.number().int(), carId: z.string(), trackId: z.string() }));
const snapshotRequestTimeout = 30_000;

async function latestSession(api: APIRequestContext) {
  let latest: z.infer<typeof sessionsSchema>[number] | undefined;
  await expect.poll(async () => {
    const response = await api.get("/api/sessions?gameId=ac-evo");
    if (!response.ok()) return 0;
    latest = sessionsSchema.parse(await response.json()).sort((a, b) => a.id - b.id).at(-1);
    return latest?.id ?? 0;
  }, { timeout: 30_000 }).toBeGreaterThan(0);
  return latest!;
}

async function snapshot(api: APIRequestContext, sessionId: number) {
  const response = await api.get(`/api/race-strategy/snapshot?sessionId=${sessionId}`, { headers });
  expect(response.ok(), await response.text()).toBe(true);
  return RaceStrategySnapshotSchema.parse(await response.json());
}

async function planLibrary(api: APIRequestContext) {
  const response = await api.get("/api/race-plans", { headers: { ...headers, "X-Game-Id": "ac-evo" } });
  expect(response.ok(), await response.text()).toBe(true);
  return RacePlansResponseSchema.parse(await response.json()).plans;
}

async function openLiveCard(page: Page, runtime: IsolatedServer) {
  await page.goto(`${runtime.baseURL}/live/pit`, { waitUntil: "domcontentloaded" });
}

async function start(browser: Parameters<Parameters<typeof test>[2]>[0]["browser"], playwright: Parameters<Parameters<typeof test>[2]>[0]["playwright"], dataDir: string) {
  const runtime = await IsolatedServer.start(dataDir);
  const api = await playwright.request.newContext({ baseURL: runtime.apiURL, extraHTTPHeaders: headers });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  return { runtime, api, context, page: await context.newPage() };
}

async function race(runtime: IsolatedServer, options: AcEvoRaceOptions) {
  await ingestAcEvoRace(runtime.udpPort, { totalLaps: 10, ...options });
}

async function savedPlan(api: APIRequestContext, session: { carId: string; trackId: string }) {
  const response = await api.post("/api/race-plans", { data: {
    name: "Driver plan", gameId: "ac-evo", carId: session.carId, trackId: session.trackId, pi: null, totalLaps: 10, fuelUnit: "L", notes: "",
    stints: [{ endLap: 10, startFuel: 60, compounds: [null, null, null, null], sourceSessionId: null, sourceStintId: null }],
  } });
  expect(response.status(), await response.text()).toBe(201);
  return RacePlanSchema.parse(await response.json());
}

test("E1 lap race without history: waiting, then provisional Auto plan, then locked; library stays empty", async ({ browser, playwright }, testInfo) => {
  test.setTimeout(240_000);
  const { runtime, api, context, page } = await start(browser, playwright, testInfo.outputPath("test-data-auto-e1"));
  try {
    await openLiveCard(page, runtime);
    await race(runtime, { laps: 0 });
    await expect(page.getByTestId("live-plan-auto-waiting")).toBeVisible({ timeout: snapshotRequestTimeout });
    await race(runtime, { laps: 1, startLap: 0 });
    await expect(page.getByTestId("auto-plan-badge")).toBeVisible({ timeout: snapshotRequestTimeout });
    await expect(page.getByTestId("live-plan-auto-provisional")).toBeVisible();
    await race(runtime, { laps: 6, startLap: 1 });
    await expect(page.getByTestId("live-plan-auto-provisional")).toBeHidden({ timeout: snapshotRequestTimeout });
    expect(await planLibrary(api)).toEqual([]);
    const session = await latestSession(api);
    expect((await snapshot(api, session.id)).autoPlan?.state).toBe("locked");
  } finally {
    await context.close();
    await api.dispose();
    await runtime.stop();
  }
});

test("E2 driver plan wins: no Auto badge and no extra plan row", async ({ browser, playwright }, testInfo) => {
  test.setTimeout(240_000);
  const { runtime, api, context, page } = await start(browser, playwright, testInfo.outputPath("test-data-auto-e2"));
  try {
    await race(runtime, { laps: 1, sessionType: "time_attack" });
    const primed = await latestSession(api);
    const plan = await savedPlan(api, primed);
    expect((await api.put("/api/race-plans/active", { data: { gameId: "ac-evo", carId: primed.carId, trackId: primed.trackId, planId: plan.id } })).ok()).toBe(true);
    await openLiveCard(page, runtime);
    await race(runtime, { laps: 3 });
    await expect(page.getByText("Driver plan")).toBeVisible({ timeout: snapshotRequestTimeout });
    await expect(page.getByTestId("auto-plan-badge")).toBeHidden();
    expect((await planLibrary(api)).map((entry) => entry.id)).toEqual([plan.id]);
  } finally {
    await context.close();
    await api.dispose();
    await runtime.stop();
  }
});

test("E3 replace mid-race: choosing a saved plan replaces the provisional Auto plan", async ({ browser, playwright }, testInfo) => {
  test.setTimeout(240_000);
  const { runtime, api, context, page } = await start(browser, playwright, testInfo.outputPath("test-data-auto-e3"));
  try {
    await openLiveCard(page, runtime);
    await race(runtime, { laps: 3 });
    await expect(page.getByTestId("live-plan-auto-provisional")).toBeVisible({ timeout: snapshotRequestTimeout });
    const session = await latestSession(api);
    const plan = await savedPlan(api, session);
    await page.getByRole("button", { name: "Choose plan" }).click();
    await page.getByRole("listitem").filter({ hasText: "Driver plan" }).getByRole("button").click();
    await expect(page.getByTestId("auto-plan-badge")).toBeHidden({ timeout: snapshotRequestTimeout });
    await race(runtime, { laps: 4, startLap: 3 });
    const current = await snapshot(api, session.id);
    expect(current.plan?.id).toBe(plan.id);
    expect(current.autoPlan?.state).toBe("replaced");
    await expect(page.getByTestId("race-strategy-live")).toContainText("Driver plan");
  } finally {
    await context.close();
    await api.dispose();
    await runtime.stop();
  }
});

test("E4 keep: Keep plan promotes the Auto plan to an active driver plan", async ({ browser, playwright }, testInfo) => {
  test.setTimeout(240_000);
  const { runtime, api, context, page } = await start(browser, playwright, testInfo.outputPath("test-data-auto-e4"));
  try {
    await openLiveCard(page, runtime);
    await race(runtime, { laps: 6 });
    await expect(page.getByTestId("live-plan-auto-keep")).toBeVisible({ timeout: snapshotRequestTimeout });
    await page.getByTestId("live-plan-auto-keep").click();
    await expect(page.getByTestId("auto-plan-badge")).toBeHidden({ timeout: snapshotRequestTimeout });
    const session = await latestSession(api);
    await expect(page.getByTestId("live-plan-auto-kept")).toBeVisible();
    expect((await snapshot(api, session.id)).autoPlan?.state).toBe("kept");
    const library = await planLibrary(api);
    expect(library).toHaveLength(1);
    expect(library[0]?.origin).toBe("driver");
    const active = await api.get(`/api/race-plans/active?gameId=ac-evo&carId=${session.carId}&trackId=${session.trackId}`, { headers });
    expect(active.ok(), await active.text()).toBe(true);
  } finally {
    await context.close();
    await api.dispose();
    await runtime.stop();
  }
});

test("E5 timed race: Auto plan is generated in time mode", async ({ browser, playwright }, testInfo) => {
  test.setTimeout(240_000);
  const { runtime, api, context, page } = await start(browser, playwright, testInfo.outputPath("test-data-auto-e5"));
  try {
    await openLiveCard(page, runtime);
    await race(runtime, { laps: 2, totalLaps: undefined, timed: { durationSeconds: 20 * 60 } });
    const session = await latestSession(api);
    await expect.poll(async () => (await snapshot(api, session.id)).plan?.raceLength?.mode, { timeout: snapshotRequestTimeout }).toBe("time");
    const current = await snapshot(api, session.id);
    expect(current.plan?.origin).toBe("auto");
    expect(current.autoPlan?.state).toBe("provisional");
    await expect(page.getByTestId("live-plan-auto-provisional")).toBeVisible();
  } finally {
    await context.close();
    await api.dispose();
    await runtime.stop();
  }
});

test("E6a setting off: disabled line and no plan", async ({ browser, playwright }, testInfo) => {
  test.setTimeout(240_000);
  const { runtime, api, context, page } = await start(browser, playwright, testInfo.outputPath("test-data-auto-e6a"));
  try {
    const current = await (await api.get("/api/settings")).json() as Record<string, unknown>;
    expect((await api.put("/api/settings", { data: { ...current, autoRacePlanEnabled: false } })).ok()).toBe(true);
    await openLiveCard(page, runtime);
    await race(runtime, { laps: 3 });
    const session = await latestSession(api);
    await expect.poll(async () => (await snapshot(api, session.id)).autoPlan?.state, { timeout: snapshotRequestTimeout }).toBe("disabled");
    await expect(page.getByTestId("live-plan-auto-disabled")).toBeVisible();
    expect((await snapshot(api, session.id)).plan).toBeNull();
    expect(await planLibrary(api)).toEqual([]);
  } finally {
    await context.close();
    await api.dispose();
    await runtime.stop();
  }
});

test("E6b not a race: unavailable line and no plan", async ({ browser, playwright }, testInfo) => {
  test.setTimeout(240_000);
  const { runtime, api, context, page } = await start(browser, playwright, testInfo.outputPath("test-data-auto-e6b"));
  try {
    await openLiveCard(page, runtime);
    await race(runtime, { laps: 3, sessionType: "time_attack" });
    const session = await latestSession(api);
    await expect.poll(async () => (await snapshot(api, session.id)).autoPlan?.reason, { timeout: snapshotRequestTimeout }).toBe("not-race");
    await expect(page.getByTestId("live-plan-auto-unavailable")).toBeVisible();
    expect((await snapshot(api, session.id)).plan).toBeNull();
  } finally {
    await context.close();
    await api.dispose();
    await runtime.stop();
  }
});

test("E7 review: the session race strategy review shows the Auto badge", async ({ browser, playwright }, testInfo) => {
  test.setTimeout(240_000);
  const { runtime, api, context, page } = await start(browser, playwright, testInfo.outputPath("test-data-auto-e7"));
  try {
    await race(runtime, { laps: 6 });
    const session = await latestSession(api);
    await expect.poll(async () => (await snapshot(api, session.id)).plan?.origin, { timeout: snapshotRequestTimeout }).toBe("auto");
    await page.goto(`${runtime.baseURL}/ac-evo/sessions/${session.id}/analyse`, { waitUntil: "domcontentloaded" });
    const review = page.getByTestId("session-race-strategy");
    await expect(review).toBeVisible({ timeout: 30_000 });
    await expect(review.getByTestId("auto-plan-badge")).toBeVisible();
  } finally {
    await context.close();
    await api.dispose();
    await runtime.stop();
  }
});
