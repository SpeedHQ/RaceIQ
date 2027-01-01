import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { createSourceUpgradeHarness } from "../../support/upgrade/source-release";

/** The action was renamed between releases. */
const ORGANIZE = /^Organize (recordings|files)$/;

/** Dialogs that wait for an answer. The lap classification notice opens in a corner whenever its background check ends. */
function requiredDialogs(page: Page) {
  return page.getByRole("dialog").filter({ hasNot: page.getByRole("heading", { name: "Historical lap classification", exact: true }) });
}

async function upgradeStep<T>(name: string, action: () => Promise<T>): Promise<T> {
  console.log(`[upgrade] START ${name}`);
  const result = await test.step(name, action);
  console.log(`[upgrade] DONE ${name}`);
  return result;
}

async function completeAccessSetup(page: Page, request: APIRequestContext, baseURL: string, apiURL: string, previousRelease = false) {
  const response = await request.get(`${apiURL}/api/auth/status`);
  // The published pre-auth release has no access-setup endpoint.
  if (previousRelease && response.status() === 404) return;
  expect(response.ok(), "dashboard access status").toBe(true);
  const status = await response.json() as { pending: boolean; setupDue?: boolean };
  if (!status.pending) return;

  await page.goto(baseURL, { waitUntil: "domcontentloaded" });
  if (status.setupDue) await page.getByRole("button", { name: "Get Started", exact: true }).click();
  const protection = page.getByRole("group", { name: "Password protection", exact: true });
  await expect(protection, "existing installation opens upgrade access setup").toBeVisible();
  await protection.getByRole("button", { name: "Continue without a password", exact: true }).click();
  const accepted = page.waitForResponse((result) => result.url().endsWith("/api/auth/setup") && result.request().method() === "POST");
  await page.getByRole("button", { name: "Next", exact: true }).click();
  expect((await accepted).ok(), "access setup succeeds through the UI").toBe(true);
  await expect.poll(async () => {
    const current = await request.get(`${apiURL}/api/auth/status`);
    expect(current.ok()).toBe(true);
    return (await current.json() as { pending: boolean }).pending;
  }).toBe(false);
}

async function completeOnboarding(page: Page, request: APIRequestContext, baseURL: string, apiURL: string) {
  const completed = async () => {
    const response = await request.get(`${apiURL}/api/settings`);
    expect(response.ok(), "released settings are readable").toBe(true);
    return (await response.json() as { onboardingComplete: boolean }).onboardingComplete;
  };
  // The released seed command normally marks the existing user's setup complete.
  if (await completed()) return;
  await page.goto(`${baseURL}/onboarding?welcome=true`, { waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: "Get Started", exact: true }).click();
  for (let step = 0; step < 14 && !await completed(); step++) {
    const before = await page.locator("body").innerText();
    await page.getByRole("button", { name: /^(Next|Finish)$/ }).first().click();
    await expect.poll(async () => await completed() || (await page.locator("body").innerText()) !== before).toBe(true);
  }
  expect(await completed(), "released onboarding is complete before updating").toBe(true);
}

/** A major version shows setup again to an existing driver; it stays locked until old recordings are organized. */
async function completeDueSetup(page: Page, request: APIRequestContext, baseURL: string, apiURL: string): Promise<boolean> {
  const isDue = async () => (await (await request.get(`${apiURL}/api/auth/status`)).json() as { setupDue: boolean }).setupDue;
  if (!await isDue()) return false;
  await page.goto(baseURL, { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("heading", { name: "Welcome to RaceIQ 1.0" }), "the existing driver reads why setup is shown").toBeVisible();
  const { fileCount } = await (await request.get(`${apiURL}/api/storage/layout-migration`)).json() as { fileCount: number };
  if (fileCount > 0) {
    await page.getByRole("button", { name: ORGANIZE }).click();
    await page.getByRole("dialog").getByRole("button", { name: ORGANIZE }).click();
  }
  const title = page.getByRole("heading", { level: 1 });
  for (let step = 0; step < 14 && await isDue(); step++) {
    const button = page.getByRole("button", { name: /^(Get Started|Next|Skip for now|Finish)$/ });
    await expect(button).toBeEnabled({ timeout: 5 * 60_000 });
    const before = await title.getAttribute("aria-label") ?? await title.innerText();
    await button.click();
    await expect.poll(async () => !await isDue() || (await title.getAttribute("aria-label") ?? await title.innerText()) !== before).toBe(true);
  }
  expect(await isDue(), "setup is finished once").toBe(false);
  await expect(page).not.toHaveURL(/\/onboarding/);
  return fileCount > 0;
}

async function assertSplitSeedReady(request: APIRequestContext, apiURL: string) {
  const response = await request.get(`${apiURL}/api/storage/split-migration`);
  expect(response.ok(), "split migration status is readable").toBe(true);
  expect(await response.json(), "seeded recordings already use per-lap storage").toMatchObject({
    sessionCount: 0,
    progress: { status: "idle", failed: 0 },
  });
}

async function completeOrganization(page: Page, request: APIRequestContext, baseURL: string, apiURL: string, options: { previousRelease?: boolean; requirePending?: boolean } = {}) {
  const response = await request.get(`${apiURL}/api/storage/layout-migration`);
  if (options.previousRelease && response.status() === 404) return false;
  expect(response.ok(), "new version exposes recording migration status").toBe(true);
  const initial = await response.json() as { fileCount: number; progress: { status: string } };
  await page.goto(baseURL, { waitUntil: "domcontentloaded" });
  if (options.requirePending) {
    expect(initial.fileCount, "old release lacked organization, so its recordings require the new popup").toBeGreaterThan(0);
  }
  if (initial.fileCount === 0) {
    expect(["idle", "success"]).toContain(initial.progress.status);
    await expect(requiredDialogs(page), "no recording migration is pending").toHaveCount(0);
    return true;
  }

  const dialog = page.getByRole("dialog", { name: "Organize your recordings", exact: true });
  await expect(dialog, "new version prompts for recording migration").toBeVisible({ timeout: 60_000 });
  const accepted = page.waitForResponse((result) => result.url().endsWith("/api/storage/layout-migration") && result.request().method() === "POST");
  await dialog.getByRole("button", { name: ORGANIZE }).click();
  expect((await accepted).status(), "migration consent is accepted").toBe(202);
  await expect.poll(async () => {
    const current = await request.get(`${apiURL}/api/storage/layout-migration`);
    expect(current.ok()).toBe(true);
    const status = await current.json() as { fileCount: number; progress: { status: string; failed: number } };
    return status.fileCount === 0 && status.progress.status === "success" && status.progress.failed === 0;
  }, { timeout: 5 * 60_000 }).toBe(true);
  const success = page.getByRole("dialog", { name: "Recordings organized", exact: true });
  await expect(success, "new migration shows success").toBeVisible();
  await success.getByRole("button", { name: "Close", exact: true }).click();
  await expect(requiredDialogs(page), "upgrade dialogs are complete").toHaveCount(0);
  return true;
}

test("released data upgrades through the required popup dialogs", async ({ page, request }) => {
  const harness = await createSourceUpgradeHarness();
  try {
    await upgradeStep("Check out latest published release", () => harness.checkoutPrevious());
    await upgradeStep("Prepare and verify all released split fixtures", () => harness.preparePreviousSeed());
    await upgradeStep("Seed the released installation from verified split fixtures", () => harness.seedPrevious());
    await upgradeStep("Start released application", () => harness.start());
    const previouslyOrganized = await upgradeStep("Complete all released-version setup and migration dialogs", async () => {
      await completeAccessSetup(page, request, harness.baseURL, harness.apiURL, true);
      await completeOnboarding(page, request, harness.baseURL, harness.apiURL);
      await assertSplitSeedReady(request, harness.apiURL);
      const organized = await completeOrganization(page, request, harness.baseURL, harness.apiURL, { previousRelease: true });
      await expect(requiredDialogs(page), "all released-version dialogs are complete before updating").toHaveCount(0);
      return organized;
    });
    const games = ["fm-2023", "f1-2025", "acc", "ac-evo", "iracing", "lmu", "ams2"];
    const existingIDsByGame = new Map<string, number[]>();
    for (const game of games) {
      const before = await request.get(`${harness.apiURL}/api/sessions?gameId=${game}`);
      expect(before.ok(), `${game} released sessions are readable`).toBe(true);
      const ids = (await before.json() as Array<{ id: number }>).map((session) => session.id).sort((a, b) => a - b);
      expect(ids.length, `${game} baseline contains seeded sessions`).toBeGreaterThan(0);
      existingIDsByGame.set(game, ids);
      console.log(`[upgrade] ${game} baseline contains ${ids.length} sessions`);
    }

    await page.goto("about:blank");
    await harness.stop();
    await upgradeStep("Check out latest origin/main and install dependencies", () => harness.checkoutMain());
    await upgradeStep("Start main against released database and run migrations", () => harness.start());
    await upgradeStep("Complete upgrade setup and recording migration dialogs", async () => {
      await completeAccessSetup(page, request, harness.baseURL, harness.apiURL);
      await assertSplitSeedReady(request, harness.apiURL);
      const organizedInSetup = await completeDueSetup(page, request, harness.baseURL, harness.apiURL);
      await completeOrganization(page, request, harness.baseURL, harness.apiURL, { requirePending: !previouslyOrganized && !organizedInSetup });
    });
    await upgradeStep("Wait for main startup reconciliation", async () => {
      // No public startup-status endpoint exists; use the worker's terminal readiness/error signal.
      const terminal = /\[StartupWorker\].*(?:Starting dashboard processor|failed:)/;
      await expect.poll(() => terminal.test(harness.logs()), {
        message: "startup reconciliation finishes before declaring upgrade successful",
        timeout: 5 * 60_000,
      }).toBe(true);
      expect(harness.logs(), "all startup reconciliation stages succeed").toContain("[StartupWorker] Starting dashboard processor");
      expect(harness.logs(), "startup worker reports no failed stage").not.toMatch(/\[StartupWorker\].*failed:/);
    });
    await upgradeStep("Verify upgraded application and preserved sessions", async () => {
      await expect(page.getByRole("link", { name: "Home", exact: true }), "upgraded app is usable after closing dialogs").toBeVisible();
      for (const [game, existingIDs] of existingIDsByGame) {
        const after = await request.get(`${harness.apiURL}/api/sessions?gameId=${game}`);
        expect(after.ok(), `${game} upgraded sessions are readable`).toBe(true);
        expect((await after.json() as Array<{ id: number }>).map((session) => session.id).sort((a, b) => a - b), `${game} session IDs survive upgrade`).toEqual(existingIDs);
        console.log(`[upgrade] ${game} preserved ${existingIDs.length} sessions`);
      }
    });
  } finally {
    await harness.dispose();
  }
});
