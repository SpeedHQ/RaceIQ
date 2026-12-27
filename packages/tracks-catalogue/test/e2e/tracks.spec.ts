import { expect, test, type Page } from "@playwright/test";

import { runtime } from "@raceiq/e2e-support/config/runtime";
import { collectBrowserErrors } from "@raceiq/e2e-support/support/browser-errors";
import { SEEDED_GAME_CASES } from "@raceiq/e2e-support/support/seeded/cases";
import { cleanDisposable, importDisposableLap } from "@raceiq/e2e-support/support/session-fixtures";

import type { LogbookResponse, LogbookVisit } from "@raceiq/shared/racing/laps/logbook";
import type { TrackLap } from "../../contracts/laps";
import type { TrackInfo } from "@raceiq/shared/racing/tracks/track-info";
import type { TimeAttackRouteResponse } from "../../contracts/time-attack";

const ONE_PIXEL_PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=", "base64");

/**
 * STUBBED DATA: CI has no AC EVO install, so the install check, satellite photo and road chart answer as if the
 * game's files were available.
 */
async function stubEvoSceneFilesAvailable(page: Page) {
  await page.route("**/api/replay/game-installs/ac-evo", (route) => route.fulfill({ json: { directory: "/stub/ac-evo", source: "manual", detected: true } }));
  await page.route("**/api/replay/evo-scene/satellite?*", (route) => route.fulfill({ contentType: "image/png", body: ONE_PIXEL_PNG }));
  await page.route("**/api/replay/evo-scene/road-chart?*", (route) => new URL(route.request().url()).searchParams.has("level")
    ? route.fulfill({ contentType: "image/png", body: ONE_PIXEL_PNG })
    : route.fulfill({ json: { tileM: 512, tilePx: 1024, levels: { 0: [[0, 0]] } } }));
}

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
  await page.routeWebSocket(/\/ws(\?|$)/, (socket) => {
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
  await page.getByTestId(`logbook-film-${game.trackId}`).click();
  await page.getByRole("link", { name: "Open track", exact: true }).click();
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

async function openTrackFromLogbook(page: import("@playwright/test").Page, request: import("@playwright/test").APIRequestContext, game: (typeof SEEDED_GAME_CASES)[number]) {
  await page.goto(`/${game.prefix}/tracks`, { waitUntil: "domcontentloaded" });
  const search = page.getByRole("searchbox", { name: "Search tracks", exact: true });
  await expect(search).toBeVisible({ timeout: 20_000 });
  await search.fill("definitely-no-seeded-track");
  await expect(page.getByText("Nothing you have driven matches this search.", { exact: true })).toBeVisible();
  await expect(page.getByText("0 venues you have not driven yet", { exact: true })).toBeVisible();
  await search.fill("");

  const logbookResponse = await request.get("/api/logbook", { headers: { "X-Game-Id": game.gameId } });
  expect(logbookResponse.ok()).toBe(true);
  const catalog = await (await request.get("/api/tracks", { params: { gameId: game.gameId } })).json() as TrackInfo[];
  const freeRoam = new Set(catalog.filter((track) => track.category === "free-roam").map((track) => track.id));
  const visits = (await logbookResponse.json() as LogbookResponse).visits.filter((visit) => !freeRoam.has(visit.trackId));
  const strip = page.getByRole("group", { name: "Tracks you have driven, latest first", exact: true });
  await expect(strip.getByRole("button")).toHaveCount(new Set(visits.map((visit) => visit.trackId)).size);
  await expect(page.getByTestId(`logbook-film-${visits[0].trackId}`)).toHaveAttribute("aria-pressed", "true");
  const driven = page.getByTestId(`logbook-film-${game.trackId}`);
  await driven.click();
  await expect(driven).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("logbook-detail").getByRole("heading", { name: game.trackName, exact: true })).toBeVisible();
  await search.fill(game.trackName);
  await expect(driven).toBeVisible();
  await search.fill("");
  await page.evaluate(() => document.documentElement.setAttribute("data-same-document", ""));
  await page.getByRole("link", { name: "Open track", exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("data-same-document", "");
  await expect(page).toHaveURL(new RegExp(`/${game.prefix}/tracks/.+/?$`));
  const trackHeading = new RegExp(`^${game.trackName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:\\s+-\\s+.+)?$`);
  await expect(page.getByText(trackHeading).first()).toBeVisible();
}

for (const game of SEEDED_GAME_CASES) {
  if (game.gameId === "acc") continue;
  test(`${game.name} tracks support search, selection, map, and capability routes`, async ({ page, request }) => {
    // Guide videos embed YouTube; CI runners reach it only through a proxy, so stub it to keep the check about RaceIQ.
    await page.route(/^https:\/\/www\.youtube\.com\//, (route) => route.fulfill({ status: 200, contentType: "text/html", body: "" }));
    const browserErrors = collectBrowserErrors(page);
    await openTrackFromLogbook(page, request, game);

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
    // No other spec waits for iRacing's Compare scene.
    const comparesLaps = game.gameId === "fm-2023" || game.gameId === "iracing";
    if (comparesLaps) await expect(lapCheckboxes.nth(1)).toBeVisible();
    if ((await lapCheckboxes.count()) >= 2) {
      await lapCheckboxes.nth(0).check();
      await lapCheckboxes.nth(1).check();
      const compare = page.getByRole("button", { name: "Compare", exact: true });
      await expect(compare).toBeVisible();
      await expect(compare).toBeEnabled();
      if (comparesLaps) {
        await compare.click();
        await expect(page).toHaveURL(/\/compare\?/);
        // Comparison synchronizes its selectors into history after mounting.
        // Wait for loaded data before exercising Back so that navigation has settled.
        await expect(page.locator("[data-spectate-scene]")).toHaveAttribute("data-scene-ready", "true", { timeout: 30_000 });
        await page.goBack();
        await expect(page).toHaveURL(/\/laps\/?$/);
      }
    }

    if (game.gameId === "f1-2025") {
      const compounds = async () => {
        const response = await request.get(`/api/tracks/${encodeURIComponent(game.trackId)}/all-laps?gameId=${game.gameId}`);
        expect(response.ok()).toBe(true);
        return (await response.json() as { tyreCompound: string | null }[]).map((lap) => lap.tyreCompound);
      };
      expect((await compounds()).length).toBeGreaterThan(0);
      await expect.poll(compounds, { message: "stored laps report the tyre compound their telemetry recorded", timeout: 30_000 }).not.toContain(null);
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

/** Visits with known times: a gain, an invalid lap faster than the best, and a combination without a valid lap. */
function fixtureVisits(trackIds: [string, string], carIds: [string, string]): LogbookVisit[] {
  const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
  return [
    { sessionId: 9004, trackId: trackIds[0], carId: carIds[0], createdAt: daysAgo(0), laps: [{ id: 41, time: 90, valid: false }, { id: 42, time: 100.5, valid: true }] },
    { sessionId: 9003, trackId: trackIds[0], carId: carIds[0], createdAt: daysAgo(1), laps: [{ id: 31, time: 101.5, valid: true }] },
    { sessionId: 9002, trackId: trackIds[1], carId: carIds[1], createdAt: daysAgo(20), laps: [{ id: 21, time: 99, valid: false }] },
  ];
}

test("tracks show the best lap, its gain and every visit from the driving history", async ({ page, request }) => {
  const response = await request.get("/api/cars", { headers: { "X-Game-Id": "fm-2023" } });
  const [first, second] = await response.json() as { id: string }[];
  // STUBBED DATA: visits with known times. The real response is covered by the per-game tests above.
  await page.route("**/api/logbook", (route) => route.fulfill({ json: { visits: fixtureVisits(["5", "860"], [first.id, second.id]) } satisfies LogbookResponse }));
  await page.goto("/fm23/tracks", { waitUntil: "domcontentloaded" });

  const detail = page.getByTestId("logbook-detail");
  await expect(detail).toContainText("1:40.500", { timeout: 20_000 });
  await expect(detail).toContainText("1.000 s faster than before");
  await expect(detail.getByRole("img", { name: "Map of Road America", exact: true }).locator("[data-turn]").first()).toBeAttached();
  await expect(detail.getByRole("img", { name: "Every lap in order, lower is faster", exact: true }).locator("[data-best-lap]")).toHaveCount(1);
  await expect(detail.getByRole("link", { name: "Review best lap", exact: true })).toHaveAttribute("href", /\/fm23\/sessions\/9004\/replay\/42$/);
  const visits = page.locator("section").filter({ has: page.getByRole("heading", { name: "Your visits", exact: true }) });
  await expect(visits).toContainText("Today");
  await expect(visits).toContainText("Yesterday");
  await expect(page.getByTestId("logbook-similar").getByRole("link")).toHaveCount(3);
  await expect(page.getByTestId("logbook-venue-5")).toHaveCount(0);

  await page.getByTestId("logbook-film-860").click();
  await expect(detail).toContainText("No valid lap yet");
  await expect(detail).not.toContainText("faster than before");
  await expect(detail.getByRole("link", { name: "Review best lap", exact: true })).toHaveCount(0);
  await expect(detail.getByRole("link", { name: "Open track", exact: true })).toBeVisible();
});

test("a best lap opens its review and a new venue opens its track page", async ({ page, request }) => {
  const { visits } = await (await request.get("/api/logbook", { headers: { "X-Game-Id": "fm-2023" } })).json() as LogbookResponse;
  const timed = visits.find((visit, index) => visits.findIndex(({ trackId }) => trackId === visit.trackId) === index && visit.laps.some((lap) => lap.valid));
  if (!timed) throw new Error("No seeded Forza track has a valid lap on its latest visit");
  await page.goto("/fm23/tracks", { waitUntil: "domcontentloaded" });
  await page.getByTestId(`logbook-film-${timed.trackId}`).click();
  await page.getByRole("link", { name: "Review best lap", exact: true }).click();
  await expect(page).toHaveURL(/\/fm23\/sessions\/\d+\/replay\/\d+(?:\?|$)/);
  await expect(page.getByRole("slider", { name: "Replay position", exact: true })).toBeVisible({ timeout: 30_000 });
  await page.goto("/fm23/tracks", { waitUntil: "domcontentloaded" });
  const venue = page.locator('[data-testid^="logbook-venue-"]').first();
  const trackId = (await venue.getAttribute("data-testid"))!.replace("logbook-venue-", "");
  await venue.click();
  await expect(page).toHaveURL(new RegExp(`/fm23/tracks/${trackId}/?$`));
});

test("tracks without driving list new venues, and a failed request offers a retry", async ({ page }) => {
  await page.route("**/api/logbook", (route) => route.fulfill({ status: 500, json: { error: "failed" } }));
  await page.goto("/fm23/tracks", { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("alert").filter({ hasText: "Could not load your driving history." })).toBeVisible({ timeout: 20_000 });
  await page.unroute("**/api/logbook");
  await page.route("**/api/logbook", (route) => route.fulfill({ json: { visits: [] } satisfies LogbookResponse }));
  await page.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(page.getByText("No driving yet. Drive a lap and it appears here.", { exact: true })).toBeVisible();
  await expect(page.getByTestId("logbook-detail")).toHaveCount(0);
  await expect(page.locator('[data-testid^="logbook-venue-"]').first()).toBeVisible();
});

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

test("AC EVO Eifel free roam opens an explorable road map", async ({ page }) => {
  const browserErrors = collectBrowserErrors(page);
  await stubEvoSceneFilesAvailable(page);
  // STUBBED DATA: the catalogue as the real backend returns it, except the Eifel card reports one saved run.
  // The server-side count from real saved runs is covered by apps/backend/test/integration/runtime/ac-evo-time-attack.test.ts.
  await page.route(/\/api\/tracks(\?.*)?$/, async (route) => {
    const response = await route.fetch();
    const tracks = (await response.json()) as { category?: string; lapCount?: number }[];
    await route.fulfill({ response, json: tracks.map((track) => (track.category === "free-roam" ? { ...track, lapCount: 1 } : track)) });
  });
  await page.goto("/ac-evo/tracks", { waitUntil: "domcontentloaded" });
  // Free roam sits on top as a card, above the Circuits tab; the circuits page does not repeat it.
  const hero = page.getByTestId("free-roam-hero");
  await expect(hero.locator("[data-track-map-layers=roads] path.road")).toHaveCount(1, { timeout: 20_000 });
  await expect(hero.getByTestId("free-roam-hero-interactive")).toHaveText("Interactive map");
  await expect(hero).toContainText("1 recording");
  await expect(hero).not.toContainText("1 recordings");
  await expect(hero).not.toContainText(/\d+ laps?\b/);
  // A card, not a full-width banner.
  expect((await hero.boundingBox())!.width).toBeLessThan(page.viewportSize()!.width * 0.6);
  await expect(page.getByRole("tab", { name: "Circuits", selected: true })).toBeVisible();
  await expect(page.getByTestId(`logbook-venue-${JSON.stringify(["Eifel", "Freeroam"])}`)).toHaveCount(0);
  await expect(page.locator('[data-testid^="logbook-venue-"]').first()).toBeVisible();

  // The Time Attack and Sprints tabs have their own URLs, list their own routes, and keep the card on top
  // without remounting it: a marker on the card's DOM node survives the tab switches.
  await hero.evaluate((element) => element.setAttribute("data-mounted-before-tab-switch", ""));
  await page.getByRole("tab", { name: "Sprints" }).click();
  await expect(page).toHaveURL(/\/ac-evo\/tracks\/sprint-race\/?$/);
  await expect(page.locator('[data-testid^="free-roam-route-sr_"]')).toHaveCount(6);
  await expect(page.locator('[data-testid^="free-roam-route-ta_"]')).toHaveCount(0);
  await page.getByRole("tab", { name: "Time Attack" }).click();
  await expect(page).toHaveURL(/\/ac-evo\/tracks\/time-attack\/?$/);
  await expect(page.locator('[data-testid^="free-roam-route-ta_"]')).toHaveCount(11);
  await expect(page.locator('[data-testid^="free-roam-route-sr_"]')).toHaveCount(0);
  await expect(page.getByTestId("logbook-new-venues")).toHaveCount(0);
  await expect(hero).toHaveAttribute("data-mounted-before-tab-switch", "");
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(page.getByRole("tab", { name: "Time Attack", selected: true })).toBeVisible({ timeout: 20_000 });
  await expect(hero).toBeVisible();
  await page.getByRole("tab", { name: "Circuits" }).click();
  await expect(page).toHaveURL(/\/ac-evo\/tracks\/?$/);

  // The banner opens the interactive map.
  await hero.click();

  await expect(page.getByText("Eifel - Freeroam")).toBeVisible();
  await expect(page.getByRole("tab", { name: /^Laps/ })).toHaveCount(0);
  const map = page.locator("[data-track-map-layers=roads]");
  const view = map.locator("[data-map-layer]");
  await expect(map.locator("text.town")).toHaveCount(14);
  await expect(map.locator("[data-marker-type]")).toHaveCount(79);

  // POI search ignores accents, filters list and map, and a pick focuses the place.
  const pois = page.getByRole("complementary", { name: "Points of interest" });
  const search = pois.getByRole("searchbox", { name: "Search places" });
  await search.fill("burgruine nurburg");
  await expect(pois.getByRole("listitem")).toHaveText(["Burgruine Nürburg"]);
  await expect(map.locator("[data-marker-type]")).toHaveCount(1);
  await pois.getByRole("button", { name: /Burgruine Nürburg/ }).click();
  await expect(view).toHaveAttribute("style", /scale\(6\)/);
  await expect(pois.getByText(/Medieval castle ruin/)).toBeVisible();
  await search.fill("zzzz");
  await expect(pois.getByText("No places match your search.")).toBeVisible();
  await expect(map.locator("[data-marker-type]")).toHaveCount(0);
  await page.getByRole("button", { name: "Reset map view" }).click();

  // Clicking a town (markers hidden, they sit over the labels) zooms in and centres it.
  const town = map.locator("text.town", { hasText: /^Nürburg$/ });
  await town.click();
  await expect(view).toHaveAttribute("style", /scale\(6\)/);
  const mapBox = (await map.boundingBox())!;
  const townBox = (await town.boundingBox())!;
  expect(Math.abs(townBox.x + townBox.width / 2 - (mapBox.x + mapBox.width / 2))).toBeLessThan(10);
  expect(Math.abs(townBox.y + townBox.height / 2 - (mapBox.y + mapBox.height / 2))).toBeLessThan(10);

  // Dragging pans the map rather than selecting or dragging it as an image; Reset returns the whole world.
  const drag = async (fromX: number, fromY: number) => {
    await page.mouse.move(fromX, fromY);
    await page.mouse.down();
    await page.mouse.move(fromX + 80, fromY + 40, { steps: 4 });
    await page.mouse.up();
  };
  const before = (await town.boundingBox())!;
  await drag(mapBox.x + 100, mapBox.y + 100);
  const after = (await town.boundingBox())!;
  expect(Math.round(after.x - before.x)).toBe(80);
  expect(Math.round(after.y - before.y)).toBe(40);
  expect(await page.evaluate(() => window.getSelection()?.toString() ?? "")).toBe("");
  await page.getByRole("button", { name: "Reset map view" }).click();
  await expect(view).toHaveAttribute("style", /translate\(0px, 0px\) scale\(1\)/);

  // A drag that starts on a marker pans too, without selecting it.
  await search.fill("");
  await expect(map.locator("[data-marker-type]")).toHaveCount(79);
  const marker = map.locator("[data-marker-type]").first();
  const markerBox = (await marker.boundingBox())!;
  await drag(markerBox.x + markerBox.width / 2, markerBox.y + markerBox.height / 2);
  await expect(view).toHaveAttribute("style", /translate\(80px, 40px\) scale\(1\)/);
  await expect(marker).toHaveAttribute("aria-pressed", "false");
  // Markers cluster in villages; isolate one before clicking it on the map.
  await search.fill("verborgene strecke");
  const hidden = map.locator("[data-marker-type]");
  await expect(hidden).toHaveAttribute("aria-pressed", "false");
  await hidden.click();
  await expect(hidden).toHaveAttribute("aria-pressed", "true");

  expect(browserErrors.errors, "Eifel free roam browser errors").toEqual([]);
});

const EIFEL_TRACK_ID = encodeURIComponent(JSON.stringify(["Eifel", "Freeroam"]));
const TIME_ATTACK_API = "**/api/ac-evo/free-roam/eifel/routes/time-attack";

/**
 * STUBBED DATA: contract-shaped runs for one real route. The route (name, gates, sectors) comes from the real
 * backend; only `laps` is replaced. The un-stubbed recording path is covered by apps/backend/test/integration/runtime/ac-evo-time-attack.test.ts.
 */
async function stubTimeAttackRuns(page: import("@playwright/test").Page, routeId: string, laps: TrackLap[]) {
  await page.route(`${TIME_ATTACK_API}/${routeId}`, async (route) => {
    const response = await route.fetch();
    const { route: real } = (await response.json()) as { route: unknown };
    await route.fulfill({ response, json: { route: real, laps } });
  });
}

test("AC EVO Eifel time attack lists every route un-stubbed, then reuses the track laps view for stubbed runs", async ({ page, request }) => {
  const browserErrors = collectBrowserErrors(page);
  await stubEvoSceneFilesAvailable(page);
  // The Tracks page's Time Attack tab lists every route as a card (TA-1).
  await page.goto("/ac-evo/tracks/time-attack", { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("tab", { name: "Time Attack", selected: true })).toBeVisible({ timeout: 20_000 });

  // Real backend: all 11 routes, each with its outline, its seeded run count and no valid best time (TA-2).
  const summaries = (await (await request.get("/api/ac-evo/free-roam/eifel/routes/time-attack")).json()) as { routes: { id: string; name: string; runCount: number }[] };
  const cards = page.locator('[data-testid^="free-roam-route-ta_"]');
  await expect(cards).toHaveCount(11);
  await expect(cards.getByText(/^Best /)).toHaveCount(0);
  for (const route of summaries.routes) {
    await expect(page.getByTestId(`free-roam-route-${route.id}`).getByText(`${route.runCount} ${route.runCount === 1 ? "recording" : "recordings"}`, { exact: true })).toBeVisible();
  }
  // The outline fills the card's map area rather than shrinking to an icon.
  expect((await cards.first().getByTestId("time-attack-route-outline").boundingBox())!.height).toBeGreaterThan(100);
  const first = summaries.routes.find((route) => route.runCount === 0)!;

  // The free-roam map page is a map only: no Time Attack tab.
  await page.goto(`/ac-evo/tracks/${EIFEL_TRACK_ID}`, { waitUntil: "domcontentloaded" });
  await expect(page.locator("[data-marker-type]").first()).toBeVisible({ timeout: 20_000 });
  await expect(page.getByRole("tab", { name: "Time Attack" })).toHaveCount(0);
  await page.goto("/ac-evo/tracks/time-attack", { waitUntil: "domcontentloaded" });

  // A card opens the route page (TA-3, TA-8, TA-9); the real route has no runs.
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.getByTestId(`free-roam-route-${first.id}`).click();
  await expect(page).toHaveURL(new RegExp(`/time-attack/${first.id}$`));
  await expect(page.getByText(first.name)).toBeVisible();
  const detail = (await (await request.get(`/api/ac-evo/free-roam/eifel/routes/time-attack/${first.id}`)).json()) as TimeAttackRouteResponse;
  const { route } = detail;

  // Map left, facts right, like a circuit's track detail page.
  const map = page.locator("[data-track-map-layers=roads]");
  const facts = page.getByTestId("time-attack-route-facts");
  await expect(facts).toBeVisible();
  const mapBox = (await map.boundingBox())!;
  const factsBox = (await facts.boundingBox())!;
  expect(mapBox.x + mapBox.width).toBeLessThanOrEqual(factsBox.x + 1);
  expect(Math.abs(mapBox.y - factsBox.y)).toBeLessThan(2);

  // Gates, muted: start and finish keep a coloured ring on the same surface fill as checkpoints.
  const gates = map.locator("[data-gate-kind]");
  await expect(gates).toHaveCount(first.checkpointCount + 2);
  const start = gates.locator("xpath=self::*[@data-gate-kind='start']");
  const finish = gates.locator("xpath=self::*[@data-gate-kind='finish']");
  await expect(start).toHaveCount(1);
  await expect(finish).toHaveCount(1);
  // Badges sit beside the road, each joined to its gate point by a leader line.
  const leaders = map.getByTestId("time-attack-gate-leader");
  await expect(leaders).toHaveCount(first.checkpointCount + 2);
  const startPoint = (await leaders.first().locator("circle").boundingBox())!;
  const startBadge = (await start.boundingBox())!;
  const offset = Math.hypot(startBadge.x + startBadge.width / 2 - (startPoint.x + startPoint.width / 2), startBadge.y + startBadge.height / 2 - (startPoint.y + startPoint.height / 2));
  expect(offset).toBeGreaterThan(25);
  expect(offset).toBeLessThan(35);
  const checkpointFill = await gates.locator("xpath=self::*[@data-gate-kind='checkpoint']").first().evaluate((element) => getComputedStyle(element).backgroundColor);
  await expect(start).toHaveCSS("background-color", checkpointFill);
  await expect(finish).toHaveCSS("background-color", checkpointFill);
  await expect(start).not.toHaveCSS("background-color", "rgb(52, 211, 153)");
  await expect(finish).not.toHaveCSS("background-color", "rgb(239, 68, 68)");
  await expect(start).toHaveAttribute("aria-label", "Start");
  await expect(finish).toHaveAttribute("aria-label", "Finish");

  // The white line follows the road path, and the map opens zoomed to it.
  const line = page.getByTestId("time-attack-route-line").locator("polyline").first();
  await expect(line).toHaveCSS("stroke", "rgb(255, 255, 255)");
  expect((await line.getAttribute("points"))!.split(" ")).toHaveLength(route.path.length);
  await expect.poll(async () => Number(/scale\(([\d.]+)\)/.exec((await map.locator("[data-map-layer]").getAttribute("style")) ?? "")?.[1])).toBeGreaterThan(1);

  // Facts: length, corner count, legs and segments from the API.
  const cornerCount = route.segments.filter((segment) => segment.kind === "corner").length;
  await expect(facts).toContainText(`${(route.lengthM / 1000).toFixed(2)} km`);
  const legRows = page.getByTestId("time-attack-leg");
  await expect(legRows).toHaveCount(first.checkpointCount + 1);
  for (const [index, leg] of route.legs.entries()) {
    const cells = legRows.nth(index).locator("td");
    await expect(cells.nth(1)).toHaveText(String(Math.round(leg.distanceM)));
    await expect(cells.nth(2)).toHaveText(String(leg.corners));
    await expect(cells.nth(3)).toHaveText(String(Math.round(leg.longestStraightM)));
  }
  await expect(legRows.first().locator("td").first()).toHaveText("S → 1");
  await expect(legRows.last().locator("td").first()).toHaveText(`${first.checkpointCount} → F`);
  const segmentRows = page.getByTestId("time-attack-segment");
  await expect(segmentRows).toHaveCount(route.segments.length);
  await expect(page.locator('[data-testid="time-attack-segment"][data-segment-kind="corner"]')).toHaveCount(cornerCount);
  await expect(segmentRows.filter({ hasText: "T1" }).first()).toBeVisible();

  // Hovering a segment highlights its stretch of the path.
  const firstSegment = route.segments[0]!;
  await segmentRows.first().hover();
  const highlight = page.getByTestId("time-attack-route-highlight");
  await expect(highlight).toBeVisible();
  expect((await highlight.getAttribute("points"))!.split(" ")).toHaveLength(firstSegment.endIndex - firstSegment.startIndex + 1);

  // Three sectors, checkpoint to checkpoint, each listing its gates and corners; hovering one highlights its stretch.
  expect(route.sectors).toHaveLength(3);
  const gateCount = route.legs.length + 1;
  for (const sector of route.sectors) {
    expect(sector.endM - sector.startM).toBeCloseTo(route.legs.slice(sector.fromGate, sector.toGate).reduce((sum, leg) => sum + leg.distanceM, 0), 3);
    const card = page.getByTestId(`time-attack-sector-${sector.number}`);
    await expect(card.getByTestId("time-attack-sector-gates")).toHaveText(`${sector.fromGate === 0 ? "S" : sector.fromGate} → ${sector.toGate === gateCount - 1 ? "F" : sector.toGate}`);
    await expect(card).toContainText(`${Math.round(sector.startM)} – ${Math.round(sector.endM)} m`);
    if (sector.corners.length) await expect(card).toContainText(sector.corners.map((corner) => `T${corner}`).join(", "));
  }
  expect(route.sectors.map((sector) => [sector.fromGate, sector.toGate]).flat()).toEqual([0, route.sectors[0]!.toGate, route.sectors[0]!.toGate, route.sectors[1]!.toGate, route.sectors[1]!.toGate, gateCount - 1]);
  const middle = route.sectors[1]!;
  await page.getByTestId("time-attack-sector-2").hover();
  expect((await highlight.getAttribute("points"))!.split(" ")).toHaveLength(middle.endIndex - middle.startIndex + 1);

  // Runs live on their own page, reached from the tab and back.
  await page.getByRole("tab", { name: "Runs" }).click();
  await expect(page).toHaveURL(new RegExp(`/time-attack/${first.id}/runs$`));
  await expect(page.getByText("No laps recorded yet").locator("visible=true")).toBeVisible();
  await page.getByRole("tab", { name: "Info" }).click();
  await expect(page).toHaveURL(new RegExp(`/time-attack/${first.id}$`));
  await expect(facts).toBeVisible();

  // Unknown route: not found, and back returns to the Tracks page's Time Attack tab.
  await page.goto(`/ac-evo/tracks/${EIFEL_TRACK_ID}/time-attack/ta_does_not_exist`, { waitUntil: "domcontentloaded" });
  await expect(page.getByTestId("time-attack-route-not-found")).toHaveText("Route not found");
  await page.getByRole("button", { name: /Back/ }).click();
  await expect(page).toHaveURL(/\/ac-evo\/tracks\/time-attack\/?$/);
  await expect(cards).toHaveCount(11);
  expect(browserErrors.errors.filter((error) => !/404/.test(error)), "Time attack browser errors").toEqual([]);

  // Runs page of another route, stubbed with 30 runs (shares this test's setup).
  const routeId = summaries.routes.find((route) => route.id !== first.id)!.id;
  // 30 runs, one second apart; run 2 missed a checkpoint, so its middle sector is untimed (0).
  const runs: TrackLap[] = Array.from({ length: 30 }, (_, index) => {
    const lapTime = 123.545 + index;
    return {
      processing: { state: "ready", stage: null, error: null },
      lapId: 800 + index,
      lapNumber: index + 1,
      lapTime,
      carId: "ks_porsche_911_gt3_rs",
      carName: "Porsche 911 GT3 RS",
      carClass: "E",
      pi: 0,
      createdAt: "2026-12-10 13:06:11",
      sessionId: 97,
      sectorTimes: index === 1 ? [40.5, 0, lapTime - 40.5] : [40 + index / 2, 41 + index / 4, lapTime - 81 - (3 * index) / 4],
      isValid: true,
      classification: null,
      invalidReason: null,
      division: null,
      notes: null,
    };
  });
  await stubTimeAttackRuns(page, routeId, runs);
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto(`/ac-evo/tracks/${EIFEL_TRACK_ID}/time-attack/${routeId}/runs`, { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("tab", { name: "Runs (30)", selected: true })).toBeVisible({ timeout: 20_000 });

  // The same lap table as a circuit: fastest first, every run listed, sector columns, the best lap highlighted.
  const rows = page.locator('tbody tr[data-testid^="track-lap-"]');
  await expect(rows).toHaveCount(30);
  await expect(rows.nth(0)).toContainText("2:03.545");
  await expect(rows.nth(1)).toContainText("2:04.545");
  await expect(page.getByRole("columnheader", { name: "S3", exact: true })).toBeVisible();
  // An untimed sector shows a dash rather than 0:00.000.
  await expect(rows.nth(1).locator("td").filter({ hasText: /^—$/ })).toHaveCount(1);

  // The same pace statistics as a circuit, without a community leaderboard to tab to.
  await expect(page.locator('[data-testid="pace-panel"]:visible')).toBeVisible();
  await expect(page.locator('[data-testid="pace-theoretical-total"]:visible')).toBeVisible();
  await expect(page.getByRole("tab", { name: "Community" })).toHaveCount(0);

  // A run opens its saved lap's replay (TA-4).
  await rows.nth(2).getByRole("button", { name: "Replay" }).click();
  await expect(page).toHaveURL(/\/ac-evo\/sessions\/97\/replay\/802$/);
});

test("AC EVO Eifel sprint race routes open an info page without runs and draw road edges in 3D without scenery", async ({ page, request }) => {
  // A driver without AC EVO installed: the scene reader reports the installation unavailable.
  await page.route("**/api/replay/evo-scene/free-roam-venue*", (route) => route.fulfill({ status: 503, json: { error: "unavailable" } }));
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto("/ac-evo/tracks/sprint-race", { waitUntil: "domcontentloaded" });
  const card = page.getByTestId("free-roam-route-sr_adenau");
  await expect(card).toBeVisible({ timeout: 20_000 });
  // Sprint races are not recorded: no best time, no run count.
  await expect(card).not.toContainText("recording");
  await card.click();
  await expect(page).toHaveURL(/\/sprint-race\/sr_adenau$/);
  await expect(page.getByText("Adenau Rennen").first()).toBeVisible();
  await expect(page.getByTestId("time-attack-route-facts")).toBeVisible();
  await expect(page.getByRole("tab", { name: /^Runs/ })).toHaveCount(0);
  await page.getByRole("button", { name: /Back/ }).click();
  await expect(page).toHaveURL(/\/ac-evo\/tracks\/sprint-race\/?$/);
  await page.goto(`/ac-evo/tracks/${EIFEL_TRACK_ID}/sprint-race/sr_adenau`, { waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: "3D", exact: true }).click({ timeout: 20_000 });
  const scene = page.locator("[data-free-roam-scene-state]");
  await expect(scene).toHaveAttribute("data-free-roam-scene-state", "unavailable", { timeout: 20_000 });
  await expect(scene).toHaveAttribute("data-free-roam-road-edges", "true");
  await expect(scene.getByRole("status")).toHaveText("AC EVO installation or scene reader unavailable. Showing the road edges.");

  // Replays of a run fetch the same edges: the free-roam map's boundary is its route's.
  const detail = (await (await request.get(`/api/ac-evo/free-roam/eifel/routes/sprint-race/sr_adenau`)).json()) as TimeAttackRouteResponse;
  const boundaries = (await (await request.get(`/api/track-boundaries/${EIFEL_TRACK_ID}?gameId=ac-evo&routeId=sr_adenau`)).json()) as { leftEdge: unknown[]; rightEdge: unknown[]; centerLine: unknown[]; coordSystem: string };
  expect(boundaries.leftEdge).toEqual(detail.route.leftEdge);
  expect(boundaries.rightEdge).toEqual(detail.route.rightEdge);
  expect(boundaries.centerLine).toEqual(detail.route.path);
  expect(boundaries.coordSystem).toBe("ac-evo");
  expect(await (await request.get(`/api/track-boundaries/${EIFEL_TRACK_ID}?gameId=ac-evo`)).json()).toBeNull();
  expect(await (await request.get(`/api/track-boundaries/${EIFEL_TRACK_ID}?gameId=ac-evo&routeId=sr_does_not_exist`)).json()).toBeNull();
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

test("laps tab shows pace over recent laps, theoretical best and every lap in one flat table", async ({ page }) => {
  const errors = collectBrowserErrors(page);
  await openLapsWith(page, THREE_SESSIONS);
  const visible = (testId: string) => page.locator(`[data-testid="${testId}"]:visible`);
  const rows = page.locator('tbody tr[data-testid^="track-lap-"]');
  await expect(rows).toHaveCount(9);
  await expect(page.getByRole("columnheader", { name: "Car", exact: true })).toBeVisible();
  await expect(rows.nth(1)).toHaveAttribute("data-testid", "track-lap-302");
  await expect(rows.last()).toHaveAttribute("data-testid", "track-lap-103");
  await expect(page.getByRole("columnheader", { name: "Tires", exact: true })).toBeVisible();
  await expect(page.locator('[data-testid="track-lap-202"]')).toContainText("Medium");
  await expect(page.locator('[data-testid="track-lap-304"]')).toContainText("—");
  await expect(page.locator("button:visible", { hasText: "Game splits" })).toHaveCount(0);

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
  await expect(rows.first()).toHaveAttribute("data-testid", "track-lap-303");
  await expect(page.getByTestId("track-lap-302")).toContainText("—");
  await expect(page.getByTestId("track-lap-301")).toContainText("+0.500");
  expect(errors.errors).toEqual([]);
});

test("laps tab stats and table follow the tyre filter", async ({ page }) => {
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
});

test("laps tab omits sector, tyre and class features the laps cannot support", async ({ page }) => {
  const laps = paceFixture([[11, 1, "1", 92, null, null], [12, 1, "1", 91.5, null, null]]);
  await openLapsWith(page, laps.map((lap) => ({ ...lap, carClass: "", pi: 0 })));
  const visible = (testId: string) => page.locator(`[data-testid="${testId}"]:visible`);

  await expect(page.locator('tbody tr[data-testid^="track-lap-"]')).toHaveCount(2);
  await expect(visible("pace-best")).toContainText("1:31.500");
  await expect(visible("pace-theoretical")).toHaveCount(0);
  await expect(visible("pace-sector-ranges")).toContainText("—");
  await expect(visible("pace-tile-left-on-table")).toContainText("—");
  await expect(visible("pace-tile-consistency")).toContainText("0.250s");
  await expect(visible("pace-tile-consistency")).not.toContainText("vs first session");
  await expect(page.locator("button:visible", { hasText: "All tyres" })).toHaveCount(0);
  await expect(page.getByRole("columnheader", { name: "Tires", exact: true })).toHaveCount(0);
  await expect(page.getByRole("columnheader", { name: "Class", exact: true })).toHaveCount(0);
  await expect(page.locator("button:visible", { hasText: "All classes" })).toHaveCount(0);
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

test("switching layout drops the lap selection of the previous layout", async ({ page }) => {
  await openLapsWith(page, THREE_SESSIONS);
  await page.getByTestId("track-lap-302").getByRole("checkbox").check();
  await expect(page.getByRole("button", { name: /Delete/ })).toBeVisible();
  await page.getByRole("combobox", { name: "Layout", exact: true }).click();
  await page.getByRole("option", { name: "Full Circuit", exact: true }).click();
  await expect(page).toHaveURL(/\/fm23\/tracks\/3\/laps$/);
  await expect(page.getByTestId("track-lap-302").getByRole("checkbox")).not.toBeChecked();
  await expect(page.getByRole("button", { name: /Delete/ })).toHaveCount(0);
});
