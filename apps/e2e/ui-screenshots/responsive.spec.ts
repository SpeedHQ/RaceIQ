import { type APIRequestContext, expect, type Locator, type Page, test } from "@playwright/test";
import { compareQuery, getDistinctPair } from "@raceiq/e2e-support/compare/interaction-helpers";
import { mockLiveScreenshotTelemetry } from "@raceiq/e2e-support/support/responsive/live-screenshot";
import { RESPONSIVE_INTERACTION_CASES, RESPONSIVE_PAGES, RESPONSIVE_VIEWPORTS, type SessionView } from "@raceiq/e2e-support/support/responsive/cases";
import { getSeededLapMeta } from "@raceiq/e2e-support/support/seeded/laps";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
// Responsive screenshot tests.
//
// Runs against seeded webServer with isolated DATA_DIR. Screenshot workflows
// load committed demo fixtures and every route case is eligible.
//
// Inventory covers representative high-risk screens at phone, tablet boundary,
// and desktop widths. Structural route reachability and extra breakpoint edges
// remain in workspaces.spec.ts so screenshot count stays bounded.
//
// Output: apps/e2e/screenshots/mobile/<viewport>/<page>.png (gitignored).

const SCREENSHOT_DIR = process.env.RACEIQ_SCREENSHOT_DIR ?? "./screenshots/mobile";
// CI captures the base revision with these tests; features new to this branch are absent there.
const BASELINE_CAPTURE = process.env.RACEIQ_SCREENSHOT_BASELINE === "1";
const RACING_LINE_TIMEOUT = 90_000;
const ACC_BRANDS_HATCH_TRACK_ID = "2";

async function accBrandsHatchLap(request: APIRequestContext): Promise<LapMeta> {
  const response = await request.get("/api/laps?gameId=acc");
  expect(response.ok(), "ACC laps response").toBe(true);
  const laps = (await response.json()) as LapMeta[];
  const lap = laps.find((candidate) => String(candidate.trackId) === ACC_BRANDS_HATCH_TRACK_ID && candidate.isValid && candidate.lapTime > 10);
  if (!lap) throw new Error(`Missing valid seeded ACC Brands Hatch lap (trackId ${ACC_BRANDS_HATCH_TRACK_ID})`);
  return lap;
}

async function expectBranchFeature(locator: Locator) {
  if (BASELINE_CAPTURE) {
    const present = await locator.waitFor({ state: "visible", timeout: 30_000 }).then(() => true, () => false);
    test.skip(!present, "Feature absent on base revision");
  }
  await expect(locator).toBeVisible({ timeout: 30_000 });
}

async function openReplayRacingLine(page: Page, tab: "corners" | "grip") {
  const personalLine = page.locator("[data-racing-line-mode]");
  await expectBranchFeature(personalLine);
  for (let step = 0; step < 4 && (await personalLine.getAttribute("data-racing-line-mode")) !== "personal"; step++) await personalLine.click();
  await expect(personalLine).toHaveAttribute("data-racing-line-mode", "personal");
  const toggle = page.locator('[data-panel-toggle="replay-racing-line-panel"]');
  if ((await toggle.getAttribute("aria-pressed")) !== "true") await toggle.click();
  const panel = page.locator("#replay-racing-line-panel");
  await expect(panel.getByTestId("racing-line-panel")).toBeVisible();
  if (tab === "grip") {
    await panel.getByRole("tab").nth(1).click();
    await expect(panel.getByTestId("grip-envelope")).toBeVisible({ timeout: RACING_LINE_TIMEOUT });
  } else {
    await expect(panel.getByTestId("corner-targets")).toBeVisible({ timeout: RACING_LINE_TIMEOUT });
  }
  await panel.scrollIntoViewIfNeeded();
}

async function closeClassificationNotice(page: Page) {
  const notice = page.getByRole("dialog").filter({ has: page.getByRole("heading", { name: "Historical lap classification" }) });
  if (await notice.isVisible()) await notice.getByRole("button", { name: "Close" }).click();
}

async function waitForSessionView(page: Page, view: SessionView) {
  const workspace = page.locator("[data-responsive-workspace]");
  if (view === "Debrief") {
    await expectBranchFeature(workspace.getByTestId("session-debrief"));
    await expect(workspace.getByTestId("debrief-track-map")).toBeVisible({ timeout: 30_000 });
  } else {
    await expectBranchFeature(workspace.getByRole("navigation", { name: "Analyse", exact: true }).locator('a[aria-current="page"]').filter({ hasText: view === "Track" ? "Analyse" : view }));
    if (view === "Track") {
      await expect(workspace.locator("[data-track-telemetry-lane] .u-over").first()).toBeVisible({ timeout: 30_000 });
    } else if (view === "Coaching") {
      await expect(workspace.getByTestId("racing-line-trend-corner").first()).toBeVisible({ timeout: RACING_LINE_TIMEOUT });
    } else if (view === "Time loss") {
      await expect(workspace.getByTestId("time-loss-map")).toBeVisible({ timeout: 30_000 });
    }
  }
  await page.waitForLoadState("networkidle");
  await expect(workspace.getByText(/^Loading/)).toHaveCount(0, { timeout: 30_000 });
  await closeClassificationNotice(page);
}

// The workspace scrolls internally, so a full-page capture would stop at the fold.
async function fitViewportToWorkspace(page: Page, viewport: { width: number; height: number }) {
  const overflow = await page.locator("[data-responsive-workspace]").evaluate((element) => element.scrollHeight - element.clientHeight);
  if (overflow > 0) await page.setViewportSize({ width: viewport.width, height: viewport.height + overflow });
}

async function dismissTransientNotification(page: Page) {
  await page.addStyleTag({
    content: [
      '[role="status"]:has(button),',
      'div.fixed.bottom-4.right-4.z-50 { display: none !important; pointer-events: none !important; }',
    ].join(""),
  });
}

async function waitForScreenshotData(page: Page, name: string) {
  const workspace = page.locator("[data-responsive-workspace]");
  if (name === "fm23-setups") {
    await expect(workspace.getByRole("row", { name: /Road America Circuit/ })).toBeVisible();
  } else if (name === "fm23-driver") {
    // Base revisions before the 90-day overview show "General movement" instead.
    await expect(workspace.getByText("Pace trend", { exact: true }).or(workspace.getByText("General movement", { exact: true }))).toBeVisible();
  } else if (name === "fm23-sessions") {
    await expect(workspace.getByRole("button", { name: "Analyse Session", exact: true }).first()).toBeVisible();
  } else if (name === "fm23-chats") {
    await expect(workspace.getByTestId(/^chat-row-/).first()).toBeVisible();
  } else if (name.endsWith("-seeded-laps")) {
    await expect(workspace.getByTestId(/^track-lap-\d+$/).first()).toBeVisible();
  } else if (name === "f125-track-guide") {
    await workspace.getByRole("button", { name: /^overtake\.gg Text/ }).click();
    await expect(workspace.getByText("Sector 1", { exact: true })).toBeVisible();
  } else if (name === "f125-track-setups") {
    await expect(workspace.getByText("SimRacingSetup", { exact: true }).first()).toBeVisible();
  } else if (name === "iracing-track-detail") {
    await expect(workspace.getByRole("listitem").filter({ hasText: "Canada Corner" }).first()).toBeVisible();
  } else if (name === "f125-cars") {
    // Base revisions before the logbook page list teams in "[data-team-brand]" cards.
    await expect(workspace.getByTestId("logbook-shelves").or(workspace.locator("[data-team-brand]").first())).toBeVisible();
    const images = workspace.locator("img");
    await images.evaluateAll(async (elements) => {
      await Promise.all(elements.map((element) => {
        const image = element as HTMLImageElement;
        image.loading = "eager";
        return image.decode();
      }));
    });
  } else if (name === "f125-setups" || name === "acc-setups") {
    await expect(workspace.getByText(/^1–\d+ of \d+ · page 1\/\d+$/)).toBeVisible();
  } else if (name.endsWith("-tracks")) {
    // Base revisions before the logbook page show track cards.
    await expect(workspace.getByTestId("logbook-new-venues").or(workspace.getByTestId(/^track-card-/).first())).toBeVisible();
    // Maps fetch outlines only once scrolled into view, so only on-screen maps must finish.
    await expect.poll(() => workspace.locator('[data-outline="loading"]').evaluateAll((maps) =>
      maps.filter((map) => {
        const rect = map.getBoundingClientRect();
        return rect.bottom > 0 && rect.top < window.innerHeight && rect.right > 0 && rect.left < window.innerWidth;
      }).length), { timeout: 30_000 }).toBe(0);
  } else if (name === "fm23-cars") {
    // Base revisions before the logbook page show car cards with a compare checkbox.
    await expect(workspace.getByTestId("logbook-shelves").or(workspace.getByRole("checkbox").first())).toBeVisible();
  } else if (name === "ac-evo-setup-editor") {
    await expectBranchFeature(workspace.locator('[data-testid="setup-car-stage"][data-ready]'));
    await page.waitForLoadState("networkidle");
  } else if (name === "fm23-track-detail") {
    await expect(workspace.getByText("Paddock Hill Bend (1)", { exact: true })).toBeVisible();
  } else if (name === "home" || name.endsWith("-landing")) {
    await expect(workspace.getByRole("heading", { name: /^Recent (activity|sessions)$/ })).toBeVisible();
    await expect(workspace.locator('[aria-busy="true"]')).toHaveCount(0, { timeout: 30_000 });
    await expect(workspace.getByRole("alert")).toHaveCount(0);
  } else {
    await page.waitForLoadState("networkidle");
  }
}

async function openSettings(page: Page, viewportWidth: number) {
  if (viewportWidth < 768) {
    await page.getByLabel("Open navigation").click();
  }
  await page.getByRole("button", { name: /Settings|TestDriver/ }).click();
  await expect(page.getByRole("heading", { name: "Settings", exact: true })).toBeVisible();
}

test.beforeAll(async ({ request }) => {
  test.setTimeout(180_000);
  await expect.poll(async () => {
    const response = await request.get("/api/sessions/classification-migration-status");
    expect(response.ok()).toBe(true);
    const status = await response.json();
    return status.total > 0 && status.pending === 0 && status.running === 0 && !status.aggregatesPending && status.status !== "running";
  }, { timeout: 175_000 }).toBe(true);
});

for (const viewport of RESPONSIVE_VIEWPORTS) {
  test.describe(`${viewport.name} ${viewport.width}x${viewport.height}`, () => {
    test.use({ viewport: { width: viewport.width, height: viewport.height } });

    for (const page of RESPONSIVE_PAGES) {
      if (page.viewports && !page.viewports.includes(viewport.name)) continue;

      test(page.name, async ({ page: p, request }) => {
        if (page.sessionView) test.setTimeout(180_000);
        if (page.liveGameId) await mockLiveScreenshotTelemetry(p, request, page.liveGameId);
        const path = page.sessionView ? page.path.replace("{sessionId}", String((await accBrandsHatchLap(request)).sessionId)) : page.path;
        await p.goto(path, { waitUntil: "domcontentloaded" });
        await expect(p.locator("[data-responsive-workspace]")).toBeVisible();
        if (page.liveGameId) {
          await expect(p.locator("[data-live-dashboard-layout]")).toBeVisible();
        }
        if (page.readyText) {
          await expect(p.getByText(page.readyText, { exact: false }).first()).toBeVisible();
        }
        if (page.seedReadyText) {
          await expect(p.getByText(page.seedReadyText, { exact: false }).first()).toBeVisible();
        }
        if (page.sessionView) await waitForSessionView(p, page.sessionView);
        else await waitForScreenshotData(p, page.name);
        await dismissTransientNotification(p);
        if (page.sessionView) await fitViewportToWorkspace(p, viewport);
        await p.screenshot({
          path: `${SCREENSHOT_DIR}/${viewport.name}/${page.name}.png`,
          fullPage: true,
          animations: "disabled",
        });
      });
    }

    for (const screenshotCase of RESPONSIVE_INTERACTION_CASES) {
      if (screenshotCase.viewports && !screenshotCase.viewports.includes(viewport.name)) continue;
      if (screenshotCase.mobileOnly && viewport.width >= 768) continue;

      test(screenshotCase.name, async ({ page: p, request }) => {
        const racingLineReplay = screenshotCase.kind === "replay-racing-line-corners" || screenshotCase.kind === "replay-racing-line-grip";
        if (racingLineReplay || screenshotCase.kind === "track-racing-line-generated") test.setTimeout(180_000);
        const replayGame = screenshotCase.kind === "analyse-actions" ? "fm-2023" : screenshotCase.kind === "analyse-data-panel-loaded" ? "f1-2025" : null;
        const replayPrefix = screenshotCase.kind === "analyse-actions" ? "fm23" : "f125";
        const target = replayGame ? await getSeededLapMeta(request, replayGame) : racingLineReplay ? await accBrandsHatchLap(request) : null;
        const comparisonField = screenshotCase.kind === "compare-replay-field";
        const path = comparisonField ? `${screenshotCase.path}?${compareQuery(await getDistinctPair(request, "fm-2023"))}&view=spectate`
          : target ? `/${racingLineReplay ? "acc" : replayPrefix}/sessions/${target.sessionId}/replay/${target.id}` : screenshotCase.path;
        await p.goto(path, { waitUntil: target || comparisonField ? "domcontentloaded" : "networkidle" });
        if (target) {
          await expect(p.getByRole("slider", { name: "Replay position", exact: true })).toBeVisible({ timeout: 30_000 });
        }
        if (replayGame) {
          await expect(p.getByRole("button", { name: "Actions", exact: true })).toBeVisible();
          await closeClassificationNotice(p);
        }
        await dismissTransientNotification(p);
        if (screenshotCase.kind === "analyse-data-panel-loaded") await expect(p.getByRole("heading", { name: "Metrics at Cursor" })).toBeVisible();
        if (screenshotCase.kind === "nav-drawer") {
          await p.getByLabel("Open navigation").click();
          await expect(p.getByRole("navigation").last()).toBeVisible();
        } else if (screenshotCase.kind === "settings") {
          await openSettings(p, viewport.width);
          const overlay = p.getByRole("button", { name: "Dismiss settings" });
          await expect(overlay).toHaveCSS("position", "absolute");
          await expect(overlay).toHaveCSS("inset", "0px");
          await expect(overlay).toHaveCSS("width", `${viewport.width}px`);
          await expect(overlay).toHaveCSS("height", `${viewport.height}px`);
          if (viewport.width >= 768) {
            const background = await overlay.evaluate((element) => getComputedStyle(element).backgroundColor);
            await overlay.hover({ position: { x: 4, y: 4 } });
            await expect(overlay).toHaveCSS("background-color", background);
          }
        } else if (screenshotCase.kind === "settings-language") {
          await openSettings(p, viewport.width);
          await p.getByRole("combobox", { name: "Search language...", exact: true }).click();
          await expect(p.getByRole("listbox", { name: "Search language..." })).toBeVisible();
        } else if (screenshotCase.kind === "analyse-actions") {
          await p.getByRole("button", { name: "Actions", exact: true }).click();
          await expect(p.getByRole("menu")).toBeVisible();
        } else if (screenshotCase.kind === "analyse-data-panel-loaded") {
          // The loaded panel itself is the screenshot target.
        } else if (comparisonField) {
          const moreLaps = p.getByRole("combobox", { name: "More laps", exact: true });
          await expectBranchFeature(moreLaps);
          await expect(p.locator('[data-spectate-scene][data-scene-ready="true"]')).toBeVisible({ timeout: 30_000 });
          await moreLaps.selectOption("98");
          await expect(p.locator("[data-replay-field]")).toHaveAttribute("data-field-added", /^\d+$/);
        } else if (racingLineReplay) {
          await openReplayRacingLine(p, screenshotCase.kind === "replay-racing-line-grip" ? "grip" : "corners");
        } else if (screenshotCase.kind === "track-racing-line-generated") {
          const generated = p.locator('[data-track-racing-line-source="generated"]');
          await expectBranchFeature(generated);
          await generated.click();
          await expect(generated).toHaveAttribute("aria-pressed", "true");
          await expect(p.locator("[data-responsive-workspace]").getByText("Brands Hatch").first()).toBeVisible();
        } else {
          await p.getByRole("button", { name: "Export / Import" }).click();
          await expect(p.getByRole("menu")).toBeVisible();
        }
        await p.screenshot({
          path: `${SCREENSHOT_DIR}/${viewport.name}/${screenshotCase.name}.png`,
          fullPage: false,
          animations: "disabled",
        });
      });
    }
  });
}
