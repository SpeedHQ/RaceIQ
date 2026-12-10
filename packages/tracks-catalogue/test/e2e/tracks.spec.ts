import { expect, test } from "@playwright/test";

import { runtime } from "@raceiq/e2e-support/config/runtime";
import { collectBrowserErrors } from "@raceiq/e2e-support/support/browser-errors";
import { SEEDED_GAME_CASES } from "@raceiq/e2e-support/support/seeded/cases";
import { cleanDisposable, importDisposableLap } from "@raceiq/e2e-support/support/session-fixtures";

import type { TrackLap } from "../../contracts/laps";
import type { TimeAttackRouteResponse } from "../../contracts/time-attack";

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

test("track laps load 25 rows at a time while scrolling, under a sticky header", async ({ page }) => {
  const game = SEEDED_GAME_CASES.find((candidate) => candidate.gameId === "fm-2023");
  if (!game) throw new Error("FM23 fixture is missing");
  const browserErrors = collectBrowserErrors(page);
  // Seeded tracks hold only a few laps; repeat the real rows to reach 60 so the list spans three batches.
  await page.route("**/api/tracks/*/all-laps*", async (route) => {
    const response = await route.fetch();
    const laps = (await response.json()) as Array<{ lapId: number }>;
    const many = Array.from({ length: 60 }, (_, index) => ({ ...laps[index % laps.length], lapId: 900_000 + index }));
    await route.fulfill({ response, json: many });
  });
  await page.setViewportSize({ width: 1400, height: 800 });
  await page.goto(`/${game.prefix}/tracks/${game.trackId}/laps`, { waitUntil: "domcontentloaded" });
  const rows = page.locator('tbody tr[data-testid^="track-lap-"]');
  await expect(rows).toHaveCount(25, { timeout: 20_000 });

  const scroller = page.locator("table").locator("xpath=ancestor::div[contains(@class,'overflow-auto')][1]");
  const header = page.locator("thead");
  const headerTop = (await header.boundingBox())!.y;
  await scroller.evaluate((element) => element.scrollTo(0, element.scrollHeight));
  await expect(rows).toHaveCount(50);
  await scroller.evaluate((element) => element.scrollTo(0, element.scrollHeight));
  await expect(rows).toHaveCount(60);
  await expect(page.getByTestId("track-laps-load-more")).toHaveCount(0);
  expect(Math.abs((await header.boundingBox())!.y - headerTop)).toBeLessThan(2);

  // A new sort starts again from the first batch.
  await page.getByRole("columnheader", { name: /Time/ }).first().click();
  await expect(rows).toHaveCount(25);
  expect(browserErrors.errors, "track lap batching browser errors").toEqual([]);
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

test("AC EVO Eifel free roam opens an explorable road map", async ({ page }) => {
  const browserErrors = collectBrowserErrors(page);
  await page.goto("/ac-evo/tracks", { waitUntil: "domcontentloaded" });
  // Free roam sits on top as a card, above the Circuits tab; the circuit grid no longer holds it.
  const hero = page.getByTestId("free-roam-hero");
  await expect(hero.locator("[data-track-map-layers=roads] path.road")).toHaveCount(1, { timeout: 20_000 });
  await expect(hero.getByTestId("free-roam-hero-interactive")).toHaveText("Interactive map");
  await expect(hero).toContainText(/\d+ recordings?/);
  await expect(hero).not.toContainText(/\d+ laps?\b/);
  // A card, not a full-width banner.
  expect((await hero.boundingBox())!.width).toBeLessThan(page.viewportSize()!.width * 0.6);
  await expect(page.getByRole("tab", { name: "Circuits", selected: true })).toBeVisible();
  await expect(page.getByTestId(`track-card-${JSON.stringify(["Eifel", "Freeroam"])}`)).toHaveCount(0);
  await expect(page.locator('[data-testid^="track-card-"]').first()).toBeVisible();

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
  await expect(page.locator('[data-testid^="track-card-"]')).toHaveCount(0);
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
 * backend; only `laps` is replaced. The un-stubbed recording path is covered by apps/backend/test/runtime/ac-evo-time-attack.test.ts.
 */
async function stubTimeAttackRuns(page: import("@playwright/test").Page, routeId: string, laps: TrackLap[]) {
  await page.route(`${TIME_ATTACK_API}/${routeId}`, async (route) => {
    const response = await route.fetch();
    const { route: real } = (await response.json()) as { route: unknown };
    await route.fulfill({ response, json: { route: real, laps } });
  });
}

test("AC EVO Eifel time attack lists every route, un-stubbed", async ({ page, request }) => {
  const browserErrors = collectBrowserErrors(page);
  // The Tracks page's Time Attack tab lists every route as a card (TA-1).
  await page.goto("/ac-evo/tracks/time-attack", { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("tab", { name: "Time Attack", selected: true })).toBeVisible({ timeout: 20_000 });

  // Real backend, empty database: all 11 routes without runs, each with its outline and no best time (TA-2).
  const cards = page.locator('[data-testid^="free-roam-route-ta_"]');
  await expect(cards).toHaveCount(11);
  await expect(cards.getByText(/^Best /)).toHaveCount(0);
  await expect(cards.getByText("0 recordings")).toHaveCount(11);
  // The outline fills the card's map area rather than shrinking to an icon.
  expect((await cards.first().getByTestId("time-attack-route-outline").boundingBox())!.height).toBeGreaterThan(100);
  const summaries = (await (await request.get("/api/ac-evo/free-roam/eifel/routes/time-attack")).json()) as { routes: { id: string; name: string }[] };
  const first = summaries.routes[0]!;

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
});

test("AC EVO Eifel sprint race routes open an info page without runs", async ({ page }) => {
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
});

test("AC EVO Eifel time attack runs page reuses the track laps view with pace statistics", async ({ page, request }) => {
  const { routes } = (await (await request.get("/api/ac-evo/free-roam/eifel/routes/time-attack")).json()) as { routes: { id: string }[] };
  const routeId = routes[0]!.id;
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

  // The same lap table as a circuit: fastest first, 25 rows up front, sector columns, the best lap highlighted.
  const rows = page.locator('tbody tr[data-testid^="track-lap-"]');
  await expect(rows).toHaveCount(25);
  await expect(rows.nth(0)).toContainText("2:03.545");
  await expect(rows.nth(1)).toContainText("2:04.545");
  await expect(page.getByRole("columnheader", { name: "S3", exact: true })).toBeVisible();
  // An untimed sector shows a dash rather than 0:00.000.
  await expect(rows.nth(1).locator("td").filter({ hasText: /^—$/ })).toHaveCount(1);

  // The same pace statistics as a circuit, without a community leaderboard to tab to.
  await expect(page.getByText("Median").locator("visible=true")).toBeVisible();
  await expect(page.getByText("Theoretical best").locator("visible=true")).toBeVisible();
  await expect(page.getByRole("tab", { name: "Community" })).toHaveCount(0);

  // Incremental loading.
  await page.locator("table").locator("xpath=ancestor::div[contains(@class,'overflow-auto')][1]").evaluate((element) => element.scrollTo(0, element.scrollHeight));
  await expect(rows).toHaveCount(30);

  // A run opens its saved lap's replay (TA-4).
  await rows.nth(2).getByRole("button", { name: "Replay" }).click();
  await expect(page).toHaveURL(/\/ac-evo\/sessions\/97\/replay\/802$/);
});
