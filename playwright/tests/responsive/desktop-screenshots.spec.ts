import { expect, type Page, test } from "@playwright/test";
import { mockLiveScreenshotTelemetry } from "../support/responsive/live-screenshot";
import { RESPONSIVE_INTERACTION_CASES, RESPONSIVE_PAGES, RESPONSIVE_VIEWPORTS } from "../support/responsive/cases";
import { getSeededLapTarget } from "../support/seeded/laps";
import { startSparseSplitMigration } from "../support/sparse-split-migration";
// Responsive screenshot tests.
//
// Runs against seeded webServer with isolated DATA_DIR. Screenshot workflows
// load committed demo fixtures and every route case is eligible.
//
// Desktop-only route and interaction evidence. Device behavior remains covered by dedicated responsive screenshot configuration.
// Output: playwright/screenshots/app/<viewport>/<page>.png (gitignored).

const SCREENSHOT_DIR = process.env.RACEIQ_SCREENSHOT_DIR ?? "./screenshots/app";
const BASE_SCREENSHOT = process.env.PW_BASE_SCREENSHOT === "1";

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
    await expect(workspace.getByText("General movement", { exact: true })).toBeVisible();
  } else if (name === "fm23-sessions") {
    await expect(workspace.getByRole("button", { name: "Analyse Session", exact: true }).first()).toBeVisible();
  } else if (name === "fm23-chats") {
    await expect(workspace.getByTestId(/^chat-row-/).first()).toBeVisible();
  } else if (name.endsWith("-seeded-laps")) {
    await expect(workspace.getByTestId(/^track-lap-/).first()).toBeVisible();
  } else if (name === "f125-track-guide") {
    await workspace.getByRole("button", { name: /^overtake\.gg Text/ }).click();
    await expect(workspace.getByText("Sector 1", { exact: true })).toBeVisible();
  } else if (name === "f125-track-setups") {
    await expect(workspace.getByText("SimRacingSetup", { exact: true }).first()).toBeVisible();
  } else if (name === "iracing-track-detail") {
    await expect(workspace.getByRole("listitem").filter({ hasText: "Canada Corner" }).first()).toBeVisible();
  } else if (name === "f125-cars") {
    const images = workspace.locator("[data-team-brand] img");
    await expect(images.last()).toBeAttached();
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
    await expect(workspace.getByTestId(/^track-card-/).first()).toBeVisible();
  } else if (name === "fm23-cars") {
    await expect(workspace.getByRole("checkbox").first()).toBeVisible();
  } else if (name === "fm23-track-detail") {
    await expect(workspace.getByText("Paddock Hill Bend (1)", { exact: true })).toBeVisible();
  } else if (name === "home" || name.endsWith("-landing")) {
    await expect(workspace.getByRole("heading", { name: "Recent sessions" })).toBeVisible();
    await expect(workspace.locator('[aria-busy="true"]')).toHaveCount(0, { timeout: 30_000 });
    await expect(workspace.getByRole("alert")).toHaveCount(0);
  } else {
    await page.waitForLoadState("networkidle");
  }
}

async function openSettings(page: Page) {
  await page.getByRole("button", { name: /Settings|TestDriver/ }).click();
  await expect(page.getByRole("heading", { name: "Settings", exact: true })).toBeVisible();
}

for (const viewport of RESPONSIVE_VIEWPORTS) {
  test.describe(`${viewport.name} ${viewport.width}x${viewport.height}`, () => {
    test.use({ viewport: { width: viewport.width, height: viewport.height } });

    for (const page of RESPONSIVE_PAGES) {
      if (page.viewports && !page.viewports.includes(viewport.name)) continue;

      test(page.name, async ({ page: p, request }) => {
        test.skip((page.path === "/lmu/setups" && process.env.PW_BASE_MISSING_LMU_SETUPS === "1") || (page.path === "/lmu/experiments" && process.env.PW_BASE_MISSING_LMU_EXPERIMENTS === "1"), "Route is absent from baseline");
        if (page.liveGameId) await mockLiveScreenshotTelemetry(p, request, page.liveGameId);
        await p.goto(page.path, { waitUntil: "networkidle" });
        await startSparseSplitMigration(p);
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
        await dismissTransientNotification(p);
        await waitForScreenshotData(p, page.name);
        await p.screenshot({
          path: `${SCREENSHOT_DIR}/${viewport.name}/${page.name}.png`,
          fullPage: true,
          animations: "disabled",
        });
      });
    }

    for (const screenshotCase of RESPONSIVE_INTERACTION_CASES) {
      if (screenshotCase.viewports && !screenshotCase.viewports.includes(viewport.name)) continue;

      test(screenshotCase.name, async ({ page: p, request }) => {
        const replayGame = screenshotCase.kind === "analyse-actions" ? "fm-2023" : screenshotCase.kind === "analyse-data-panel-loaded" ? "f1-2025" : null;
        const replayPrefix = screenshotCase.kind === "analyse-actions" ? "fm23" : "f125";
        const target = replayGame ? await getSeededLapTarget(request, replayGame) : null;
        const path = target ? `/${replayPrefix}/sessions/${target.sessionId}/replay/${target.id}` : screenshotCase.path;
        await p.goto(path, { waitUntil: replayGame ? "domcontentloaded" : "networkidle" });
        const replayActions = p.getByRole("button", { name: BASE_SCREENSHOT ? /^(Actions|Overlays)$/ : "Actions", exact: true });
        if (replayGame) {
          await expect(replayActions).toBeVisible();
          const notice = p.getByRole("dialog").filter({ has: p.getByRole("heading", { name: "Historical lap classification" }) });
          if (await notice.isVisible()) await notice.getByRole("button", { name: "Close" }).click();
        }
        await startSparseSplitMigration(p);
        await dismissTransientNotification(p);
        if (screenshotCase.kind === "analyse-data-panel-loaded") await expect(p.getByRole("heading", { name: "Metrics at Cursor" })).toBeVisible();
        if (screenshotCase.kind === "settings") {
          await openSettings(p);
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
          await openSettings(p);
          await p.getByRole("combobox", { name: "Search language...", exact: true }).click();
          await expect(p.getByRole("listbox", { name: "Search language..." })).toBeVisible();
        } else if (screenshotCase.kind === "analyse-actions") {
          // Historical layouts may overlap the trigger; keyboard activation still works.
          if (BASE_SCREENSHOT) await replayActions.press("Enter");
          else await replayActions.click();
          await expect(p.getByRole("menu")).toBeVisible();
        } else if (screenshotCase.kind === "analyse-data-panel-loaded") {
          // The loaded panel itself is the screenshot target.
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
