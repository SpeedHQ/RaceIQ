import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { expect, test, type APIRequestContext, type BrowserContext, type Page } from "@playwright/test";
import { getSeededLaps, type SeededLapMeta } from "@raceiq/e2e-support/compare/helpers";
import { ingestF1Laps } from "@raceiq/e2e-support/server/f1-laps";
import { IsolatedServer } from "@raceiq/e2e-support/server/isolated-server";
import { collectBrowserErrors } from "@raceiq/e2e-support/support/browser-errors";

// One driver's session, in order, on one server: every scenario uses the laps the first one sent.
test.describe.configure({ mode: "serial" });

let server: IsolatedServer;
let context: BrowserContext;
let api: APIRequestContext;
let page: Page;
let laps: SeededLapMeta[];

test.beforeAll(async ({ browser, playwright, viewport }, testInfo) => {
  // The restart below can come before the background split of the imported recording; the app would then ask about it.
  server = await IsolatedServer.start(testInfo.outputPath("test-data-journey"), { env: { PW_SKIP_STARTUP_SPLIT_MIGRATION: "1" } });
  context = await browser.newContext({ baseURL: server.baseURL, viewport, acceptDownloads: true });
  api = await playwright.request.newContext({ baseURL: server.apiURL });
  page = await context.newPage();
});

test.afterAll(async () => {
  await api?.dispose();
  await context?.close();
  await server?.stop();
});

test("telemetry packets move the live dashboard", async () => {
  await page.goto("/live", { waitUntil: "domcontentloaded" });
  const seen = new Set<string>();
  let watching = true;
  // Three laps take under two seconds, which a busy machine can need to draw the page.
  const driving = ingestF1Laps(server.udpPort, 3, undefined, undefined, undefined, undefined, { keepDriving: () => watching });
  const currentLap = page.getByText("Current", { exact: true }).first().locator("xpath=..");
  try {
    await expect(currentLap).toBeVisible();
    await expect.poll(async () => seen.add(await currentLap.innerText()).size, { intervals: [100] }).toBeGreaterThan(3);
  } finally {
    watching = false;
    await driving;
  }
});

test("completed laps are saved and listed", async () => {
  await expect.poll(async () => (await (await api.get("/api/laps?gameId=f1-2025")).json() as unknown[]).length, { timeout: 30_000 }).toBeGreaterThanOrEqual(3);
  laps = (await getSeededLaps(api, "f1-2025")).sort((a, b) => a.lapNumber - b.lapNumber);
  await page.goto("/f125/sessions", { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("button", { name: "Analyse Session", exact: true }).first()).toBeVisible();
});

test("a saved lap opens in Analyse", async () => {
  await page.goto(`/f125/sessions/${laps[0]!.sessionId}/replay/${laps[1]!.id}`, { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("slider", { name: "Replay position", exact: true })).toBeVisible({ timeout: 30_000 });
});

test("a lap in its session opens in Analyse and returns to the session review", async () => {
  const lap = laps[1]!;
  const search = new URLSearchParams({ track: lap.trackId!, car: lap.carId!, lap: String(lap.id) });
  await page.goto(`/f125/sessions/${lap.sessionId}/analyse?${search}`, { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("slider", { name: "Replay position", exact: true })).toBeVisible({ timeout: 30_000 });
  await page.getByRole("button", { name: "Actions", exact: true }).click();
  await page.getByRole("menuitem", { name: "Analyse Session", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/f125/sessions/${lap.sessionId}/analyse/debrief$`));
  await expect(page.getByTestId("session-debrief")).toBeVisible();
});

test("two saved laps open in Compare", async () => {
  const [lapA, lapB] = [laps[0]!, laps[1]!];
  const query = new URLSearchParams({ track: lapA.trackId, carA: lapA.carId, carB: lapB.carId, lapA: String(lapA.id), lapB: String(lapB.id) });
  await page.goto(`/f125/compare?${query}&view=compare`, { waitUntil: "domcontentloaded" });
  await expect(page.getByTestId("lap-compare-workspace").getByText("Time Delta")).toBeVisible({ timeout: 30_000 });
});

test("a session exports and imports again without duplicating its laps", async () => {
  await page.goto("/f125/sessions", { waitUntil: "domcontentloaded" });
  await page.getByRole("checkbox").first().check();
  const downloading = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export", exact: true }).click();
  const download = await downloading;

  // A session still being recorded refuses imports of its own laps.
  await server.restart();
  await page.goto("/f125/sessions", { waitUntil: "domcontentloaded" });

  await page.getByRole("button", { name: "Import", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Import session data" });
  const choosing = page.waitForEvent("filechooser");
  await dialog.getByRole("button", { name: "Choose file", exact: true }).click();
  await (await choosing).setFiles({ name: download.suggestedFilename(), mimeType: "application/zip", buffer: await readFile(await download.path()) });
  await dialog.getByRole("button", { name: "Import", exact: true }).click();
  await expect(dialog.getByRole("button", { name: "Done", exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(dialog.getByText(`Imported ${laps.length} lap(s).`)).toBeVisible();
  const lapIds = (await getSeededLaps(api, "f1-2025")).map(({ id }) => id).sort((a, b) => a - b);
  expect(lapIds, "own laps are recognised instead of copied").toEqual(laps.map(({ id }) => id).sort((a, b) => a - b));
});

async function openUnitSettings() {
  await page.getByRole("link", { name: "Settings", exact: true }).click();
  // The sidebar stays open over the page while the pointer is on it.
  await page.mouse.move(900, 400);
  await page.getByRole("link", { name: "Units", exact: true }).click();
}

test("settings survive a restart", async () => {
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await openUnitSettings();
  await page.getByRole("button", { name: "Imperial" }).click();
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("button", { name: "Saved" })).toBeVisible();

  await server.restart();
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await openUnitSettings();
  await expect(page.getByRole("button", { name: "Imperial" })).toHaveAttribute("aria-pressed", "true");
});

test("every registered game opens its home page", async () => {
  const games = JSON.parse(execFileSync("bun", [resolve(import.meta.dirname, "../../support/smoke/list-games.ts")], { encoding: "utf8" })) as { displayName: string; routePrefix: string }[];
  expect(games.length).toBeGreaterThan(0);
  const browserErrors = collectBrowserErrors(page);
  for (const game of games) {
    await test.step(game.displayName, async () => {
      await page.goto(`/${game.routePrefix}`, { waitUntil: "domcontentloaded" });
      await expect(page.getByRole("main").getByRole("heading").first()).toBeVisible();
      // Requests that fail after the heading appears must still count.
      await page.waitForLoadState("networkidle");
      await expect(page).toHaveURL(new RegExp(`/${game.routePrefix}(?:$|[/?])`));
      expect(browserErrors.errors, `browser errors on ${game.displayName}`).toEqual([]);
    });
  }
});
