import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { z } from "zod";
import { RacePlanSchema } from "@raceiq/shared/racing/strategy/race-plan";
import { RaceStrategySnapshotSchema } from "@raceiq/shared/racing/strategy/race-time-strategy";
import { ingestFmFrames, liveMonacoPlan } from "../support/live-plan";
import { ingestAccLaps, ingestAccRace } from "./acc-source";
import { IsolatedServer } from "@raceiq/e2e-support/server/isolated-server";

const sessionsSchema = z.array(z.object({ id: z.number().int() }));

async function latestAccSessionId(api: APIRequestContext): Promise<number> {
  let id = 0;
  await expect.poll(async () => {
    const response = await api.get("/api/sessions?gameId=acc");
    if (!response.ok()) return 0;
    id = sessionsSchema.parse(await response.json()).map((session) => session.id).sort((a, b) => a - b).at(-1) ?? 0;
    return id;
  }, { timeout: 30_000 }).toBeGreaterThan(0);
  return id;
}

async function saveAndActivatePlan(api: APIRequestContext): Promise<string> {
  const response = await api.post("/api/race-plans", { data: liveMonacoPlan });
  expect(response.status(), await response.text()).toBe(201);
  const plan = RacePlanSchema.parse(await response.json());
  expect((await api.put("/api/race-plans/active", { data: { gameId: plan.gameId, carId: plan.carId, trackId: plan.trackId, planId: plan.id } })).ok()).toBe(true);
  return plan.id;
}

test("live card renders pushed race-strategy snapshots without race-plan HTTP polling", async ({ browser, playwright }, testInfo) => {
  test.setTimeout(180_000);
  const runtime = await IsolatedServer.start(testInfo.outputPath("test-data-live-plan-snapshot"));
  const api = await playwright.request.newContext({ baseURL: runtime.apiURL });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  try {
    await saveAndActivatePlan(api);
    const page = await context.newPage();
    const revisions: number[] = [];
    let lastPlanRequest = Date.now();
    page.on("websocket", (socket) => socket.on("framereceived", ({ payload }) => {
      try {
        const message = JSON.parse(String(payload)) as { type?: string; snapshot?: unknown };
        if (message.type === "race-strategy-snapshot") revisions.push(RaceStrategySnapshotSchema.parse(message.snapshot).revision);
      } catch { /* Ignore non-snapshot live messages. */ }
    }));
    page.on("request", (request) => {
      const path = new URL(request.url()).pathname;
      if (path.startsWith("/api/race-plans") || path === "/api/race-strategy/snapshot") lastPlanRequest = Date.now();
    });
    const connected = page.waitForEvent("websocket", { timeout: 60_000 });
    await page.goto(`${runtime.baseURL}/live/pit`, { waitUntil: "domcontentloaded" });
    await connected;
    await ingestAccLaps(runtime.udpPort, 3);
    const sessionId = await latestAccSessionId(api);
    const snapshotResponse = await api.get(`/api/race-strategy/snapshot?sessionId=${sessionId}`, { headers: { "X-Game-Id": "acc" } });
    expect(snapshotResponse.ok(), await snapshotResponse.text()).toBe(true);
    const snapshot = RaceStrategySnapshotSchema.parse(await snapshotResponse.json());
    expect(snapshot.plan?.name).toBe("Live Monaco plan");
    expect(snapshot.execution?.currentPlanStintIndex).toBe(0);
    expect(snapshot.execution?.remainingStopLaps).toEqual([8]);

    await expect(page.getByTestId("race-strategy-live")).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId("race-status-stint")).toHaveText("Stint 1 of 2");
    await expect(page.getByTestId("race-status-next-stop")).toContainText("Next stop: lap 8");
    await expect(page.getByTestId("race-status-stops")).toContainText("Stops: 0");
    await expect(page.getByTestId("live-plan-execution")).toBeVisible();
    await expect.poll(() => revisions.length, { timeout: 15_000 }).toBeGreaterThan(0);
    for (let index = 1; index < revisions.length; index++) expect(revisions[index]).toBeGreaterThanOrEqual(revisions[index! - 1]!);

    await expect.poll(() => Date.now() - lastPlanRequest, { timeout: 15_000 }).toBeGreaterThan(1_500);  } finally {
    await context.close();
    await api.dispose();
    await runtime.stop();
  }
});

async function readSnapshot(api: APIRequestContext, sessionId: number, gameId = "acc") {
  const response = await api.get(`/api/race-strategy/snapshot?sessionId=${sessionId}`, { headers: { "X-Game-Id": gameId } });
  expect(response.ok(), await response.text()).toBe(true);
  return RaceStrategySnapshotSchema.parse(await response.json());
}

async function readStrategyEvents(api: APIRequestContext, sessionId: number) {
  const response = await api.get(`/api/events?sessionId=${sessionId}&source=race-strategy`);
  expect(response.ok(), await response.text()).toBe(true);
  const rows = z.array(z.object({ id: z.string(), source: z.literal("race-strategy"), type: z.string(), durable: z.literal(true), payload: z.unknown() })).parse(await response.json());
  return rows.map((row) => ({ id: Number(row.id), eventKey: row.type, payload: row.payload }));
}

test("E25 replacement reaches every open page over the websocket without race-plan or snapshot requests", async ({ browser, playwright }, testInfo) => {
  test.setTimeout(240_000);
  const runtime = await IsolatedServer.start(testInfo.outputPath("test-data-live-e25"));
  const api = await playwright.request.newContext({ baseURL: runtime.apiURL });
  const first = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const second = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  try {
    await saveAndActivatePlan(api);
    const ingest = ingestAccRace(runtime.udpPort, 8, [{ completedLaps: 1, kind: "service", addFuel: 30 }]);
    await latestAccSessionId(api);
    const pageOne = await first.newPage();
    const revisions: number[] = [];
    pageOne.on("websocket", (socket) => socket.on("framereceived", ({ payload }) => {
      try {
        const message = JSON.parse(String(payload)) as { type?: string; snapshot?: unknown };
        if (message.type === "race-strategy-snapshot") revisions.push(RaceStrategySnapshotSchema.parse(message.snapshot).revision);
      } catch { /* Ignore non-snapshot live messages. */ }
    }));
    await pageOne.goto(`${runtime.baseURL}/live/pit`, { waitUntil: "domcontentloaded" });
    await expect(pageOne.getByTestId("race-strategy-live")).toBeVisible({ timeout: 60_000 });
    const lateRequests: string[] = [];
    const record = (request: { url(): string }) => {
      const path = new URL(request.url()).pathname;
      if (path.startsWith("/api/race-plans") || path === "/api/race-strategy/snapshot") lateRequests.push(path);
    };
    pageOne.on("request", record);
    await expect(pageOne.getByTestId("live-plan-replacement")).toBeVisible({ timeout: 120_000 });
    const pageTwo = await second.newPage();
    await pageTwo.goto(`${runtime.baseURL}/live/pit`, { waitUntil: "domcontentloaded" });
    await expect(pageTwo.getByTestId("race-strategy-live")).toBeVisible({ timeout: 60_000 });
    pageTwo.on("request", record);
    await expect(pageTwo.getByTestId("live-plan-replacement")).toBeVisible({ timeout: 30_000 });
    await ingest;
    await pageOne.waitForTimeout(1_000);
    expect(lateRequests).toEqual([]);
    expect(revisions.length).toBeGreaterThan(0);
    for (let index = 1; index < revisions.length; index++) expect(revisions[index]).toBeGreaterThanOrEqual(revisions[index - 1]!);
  } finally {
    await first.close();
    await second.close();
    await api.dispose();
    await runtime.stop();
  }
});

test("E23 ACC wing damage shows measuring, then cost per lap and to the flag, then repair-at-next-stop advice; Forza shows no damage section", async ({ browser, playwright }, testInfo) => {
  test.setTimeout(300_000);
  const runtime = await IsolatedServer.start(testInfo.outputPath("test-data-live-e23"));
  const api = await playwright.request.newContext({ baseURL: runtime.apiURL });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  try {
    await saveAndActivatePlan(api);
    expect((await api.put("/api/settings", { data: { pitRepairSeconds: 10 } })).ok()).toBe(true);
    const ingest = ingestAccRace(runtime.udpPort, 10, [], { afterLap: 4, extraLapMs: 8_000 });
    const sessionId = await latestAccSessionId(api);
    const page = await context.newPage();
    await page.goto(`${runtime.baseURL}/live/pit`, { waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("live-plan-damage-measuring")).toBeVisible({ timeout: 120_000 });
    await expect(page.getByTestId("live-plan-damage-cost")).toBeVisible({ timeout: 120_000 });
    await expect(page.getByTestId("live-plan-damage-flag")).toBeVisible();
    await expect(page.getByTestId("live-plan-damage-source")).toHaveAttribute("data-source", "settings");
    await expect(page.getByTestId("live-plan-damage-advice")).toHaveAttribute("data-advice", "repair-at-next-stop", { timeout: 60_000 });
    const snapshot = await readSnapshot(api, sessionId);
    await ingest;
    expect(snapshot.damage?.status).toBe("measured");
    expect(snapshot.damage?.repairSeconds).toBe(10);
    expect(snapshot.damage?.repairSource).toBe("settings");
    expect(snapshot.damage?.costToFlagSeconds ?? 0).toBeGreaterThan(10);
    expect(snapshot.damage?.advice).toBe("repair-at-next-stop");
    expect((await readStrategyEvents(api, sessionId)).map((event) => event.eventKey)).toEqual(expect.arrayContaining(["damage-detected", "damage-measured", "repair-advice"]));
    const adopt = page.getByTestId("live-plan-adopt");
    if (await adopt.isVisible()) {
      await adopt.click();
      await expect.poll(async () => (await readSnapshot(api, sessionId)).execution?.active, { timeout: 30_000 }).toBe("recalculated");
      expect((await readSnapshot(api, sessionId)).execution?.recalculated?.repairAtStop ?? []).toContain(true);
    }

    const lap = { fuelUsed: 0.05, wear: [0.01, 0.01, 0.01, 0.01] as [number, number, number, number] };
    await ingestFmFrames(runtime.udpPort, { carId: 7_641, trackId: 7, pi: 800, laps: [lap, lap] }, 0);
    const listed = await api.get("/api/sessions?gameId=fm-2023");
    const forza = z.array(z.object({ id: z.number().int() })).parse(await listed.json()).at(-1)!;
    expect((await readSnapshot(api, forza.id, "fm-2023")).damage).toBeNull();
    const forzaPage = await context.newPage();
    await forzaPage.goto(`${runtime.baseURL}/live/pit`, { waitUntil: "domcontentloaded" });
    await expect(forzaPage.getByTestId("pit-estimate-live").or(forzaPage.getByTestId("race-strategy-live"))).toBeVisible({ timeout: 60_000 });
    await expect(forzaPage.getByTestId("live-plan-damage")).toHaveCount(0);
  } finally {
    await context.close();
    await api.dispose();
    await runtime.stop();
  }
});

test("E22/E26 early stop then drive-through lists pit stop, off plan, new plan created, drive-through in order live, after restart and in session review with its plan and pit entries", async ({ browser, playwright }, testInfo) => {
  test.setTimeout(300_000);
  const runtime = await IsolatedServer.start(testInfo.outputPath("test-data-live-e26"));
  const api = await playwright.request.newContext({ baseURL: runtime.apiURL });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const order = ["pit-stop", "off-plan", "replacement-plan-created", "drive-through"];
  const listedKeys = async (page: Page, testId: string) => (await page.getByTestId(testId).evaluateAll((items) => items.map((item) => item.getAttribute("data-event-key") ?? "")))
    .filter((key) => order.includes(key));
  try {
    await saveAndActivatePlan(api);
    const ingest = ingestAccRace(runtime.udpPort, 10, [
      { completedLaps: 5, kind: "service", addFuel: 30 },
      { completedLaps: 8, kind: "drive-through", penaltySeconds: 5 },
    ]);
    const sessionId = await latestAccSessionId(api);
    const page = await context.newPage();
    await page.goto(`${runtime.baseURL}/live/pit`, { waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("live-plan-event").first()).toBeVisible({ timeout: 120_000 });
    await ingest;
    await expect.poll(() => listedKeys(page, "live-plan-event"), { timeout: 30_000 }).toEqual([...order].reverse());
    const stored = (await readStrategyEvents(api, sessionId)).filter((event) => order.includes(event.eventKey));
    expect(stored.map((event) => event.eventKey)).toEqual(order);
    expect(stored.map((event) => event.id)).toEqual([...stored.map((event) => event.id)].sort((a, b) => a - b));

    await runtime.restart();
    const restarted = await readStrategyEvents(api, sessionId);
    expect(restarted.filter((event) => order.includes(event.eventKey))).toEqual(stored);
    expect(new Set(restarted.map((event) => event.id)).size).toBe(restarted.length);
    const review = await context.newPage();
    const snapshotRequests: string[] = [];
    review.on("request", (request) => {
      if (new URL(request.url()).pathname === "/api/race-strategy/snapshot") snapshotRequests.push(request.url());
    });
    await review.goto(`${runtime.baseURL}/acc/sessions/${sessionId}/analyse`, { waitUntil: "domcontentloaded" });
    await expect(review.getByTestId("session-strategy-events")).toBeVisible({ timeout: 60_000 });
    expect(await listedKeys(review, "session-strategy-event")).toEqual([...order].reverse());
    await expect(review.getByTestId("session-race-strategy")).toContainText("Live Monaco plan", { timeout: 30_000 });
    expect(snapshotRequests.some((url) => url.includes(`sessionId=${sessionId}`))).toBe(true);
    await expect(review.getByTestId("session-pit-entry")).toHaveCount(2);
    await expect(review.getByTestId("session-pit-entry-penalty")).toHaveCount(1);
  } finally {
    await context.close();
    await api.dispose();
    await runtime.stop();
  }
});
