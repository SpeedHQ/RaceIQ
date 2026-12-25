import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { z } from "zod";
import { RacePlanSchema } from "@raceiq/race-strategy-core/contracts/race-plan";
import { RaceStrategySnapshotSchema } from "@raceiq/race-strategy-core/contracts/race-time-strategy";
import { createSocket } from "node:dgram";
import { setTimeout as delay } from "node:timers/promises";
import { getTireCompoundOptions } from "@raceiq/shared/racing/live/tire-thresholds";
import { ingestAccLaps, ingestAccRace, type AccPitVisit } from "./acc-source";
import { nativeRunFrames, type NativeRun } from "./native-source";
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

const ACC_BMW_M4_GT3_CAR_ID = "30";
const ACC_MONZA_TRACK_ID = "0";

async function saveAndActivatePlan(api: APIRequestContext): Promise<string> {
  const response = await api.post("/api/race-plans", { data: {
    name: "Live Monaco plan", gameId: "acc", carId: ACC_BMW_M4_GT3_CAR_ID, trackId: ACC_MONZA_TRACK_ID, pi: null, totalLaps: 10, fuelUnit: "L", notes: "",
    stints: [
      { endLap: 8, startFuel: 40, compounds: ["dry_compound", "dry_compound", "dry_compound", "dry_compound"], sourceSessionId: null, sourceStintId: null },
      { endLap: 10, startFuel: 40, compounds: ["dry_compound", "dry_compound", "dry_compound", "dry_compound"], sourceSessionId: null, sourceStintId: null },
    ],
  } });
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

test("session review reads the race-strategy snapshot route through Hono RPC", async ({ browser, playwright }, testInfo) => {
  test.setTimeout(180_000);
  const runtime = await IsolatedServer.start(testInfo.outputPath("test-data-session-plan-review"));
  const api = await playwright.request.newContext({ baseURL: runtime.apiURL });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  try {
    await saveAndActivatePlan(api);
    await ingestAccLaps(runtime.udpPort, 3);
    const sessionId = await latestAccSessionId(api);
    const page = await context.newPage();
    const snapshotRequests: string[] = [];
    page.on("request", (request) => {
      if (new URL(request.url()).pathname === "/api/race-strategy/snapshot") snapshotRequests.push(request.url());
    });
    await page.goto(`${runtime.baseURL}/acc/sessions/${sessionId}/analyse`, { waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("session-race-strategy")).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId("session-race-strategy")).toContainText("Live Monaco plan");
    await expect.poll(() => snapshotRequests.length, { timeout: 15_000 }).toBeGreaterThan(0);
    expect(snapshotRequests.some((url) => url.includes(`sessionId=${sessionId}`))).toBe(true);
  } finally {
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

async function listedPlanIds(api: APIRequestContext, gameId = "acc") {
  const response = await api.get("/api/race-plans", { headers: { "X-Game-Id": gameId } });
  expect(response.ok(), await response.text()).toBe(true);
  return z.object({ plans: z.array(z.object({ id: z.string() }).passthrough()) }).parse(await response.json()).plans.map((plan) => plan.id);
}

async function ingestFmFrames(port: number, run: NativeRun, stationaryFrames: number): Promise<void> {
  const socket = createSocket("udp4");
  try {
    let index = 0;
    for (const packet of nativeRunFrames(run)) {
      if (index < stationaryFrames) packet.writeFloatLE(0, 244);
      await new Promise<void>((accept, reject) => socket.send(packet, port, "127.0.0.1", (error) => error ? reject(error) : accept()));
      await delay(6);
      index++;
    }
  } finally { socket.close(); }
}

test("E4 stop one lap early re-anchors the plan without creating a new plan", async ({ playwright }, testInfo) => {
  test.setTimeout(180_000);
  const runtime = await IsolatedServer.start(testInfo.outputPath("test-data-live-e4"));
  const api = await playwright.request.newContext({ baseURL: runtime.apiURL });
  try {
    const planId = await saveAndActivatePlan(api);
    await ingestAccRace(runtime.udpPort, 9, [{ completedLaps: 6, kind: "service", addFuel: 30, compound: "dry_compound" }]);
    const sessionId = await latestAccSessionId(api);
    await expect.poll(async () => (await readSnapshot(api, sessionId)).pitStops.length, { timeout: 30_000 }).toBe(1);
    const snapshot = await readSnapshot(api, sessionId);
    expect(snapshot.pitStops[0]?.lap).toBe(7);
    expect(snapshot.execution?.remainingStopLaps).toEqual([]);
    expect(snapshot.execution?.currentPlanStintIndex).toBe(1);
    expect(snapshot.execution?.replacement).toBeNull();
    expect(snapshot.execution?.planId).toBe(planId);
    expect(await listedPlanIds(api)).toEqual([planId]);
  } finally {
    await api.dispose();
    await runtime.stop();
  }
});

test("E5 skipped stop creates a replacement plan shown on the live card while the original stays unchanged", async ({ browser, playwright }, testInfo) => {
  test.setTimeout(240_000);
  const runtime = await IsolatedServer.start(testInfo.outputPath("test-data-live-e5"));
  const api = await playwright.request.newContext({ baseURL: runtime.apiURL });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  try {
    const planId = await saveAndActivatePlan(api);
    const before = await (await api.get(`/api/race-plans/${planId}`)).text();
    const ingest = ingestAccRace(runtime.udpPort, 11);
    const sessionId = await latestAccSessionId(api);
    const page = await context.newPage();
    await page.goto(`${runtime.baseURL}/live/pit`, { waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("live-plan-replacement")).toBeVisible({ timeout: 120_000 });
    await ingest;
    const snapshot = await readSnapshot(api, sessionId);
    expect(snapshot.execution?.replacement?.reason).toBe("skipped-stop");
    expect(snapshot.execution?.originalPlanId).toBe(planId);
    expect(snapshot.execution?.replacement?.planId).not.toBe(planId);
    expect((await listedPlanIds(api)).length).toBeGreaterThan(1);
    expect(await (await api.get(`/api/race-plans/${planId}`)).text()).toBe(before);
  } finally {
    await context.close();
    await api.dispose();
    await runtime.stop();
  }
});

test("E6 Forza tyre change against a no-tyre-change plan marks every wheel off-plan and creates a replacement", async ({ playwright }, testInfo) => {
  test.setTimeout(240_000);
  const runtime = await IsolatedServer.start(testInfo.outputPath("test-data-live-e6"));
  const api = await playwright.request.newContext({ baseURL: runtime.apiURL });
  const lap = { fuelUsed: 0.05, wear: [0.01, 0.01, 0.01, 0.01] as [number, number, number, number] };
  const base = { carId: 7_641, trackId: 7, pi: 800 };
  try {
    await ingestFmFrames(runtime.udpPort, { ...base, laps: [lap, lap] }, 0);
    const listed = await api.get("/api/sessions?gameId=fm-2023");
    const session = z.array(z.object({ id: z.number().int(), carId: z.string(), trackId: z.string() })).parse(await listed.json()).at(-1)!;
    const compound = getTireCompoundOptions("fm-2023")[0]!;
    const created = await api.post("/api/race-plans", { data: {
      name: "Forza no tyre change", gameId: "fm-2023", carId: session.carId, trackId: session.trackId, pi: base.pi, totalLaps: 10, fuelUnit: "tankFraction", notes: "",
      stints: [
        { endLap: 4, startFuel: 0.9, compounds: [compound, compound, compound, compound], sourceSessionId: null, sourceStintId: null },
        { endLap: 10, startFuel: 0.9, changeTires: false, compounds: [compound, compound, compound, compound], sourceSessionId: null, sourceStintId: null },
      ],
    } });
    expect(created.status(), await created.text()).toBe(201);
    const plan = RacePlanSchema.parse(await created.json());
    expect((await api.put("/api/race-plans/active", { data: { gameId: "fm-2023", carId: plan.carId, trackId: plan.trackId, planId: plan.id } })).ok()).toBe(true);
    await ingestFmFrames(runtime.udpPort, {
      ...base, firstLap: 3, timestampMs: 121_250, initialFuel: 0.8, initialWear: [0.12, 0.12, 0.12, 0.12],
      laps: [{ ...lap, serviceBefore: { fuel: 0.9, wear: [0.02, 0.02, 0.02, 0.02] } }, lap, lap],
    }, 20);
    await expect.poll(async () => (await readSnapshot(api, session.id, "fm-2023")).pitStops.length, { timeout: 30_000 }).toBeGreaterThan(0);
    const snapshot = await readSnapshot(api, session.id, "fm-2023");
    for (const verdict of snapshot.pitStops[0]!.tyreVerdict) expect(verdict).toEqual({ change: "off-plan", compound: "not-checked" });
    expect(snapshot.execution?.replacement?.reason).toBe("tyres");
  } finally {
    await api.dispose();
    await runtime.stop();
  }
});

test("E22 drive-through, fuel-only stop and tyre stop show three pit-lane entries and two stops in session review", async ({ browser, playwright }, testInfo) => {
  test.setTimeout(240_000);
  const runtime = await IsolatedServer.start(testInfo.outputPath("test-data-live-e22"));
  const api = await playwright.request.newContext({ baseURL: runtime.apiURL });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  try {
    await saveAndActivatePlan(api);
    await ingestAccRace(runtime.udpPort, 9, [
      { completedLaps: 2, kind: "drive-through", penaltySeconds: 5 },
      { completedLaps: 4, kind: "service", addFuel: 20 },
      { completedLaps: 6, kind: "service", addFuel: 20, compound: "Dry2" },
    ]);
    const sessionId = await latestAccSessionId(api);
    await expect.poll(async () => (await readSnapshot(api, sessionId)).pitLaneEntries.length, { timeout: 30_000 }).toBe(3);
    const snapshot = await readSnapshot(api, sessionId);
    expect(snapshot.pitLaneEntries.map((entry) => entry.kind)).toEqual(["drive-through", "pit-stop", "pit-stop"]);
    expect(snapshot.pitLaneEntries[0]?.penaltySeconds).toBeGreaterThan(0);
    expect(snapshot.pitStops).toHaveLength(2);
    expect(snapshot.pitStops[0]?.service.tyresChanged.every((changed) => changed !== true)).toBe(true);
    expect(snapshot.pitStops[1]?.service.tyresChanged).toEqual([true, true, true, true]);
    const page = await context.newPage();
    await page.goto(`${runtime.baseURL}/acc/sessions/${sessionId}/analyse`, { waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("session-pit-entry")).toHaveCount(3, { timeout: 30_000 });
    await expect(page.getByTestId("session-pit-entry-penalty")).toHaveCount(1);
  } finally {
    await context.close();
    await api.dispose();
    await runtime.stop();
  }
});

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

test("E26 early stop then drive-through lists pit stop, off plan, new plan created, drive-through in order live, after restart and in session review", async ({ browser, playwright }, testInfo) => {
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
    await review.goto(`${runtime.baseURL}/acc/sessions/${sessionId}/analyse`, { waitUntil: "domcontentloaded" });
    await expect(review.getByTestId("session-strategy-events")).toBeVisible({ timeout: 60_000 });
    expect(await listedKeys(review, "session-strategy-event")).toEqual([...order].reverse());
  } finally {
    await context.close();
    await api.dispose();
    await runtime.stop();
  }
});
