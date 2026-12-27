import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import type { SeededLapMeta } from "@raceiq/e2e-support/compare/helpers";
import { IsolatedServer } from "@raceiq/e2e-support/server/isolated-server";
import type { ReplayPartsResponse } from "@raceiq/lap-replay-contracts";
import { recordFieldLaps } from "../../support/replay-field-session";

const LAP_SECONDS = 45;
const PART_URL = /\/api\/laps\/\d+\/replay-parts\/\d+\?/;
const COMPLETE = { timeout: 60_000 };

const playback = (page: Page) => page.locator("[data-spectate-playback]");
const slider = (page: Page) => page.getByRole("slider", { name: "Replay position", exact: true });
const time = async (page: Page) => Number(await playback(page).getAttribute("data-time"));

/** Delays or fails real responses; nothing is made up. */
async function controlParts(page: Page, isHeld: (index: number) => boolean) {
  const requested: number[] = [];
  const gates = new Map<number, PromiseWithResolvers<void>>();
  const failing = new Set<number>();
  let open = false;
  const gate = (index: number) => {
    const known = gates.get(index);
    if (known) return known;
    const created = Promise.withResolvers<void>();
    gates.set(index, created);
    return created;
  };
  await page.route(PART_URL, async (route) => {
    const index = Number(/replay-parts\/(\d+)/.exec(route.request().url())![1]);
    requested.push(index);
    if (failing.has(index)) return await route.abort("failed");
    if (!open && isHeld(index)) await gate(index).promise;
    // The page may have dropped the request while it was held.
    await route.continue().catch(() => undefined);
  });
  return {
    requested,
    failing,
    release: (index: number) => gate(index).resolve(),
    releaseAll: () => {
      open = true;
      for (const { resolve } of gates.values()) resolve();
    },
  };
}

test.describe("Replay that loads in parts", () => {
  test.describe.configure({ mode: "serial" });
  let dataDir: string;
  let server: IsolatedServer;
  let api: APIRequestContext;
  let laps: SeededLapMeta[];
  let list: ReplayPartsResponse;

  test.beforeAll(async ({ playwright }, testInfo) => {
    testInfo.setTimeout(600_000);
    dataDir = await mkdtemp(join(tmpdir(), "raceiq-test-data-progressive-replay-"));
    server = await IsolatedServer.start(dataDir);
    api = await playwright.request.newContext({ baseURL: server.apiURL });
    laps = await recordFieldLaps(server, api, 3, LAP_SECONDS);
    const response = await api.get(`/api/laps/${laps[0]!.id}/replay-parts`, { headers: { "X-Game-Id": "f1-2025" } });
    expect(response.ok(), await response.text()).toBe(true);
    list = await response.json() as ReplayPartsResponse;
    expect(list.parts.length, "the recorded lap needs several parts").toBeGreaterThanOrEqual(5);
  });
  test.afterAll(async () => {
    await api?.dispose();
    await server?.stop();
    if (dataDir) await rm(dataDir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  });

  async function open(page: Page, lap = laps[0]!) {
    await page.goto(`${server.baseURL}/f125/sessions/${lap.sessionId}/replay/${lap.id}`, { waitUntil: "domcontentloaded" });
    await expect(playback(page)).toBeVisible({ timeout: 60_000 });
  }

  async function forgetSlices(lapId: number) {
    await server.databaseStatement("DELETE FROM lap_slice_indexes WHERE lap_id = ?", [lapId], true);
  }

  async function openPanel(page: Page, id: string) {
    const toggle = page.locator(`[data-panel-toggle="${id}"]`);
    if (await toggle.getAttribute("aria-expanded") !== "true") await toggle.click();
    return page.locator(`#${id}`);
  }

  async function pageState(page: Page) {
    const data = await openPanel(page, "replay-data-panel");
    const segments = await openPanel(page, "replay-segments-panel");
    await slider(page).fill(String(LAP_SECONDS / 2));
    return {
      reading: await playback(page).evaluate((element) => ["data-time", "data-duration", "data-a-time", "data-a-distance"].map((name) => element.getAttribute(name))),
      packet: await data.locator("[data-packet-number]").evaluate((element) => [element.getAttribute("data-packet-number"), element.getAttribute("data-packet-count")]),
      data: await data.innerText(),
      segments: await segments.innerText(),
      map: await page.locator("[data-spectate-overview] polyline[data-focus-lap]").evaluateAll((lines) => lines.map((line) => line.getAttribute("points"))),
    };
  }

  test("S1: is usable with only the part under the cursor", async ({ page }) => {
    const parts = await controlParts(page, (index) => index > 0);
    await open(page);
    await expect(playback(page)).toHaveAttribute("data-lap-complete", "false");
    await expect(playback(page)).toHaveAttribute("data-waiting", "false");
    await expect((await openPanel(page, "replay-data-panel")).locator("[data-packet-number]")).toHaveAttribute("data-packet-number", /^[1-9]/);
    await expect((await openPanel(page, "replay-segments-panel")).getByText("Available once the whole lap has loaded.", { exact: true })).toBeVisible();
    await expect(page.locator('[data-spectate-scene][data-scene-ready="true"]')).toBeVisible({ timeout: 60_000 });
    await page.getByRole("button", { name: "Play replay", exact: true }).click();
    await expect.poll(() => time(page)).toBeGreaterThan(0.2);
    await page.getByRole("button", { name: "Pause replay", exact: true }).click();
    parts.releaseAll();
    await expect(playback(page)).toHaveAttribute("data-lap-complete", "true", COMPLETE);
    await expect(page.getByRole("status").filter({ hasText: "The whole lap is loaded." })).toHaveCount(1);
  });

  test("S2: waits at the edge of what is loaded and goes on by itself", async ({ page }) => {
    const parts = await controlParts(page, (index) => index > 0);
    await open(page);
    const edge = list.parts[1]!.startSeconds;
    await slider(page).fill(String(edge - 0.5));
    await page.getByRole("button", { name: "Play replay", exact: true }).click();
    await expect(playback(page)).toHaveAttribute("data-waiting", "true");
    await expect(playback(page)).toHaveAttribute("data-playing", "true");
    const stopped = await time(page);
    expect(stopped).toBeLessThanOrEqual(edge);
    await page.evaluate(() => {
      const element = document.querySelector("[data-spectate-playback]")!;
      const seen: number[] = [];
      new MutationObserver(() => seen.push(Number(element.getAttribute("data-time")))).observe(element, { attributes: true, attributeFilter: ["data-time"] });
      Object.assign(window, { seenTimes: seen });
    });
    parts.release(1);
    await expect.poll(() => time(page), { timeout: 30_000 }).toBeGreaterThan(edge + 0.3);
    const firstSeen = await page.evaluate(() => (window as unknown as { seenTimes: number[] }).seenTimes[0]!);
    expect(firstSeen - stopped).toBeLessThan(0.5);

    const nextEdge = list.parts[2]!.startSeconds;
    await slider(page).fill(String(nextEdge - 0.3));
    await expect(playback(page)).toHaveAttribute("data-waiting", "true");
    await page.getByRole("button", { name: "Pause replay", exact: true }).click();
    const paused = await time(page);
    parts.releaseAll();
    await expect(playback(page)).toHaveAttribute("data-lap-complete", "true", COMPLETE);
    await expect(playback(page)).toHaveAttribute("data-playing", "false");
    expect(await time(page)).toBe(paused);
  });

  test("S3: loads the last position of several fast jumps first", async ({ page }) => {
    const parts = await controlParts(page, (index) => index > 0);
    await open(page);
    const last = list.parts.length - 1;
    const middle = (index: number) => (list.parts[index]!.startSeconds + list.parts[index]!.endSeconds) / 2;
    await expect.poll(() => parts.requested.length).toBeGreaterThanOrEqual(3);
    await slider(page).fill(String(middle(last - 1)));
    await slider(page).fill(String(middle(1)));
    const before = parts.requested.length;
    await slider(page).fill(String(middle(last)));
    await expect.poll(() => parts.requested.slice(before).includes(last)).toBe(true);
    await expect(playback(page)).toHaveAttribute("data-waiting", "true");
    parts.release(last);
    await expect(playback(page)).toHaveAttribute("data-waiting", "false", COMPLETE);
    await expect(playback(page)).toHaveAttribute("data-lap-complete", "false");
    expect(await time(page)).toBeCloseTo(middle(last), 2);
    parts.releaseAll();
    await expect(playback(page)).toHaveAttribute("data-lap-complete", "true", COMPLETE);
  });

  test("S4: a part that fails leaves the rest usable and loads again on Retry", async ({ page }) => {
    const parts = await controlParts(page, () => false);
    parts.failing.add(2);
    await open(page);
    const failure = playback(page).getByRole("alert");
    await expect(failure).toContainText("Could not load", COMPLETE);
    await expect.poll(async () => (await playback(page).getAttribute("data-loaded"))!.split(" ").length, COMPLETE).toBe(2);
    await slider(page).fill(String(list.parts[3]!.startSeconds + 1));
    await expect(playback(page)).toHaveAttribute("data-waiting", "false");
    await expect(playback(page)).not.toHaveAttribute("data-a-time", "");
    parts.failing.clear();
    await failure.getByRole("button", { name: "Retry", exact: true }).click();
    await expect(playback(page)).toHaveAttribute("data-lap-complete", "true", COMPLETE);
    await expect(failure).toHaveCount(0);
  });

  test("S5: recovers at the same position when the recording changes while it loads", async ({ page }) => {
    const lap = laps[1]!;
    const parts = await controlParts(page, (index) => index > 0);
    await open(page, lap);
    const position = LAP_SECONDS / 2;
    await slider(page).fill(String(position));
    await forgetSlices(lap.id);
    parts.releaseAll();
    await expect(playback(page)).toHaveAttribute("data-lap-complete", "true", COMPLETE);
    expect(await time(page)).toBeCloseTo(position, 2);
    await expect(playback(page)).toHaveAttribute("data-waiting", "false");
  });

  test("S6 and S7: a lap without slices loads whole and shows what the loaded parts showed", async ({ page }) => {
    const lap = laps[2]!;
    await open(page, lap);
    await expect(playback(page)).toHaveAttribute("data-lap-complete", "true", COMPLETE);
    const inParts = await pageState(page);
    await forgetSlices(lap.id);
    const response = await api.get(`/api/laps/${lap.id}/replay-parts`, { headers: { "X-Game-Id": "f1-2025" } });
    expect((await response.json() as ReplayPartsResponse).parts).toHaveLength(1);
    await open(page, lap);
    await expect(playback(page)).toHaveAttribute("data-lap-complete", "true", COMPLETE);
    expect(await pageState(page)).toEqual(inParts);
  });

  test("S8: a lap deleted while it loads shows that it was not found", async ({ page }) => {
    const lap = laps[0]!;
    const parts = await controlParts(page, (index) => index > 0);
    await open(page, lap);
    const deleted = await api.delete(`/api/laps/${lap.id}`, { headers: { "X-Game-Id": "f1-2025" } });
    expect(deleted.ok(), await deleted.text()).toBe(true);
    parts.releaseAll();
    await expect(page.getByText("Lap not found")).toBeVisible();
    await expect(playback(page)).toHaveCount(0);
  });
});
