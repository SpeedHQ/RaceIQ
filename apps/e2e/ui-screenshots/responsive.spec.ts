import { type APIRequestContext, expect, type Locator, type Page, type Request, test } from "@playwright/test";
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

/** Answers the gallery with designs for two cars, shown with their catalogue pictures. */
async function mockPaintGallery(page: Page) {
  const design = (id: string, carId: string, name: string) => ({ id, carId, name, updatedAt: "2026-01-01T00:00:00.000Z", previewRevision: null });
  await page.route("**/api/paint-shop/gallery", (route) => route.fulfill({
    json: {
      designs: [
        design("team-colours", "Ferrari 296 GT3", "Team colours"),
        design("night-race", "Ferrari 296 GT3", "Night race"),
        design("endurance", "BMW M2 CS Racing", "Endurance"),
      ],
    },
  }));
}

/** Answers the editor with one saved design; the car itself needs the installed game. */
async function mockPaintDesign(page: Page) {
  const design = {
    id: "screenshot-design", carId: "Ferrari 296 GT3", name: "Team colours", revision: 2, canUndo: true, updatedAt: "2026-01-01T00:00:00.000Z",
    document: {
      base: { color: "#b3121d", finish: "gloss" },
      layers: [{
        id: "stripe", kind: "stripe", name: "Centre stripe", color: "#f5f5f5", opacity: 1, finish: "gloss",
        placement: { side: "top", x: 0.5, y: 0.5, width: 1, height: 0.35, rotation: 0, mirror: "none" },
      }],
    },
  };
  await page.route("**/api/paint-shop/designs/screenshot-design", (route) => route.fulfill({ json: design }));
  await page.route("**/api/paint-shop/designs/screenshot-design/chat", (route) => route.fulfill({ json: { messages: [] } }));
  await page.route("**/api/replay/evo-scene/car.glb**", (route) => route.fulfill({ status: 404, json: { error: "No installed EVO car" } }));
}

async function openReplayRacingLine(page: Page, tab: "corners" | "grip") {
  const personalLine = page.locator("[data-racing-line-mode]");
  await expectBranchFeature(personalLine);
  for (let step = 0; step < 4 && (await personalLine.getAttribute("data-racing-line-mode")) !== "personal"; step++) await personalLine.click();
  await expect(personalLine).toHaveAttribute("data-racing-line-mode", "personal");
  const pageButton = page.locator("[data-dock-pages]").getByRole("button", { name: "Racing line", exact: true });
  await expectBranchFeature(pageButton);
  if ((await pageButton.getAttribute("aria-pressed")) !== "true") await pageButton.click();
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
      const advice = workspace.getByTestId("coaching-advice").first();
      if (BASELINE_CAPTURE) await expectBranchFeature(advice);
      await expect(advice).toBeVisible({ timeout: RACING_LINE_TIMEOUT });
    } else if (view === "Consistency") {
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

function trackPendingOutlines(page: Page): ReadonlySet<Request> {
  const pending = new Set<Request>();
  page.on("request", (request) => {
    if (request.url().includes("/api/track-outline/")) pending.add(request);
  });
  page.on("requestfinished", (request) => pending.delete(request));
  page.on("requestfailed", (request) => pending.delete(request));
  return pending;
}

async function waitForRender(page: Page) {
  await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
}

// Dashboard maps have no busy state and change the page height when they arrive.
// Landing pages keep polling, so "networkidle" never settles there.
async function waitForTrackOutlines(page: Page, pending: ReadonlySet<Request>) {
  await waitForRender(page);
  await expect.poll(() => pending.size, { timeout: 30_000 }).toBe(0);
  await waitForRender(page);
}

async function waitForScreenshotData(page: Page, name: string, pendingOutlines: ReadonlySet<Request>) {
  const workspace = page.locator("[data-responsive-workspace]");
  if (name === "fm23-setups" || name === "f125-setups" || name === "acc-setups") {
    // Base revisions before the three-column page show a setup table.
    const rows = workspace.getByRole("region", { name: "Setups", exact: true }).locator("button[aria-pressed]");
    await expect(rows.nth(1).or(workspace.getByRole("table").getByRole("row").nth(1))).toBeVisible();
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
  } else if (name === "ac-evo-setup-editor" || name === "lmu-setup-editor") {
    await expectBranchFeature(workspace.locator('[data-testid="setup-car-stage"][data-ready]'));
    await page.waitForLoadState("networkidle");
  } else if (name === "fm23-track-detail") {
    await expect(workspace.getByText("Paddock Hill Bend (1)", { exact: true })).toBeVisible();
  } else if (name === "raceroom-landing") {
    await expectBranchFeature(workspace.getByRole("heading", { name: /^No RaceRoom Racing Experience laps/ }));
  } else if (name === "home" || name.endsWith("-landing")) {
    await expect(workspace.getByRole("heading", { name: /^Recent (activity|sessions)$/ })).toBeVisible();
    await expect(workspace.locator('[aria-busy="true"]')).toHaveCount(0, { timeout: 30_000 });
    await waitForTrackOutlines(page, pendingOutlines);
    await expect(workspace.getByRole("alert")).toHaveCount(0);
  } else {
    await page.waitForLoadState("networkidle");
  }
}

type InteractionCase = (typeof RESPONSIVE_INTERACTION_CASES)[number];
type InteractionKind = InteractionCase["kind"];

const SEEDED_REPLAYS: Partial<Record<InteractionKind, { gameId: Parameters<typeof getSeededLapMeta>[1]; prefix: string }>> = {
  "analyse-actions": { gameId: "fm-2023", prefix: "fm23" },
  "analyse-data-panel-loaded": { gameId: "f1-2025", prefix: "f125" },
  "replay-half-loaded": { gameId: "lmu", prefix: "lmu" },
};
const SLOW_INTERACTIONS: readonly InteractionKind[] = ["replay-racing-line-corners", "replay-racing-line-grip", "track-racing-line-generated", "replay-half-loaded"];

/** Where a case starts; `lapId` is the lap it replays on its own. */
async function interactionTarget(request: APIRequestContext, { kind, path }: InteractionCase): Promise<{ path: string; lapId: number | null }> {
  if (kind === "compare-replay-field") return { path: `${path}?${compareQuery(await getDistinctPair(request, "fm-2023"))}&view=spectate`, lapId: null };
  const seeded = SEEDED_REPLAYS[kind];
  if (seeded) {
    const lap = await getSeededLapMeta(request, seeded.gameId);
    return { path: `/${seeded.prefix}/sessions/${lap.sessionId}/replay/${lap.id}`, lapId: lap.id };
  }
  if (kind === "replay-racing-line-corners" || kind === "replay-racing-line-grip") {
    const lap = await accBrandsHatchLap(request);
    return { path: `/acc/sessions/${lap.sessionId}/replay/${lap.id}`, lapId: lap.id };
  }
  return { path, lapId: null };
}

async function holdLaterReplayParts(page: Page, request: APIRequestContext, lapId: number, released: Promise<void>) {
  // Only sliced laps load in parts.
  await request.post("/api/storage/compress", { timeout: 120_000 });
  if (!BASELINE_CAPTURE) await expect.poll(async () => {
    const response = await request.get(`/api/laps/${lapId}/replay-parts`, { headers: { "X-Game-Id": "lmu" } });
    return response.ok() ? (await response.json() as { parts: unknown[] }).parts.length : 0;
  }, { timeout: 90_000 }).toBeGreaterThan(3);
  await page.route(/\/replay-parts\/\d+\?/, async (route) => {
    const firstHalf = /\/replay-parts\/[0-2]\?/.test(route.request().url());
    if (!firstHalf) await released;
    await route.continue().catch(() => undefined);
  });
}

async function expectSceneReady(page: Page) {
  await expect(page.locator('[data-spectate-scene][data-scene-ready="true"]')).toBeVisible({ timeout: 30_000 });
}

async function addComparisonField(page: Page) {
  const moreLaps = page.getByRole("combobox", { name: "More laps", exact: true });
  await expectBranchFeature(moreLaps);
  await expectSceneReady(page);
  await moreLaps.selectOption("98");
  await expect(page.locator("[data-replay-field]")).toHaveAttribute("data-field-added", /^\d+$/);
}

async function showGeneratedRacingLine(page: Page) {
  const generated = page.locator('[data-track-racing-line-source="generated"]');
  await expectBranchFeature(generated);
  await generated.click();
  await expect(generated).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("[data-responsive-workspace]").getByText("Brands Hatch").first()).toBeVisible();
}

async function openMenu(page: Page, button: string) {
  await page.getByRole("button", { name: button, exact: button === "Actions" }).click();
  await expect(page.getByRole("menu")).toBeVisible();
}

async function showInteraction(page: Page, kind: InteractionKind) {
  switch (kind) {
    case "nav-drawer":
      await page.getByLabel("Open navigation").click();
      return expect(page.getByRole("navigation").last()).toBeVisible();
    case "settings-language":
      await page.getByRole("combobox", { name: "Search language...", exact: true }).click();
      return expect(page.getByRole("listbox", { name: "Search language..." })).toBeVisible();
    case "analyse-actions":
      return openMenu(page, "Actions");
    case "analyse-data-panel-loaded":
      return expect(page.getByRole("heading", { name: "Metrics at Cursor" })).toBeVisible();
    case "replay-half-loaded":
      await expectBranchFeature(page.locator('[data-spectate-playback][data-lap-complete="false"]'));
      return expectSceneReady(page);
    case "compare-replay-field":
      return addComparisonField(page);
    case "replay-racing-line-corners":
      return openReplayRacingLine(page, "corners");
    case "replay-racing-line-grip":
      return openReplayRacingLine(page, "grip");
    case "track-racing-line-generated":
      return showGeneratedRacingLine(page);
    default:
      return openMenu(page, "Export / Import");
  }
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
        if (page.name === "ac-evo-paint-shop") await mockPaintGallery(p);
        if (page.name === "ac-evo-paint-shop-editor") await mockPaintDesign(p);
        const pendingOutlines = trackPendingOutlines(p);
        await p.goto(path, { waitUntil: "domcontentloaded" });
        const workspace = p.locator("[data-responsive-workspace]");
        if (page.name === "lmu-experiments" || page.name === "raceroom-landing" || page.name === "ac-evo-paint-shop-editor" || page.path.startsWith("/settings")) await expectBranchFeature(workspace);
        else await expect(workspace).toBeVisible();
        if (page.liveGameId) {
          await expect(p.locator("[data-live-dashboard-layout]")).toBeVisible();
        }
        if (page.name === "ac-evo-paint-shop") await expectBranchFeature(p.getByRole("link", { name: /^Endurance/ }));
        if (page.name === "ac-evo-paint-shop-editor") await expectBranchFeature(p.getByRole("link", { name: "All designs", exact: true }));
        if (page.readyText) {
          await expect(p.getByText(page.readyText, { exact: false }).first()).toBeVisible();
        }
        if (page.seedReadyText) {
          await expect(p.getByText(page.seedReadyText, { exact: false }).first()).toBeVisible();
        }
        if (page.sessionView) await waitForSessionView(p, page.sessionView);
        else await waitForScreenshotData(p, page.name, pendingOutlines);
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
        const { kind } = screenshotCase;
        if (SLOW_INTERACTIONS.includes(kind)) test.setTimeout(180_000);
        const { path, lapId } = await interactionTarget(request, screenshotCase);
        const partsHeld = Promise.withResolvers<void>();
        if (kind === "replay-half-loaded") await holdLaterReplayParts(p, request, lapId!, partsHeld.promise);
        const settingsPage = path.startsWith("/settings");
        await p.goto(path, { waitUntil: path === screenshotCase.path && !settingsPage ? "networkidle" : "domcontentloaded" });
        if (settingsPage) await expectBranchFeature(p.locator("[data-responsive-workspace]"));
        if (lapId !== null) {
          await expect(p.getByRole("slider", { name: "Replay position", exact: true })).toBeVisible({ timeout: 30_000 });
        }
        if (SEEDED_REPLAYS[kind]) {
          await expect(p.getByRole("button", { name: "Actions", exact: true })).toBeVisible();
          await closeClassificationNotice(p);
        }
        await dismissTransientNotification(p);
        await showInteraction(p, kind);
        await p.screenshot({
          path: `${SCREENSHOT_DIR}/${viewport.name}/${screenshotCase.name}.png`,
          fullPage: false,
          animations: "disabled",
        });
        partsHeld.resolve();
      });
    }
  });
}
