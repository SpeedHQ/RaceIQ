import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import type { GameId } from "@raceiq/shared/games/ids";
import type { LogbookResponse, LogbookVisit } from "@raceiq/shared/racing/laps/logbook";
import { collectBrowserErrors } from "@raceiq/e2e-support/support/browser-errors";
import { assertHealthySeededRoute } from "@raceiq/e2e-support/support/route-health";
import { SEEDED_GAME_CASES } from "@raceiq/e2e-support/support/seeded/cases";
import type { Car } from "../../contracts";

const SHELF_HEADING: Record<(typeof SEEDED_GAME_CASES)[number]["gameId"], string> = {
  "fm-2023": "All cars by maker",
  "f1-2025": "All teams",
  acc: "All cars by maker",
  "ac-evo": "All cars by maker",
  iracing: "All cars by class",
};

const strip = (page: Page) => page.getByRole("group", { name: "Cars you have driven, latest first", exact: true });
const detail = (page: Page) => page.getByTestId("logbook-detail");
const shelves = (page: Page) => page.getByTestId("logbook-shelves");

async function drivenCarIds(request: APIRequestContext, gameId: GameId): Promise<string[]> {
  const response = await request.get("/api/logbook", { headers: { "X-Game-Id": gameId } });
  expect(response.ok()).toBe(true);
  const { visits } = await response.json() as LogbookResponse;
  return [...new Set(visits.map((visit) => visit.carId))];
}

async function forzaTestCars(request: APIRequestContext): Promise<[Car, Car]> {
  const response = await request.get("/api/cars", { headers: { "X-Game-Id": "fm-2023" } });
  const cars = await response.json() as Car[];
  const first = cars.find((car) => car.make === "Ferrari" && car.specs?.imageUrl);
  const second = cars.find((car) => car.make === "Porsche" && car.specs?.imageUrl);
  expect(first && second).toBeTruthy();
  return [first!, second!];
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

for (const game of SEEDED_GAME_CASES) {
  test(`${game.name} cars lead with driven cars and list the whole catalog in shelves`, async ({ page, request }) => {
    const browserErrors = collectBrowserErrors(page);
    const carIds = await drivenCarIds(request, game.gameId);
    expect(carIds.length, "seeded driving").toBeGreaterThan(0);
    await page.goto(`/${game.prefix}/cars`, { waitUntil: "domcontentloaded" });

    const driven = strip(page).getByRole("button");
    await expect(driven).toHaveCount(carIds.length, { timeout: 20_000 });
    await expect(page.getByRole("heading", { name: "Your cars", exact: true })).toBeVisible();
    await assertHealthySeededRoute(page);
    await expect(page.getByTestId(`logbook-film-${carIds[0]}`)).toHaveAttribute("aria-pressed", "true");
    const last = driven.last();
    await last.click();
    await expect(last).toHaveAttribute("aria-pressed", "true");
    await expect(strip(page).getByRole("button", { pressed: true })).toHaveCount(1);
    await expect(detail(page)).toContainText(/last driven/);

    const search = page.getByRole("searchbox", { name: "Search cars", exact: true });
    await search.fill("definitely-no-seeded-car");
    await expect(page.getByText("Nothing you have driven matches this search.", { exact: true })).toBeVisible();
    await expect(page.getByText("No cars match this search.", { exact: true })).toBeVisible();
    await expect(strip(page)).toHaveCount(0);
    await search.fill("");
    await expect(driven).toHaveCount(carIds.length);

    await expect(shelves(page).getByRole("heading", { name: SHELF_HEADING[game.gameId], exact: true })).toBeVisible();
    const maker = shelves(page).getByRole("button", { expanded: false }).first();
    const [name, count] = await maker.locator("span").allInnerTexts();
    await maker.click();
    const opened = shelves(page).getByRole("button", { expanded: true });
    await expect(opened).toContainText(name);
    await expect(page.getByTestId("logbook-shelf").locator(":scope > div")).toHaveCount(Number(count));
    await opened.click();
    await expect(page.getByTestId("logbook-shelf")).toHaveCount(0);

    const setups = page.getByRole("link", { name: "View setups", exact: true });
    if (game.gameId === "iracing") {
      await expect(setups).toHaveCount(0);
    } else {
      await page.evaluate(() => document.documentElement.setAttribute("data-same-document", ""));
      await setups.click();
      await expect(page).toHaveURL(new RegExp(`/${game.prefix}/setups/?$`));
      await expect(page.locator("html")).toHaveAttribute("data-same-document", "");
    }
    expect(browserErrors.errors, `${game.name} cars browser errors`).toEqual([]);
  });
}

test("cars show best laps, gains and visits from the driving history", async ({ page, request }) => {
  const [first, second] = await forzaTestCars(request);
  // STUBBED DATA: visits with known times. The real response is covered by the per-game tests above.
  await page.route("**/api/logbook", (route) => route.fulfill({ json: { visits: fixtureVisits(["5", "860"], [first.id, second.id]) } satisfies LogbookResponse }));
  await page.goto("/fm23/cars?compare=1,2", { waitUntil: "domcontentloaded" });

  await expect(detail(page).getByRole("heading")).toContainText(String(first.year));
  await expect(detail(page)).toContainText("3 laps");
  await expect(detail(page)).toContainText(/over 2 visits, last driven today/);
  await expect(detail(page)).toContainText("Drivetrain");
  const bestLaps = page.locator("section").filter({ has: page.getByRole("heading", { name: "Best laps in this car", exact: true }) });
  await expect(bestLaps).toContainText("1.000 s faster");
  await expect(bestLaps).toContainText("1:40.500");
  const visits = page.locator("section").filter({ has: page.getByRole("heading", { name: "Your visits", exact: true }) });
  await expect(visits).toContainText("Yesterday");

  await page.getByTestId(`logbook-film-${second.id}`).click();
  await expect(detail(page)).toContainText("1 lap");
  await expect(detail(page)).toContainText("last driven 2 weeks ago");
  await expect(bestLaps).toContainText("No valid lap yet");
  await expect(bestLaps).not.toContainText("faster");

  await page.getByRole("searchbox", { name: "Search cars" }).fill(first.make);
  await expect(strip(page).getByRole("button")).toHaveCount(1);
  await expect(page.getByTestId(`logbook-film-${first.id}`)).toHaveAttribute("aria-pressed", "true");
  await expect(shelves(page).getByRole("button", { name: new RegExp(`^${first.make}`) })).toBeVisible();
});

test("cars without driving keep the catalog, and a failed request offers a retry", async ({ page }) => {
  await page.route("**/api/logbook", (route) => route.fulfill({ status: 500, json: { error: "failed" } }));
  await page.goto("/fm23/cars", { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("alert").filter({ hasText: "Could not load your driving history." })).toBeVisible({ timeout: 20_000 });
  await expect(strip(page)).toHaveCount(0);

  await page.unroute("**/api/logbook");
  await page.route("**/api/logbook", (route) => route.fulfill({ json: { visits: [] } satisfies LogbookResponse }));
  await page.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(page.getByText("No driving yet. Drive a lap and it appears here.", { exact: true })).toBeVisible();
  await expect(strip(page)).toHaveCount(0);
  await expect(detail(page)).toHaveCount(0);
  await expect(shelves(page).getByRole("button", { expanded: false }).first()).toBeVisible();
});

test("switching game replaces the driven cars and clears the search", async ({ page, request }) => {
  const f1CarIds = await drivenCarIds(request, "f1-2025");
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/fm23/cars", { waitUntil: "domcontentloaded" });
  await expect(strip(page)).toBeVisible({ timeout: 20_000 });
  const search = page.getByRole("searchbox", { name: "Search cars", exact: true });
  await search.fill("definitely-no-seeded-car");
  await page.getByRole("combobox", { name: "Games" }).click();
  await page.getByRole("option", { name: "F1 2025" }).click();
  await expect(page).toHaveURL(/\/f125\/cars\/?$/);
  await expect(search).toHaveValue("");
  await expect(strip(page).getByRole("button")).toHaveCount(f1CarIds.length);
  await expect(page.getByTestId(`logbook-film-${f1CarIds[0]}`)).toHaveAttribute("aria-pressed", "true");
  await expect(shelves(page).getByRole("heading", { name: "All teams", exact: true })).toBeVisible();
});
