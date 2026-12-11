import { expect, test } from "@playwright/test";

import { runtime } from "@raceiq/e2e-support/config/runtime";
import { collectBrowserErrors } from "@raceiq/e2e-support/support/browser-errors";
import { SEEDED_GAME_CASES } from "@raceiq/e2e-support/support/seeded/cases";
import { cleanDisposable, importDisposableLap } from "@raceiq/e2e-support/support/session-fixtures";

type TrackCapability = {
  guides: readonly string[];
  setups: readonly string[];
  debug: readonly string[];
};

const TRACK_CAPABILITY: TrackCapability = {
  guides: ["f1-2025"],
  setups: ["fm-2023", "f1-2025", "ac-evo"],
  debug: ["fm-2023", "f1-2025", "ac-evo", "iracing"],
};


test("track lap actions refresh after capture readiness without navigation", async ({ page }) => {
  const game = SEEDED_GAME_CASES.find((candidate) => candidate.gameId === "fm-2023");
  if (!game) throw new Error("FM23 fixture is missing");
  let published = false;
  let requests = 0;
  let publish: ((message: string) => void) | undefined;
  let publication: { sessionId: number; lapId: number } | undefined;
  await page.routeWebSocket("**/ws", (socket) => {
    socket.connectToServer();
    publish = (message) => socket.send(message);
  });
  // Start with a stale processing snapshot; readiness refetches the real backend.
  await page.route("**/api/tracks/*/all-laps*", async (route) => {
    requests++;
    const response = await route.fetch();
    if (published) {
      await route.fulfill({ response });
      return;
    }
    const laps = await response.json() as Array<{ sessionId: number; lapId: number; processing: Record<string, unknown> }>;
    publication ??= laps.find((lap) => lap.sessionId != null);
    await route.fulfill({
      response,
      json: laps.map((lap) => ({ ...lap, processing: { ...lap.processing, state: "processing" } })),
    });
  });
  await page.goto(`/${game.prefix}/tracks`, { waitUntil: "domcontentloaded" });
  await page.getByTestId(`track-card-${game.trackId}`).click();
  await expect(page).toHaveURL(new RegExp(`/${game.prefix}/tracks/${game.trackId}/?$`));
  await expect(page.getByRole("tab", { name: "Info", exact: true })).toHaveAttribute("aria-selected", "true");
  await page.getByRole("tab", { name: /^Laps(?: \(\d+\))?$/ }).click();
  await expect(page.getByRole("tab", { name: /^Laps(?: \(\d+\))?$/ })).toHaveAttribute("aria-selected", "true");
  const rows = page.locator('tbody tr[data-testid^="track-lap-"]');
  await expect(rows.nth(1)).toBeVisible();
  const replay = rows.first().getByRole("button", { name: "Replay", exact: true });
  await expect(replay).toBeDisabled();
  await rows.nth(0).locator('input[type="checkbox"]').check();
  await rows.nth(1).locator('input[type="checkbox"]').check();
  const compare = page.getByRole("button", { name: "Compare", exact: true });
  await expect(compare).toBeDisabled();
  await expect.poll(() => typeof publish).toBe("function");
  expect(publication).toBeDefined();
  const previousRequests = requests;
  const location = page.url();
  published = true;
  publish!(JSON.stringify({ type: "lap-capture-ready", sessionId: publication!.sessionId, lapId: publication!.lapId }));
  await expect.poll(() => requests).toBeGreaterThan(previousRequests);
  await expect(replay).toBeEnabled();
  await expect(compare).toBeEnabled();
  expect(page.url()).toBe(location);
});
for (const game of SEEDED_GAME_CASES) {
  if (game.gameId === "acc") continue;
  test(`${game.name} tracks support search, sorting, map, and capability routes`, async ({ page, request }) => {
    // Guide videos embed YouTube; CI runners reach it only through a proxy, so stub it to keep the check about RaceIQ.
    await page.route(/^https:\/\/www\.youtube\.com\//, (route) => route.fulfill({ status: 200, contentType: "text/html", body: "" }));
    const browserErrors = collectBrowserErrors(page);
    await page.goto(`/${game.prefix}/tracks`, { waitUntil: "domcontentloaded" });
    const search = page.getByPlaceholder("Search tracks...");
    await expect(search).toBeVisible({ timeout: 20_000 });
    await search.fill("definitely-no-seeded-track");
    await expect(page.getByText(/No tracks matching/)).toBeVisible();
    await search.fill("");

    const lapsSort = page.getByRole("tab", { name: "Laps", exact: true });
    await lapsSort.click();
    await expect(lapsSort).toHaveAttribute("aria-selected", "true");

    const trackCard = page.getByTestId(`track-card-${game.trackId}`);
    await expect(trackCard).toBeVisible();
    await trackCard.click();
    await expect(page).toHaveURL(new RegExp(`/${game.prefix}/tracks/.+/?$`));
    const trackHeading = new RegExp(`^${game.trackName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:\\s+-\\s+.+)?$`);
    await expect(page.getByText(trackHeading).first()).toBeVisible();

    const infoTab = page.getByRole("tab", { name: "Info", exact: true });
    await expect(infoTab).toHaveAttribute("aria-selected", "true");
    const plus = page.getByRole("button", { name: "+", exact: true });
    if (await plus.count()) {
      await plus.click();
      await expect(page.getByRole("button", { name: "-", exact: true })).toBeVisible();
      await page.getByRole("button", { name: /segments|sectors/i }).click();
    }

    const detailLapsTab = page.getByRole("tab", { name: /^Laps(?: \(\d+\))?$/ });
    await detailLapsTab.click();
    await expect(page).toHaveURL(/\/laps\/?$/);
    await expect(detailLapsTab).toHaveAttribute("aria-selected", "true");
    const lapCheckboxes = page.locator('tbody input[type="checkbox"]');
    if ((await lapCheckboxes.count()) >= 2) {
      await lapCheckboxes.nth(0).check();
      await lapCheckboxes.nth(1).check();
      await expect(page.getByRole("button", { name: "Compare", exact: true })).toBeVisible();
      await page.getByRole("button", { name: "Compare", exact: true }).click();
      await expect(page).toHaveURL(/\/compare\?/);
      // Comparison synchronizes its selectors into history after mounting.
      // Wait for loaded data before exercising Back so that navigation has settled.
      await expect(page.locator("[data-spectate-scene]")).toHaveAttribute("data-scene-ready", "true", { timeout: 30_000 });
      await page.goBack();
      await expect(page).toHaveURL(/\/laps\/?$/);
    }

    if (TRACK_CAPABILITY.setups.includes(game.gameId)) {
      await page.getByRole("tab", { name: "Setup", exact: true }).click();
      await expect(page).toHaveURL(/\/setups\/?$/);
    }
    if (TRACK_CAPABILITY.guides.includes(game.gameId)) {
      await page.getByRole("tab", { name: /Guide/i }).click();
      await expect(page).toHaveURL(/\/guide\/?$/);
      await expect(page.getByText(/guide|no data|unavailable/i).first()).toBeVisible();
    }
    const debugTab = page.getByRole("tab", { name: /debug/i });
    if (runtime.devServer && TRACK_CAPABILITY.debug.includes(game.gameId)) {
      await debugTab.click();
      const edits = page.getByRole("button", { name: "Edit", exact: true });
      const hasSectorEditor = (await edits.count()) > 1;
      if (await edits.count()) {
        await edits.first().click();
        const segmentInputs = page.locator('input[type="number"]');
        if (await segmentInputs.count()) {
          const original = await segmentInputs.first().inputValue();
          await segmentInputs.first().fill(original);
        }
        await expect(page.getByRole("button", { name: "Cancel", exact: true }).first()).toBeVisible();
        await page.getByRole("button", { name: "Cancel", exact: true }).first().click();
      }
      if (hasSectorEditor) {
        const sectorEdit = page.getByRole("button", { name: "Edit", exact: true }).first();
        await sectorEdit.click();
        const sectorInputs = page.locator('input[type="number"]');
        if ((await sectorInputs.count()) >= 2) {
          const original = await sectorInputs.nth(1).inputValue();
          await sectorInputs.nth(1).fill(original);
        }
        await expect(page.getByRole("button", { name: "Cancel", exact: true }).first()).toBeVisible();
        await page.getByRole("button", { name: "Cancel", exact: true }).first().click();
      }
    }
    if (!runtime.devServer) await expect(debugTab).toHaveCount(0);
    await page.getByRole("tab", { name: "Info", exact: true }).click();
    await expect(page).not.toHaveURL(/\/(laps|setups|guide|debug)\/?$/);
    expect(
      browserErrors.errors,
      `${game.name} tracks browser errors`,
    ).toEqual([]);
  });
}

test("track lap deletion uses imported disposable data and cleans imported session", async ({ page, request }) => {
  test.setTimeout(60_000);
  const browserErrors = collectBrowserErrors(page);
  const lapsResponse = await request.get("/api/laps?gameId=fm-2023");
  expect(lapsResponse.ok()).toBe(true);
  const seededLaps = (await lapsResponse.json()) as { id: number; trackId: string; isValid: boolean; telemetryAvailable?: boolean; rawFrameCount?: number }[];
  const source = seededLaps.find((lap) => lap.isValid && lap.telemetryAvailable && (lap.rawFrameCount ?? 0) > 0);
  if (!source) throw new Error("Missing valid FM lap with available raw capture for disposable import");
  const disposable = await importDisposableLap(request, "fm-2023", "tracks-cars-disposable", source.id);
  try {
    const importedLapIds = disposable.lapIds;
    await page.goto(`/fm23/tracks/${encodeURIComponent(source.trackId)}/laps`, { waitUntil: "domcontentloaded" });
    await expect(page.getByRole("tab", { name: /^Laps(?: \(\d+\))?$/ })).toHaveAttribute("aria-selected", "true");
    const importedRow = page.locator(`[data-testid="track-lap-${importedLapIds[0]}"]`);
    await expect(importedRow).toBeVisible({ timeout: 20_000 });
    await importedRow.locator('input[type="checkbox"]').check();
    await page.getByRole("button", { name: /Delete \(1\)/ }).click();
    await page.getByRole("button", { name: "Yes", exact: true }).click();
    await expect(importedRow).toHaveCount(0);
    expect(browserErrors.errors, "track deletion browser errors").toEqual([]);
  } finally {
    await cleanDisposable(request, disposable);
  }
});


const READY = { state: "ready", stage: null, error: null };
type PaceFixtureLap = [lapId: number, sessionId: number, carId: string, lapTime: number, sectors: number[] | null, tyre: string | null, isValid?: boolean];

function paceFixture(laps: PaceFixtureLap[]) {
  return laps.map(([lapId, sessionId, carId, lapTime, sectorTimes, tyreCompound, isValid = true]) => ({
    processing: READY, lapId, lapNumber: lapId % 100, lapTime, carId, carName: `Fixture car ${carId}`, carClass: "A", pi: 700,
    createdAt: `2026-01-${10 + sessionId} 12:0${lapId % 10}:00`, sessionId, sectorTimes, isValid, classification: null, invalidReason: null, division: null, notes: null, tyreCompound,
  }));
}

const THREE_SESSIONS = paceFixture([
  [101, 1, "1", 92, [30, 31, 31], "soft"],
  [102, 1, "1", 91, [29.5, 30.5, 31], "soft"],
  [103, 1, "1", 93, [30.5, 31.5, 31], "soft"],
  [201, 2, "2", 90.5, [29, 30.5, 31], "medium"],
  [202, 2, "2", 90, [29.2, 30, 30.8], "medium"],
  [301, 3, "1", 89.5, [29.1, 29.9, 30.5], "soft"],
  [302, 3, "1", 89, [28.8, 30, 30.2], "soft"],
  [303, 3, "1", 88, [28, 30, 30], "soft", false],
  [304, 3, "1", 89.8, [29, 30.1, 30.7], null],
]);

async function openLapsWith(page: import("@playwright/test").Page, laps: unknown[]) {
  const game = SEEDED_GAME_CASES.find((candidate) => candidate.gameId === "fm-2023");
  if (!game) throw new Error("FM23 fixture is missing");
  // Known lap times make the expected stats exact; the page, filters and rendering are the real app.
  await page.route("**/api/tracks/*/all-laps*", (route) => route.fulfill({ json: laps }));
  await page.goto(`/${game.prefix}/tracks/${encodeURIComponent(game.trackId)}/laps`, { waitUntil: "domcontentloaded" });
  await expect(page.locator('[data-testid="pace-panel"]:visible')).toBeVisible();
}

test("laps tab shows pace over recent laps and theoretical best", async ({ page }) => {
  const errors = collectBrowserErrors(page);
  await openLapsWith(page, THREE_SESSIONS);
  const visible = (testId: string) => page.locator(`[data-testid="${testId}"]:visible`);

  await expect(visible("track-lap-count")).toHaveText("Laps (9)");
  await expect(visible("pace-scope")).toContainText("8 Laps · 3 Sessions");
  await expect(visible("pace-best")).toContainText("1:29.000");
  await expect(visible("pace-since-first")).toContainText("−2.000");
  await expect(visible("pace-per-session")).toContainText("−1.000");
  await expect(visible("pace-theoretical-total")).toHaveText("1:28.900");
  await expect(visible("pace-theoretical")).toContainText("−0.100");
  await expect(visible("pace-chart").getByTestId("pace-chart-lap")).toHaveCount(8);
  await expect(visible("pace-chart").getByTestId("pace-chart-p95")).toHaveCount(1);
  await visible("pace-chart").hover();
  await expect(visible("pace-chart-tooltip")).toContainText("Lap");
  await page.locator('[data-testid="pace-panel"]:visible').getByRole("button", { name: "Sessions", exact: true }).click();
  await expect(visible("pace-chart").getByTestId("pace-chart-session")).toHaveCount(3);
  await expect(visible("pace-chart").getByTestId("pace-chart-lap")).toHaveCount(0);
  await visible("pace-chart").hover();
  await expect(visible("pace-chart-tooltip")).toContainText("Laps");
  await page.locator('[data-testid="pace-panel"]:visible').getByRole("button", { name: "Laps", exact: true }).click();
  await expect(visible("pace-chart").getByTestId("pace-chart-lap")).toHaveCount(8);
  await expect(visible("pace-distribution-worst")).toBeVisible();
  await expect(visible("pace-theoretical")).toContainText("28.800");
  await expect(visible("pace-tile-sector-1")).toHaveCount(0);
  await expect(visible("pace-sector-S1")).toContainText("+");
  await expect(visible("pace-sector-S1")).not.toContainText("28.800");
  await expect(visible("pace-tile-left-on-table")).toContainText("0.100s");
  await expect(visible("pace-tile-consistency")).toContainText("vs first session");
  await expect(visible("pace-consistency-chart")).toContainText("±");
  await visible("pace-theoretical-laps").click();
  await expect(page.locator("span:visible", { hasText: "2 selected" })).toBeVisible();
  await expect(page.getByTestId("track-lap-302").getByRole("checkbox")).toBeChecked();
  await expect(page.getByTestId("track-lap-301").getByRole("checkbox")).toBeChecked();
  await expect(page.getByTestId("track-lap-303").getByRole("checkbox")).not.toBeChecked();
  // The faster invalid lap sorts first but is not the best lap.
  const rows = page.locator('tbody tr[data-testid^="track-lap-"]');
  await expect(rows.first()).toHaveAttribute("data-testid", "track-lap-303");
  await expect(page.getByTestId("track-lap-302")).toContainText("—");
  await expect(page.getByTestId("track-lap-301")).toContainText("+0.500");
  expect(errors.errors).toEqual([]);
});

test("laps tab stats and table follow the tyre and car filters", async ({ page }) => {
  await openLapsWith(page, THREE_SESSIONS);
  const visible = (testId: string) => page.locator(`[data-testid="${testId}"]:visible`);
  const rows = page.locator('tbody tr[data-testid^="track-lap-"]');

  await page.locator("button:visible", { hasText: "All tyres" }).click();
  await page.getByRole("option", { name: "Medium" }).click();
  await expect(visible("track-lap-count")).toHaveText("Laps (2)");
  await expect(rows).toHaveCount(2);
  await expect(visible("pace-best")).toContainText("1:30.000");
  await expect(visible("pace-scope")).toContainText("2 Laps · 1 Sessions");
  await expect(visible("pace-since-first")).toHaveCount(0);
  await expect(visible("pace-tile-consistency")).not.toContainText("vs first session");

  await page.locator("button:visible", { hasText: "Medium" }).click();
  await page.getByRole("option", { name: "Unknown" }).click();
  await expect(rows).toHaveCount(1);
  await expect(visible("pace-best")).toContainText("1:29.800");
  await page.keyboard.press("Escape");

  await page.reload({ waitUntil: "domcontentloaded" });
  await page.locator("button:visible", { hasText: "All cars" }).click();
  await page.getByRole("option", { name: "Fixture car 1" }).click();
  await expect(visible("track-lap-count")).toHaveText("Laps (7)");
  await expect(visible("pace-scope")).toContainText("6 Laps · 2 Sessions");
});

test("laps tab lists every lap in one flat table", async ({ page }) => {
  await openLapsWith(page, THREE_SESSIONS);
  const rows = page.locator('tbody tr[data-testid^="track-lap-"]');
  await expect(rows).toHaveCount(9);
  await expect(page.getByRole("columnheader", { name: "Car", exact: true })).toBeVisible();
  await expect(rows.first()).toHaveAttribute("data-testid", "track-lap-303");
  await expect(rows.nth(1)).toHaveAttribute("data-testid", "track-lap-302");
  await expect(rows.last()).toHaveAttribute("data-testid", "track-lap-103");
  await expect(page.getByRole("columnheader", { name: "Tires", exact: true })).toBeVisible();
  await expect(page.locator('[data-testid="track-lap-202"]')).toContainText("Medium");
  await expect(page.locator('[data-testid="track-lap-304"]')).toContainText("—");
});

test("laps tab omits sector and tyre features the laps cannot support", async ({ page }) => {
  await openLapsWith(page, paceFixture([[11, 1, "1", 92, null, null], [12, 1, "1", 91.5, null, null]]));
  const visible = (testId: string) => page.locator(`[data-testid="${testId}"]:visible`);

  await expect(visible("pace-best")).toContainText("1:31.500");
  await expect(visible("pace-theoretical")).toHaveCount(0);
  await expect(visible("pace-sector-ranges")).toContainText("—");
  await expect(visible("pace-tile-left-on-table")).toContainText("—");
  await expect(visible("pace-tile-consistency")).toContainText("0.250s");
  await expect(visible("pace-tile-consistency")).not.toContainText("vs first session");
  await expect(page.locator("button:visible", { hasText: "All tyres" })).toHaveCount(0);
  await expect(page.getByRole("columnheader", { name: "Tires", exact: true })).toHaveCount(0);
  await expect(visible("pace-by-car")).toContainText("Fixture car 1");
});

test("laps tab switches the table between RaceIQ sectors and native game splits", async ({ page }) => {
  const laps = paceFixture([[21, 1, "1", 90, [30, 30, 30], null], [22, 1, "1", 91, [30, 31, 30], null]])
    .map((lap, index) => ({ ...lap, nativeSectorTimes: index === 0 ? [20, 25, 20, 25] : [21, 25, 20, 25] }));
  await openLapsWith(page, laps);
  const sectorHeader = (label: string) => page.getByRole("columnheader", { name: label, exact: true });

  await expect(sectorHeader("S3")).toBeVisible();
  await expect(sectorHeader("S4")).toHaveCount(0);
  await page.locator("button:visible", { hasText: "Game splits" }).click();
  await expect(sectorHeader("S4")).toBeVisible();
  await expect(page.getByTestId("track-lap-21")).toContainText("25.000");
  await expect(page.locator('[data-testid="pace-theoretical-total"]:visible')).toHaveText("1:30.000");
  await page.locator("button:visible", { hasText: "Sectors" }).click();
  await expect(sectorHeader("S4")).toHaveCount(0);
});

test("laps tab hides the splits switch when no lap has native splits", async ({ page }) => {
  await openLapsWith(page, THREE_SESSIONS);
  await expect(page.locator("button:visible", { hasText: "Game splits" })).toHaveCount(0);
});

test("laps tab filters by car class and offers the tyre filter for a single compound", async ({ page }) => {
  const laps = paceFixture([[31, 1, "1", 90, null, "soft"], [32, 1, "2", 91, null, "soft"], [33, 1, "2", 92, null, "soft"]])
    .map((lap) => (lap.carId === "2" ? { ...lap, carClass: "S", pi: 760 } : lap));
  await openLapsWith(page, laps);
  const rows = page.locator('tbody tr[data-testid^="track-lap-"]');

  await expect(page.getByRole("columnheader", { name: "Class", exact: true })).toBeVisible();
  await expect(page.locator("button:visible", { hasText: "All tyres" })).toBeVisible();
  await page.locator("button:visible", { hasText: "All classes" }).click();
  await page.getByRole("option", { name: "S", exact: true }).click();
  await expect(page.locator('[data-testid="track-lap-count"]:visible')).toHaveText("Laps (2)");
  await expect(rows).toHaveCount(2);
});

test("laps tab hides class column and filter when the game reports no class", async ({ page }) => {
  await openLapsWith(page, THREE_SESSIONS.map((lap) => ({ ...lap, carClass: "", pi: 0 })));
  await expect(page.locator('tbody tr[data-testid^="track-lap-"]')).toHaveCount(9);
  await expect(page.getByRole("columnheader", { name: "Class", exact: true })).toHaveCount(0);
  await expect(page.locator("button:visible", { hasText: "All classes" })).toHaveCount(0);
});

test("laps tab scrolls a long list with the filters and table header kept in view", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const laps = paceFixture(Array.from({ length: 60 }, (_, index): PaceFixtureLap => [1000 + index, 1, "1", 90 + index / 10, [30, 30, 30], "soft"]));
  await openLapsWith(page, laps);
  const table = page.locator('[data-slot="table-container"]:visible');
  // A collapsed table would scroll inside a header-high box instead of the page column.
  expect((await table.boundingBox())?.height ?? 0).toBeGreaterThan(1000);
  await page.getByTestId("track-lap-1059").scrollIntoViewIfNeeded();
  await expect(page.getByTestId("track-lap-1059")).toBeInViewport();
  await expect(page.locator("button:visible", { hasText: "All classes" })).toBeInViewport();
  const filterBottom = (await page.locator("button:visible", { hasText: "All classes" }).boundingBox())?.y ?? Infinity;
  const header = page.getByRole("columnheader", { name: "Car", exact: true });
  await expect(header).toBeInViewport();
  expect((await header.boundingBox())?.y ?? 0).toBeGreaterThan(filterBottom);
});

test("laps tab keeps the stats layout and labels each scope when there are no laps", async ({ page }) => {
  await openLapsWith(page, []);
  const visible = (testId: string) => page.locator(`[data-testid="${testId}"]:visible`);

  await expect(visible("pace-empty")).toHaveText("No laps recorded yet");
  await expect(visible("pace-best")).toContainText("—");
  await expect(visible("pace-theoretical-total")).toHaveText("—");
  for (const panel of ["pace-tile-consistency", "pace-tile-left-on-table"]) await expect(visible(panel)).toContainText("last 100");
  for (const panel of ["pace-distribution", "pace-sector-ranges", "pace-by-lap-number"]) await expect(visible(panel)).toContainText("last 100");
  await expect(visible("pace-consistency-chart")).toContainText("—");
});

test("stored laps report the tyre compound their telemetry recorded", async ({ request }) => {
  const game = SEEDED_GAME_CASES.find((candidate) => candidate.gameId === "f1-2025");
  if (!game) throw new Error("F1 25 fixture is missing");
  const compounds = async () => {
    const response = await request.get(`/api/tracks/${encodeURIComponent(game.trackId)}/all-laps?gameId=${game.gameId}`);
    expect(response.ok()).toBe(true);
    return (await response.json() as { tyreCompound: string | null }[]).map((lap) => lap.tyreCompound);
  };
  expect((await compounds()).length).toBeGreaterThan(0);
  await expect.poll(compounds, { timeout: 30_000 }).not.toContain(null);
});
