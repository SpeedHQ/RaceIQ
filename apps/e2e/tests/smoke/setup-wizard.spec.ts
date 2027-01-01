import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { startFixtureRelease, type FixtureRelease } from "@raceiq/e2e-support/server/fixture-release";
import { IsolatedServer } from "@raceiq/e2e-support/server/isolated-server";
import { KNOWN_GAME_IDS, type GameId } from "@raceiq/shared/games/ids";

const MAP = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><path d="M0 0H10V10Z"/></svg>';
const LMU_MAP_PATH = "/api/lmu-assets/tracks/spa_2023.track.svg";
const PHONE = { width: 390, height: 844 };
const allExcept = (...shown: GameId[]) => KNOWN_GAME_IDS.filter((id) => !shown.includes(id));

const lmuRelease = (testInfo: TestInfo) => startFixtureRelease(testInfo.outputPath("release"), { lmu: { "tracks/spa_2023.track.svg": MAP } });

async function saveSettings(page: Page, server: IsolatedServer, settings: object) {
  expect((await page.request.put(`${server.apiURL}/api/settings`, { data: settings })).ok(), "settings are saved").toBe(true);
}

async function readJson(page: Page, server: IsolatedServer, path: string) {
  const response = await page.request.get(`${server.apiURL}${path}`);
  expect(response.ok(), path).toBe(true);
  return response.json();
}

/** RaceIQ 1.0 on the data of a driver who finished setup in an older version and plays `shown`. */
async function startReturningDriver(page: Page, testInfo: TestInfo, release: FixtureRelease, ...shown: GameId[]) {
  const server = await IsolatedServer.start(testInfo.outputPath("test-data-setup-wizard"), { onboardingComplete: true, env: { ...release.env, RACEIQ_APP_VERSION: "1.0.0" } });
  await saveSettings(page, server, { hiddenGames: allExcept(...shown) });
  return server;
}

async function openWizard(page: Page, server: IsolatedServer) {
  // The optional 3D demo needs a GPU; the wizard does not.
  await page.route("**/demo-lap.json.gz", (route) => route.fulfill({ json: { frames: [] } }));
  await page.goto(server.baseURL, { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("heading", { name: "Welcome to RaceIQ 1.0" })).toBeVisible({ timeout: 30_000 });
}

/** Continues without changes until `heading` is shown, or to the end of setup. */
async function continueTo(page: Page, heading?: string) {
  const title = page.getByRole("heading", { level: 1 });
  const target = page.getByRole("heading", { level: 1, name: heading, exact: true });
  for (let step = 0; step < 14; step++) {
    if (heading && await target.isVisible()) return;
    const stayOffline = page.getByRole("button", { name: /^Stay offline/ });
    if (await stayOffline.isVisible()) await stayOffline.click();
    const button = page.getByRole("button", { name: /^(Get Started|Continue offline|Next|Skip for now|Finish)$/ });
    const isLast = await button.textContent() === "Finish";
    const before = await title.getAttribute("aria-label") ?? await title.innerText();
    await button.click();
    if (isLast) break;
    await expect(title).not.toHaveAccessibleName(before);
  }
  expect(heading, "setup ended before this step").toBeUndefined();
  await expect(page).not.toHaveURL(/\/onboarding/);
}

async function expectNoWizard(page: Page, server: IsolatedServer) {
  await page.goto(server.baseURL, { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("heading", { level: 1, name: "Home" })).toBeVisible({ timeout: 30_000 });
  await expect(page).not.toHaveURL(/\/onboarding/);
}

test("a driver from an older version goes through setup once and keeps laps and settings", async ({ page }, testInfo) => {
  test.setTimeout(120_000);
  await page.setViewportSize(PHONE);
  const release = await lmuRelease(testInfo);
  const dataDir = testInfo.outputPath("test-data-returning");
  execFileSync("bun", [resolve(import.meta.dirname, "../../support/smoke/create-old-database.ts")], { env: { ...process.env, DATA_DIR: dataDir }, stdio: "inherit" });
  const env: Record<string, string> = { ...release.env, RACEIQ_APP_VERSION: "0.29.0" };
  const server = await IsolatedServer.start(dataDir, { dashboardAccess: "older-release", onboardingComplete: true, env });
  try {
    const access = await page.request.post(`${server.apiURL}/api/auth/setup`, { data: { password: null, exposureConfirmed: true } });
    expect(access.ok()).toBe(true);
    await saveSettings(page, server, { driverName: "Ada", unit: "imperial", temperatureUnit: "F", hiddenGames: allExcept("fm-2023", "lmu") });
    await expectNoWizard(page, server);
    const settingsBefore = await readJson(page, server, "/api/settings");
    const lapsBefore = await readJson(page, server, "/api/laps?gameId=fm-2023");
    expect(lapsBefore).toHaveLength(2);

    env.RACEIQ_APP_VERSION = "1.0.0";
    await server.restart();
    await openWizard(page, server);
    await expect(page.getByText(/laps and settings are kept/)).toBeVisible();
    await continueTo(page, "What's your name?");
    await expect(page.getByLabel("Driver name")).toHaveValue("Ada");
    await continueTo(page, "Which games do you play?");
    await expect(page.getByRole("switch", { checked: true })).toHaveCount(2);
    await expect(page.getByRole("switch", { name: "Le Mans Ultimate" })).toBeChecked();
    await continueTo(page, "Which units do you use?");
    await expect(page.getByRole("button", { name: /^Imperial/ })).toHaveAttribute("aria-pressed", "true");

    await openWizard(page, server);
    await continueTo(page);

    const { gamesChosen, setupVersion, hiddenGames, ...settings } = await readJson(page, server, "/api/settings");
    expect({ gamesChosen, setupVersion }).toEqual({ gamesChosen: true, setupVersion: "1.0.0" });
    expect([...hiddenGames].sort()).toEqual([...settingsBefore.hiddenGames].sort());
    expect(settingsBefore).toMatchObject(settings);
    expect(await readJson(page, server, "/api/laps?gameId=fm-2023")).toEqual(lapsBefore);

    await server.restart();
    await expectNoWizard(page, server);
  } finally {
    await server.stop();
    await release.close();
  }
});

test("setup finishes without a connection, and the maps arrive after a retry", async ({ page }, testInfo) => {
  test.setTimeout(120_000);
  const release = await lmuRelease(testInfo);
  await release.goOffline();
  const server = await startReturningDriver(page, testInfo, release, "lmu");
  try {
    await openWizard(page, server);
    await continueTo(page, "Which units do you use?");
    await expect(page.getByText(/could not be downloaded yet.*RaceIQ tries again/)).toBeVisible({ timeout: 45_000 });
    await expect(page.getByRole("button", { name: "Next", exact: true })).toBeEnabled();
    await continueTo(page);
    await page.goto(`${server.baseURL}/lmu/tracks`, { waitUntil: "domcontentloaded" });
    await expect(page.getByText(/^Track maps and car images for Le Mans Ultimate/)).toBeVisible();

    await release.goOnline();
    await page.goto(`${server.baseURL}/settings/updates`, { waitUntil: "domcontentloaded" });
    await page.getByRole("button", { name: "Check for Updates" }).click();
    await expect(page.getByRole("region", { name: "Track maps and car images" }).getByRole("status")).toHaveText("Le Mans Ultimate: Ready", { timeout: 45_000 });
    expect(await (await page.request.get(`${server.apiURL}${LMU_MAP_PATH}`)).text()).toBe(MAP);
  } finally {
    await server.stop();
    await release.close();
  }
});

test("a game unticked during its download stops, and downloads when it is shown later", async ({ page }, testInfo) => {
  test.setTimeout(120_000);
  const release = await lmuRelease(testInfo);
  const finishDownload = release.hold("lmu");
  const server = await startReturningDriver(page, testInfo, release, "lmu");
  try {
    await openWizard(page, server);
    await continueTo(page, "Choose your steering wheel");
    const progress = page.getByText(/^Downloading track maps and car images/);
    await expect(progress).toBeVisible();
    await expect.poll(() => release.requests.length).toBe(1);

    await page.getByRole("button", { name: "Back", exact: true }).click();
    await page.getByRole("switch", { name: "Le Mans Ultimate" }).click();
    await expect(page.getByText(/^No game chosen/)).toBeVisible();
    await continueTo(page, "Choose your steering wheel");
    await expect.poll(() => release.closedEarly.length, "the download stops").toBe(1);
    await expect(progress).toHaveCount(0);
    finishDownload();
    await continueTo(page);
    expect((await page.request.get(`${server.apiURL}${LMU_MAP_PATH}`)).ok(), "nothing was installed").toBe(false);
    expect(release.requests).toHaveLength(1);

    await page.goto(`${server.baseURL}/settings/games`, { waitUntil: "domcontentloaded" });
    await page.getByRole("tab", { name: "LMU" }).click();
    await page.getByRole("switch", { name: "Le Mans Ultimate", exact: true }).click();
    await expect.poll(async () => (await page.request.get(`${server.apiURL}${LMU_MAP_PATH}`)).ok(), { timeout: 30_000 }).toBe(true);
    expect(release.requests).toHaveLength(2);
  } finally {
    finishDownload();
    await server.stop();
    await release.close();
  }
});

test("two browsers get the wizard, and neither after one of them finishes", async ({ page, browser }, testInfo) => {
  test.setTimeout(120_000);
  const release = await lmuRelease(testInfo);
  const server = await startReturningDriver(page, testInfo, release);
  const phone = await browser.newContext({ viewport: PHONE });
  try {
    const phonePage = await phone.newPage();
    await openWizard(page, server);
    await openWizard(phonePage, server);
    await continueTo(page);
    for (const shown of [page, phonePage]) {
      await shown.reload({ waitUntil: "domcontentloaded" });
      await expect(shown.getByRole("heading", { level: 1, name: "Home" })).toBeVisible({ timeout: 30_000 });
      await expect(shown).not.toHaveURL(/\/onboarding/);
    }
    expect(release.requests, "nothing downloads without a chosen game").toEqual([]);
  } finally {
    await phone.close();
    await server.stop();
    await release.close();
  }
});
