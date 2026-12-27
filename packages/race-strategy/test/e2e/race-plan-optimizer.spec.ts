import { execFile } from "node:child_process";
import { createSocket } from "node:dgram";
import { rm } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { expect, test, type APIRequestContext } from "@playwright/test";
import { z } from "zod";
import { F1_HEADER_SIZE, F1_PACKET_IDS } from "@raceiq/capture-formats/f1-2025/f1-wire";
import { RacePlanGenerationEvidenceResponseSchema, RacePlanSchema } from "@raceiq/shared/racing/strategy/race-plan";
import { StintsResponseSchema } from "@raceiq/shared/racing/strategy/strategy-schemas";
import { ingestAccLaps } from "./acc-source";
import { IsolatedServer } from "@raceiq/e2e-support/server/isolated-server";
import { telemetryPace } from "@raceiq/e2e-support/server/telemetry-pace";

const root = fileURLToPath(new URL("../../../../", import.meta.url));

async function createManualPlan(api: APIRequestContext, headers: Record<string, string>, gameId: string, name: string, extra: Record<string, unknown> = {}) {
  const response = await api.post("/api/race-plans", {
    headers,
    data: {
      name,
      gameId,
      carId: gameId === "acc" ? "bmw_m4_gt3" : "car-1",
      trackId: gameId === "acc" ? "monza" : "track-1",
      pi: null,
      totalLaps: 20,
      fuelUnit: "L",
      notes: "",
      stints: [{ endLap: 20, startFuel: 40, compounds: ["dry_compound", "dry_compound", "dry_compound", "dry_compound"], sourceSessionId: null, sourceStintId: null }],
      ...extra,
    },
  });
  expect(response.status(), await response.text()).toBe(201);
  return RacePlanSchema.parse(await response.json());
}

async function sessionIds(api: APIRequestContext, gameId: string) {
  const sessionsSchema = z.array(z.object({ id: z.number().int() }));
  const response = await api.get(`/api/sessions?gameId=${gameId}`);
  if (!response.ok()) return [];
  return sessionsSchema.parse(await response.json()).map((session) => session.id).sort((a, b) => a - b);
}

async function latestSessionId(api: APIRequestContext, gameId: string) {
  let id = 0;
  await expect.poll(async () => {
    id = (await sessionIds(api, gameId)).at(-1) ?? 0;
    return id;
  }, { timeout: 30_000 }).toBeGreaterThan(0);
  return id;
}

async function readF1Evidence(api: APIRequestContext, sessionId: number) {
  const response = await api.get(`/api/sessions/${sessionId}/stints`, { headers: { "X-Game-Id": "f1-2025" } });
  expect(response.ok(), await response.text()).toBe(true);
  return StintsResponseSchema.parse(await response.json()).stints;
}

function f1Packet(packetId: number, body: Buffer, frameId: number, sessionUID: bigint, time: number) {
  const result = Buffer.alloc(F1_HEADER_SIZE + body.length);
  result.writeUInt16LE(2025, 0);
  result.writeUInt8(25, 2);
  result.writeUInt8(1, 3);
  result.writeUInt8(1, 5);
  result.writeUInt8(packetId, 6);
  result.writeBigUInt64LE(sessionUID, 7);
  result.writeFloatLE(time, 15);
  result.writeUInt32LE(frameId, 19);
  result.writeUInt32LE(frameId, 23);
  result.writeUInt8(255, 28);
  body.copy(result, F1_HEADER_SIZE);
  return result;
}

async function ingestF1WithForecast(port: number, laps: number, samples: readonly { minute: number; weather: number; rainPercentage: number }[], sessionUID = 461n) {
  const lapSeconds = 60;
  const fuelPerLap = 2.4;
  const tireChangeAtLap = 6;
  const socket = createSocket("udp4");
  let frameId = 0;
  const send = (packetId: number, body: Buffer, time: number) => new Promise<void>((accept, reject) => {
    socket.send(f1Packet(packetId, body, frameId, sessionUID, time), port, "127.0.0.1", (error) => error ? reject(error) : accept());
  });
  const pace = telemetryPace(4);
  try {
    const participants = Buffer.alloc(1 + 57 * 22);
    participants.writeUInt8(1, 0);
    participants.writeUInt8(1, 2);
    participants.write("Strategy fixture", 8, "utf8");
    await send(F1_PACKET_IDS.PARTICIPANTS, participants, 0);
    const session = Buffer.alloc(647);
    session.writeInt8(30, 1);
    session.writeInt8(20, 2);
    session.writeUInt8(30, 3);
    session.writeUInt16LE(3_000, 4);
    session.writeUInt8(10, 6);
    session.writeInt8(0, 7);
    session.writeUInt8(samples.length, 126);
    samples.forEach((sample, index) => {
      const offset = 127 + index * 8;
      session.writeUInt8(10, offset);
      session.writeUInt8(sample.minute, offset + 1);
      session.writeUInt8(sample.weather, offset + 2);
      session.writeInt8(30, offset + 3);
      session.writeInt8(0, offset + 4);
      session.writeInt8(20, offset + 5);
      session.writeInt8(0, offset + 6);
      session.writeUInt8(sample.rainPercentage, offset + 7);
    });
    await send(F1_PACKET_IDS.SESSION, session, 0);
    const telemetry = Buffer.alloc(60 * 22);
    telemetry.writeUInt16LE(180, 0);
    telemetry.writeFloatLE(0.7, 2);
    telemetry.writeInt8(4, 15);
    telemetry.writeUInt16LE(10_000, 16);
    telemetry.fill(90, 30, 38);
    for (let lap = 0; lap <= laps; lap++) {
      for (let frame = 0; frame < (lap < laps ? 120 : 1); frame++) {
        const progress = frame / 119;
        const time = lap * lapSeconds + progress * lapSeconds;
        await send(F1_PACKET_IDS.SESSION, session, time);
        const replaced = lap + 1 >= tireChangeAtLap;
        const compound = replaced ? 17 : 16;
        const status = Buffer.alloc(55 * 22);
        status.writeFloatLE(60 - (lap + progress) * fuelPerLap, 5);
        status.writeFloatLE(100, 9);
        status.writeUInt16LE(15_000, 17);
        status.writeUInt16LE(4_000, 19);
        status.writeUInt8(8, 21);
        status.writeUInt8(compound, 25);
        status.writeUInt8(compound, 26);
        await send(F1_PACKET_IDS.CAR_STATUS, status, time);
        const damage = Buffer.alloc(46 * 22);
        for (let nativeWheel = 0; nativeWheel < 4; nativeWheel++) {
          const wear = replaced ? (lap + 1 - tireChangeAtLap + progress) * 0.8 : 10 + (lap + progress) * 0.8;
          damage.writeFloatLE(wear, nativeWheel * 4);
        }
        await send(F1_PACKET_IDS.CAR_DAMAGE, damage, time);
        const motion = Buffer.alloc(60 * 22);
        motion.writeFloatLE(Math.sin(progress * Math.PI * 2) * 477, 0);
        motion.writeFloatLE(Math.cos(progress * Math.PI * 2) * 477, 8);
        motion.writeFloatLE(50, 20);
        await send(F1_PACKET_IDS.MOTION, motion, time);
        const lapData = Buffer.alloc(57 * 22);
        lapData.writeUInt32LE(lap > 0 ? Math.round(lapSeconds * 1_000) : 0, 0);
        lapData.writeUInt32LE(Math.round(progress * lapSeconds * 1_000), 4);
        lapData.writeFloatLE(progress * 3_000, 20);
        lapData.writeFloatLE((lap + progress) * 3_000, 24);
        lapData.writeUInt8(1, 32);
        lapData.writeUInt8(lap + 1, 33);
        lapData.writeUInt8(Math.min(2, Math.floor(progress * 3)), 36);
        lapData.writeUInt8(1, 44);
        lapData.writeUInt8(2, 45);
        await send(F1_PACKET_IDS.LAP_DATA, lapData, time);
        await send(F1_PACKET_IDS.CAR_TELEMETRY, telemetry, time);
        frameId++;
        await pace();
      }
    }
  } finally {
    socket.close();
  }
}

async function prepareTwoCompoundAccEvidence(runtime: IsolatedServer, api: APIRequestContext, laps: number) {
  await ingestAccLaps(runtime.udpPort, laps);
  const sessionId = await latestSessionId(api, "acc");
  await expect.poll(async () => {
    const rows = await runtime.databaseStatement("SELECT COUNT(*) AS count FROM lap_conditions WHERE session_id = ?", [sessionId]) as { count: number }[];
    return Number(rows[0]?.count ?? 0);
  }, { timeout: 60_000 }).toBe(laps);
  await runtime.stop();
  const stints = await runtime.databaseStatement("SELECT id, payload FROM strategy_stints WHERE session_id = ?", [sessionId]) as { id: string; payload: string }[];
  expect(stints.length).toBeGreaterThan(0);
  for (const row of stints) {
    const payload = JSON.parse(row.payload) as {
      compounds: (string | null)[];
      compatibility: { tireSemanticVersions: (string | null)[]; conditions: { weather: string | null } } & Record<string, unknown>;
      tires: Record<string, unknown>[];
      exclusions: unknown[];
      paceLaps: number;
    };
    payload.compounds = ["dry_compound", "dry_compound", "dry_compound", "dry_compound"];
    payload.compatibility = {
      ...payload.compatibility,
      tireSemanticVersions: ["tire-v1", "tire-v1", "tire-v1", "tire-v1"],
      conditions: { ...payload.compatibility.conditions, weather: "dry" },
    };
    payload.tires = payload.tires.map((rate) => ({
      ...rate,
      value: 0.02,
      unit: "wearFraction/lap",
      eligibleLaps: laps,
      source: "history",
      provisional: false,
      unavailableReason: null,
    }));
    payload.exclusions = [];
    payload.paceLaps = laps;
    await runtime.databaseStatement("UPDATE strategy_stints SET payload = ? WHERE id = ?", [JSON.stringify(payload), row.id], true);
  }
  const lapRows = await runtime.databaseStatement("SELECT lap_id FROM lap_conditions WHERE session_id = ? ORDER BY lap_id", [sessionId]) as { lap_id: number }[];
  expect(lapRows.length).toBe(laps);
  const split = Math.floor(laps / 2);
  const updates = lapRows.map(({ lap_id }, index) => {
    const soft = index >= split;
    const wear = soft ? 0.12 + (index - split) * 0.04 : 0.12 + index * 0.01;
    const wheels = (value: string | number) => JSON.stringify([value, value, value, value]);
    return { lapId: lap_id, lapSeconds: soft ? 59.5 : 60.5, compounds: wheels(soft ? "soft" : "dry_compound"), wearStart: wheels(wear), wearEnd: wheels(wear + 0.01) };
  });
  // One statement for all laps: every statement starts a Bun process.
  await runtime.databaseStatement(
    `UPDATE lap_conditions SET lap_seconds = u.value ->> 'lapSeconds', compounds = u.value ->> 'compounds', wetness = 'dry',
      wear_start = u.value ->> 'wearStart', wear_end = u.value ->> 'wearEnd', status = 'ok', damaged = 0
      FROM json_each(?) AS u WHERE lap_id = u.value ->> 'lapId'`,
    [JSON.stringify(updates)],
    true,
  );
  await runtime.restart();
}

test.describe("planner without recorded evidence", () => {
  // `fullyParallel` would give each test its own worker, and so its own server.
  test.describe.configure({ mode: "default" });
  let runtime: IsolatedServer;
  // oxlint-disable-next-line no-empty-pattern -- Playwright requires a destructured first argument
  test.beforeAll(async ({}, testInfo) => { runtime = await IsolatedServer.start(testInfo.outputPath("test-data-optimizer-no-evidence")); });
  test.afterAll(async () => { await runtime?.stop(); });

  test("E2 fresh DATA_DIR Generate shows a low-confidence fewest-stops plan with default conditions", async ({ browser, playwright }) => {
    test.setTimeout(120_000);
    const api = await playwright.request.newContext({ baseURL: runtime.apiURL });
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const page = await context.newPage();
    try {
      const plan = await createManualPlan(api, { "X-Game-Id": "acc" }, "acc", "Cold start strategy");
      await page.goto(`${runtime.baseURL}/acc/strategy`);
      await page.getByRole("button", { name: plan.name, exact: true }).click();
      const planner = page.getByTestId("race-strategy-planner");
      await expect(planner).toBeVisible();
      await expect(planner.getByLabel("Expected conditions").first()).toHaveValue("");
      const capacity = planner.getByLabel(/^Fuel tank capacity/);
      await expect(capacity).toHaveAttribute("aria-invalid", "true");
      await expect(planner.getByRole("button", { name: "Generate race plan", exact: true })).toBeDisabled();
      await capacity.fill("100");
      await expect(capacity).not.toHaveAttribute("aria-invalid", "true");
      await planner.getByRole("button", { name: "Generate race plan", exact: true }).click();
      const options = planner.getByTestId("race-plan-options");
      await expect(options).toBeVisible({ timeout: 30_000 });
      await expect(options.getByTestId("race-plan-option").first()).toContainText("Pace not yet learned");
      await expect(options.getByTestId("race-plan-option").first()).toContainText("Total race time is not estimated yet");
      await expect(options.getByTestId("race-plan-option").first()).toContainText("Pit time from settings");
      await expect(options.getByRole("button", { name: /Choose strategy/ }).first()).toHaveAttribute("aria-pressed", "true");
    } finally {
      await context.close();
      await api.dispose();
    }
  });

  test("E21 planner refuses minimum above maximum and blocks Generate and save", async ({ browser, playwright }) => {
    test.setTimeout(120_000);
    const api = await playwright.request.newContext({ baseURL: runtime.apiURL });
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const page = await context.newPage();
    try {
      const plan = await createManualPlan(api, { "X-Game-Id": "acc" }, "acc", "Limited stops strategy");
      await page.goto(`${runtime.baseURL}/acc/strategy`);
      await page.getByRole("button", { name: plan.name, exact: true }).click();
      const planner = page.getByTestId("race-strategy-planner");
      await planner.getByLabel("Minimum pit stops").fill("2");
      await planner.getByLabel("Maximum pit stops").fill("1");
      await expect(planner.getByText("Minimum pit stops cannot exceed maximum pit stops")).toBeVisible();
      await expect(planner.getByRole("button", { name: "Generate race plan", exact: true })).toBeDisabled();
      await expect(planner.getByRole("button", { name: /^Save (?:plan|changes)$/ })).toBeDisabled();
      await expect(planner.getByLabel("Minimum pit stops")).toHaveAttribute("aria-invalid", "true");
    } finally {
      await context.close();
      await api.dispose();
    }
  });
});

test("E1 ACC measured evidence lists both compounds and loads a chosen ranked option", async ({ browser, playwright }, testInfo) => {
  test.setTimeout(240_000);
  const runtime = await IsolatedServer.start(testInfo.outputPath("test-data-optimizer-acc-evidence"));
  const api = await playwright.request.newContext({ baseURL: runtime.apiURL });
  const context = await browser.newContext({ viewport: { width: 1360, height: 900 } });
  const page = await context.newPage();
  try {
    await prepareTwoCompoundAccEvidence(runtime, api, 10);
    await page.goto(`${runtime.baseURL}/acc/strategy`);
    await page.getByRole("button", { name: "Generate race plan", exact: true }).click();
    const generator = page.getByTestId("race-strategy-generator");
    await expect(generator).toBeVisible();
    await expect(generator.getByLabel("Track")).not.toHaveValue("");
    await expect(generator.getByLabel("Car")).not.toHaveValue("");
    await expect(generator.getByTestId("pace-evidence")).toBeVisible({ timeout: 30_000 });
    const cells = generator.getByTestId("pace-evidence-cells");
    await expect(cells.locator("li")).toHaveCount(2);
    await expect(cells).toContainText("Dry");
    await expect(cells).toContainText("Soft");
    await generator.getByLabel("Plan name").fill("ACC evidence strategy");
    await expect(generator.getByLabel("Fuel tank capacity (L)")).toBeEnabled();
    await generator.getByLabel("Fuel tank capacity (L)").fill("100");
    await generator.getByRole("button", { name: "Generate race plan", exact: true }).click();
    const planner = page.getByTestId("race-strategy-planner");
    await expect(planner).toBeVisible({ timeout: 60_000 });
    const options = planner.getByTestId("race-plan-options");
    await expect(options).toBeVisible();
    const rows = options.getByTestId("race-plan-option");
    const count = await rows.count();
    expect(count).toBeGreaterThan(0);
    expect(count).toBeLessThanOrEqual(4);
    await expect(rows.first()).toContainText(/Pit time/);
    await expect(rows.first().getByTestId("option-confidence")).toBeVisible();
    await expect(rows.first().getByTestId("option-stint-bar")).toBeVisible();
    await expect(rows.first().getByRole("button", { name: /Choose strategy/ })).toHaveAttribute("aria-pressed", "true");
    const chosen = rows.nth(count > 1 ? 1 : 0);
    if (count > 1) await expect(chosen.getByTestId("option-delta")).toContainText(" s");
    await chosen.getByRole("button", { name: /Choose strategy/ }).click();
    await expect(chosen).toHaveAttribute("data-selected", "true");
    await expect(chosen.getByRole("button", { name: /Choose strategy/ })).toHaveAttribute("aria-pressed", "true");
  } finally {
    await context.close();
    await runtime.stop();
  }
});

test("E3 F1 forecast plan uses two dry compounds and marks forecast conditions", async ({ browser, playwright }, testInfo) => {
  test.setTimeout(240_000);
  const runtime = await IsolatedServer.start(testInfo.outputPath("test-data-optimizer-f1-forecast"));
  const api = await playwright.request.newContext({ baseURL: runtime.apiURL });
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  try {
    const forecast = [
      { minute: 0, weather: 0, rainPercentage: 0 },
      { minute: 10, weather: 0, rainPercentage: 0 },
      { minute: 20, weather: 0, rainPercentage: 0 },
    ];
    await ingestF1WithForecast(runtime.udpPort, 10, forecast, 461n);
    await ingestF1WithForecast(runtime.udpPort, 1, forecast, 462n);
    let ids: number[] = [];
    await expect.poll(async () => {
      ids = await sessionIds(api, "f1-2025");
      return ids.length;
    }, { timeout: 30_000 }).toBeGreaterThanOrEqual(2);
    const sourceId = ids[0]!, sessionId = ids.at(-1)!;
    await expect.poll(async () => {
      const stints = await readF1Evidence(api, sourceId);
      return stints.some((stint) => stint.status !== "active" && stint.fuel.value != null && stint.tires.every((tire) => tire.value != null));
    }, { timeout: 30_000 }).toBe(true);
    const evidence = (await readF1Evidence(api, sourceId)).find((stint) =>
      stint.status !== "active" && stint.fuel.value != null && stint.tires.every((tire) => tire.value != null))!;
    const evidenceQuery = `/api/race-plans/generation-evidence?gameId=f1-2025&carId=${encodeURIComponent(evidence.carId)}&trackId=${encodeURIComponent(evidence.trackId)}&weather=any`;
    await expect.poll(async () => {
      const response = await api.get(evidenceQuery);
      return response.ok() && RacePlanGenerationEvidenceResponseSchema.parse(await response.json()).baseline != null;
    }, { timeout: 60_000 }).toBe(true);
    const paceQuery = `/api/race-strategy/pace-evidence?carId=${encodeURIComponent(evidence.carId)}&trackId=${encodeURIComponent(evidence.trackId)}`;
    await expect.poll(async () => {
      const response = await api.get(paceQuery, { headers: { "X-Game-Id": "f1-2025" } });
      if (!response.ok()) return 0;
      const body = await response.json() as { cells?: { compound: string | null }[] };
      const measured = new Set((body.cells ?? []).map((cell) => cell.compound).filter((compound) => compound === "soft" || compound === "medium"));
      return measured.size;
    }, { timeout: 60_000 }).toBe(2);
    await page.goto(`${runtime.baseURL}/f125/strategy?sessionId=${sessionId}`);
    const generator = page.getByTestId("race-strategy-generator");
    await expect(generator).toBeVisible();
    await expect(generator.getByLabel("Minimum pit stops")).toHaveValue("1");
    await expect(generator.getByTestId("generation-evidence")).toBeVisible({ timeout: 30_000 });
    await generator.getByLabel("Plan name").fill("F1 forecast strategy");
    await generator.getByLabel("Fuel tank capacity (%)").fill("100");
    await generator.getByLabel("Fuel reserve at each stop (%)").fill("0");
    await generator.getByRole("button", { name: "Generate race plan", exact: true }).click();
    const planner = page.getByTestId("race-strategy-planner");
    await expect(planner).toBeVisible({ timeout: 60_000 });
    const options = planner.getByTestId("race-plan-options");
    await expect(options).toBeVisible();
    const first = options.getByTestId("race-plan-option").first();
    await expect(first).toContainText("Soft");
    await expect(first).toContainText("Medium");
    await expect(first).toContainText("from forecast");
    await expect(planner.getByTestId("conditions-from-forecast").first()).toBeVisible();
  } finally {
    await context.close();
    await runtime.stop();
    await api.dispose();
  }
});

test("E3 LMU wet REST forecast switches stints to wets and keeps a driver-set stint value", async ({ browser, playwright }, testInfo) => {
  test.setTimeout(300_000);
  let weatherRequests = 0;
  const node = (rainChance: number) => ({
    WNV_RAIN_CHANCE: { currentValue: rainChance * 100 },
    WNV_SKY: { currentValue: 1 },
    WNV_TEMPERATURE: { currentValue: 24 },
  });
  const weatherPayload = {
    RACE: {
      START: node(0),
      NODE_25: node(0),
      NODE_50: node(0),
      NODE_75: node(0.5),
      FINISH: node(0.6),
    },
  };
  const rest = createServer((request, response) => {
    const path = new URL(request.url ?? "/", "http://127.0.0.1").pathname;
    let body: unknown = {};
    if (path === "/rest/sessions/weather") {
      weatherRequests++;
      body = weatherPayload;
    } else if (path === "/rest/sessions") {
      body = { SESSSET_race_timescale: { currentValue: 1 }, SESSSET_private_qual: { currentValue: 0 } };
    }
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify(body));
  });
  await new Promise<void>((resolveListen) => rest.listen(0, "127.0.0.1", resolveListen));
  const restPort = (rest.address() as AddressInfo).port;
  const binary = resolve(root, "dist", `lmu-optimizer-e2e-${process.pid}${process.platform === "win32" ? ".exe" : ""}`);
  await promisify(execFile)("bun", ["build", "--compile", "--root", ".", "--external", "@duckdb/node-bindings-*",
    "--define", 'process.env.NODE_ENV="production"', "--define", 'process.env.RACEIQ_FEATURE_F1_EXPERIMENTS="true"',
    "--define", 'process.env.RACEIQ_FEATURE_IRACING_ADAPTER="true"',
    "apps/backend/test/support/lmu-live-entry.ts", "packages/experiments/lap-issues-worker.ts",
    "apps/backend/src/runtime/startup-worker-entry.ts", "apps/backend/src/live-worker/entry.ts", "apps/backend/src/radio-worker/entry.ts", "packages/capture-splitting/src/worker.ts",
    "packages/capture-formats/src/session/source-writer-worker.ts", "packages/lap-replay/server/scene-worker.ts",
    "apps/backend/src/worker-pool/entry.ts", "apps/backend/src/session-capture/live-worker-entry.ts",
    "packages/backend-core/session-capture/lmu-opponent-index-worker.ts", "--outfile", binary], { cwd: root });
  const runtime = await IsolatedServer.start(testInfo.outputPath("test-data-optimizer-lmu-forecast"), {
    binaryPath: binary,
    env: { LMU_REST_BASE_URL: `http://127.0.0.1:${restPort}` },
  });
  const api = await playwright.request.newContext({ baseURL: runtime.apiURL });
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  try {
    await runtime.nativeInput({ laps: 5, rainIntensity: 0 });
    await expect.poll(() => weatherRequests, { timeout: 30_000 }).toBeGreaterThan(0);
    const sourceWeatherRequests = weatherRequests;
    await runtime.nativeInput({ sessionEvent: 2, laps: 0, advanceSeconds: 0 });
    await expect.poll(() => weatherRequests, { timeout: 30_000 }).toBeGreaterThan(sourceWeatherRequests);
    await delay(150);
    await runtime.nativeInput({ laps: 1, rainIntensity: 0 });
    let ids: number[] = [];
    await expect.poll(async () => {
      ids = await sessionIds(api, "lmu");
      return ids.length;
    }, { timeout: 30_000 }).toBeGreaterThanOrEqual(2);
    const sourceId = ids[0]!, sessionId = ids.at(-1)!;
    await expect.poll(async () => {
      const response = await api.get(`/api/sessions/${sourceId}/stints`, { headers: { "X-Game-Id": "lmu" } });
      if (!response.ok()) return false;
      const stints = StintsResponseSchema.parse(await response.json()).stints;
      return stints.some((stint) => stint.status !== "active" && stint.fuel.value != null && stint.tires.every((tire) => tire.value != null));
    }, { timeout: 30_000 }).toBe(true);
    const evidenceResponse = await api.get(`/api/sessions/${sourceId}/stints`, { headers: { "X-Game-Id": "lmu" } });
    const evidence = StintsResponseSchema.parse(await evidenceResponse.json()).stints.find((stint) =>
      stint.status !== "active" && stint.fuel.value != null && stint.tires.every((tire) => tire.value != null))!;
    const evidenceQuery = `/api/race-plans/generation-evidence?gameId=lmu&carId=${encodeURIComponent(evidence.carId)}&trackId=${encodeURIComponent(evidence.trackId)}&weather=any`;
    await expect.poll(async () => {
      const response = await api.get(evidenceQuery);
      return response.ok() && RacePlanGenerationEvidenceResponseSchema.parse(await response.json()).baseline != null;
    }, { timeout: 60_000 }).toBe(true);
    await page.goto(`${runtime.baseURL}/lmu/strategy?sessionId=${sessionId}`);
    const generator = page.getByTestId("race-strategy-generator");
    await expect(generator).toBeVisible({ timeout: 60_000 });
    await expect(generator.getByTestId("generation-evidence")).toBeVisible({ timeout: 30_000 });
    await generator.getByLabel("Plan name").fill("LMU wet forecast strategy");
    await generator.getByLabel("Race length").selectOption("time");
    await generator.getByLabel("Race time (minutes)").fill("30");
    await generator.getByLabel("Fuel tank capacity (L)").fill("100");
    await generator.getByLabel("Virtual energy reserve (%)").fill("0");
    await generator.getByRole("button", { name: "Generate race plan", exact: true }).click();
    const planner = page.getByTestId("race-strategy-planner");
    await expect(planner).toBeVisible({ timeout: 60_000 });
    const options = planner.getByTestId("race-plan-options");
    await expect(options).toBeVisible();
    const first = options.getByTestId("race-plan-option").first();
    await expect(first).toContainText("Dry");
    await expect(first).toContainText("Wet");
    await expect(first).toContainText("from forecast");
    const conditions = planner.getByLabel("Expected conditions");
    await expect(conditions.first()).toBeVisible();
    await expect(conditions.last()).toHaveValue("wet");
    await conditions.first().selectOption("damp");
    const regenerated = page.waitForResponse((response) =>
      response.url().endsWith("/api/race-plans/optimize") && response.request().method() === "POST");
    await planner.getByRole("button", { name: "Generate race plan", exact: true }).click();
    expect((await regenerated).status()).toBe(200);
    await expect(planner.getByLabel("Expected conditions").first()).toHaveValue("damp");
  } finally {
    await context.close();
    await runtime.stop();
    await api.dispose();
    rest.closeAllConnections();
    await new Promise<void>((resolveClose) => rest.close(() => resolveClose()));
    await rm(binary, { force: true });
  }
});
