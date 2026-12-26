import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import type { SeededLapMeta } from "@raceiq/e2e-support/compare/helpers";
import { compareQuery, getDistinctPair } from "@raceiq/e2e-support/compare/interaction-helpers";
import { IsolatedServer } from "@raceiq/e2e-support/server/isolated-server";
import { collectBrowserErrors } from "@raceiq/e2e-support/support/browser-errors";
import type { ReplayWindowRequest } from "@raceiq/lap-replay-contracts";
import { damageLapFile, fieldLapPosition, fieldLapShape, recordFieldLaps } from "../../support/replay-field-session";

interface FieldDot { id: number; x: number; y: number }
interface FieldSample { time: number; dots: number; first: string | null }
declare global {
  var fieldSamples: FieldSample[];
  var fieldFrameCost: { busy: number };
}

const WINDOW_PATH = "**/api/laps/replay-window";
const FIELD = 98;
/** CI runners are several times slower than a desktop; there it still has to fit in half a 60 fps frame. */
const MAX_ADDED_FRAME_MS = process.env.CI ? 8 : 2;
const CONTROL = "More laps";

const scene = (page: Page) => page.locator('[data-spectate-scene][data-scene-ready="true"]');
const canvas = (page: Page) => page.locator("[data-spectate-scene] canvas");
const playback = (page: Page) => page.locator("[data-spectate-playback]");
const control = (page: Page) => page.getByRole("combobox", { name: CONTROL, exact: true });
const fieldState = (page: Page) => page.locator("[data-replay-field]");
const lockSwitch = (page: Page) => page.getByRole("switch", { name: "Lock cars to same track position", exact: true });

function recordWindowRequests(page: Page): ReplayWindowRequest[] {
  const requests: ReplayWindowRequest[] = [];
  page.on("request", (request) => {
    if (request.url().endsWith("/api/laps/replay-window")) requests.push(request.postDataJSON() as ReplayWindowRequest);
  });
  return requests;
}

async function seek(page: Page, seconds: number) {
  await page.getByRole("slider", { name: "Replay position", exact: true }).fill(String(seconds));
  await expect(playback(page)).toHaveAttribute("data-seeking", "false");
}

async function readDots(page: Page) {
  return await page.evaluate(() => {
    const read = (circle: Element) => ({ x: Number(circle.getAttribute("cx")), y: Number(circle.getAttribute("cy")) });
    const a = document.querySelector('[data-spectate-overview] circle[aria-label="A"]');
    return {
      time: Number(document.querySelector("[data-spectate-playback]")!.getAttribute("data-time")),
      a: a && read(a),
      field: [...document.querySelectorAll<SVGCircleElement>("[data-field-lap]")].flatMap((dot): FieldDot[] =>
        dot.style.display === "none" ? [] : [{ id: Number(dot.dataset.fieldLap), ...read(dot) }]),
    };
  });
}

test.describe("Replay with 100 sliced laps", () => {
  test.describe.configure({ mode: "serial" });
  let dataDir: string;
  let server: IsolatedServer;
  let api: APIRequestContext;
  let laps: SeededLapMeta[];
  let lapA: SeededLapMeta;
  let lapB: SeededLapMeta;

  test.beforeAll(async ({ playwright }, testInfo) => {
    testInfo.setTimeout(600_000);
    dataDir = await mkdtemp(join(tmpdir(), "raceiq-test-data-replay-field-"));
    server = await IsolatedServer.start(dataDir);
    api = await playwright.request.newContext({ baseURL: server.apiURL });
    laps = await recordFieldLaps(server, api, FIELD + 2);
    [lapB, lapA] = laps.slice(-2) as [SeededLapMeta, SeededLapMeta];
  });
  test.afterAll(async () => {
    await api?.dispose();
    await server?.stop();
    if (dataDir) await rm(dataDir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  });

  const expectedField = (a = lapA, b = lapB) => laps.filter((lap) => lap.id !== a.id && lap.id !== b.id)
    .sort((left, right) => left.lapTime - right.lapTime || left.id - right.id).slice(0, FIELD).map((lap) => lap.id);

  async function open(page: Page, a = lapA, b = lapB) {
    await page.goto(`${server.baseURL}/f125/compare?${compareQuery({ lapA: a, lapB: b })}&view=spectate`, { waitUntil: "domcontentloaded" });
    await expect(scene(page)).toBeVisible({ timeout: 60_000 });
  }

  async function openWithField(page: Page) {
    await open(page);
    await control(page).selectOption(String(FIELD));
    await expect(fieldState(page)).toHaveAttribute("data-field-added", String(FIELD), { timeout: 30_000 });
    await expect(canvas(page)).toHaveAttribute("data-field-car-count", String(FIELD));
  }

  /** Map scale and offset, from lap A's own dot at two places on its known circle. */
  async function mapFrame(page: Page) {
    const places: { dot: { x: number; y: number }; world: { x: number; z: number } }[] = [];
    for (const share of [0.125, 0.625]) {
      await seek(page, fieldLapShape(lapA.lapNumber).seconds * share);
      const { a, time } = await readDots(page);
      places.push({ dot: a!, world: fieldLapPosition(lapA.lapNumber, time / fieldLapShape(lapA.lapNumber).seconds) });
    }
    const [first, second] = places as [typeof places[0], typeof places[0]];
    const scale = (second.dot.x - first.dot.x) / (second.world.x - first.world.x);
    return { scale, x: first.dot.x - first.world.x * scale, y: first.dot.y - first.world.z * scale };
  }

  async function expectRecordedPositions(page: Page, frame: { scale: number; x: number; y: number }, mode: "time" | "position") {
    const { time, field } = await readDots(page);
    const byId = new Map(laps.map((lap) => [lap.id, lap.lapNumber]));
    const progressA = time / fieldLapShape(lapA.lapNumber).seconds;
    for (const dot of field) {
      const lapNumber = byId.get(dot.id)!;
      const progress = mode === "position" ? progressA : time / fieldLapShape(lapNumber).seconds;
      const world = fieldLapPosition(lapNumber, progress);
      const metres = Math.hypot(dot.x - frame.x - world.x * frame.scale, dot.y - frame.y - world.z * frame.scale) / frame.scale;
      // The fixture's pose and lap clock arrive in separate packets 50 ms apart, about 3 m at its speed.
      expect(metres, `lap ${lapNumber} at ${time}s, ${mode}`).toBeLessThan(10);
    }
    return field;
  }

  /** The canvas keeps the cars of the previous mode until the new ones load; the map shows only loaded ones. */
  async function expectFieldDrawn(page: Page) {
    await expect(canvas(page)).toHaveAttribute("data-field-car-count", String(FIELD));
    await expect.poll(async () => (await readDots(page)).field.length).toBe(FIELD);
  }

  test("X1 U2 X4 draws the fastest 98 laps where they were recorded, by time and by position", async ({ page }) => {
    test.setTimeout(180_000);
    const errors = collectBrowserErrors(page);
    const requests = recordWindowRequests(page);
    const lapRequests: string[] = [];
    page.on("request", (request) => {
      const lapId = /\/api\/laps\/(\d+)\//.exec(new URL(request.url()).pathname)?.[1];
      if (lapId && ![lapA.id, lapB.id].includes(Number(lapId))) lapRequests.push(request.url());
    });
    await openWithField(page);
    expect(requests[0]!.ids).toEqual(expectedField());
    await expect(playback(page)).toHaveAttribute("data-position-lock", "true");
    const frame = await mapFrame(page);
    await expect(async () => { expect(await expectRecordedPositions(page, frame, "position")).toHaveLength(FIELD); }).toPass({ timeout: 10_000 });

    const clock = Number(await playback(page).getAttribute("data-time"));
    await lockSwitch(page).click();
    await expect(playback(page)).toHaveAttribute("data-position-lock", "false");
    expect(Number(await playback(page).getAttribute("data-time"))).toBeCloseTo(clock, 3);
    await expect.poll(() => requests.at(-1)!.axis).toBe("time");
    await expect.poll(async () => (await readDots(page)).field.length).toBe(FIELD);
    await expect(async () => { await expectRecordedPositions(page, frame, "time"); }).toPass({ timeout: 10_000 });

    const lapTimeA = fieldLapShape(lapA.lapNumber).seconds;
    const late = lapTimeA - 0.31;
    await seek(page, late);
    const finished = expectedField().filter((id) => laps.find((lap) => lap.id === id)!.lapTime < late).length;
    expect(finished).toBeGreaterThan(0);
    await expect(canvas(page)).toHaveAttribute("data-field-car-count", String(FIELD - finished));
    await seek(page, 6);
    await expect(canvas(page)).toHaveAttribute("data-field-car-count", String(FIELD));

    await lockSwitch(page).click();
    await expect(async () => { expect(await expectRecordedPositions(page, frame, "position")).toHaveLength(FIELD); }).toPass({ timeout: 10_000 });
    expect(lapRequests).toEqual([]);
    expect(errors.errors).toEqual([]);
  });

  test("X2 plays across window edges without a gap", async ({ page }) => {
    test.setTimeout(120_000);
    const requests = recordWindowRequests(page);
    await openWithField(page);
    await lockSwitch(page).click();
    await expect.poll(() => requests.at(-1)!.axis).toBe("time");
    await seek(page, 0.5);
    await expectFieldDrawn(page);
    requests.length = 0;
    await page.evaluate(() => {
      const samples: FieldSample[] = globalThis.fieldSamples = [];
      const read = () => {
        const visible = [...document.querySelectorAll<SVGCircleElement>("[data-field-lap]")].filter((dot) => dot.style.display !== "none");
        samples.push({
          time: Number(document.querySelector("[data-spectate-playback]")!.getAttribute("data-time")),
          dots: visible.length, first: visible[0]?.getAttribute("cx") ?? null,
        });
        requestAnimationFrame(read);
      };
      requestAnimationFrame(read);
    });
    await page.getByRole("button", { name: "Play replay", exact: true }).click();
    await expect.poll(async () => Number(await playback(page).getAttribute("data-time")), { timeout: 60_000 }).toBeGreaterThan(11);
    await page.getByRole("button", { name: "Pause replay", exact: true }).click();
    const samples = await page.evaluate(() => globalThis.fieldSamples);
    const crossed = samples.filter(({ time }) => time > 0.5 && time < 11);
    expect(Math.min(...crossed.map(({ dots }) => dots))).toBe(FIELD);
    for (const edge of [5, 10]) {
      const near = crossed.filter(({ time }) => Math.abs(time - edge) < 0.5);
      expect(new Set(near.map(({ first }) => first)).size, `cars keep moving across ${edge}s`).toBeGreaterThan(3);
    }
    expect(requests.map(({ start }) => start)).toEqual([5, 10]);
  });

  test("X3 U3 U4 a jump into an unloaded part holds the last frame and loads only the final position", async ({ page }) => {
    test.setTimeout(120_000);
    const requests = recordWindowRequests(page);
    await openWithField(page);
    await lockSwitch(page).click();
    await expect.poll(() => requests.at(-1)!.axis).toBe("time");
    await seek(page, 1);
    await expectFieldDrawn(page);
    const { promise: released, resolve: release } = Promise.withResolvers<void>();
    await page.route(WINDOW_PATH, async (route) => {
      await released;
      await route.continue().catch(() => undefined);
    });
    requests.length = 0;
    let held: FieldDot[] = [];
    try {
      const slider = page.getByRole("slider", { name: "Replay position", exact: true });
      for (const seconds of [6, 11, 6.5, 11.5]) await slider.fill(String(seconds));
      await expect(playback(page)).toHaveAttribute("data-seeking", "false");
      await expect(canvas(page)).toHaveAttribute("data-render-time", /^11\.(49|5)/);
      await expect.poll(() => requests.at(-1)?.start).toBe(10);
      held = (await readDots(page)).field;
      expect(held).toHaveLength(FIELD);
      await expect(canvas(page)).toHaveAttribute("data-field-car-count", String(FIELD));
    } finally {
      release();
    }
    await expect.poll(async () => (await readDots(page)).field[0]?.x).not.toBe(held[0]!.x);
    expect(requests.at(-1)!.start).toBe(10);
  });

  test("U5 a failed window keeps the last frame and Retry loads it", async ({ page }) => {
    test.setTimeout(120_000);
    await openWithField(page);
    await seek(page, 1);
    await expectFieldDrawn(page);
    await page.route(WINDOW_PATH, (route) => route.fulfill({ status: 500, json: { error: "Injected window failure" } }));
    await seek(page, 9);
    await expect(fieldState(page).getByText("More laps could not be loaded", { exact: true })).toBeVisible();
    const held = (await readDots(page)).field;
    expect(held).toHaveLength(FIELD);
    await page.unroute(WINDOW_PATH);
    await fieldState(page).getByRole("button", { name: "Retry", exact: true }).click();
    await expect(fieldState(page).getByText(`${FIELD} added`, { exact: true })).toBeVisible();
    await expect.poll(async () => (await readDots(page)).field[0]?.x).not.toBe(held[0]!.x);
  });

  test("U8 changing lap A rebuilds the field for the new pair", async ({ page }) => {
    test.setTimeout(120_000);
    await openWithField(page);
    const requests = recordWindowRequests(page);
    const fastest = laps.find((lap) => lap.id === expectedField()[0])!;
    await open(page, fastest, lapB);
    await expect(fieldState(page)).toHaveAttribute("data-field-added", String(FIELD), { timeout: 30_000 });
    expect(requests[0]!.ids).toEqual(expectedField(fastest, lapB));
    expect(requests[0]!.ids).not.toContain(fastest.id);
  });

  test("RU5 RU6 stays off by default, works from the keyboard and is remembered", async ({ page }) => {
    test.setTimeout(120_000);
    const requests = recordWindowRequests(page);
    await open(page);
    await expect(control(page)).toHaveValue("off");
    await seek(page, 5);
    expect(requests).toEqual([]);
    await expect(page.locator("[data-field-lap]")).toHaveCount(0);
    await expect(canvas(page)).not.toHaveAttribute("data-field-car-count", /./);
    await control(page).focus();
    await page.keyboard.press("ArrowDown");
    await expect(control(page)).toHaveValue("10");
    await expect(fieldState(page).getByRole("status")).toHaveText("10 added");
    await expect(playback(page)).toHaveAttribute("data-playing", "false");
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(control(page)).toHaveValue("10", { timeout: 60_000 });
    await expect(fieldState(page)).toHaveAttribute("data-field-added", "10", { timeout: 30_000 });
    await control(page).selectOption("off");
    await expect(page.locator("[data-field-lap]")).toHaveCount(0);
    await expect(canvas(page)).not.toHaveAttribute("data-field-car-count", /./);
  });

  test("RU4 98 more cars cost little CPU per drawn frame", async ({ page }) => {
    test.setTimeout(180_000);
    await open(page);
    const instrument = () => {
      const state = globalThis.fieldFrameCost = { busy: 0 };
      if (!("requestAnimationFrame" in globalThis)) return;
      const request = globalThis.requestAnimationFrame.bind(globalThis);
      globalThis.requestAnimationFrame = (callback) => request((now) => {
        const started = performance.now();
        callback(now);
        state.busy += performance.now() - started;
      });
    };
    const readBusy = () => globalThis.fieldFrameCost.busy;
    await page.evaluate(instrument);
    for (const worker of page.workers()) await worker.evaluate(instrument);
    const measure = async () => {
      const total = async () => {
        const costs = await Promise.all([page.evaluate(readBusy), ...page.workers().map((worker) => worker.evaluate(readBusy))]);
        return { busy: costs.reduce((sum, cost) => sum + cost, 0), frames: Number(await canvas(page).getAttribute("data-render-count")) };
      };
      await seek(page, 0.5);
      await page.getByRole("button", { name: "Play replay", exact: true }).click();
      const start = await total();
      await expect.poll(async () => Number(await playback(page).getAttribute("data-time")), { timeout: 60_000 }).toBeGreaterThan(8);
      const end = await total();
      await page.getByRole("button", { name: "Pause replay", exact: true }).click();
      expect(end.frames).toBeGreaterThan(start.frames);
      return (end.busy - start.busy) / (end.frames - start.frames);
    };
    const without = await measure();
    await control(page).selectOption(String(FIELD));
    await expect(canvas(page)).toHaveAttribute("data-field-car-count", String(FIELD), { timeout: 30_000 });
    const added = await measure() - without;
    test.info().annotations.push({ type: "frame cost", description: `${without.toFixed(2)} ms without, ${added.toFixed(2)} ms added` });
    expect(added).toBeLessThan(MAX_ADDED_FRAME_MS);
  });

  test("X5 U6 a deleted and a damaged lap are counted while the others play", async ({ page }) => {
    test.setTimeout(120_000);
    const { promise: firstList, resolve: keepList } = Promise.withResolvers<string>();
    let listed = false;
    // Keeps the page's lap list as it was before the deletion, so the deleted lap is still asked for.
    await page.route((url) => url.pathname === "/api/laps", async (route) => {
      if (listed) {
        await route.fulfill({ contentType: "application/json", body: await firstList });
        return;
      }
      listed = true;
      const response = await route.fetch();
      keepList(await response.text());
      await route.fulfill({ response });
    });
    await openWithField(page);
    await seek(page, 1);
    const [deleted, damaged] = expectedField().slice(10, 12) as [number, number];
    await damageLapFile(server, damaged);
    expect((await api.delete(`/api/laps/${deleted}`)).ok()).toBe(true);
    await seek(page, 9);
    await expect(fieldState(page)).toHaveAttribute("data-field-unavailable", "2");
    await expect(fieldState(page).getByRole("status")).toContainText("2 could not be loaded");
    await expect(fieldState(page)).toHaveAttribute("data-field-added", String(FIELD - 2));
    await expect(canvas(page)).toHaveAttribute("data-field-car-count", String(FIELD - 2));
    await page.getByRole("button", { name: "Play replay", exact: true }).click();
    await expect.poll(async () => Number(await playback(page).getAttribute("data-time")), { timeout: 30_000 }).toBeGreaterThan(9.5);
    await expect(canvas(page)).toHaveAttribute("data-field-car-count", String(FIELD - 2));
  });
});

test("U1 adds every comparable lap when there are fewer than chosen", async ({ page, request }) => {
  test.setTimeout(90_000);
  const pair = await getDistinctPair(request, "fm-2023");
  const response = await request.get("/api/laps?gameId=fm-2023");
  const others = (await response.json() as SeededLapMeta[]).filter((lap) => lap.id !== pair.lapA.id && lap.id !== pair.lapB.id
    && lap.isValid && lap.lapTime > 0 && lap.trackId === pair.lapA.trackId && lap.carId === pair.lapA.carId && lap.processing.state === "ready");
  await page.goto(`/fm23/compare?${compareQuery(pair)}&view=spectate`, { waitUntil: "domcontentloaded" });
  await expect(scene(page)).toBeVisible({ timeout: 60_000 });
  await control(page).selectOption("98");
  await expect(fieldState(page)).toHaveAttribute("data-field-added", String(others.length), { timeout: 30_000 });
  await expect(page.locator("[data-field-lap]")).toHaveCount(others.length);
});

test("U7 a game without car positions disables the control and says why", async ({ page, request }) => {
  test.setTimeout(90_000);
  const pair = await getDistinctPair(request, "iracing");
  await page.goto(`/iracing/compare?${compareQuery(pair)}&view=spectate`, { waitUntil: "domcontentloaded" });
  await expect(control(page)).toBeDisabled({ timeout: 60_000 });
  await expect(control(page)).toHaveAccessibleDescription("This game does not record car positions");
});
