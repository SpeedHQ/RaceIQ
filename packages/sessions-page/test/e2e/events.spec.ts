import { expect, test, type Page } from "@playwright/test";
import { collectBrowserErrors } from "@raceiq/e2e-support/support/browser-errors";
import { cleanDisposables, importDisposableLaps, sessionRows, stageDisposables, type DisposableImport } from "@raceiq/e2e-support/support/session-fixtures";

const eventCards = (page: Page) => page.locator("[data-session-event]");
const stageCard = (page: Page, kind: string) => page.locator(`[data-session-stage="${kind}"]`);

test("recordings from one race evening form an event the driver can open, split and merge", async ({ page, request }) => {
  test.setTimeout(120_000);
  const browserErrors = collectBrowserErrors(page);
  const note = `events-${crypto.randomUUID()}`;
  let disposables: DisposableImport[] = [];
  try {
    disposables = await importDisposableLaps(request, "fm-2023", "sessions-events", 5);
    const [practice, qualifying, race, laterRace] = stageDisposables(disposables, [
      { type: "practice", minute: 0 },
      { type: "qualifying", minute: 10 },
      { type: "race", minute: 20 },
      { type: "race", minute: 90 },
      { type: "race", minute: 95, withoutLaps: true },
    ], note);

    await page.goto("/fm23/sessions", { waitUntil: "domcontentloaded" });
    const search = page.getByPlaceholder("Search track, car or note");
    await search.fill(note);
    await expect(eventCards(page)).toHaveCount(2);
    const evening = page.locator(`[data-session-event="${practice}"]`);
    await expect(evening.locator("[data-session-stage]")).toHaveCount(3);

    const showEmpty = page.getByRole("button", { name: "Show empty", exact: true });
    await showEmpty.click();
    await expect(eventCards(page)).toHaveCount(3);
    await showEmpty.click();
    await expect(eventCards(page)).toHaveCount(2);

    // Checkbox selects without opening; the selection bar only exists while something is selected.
    const deselect = page.getByRole("button", { name: "Clear", exact: true });
    await expect(deselect).toHaveCount(0);
    await evening.getByRole("checkbox", { name: "Select Qualifying" }).check();
    await expect(page.locator("[data-session-panel]")).toHaveCount(0);
    await deselect.click();
    await expect(deselect).toHaveCount(0);

    // Select all covers every recording on the page.
    const selectAll = page.getByRole("checkbox", { name: "Select all", exact: true });
    await selectAll.check();
    await expect(evening.getByRole("checkbox", { name: "Select Qualifying" })).toBeChecked();
    await expect(evening.getByRole("checkbox", { name: "Select Race" })).toBeChecked();
    await selectAll.uncheck();
    await expect(deselect).toHaveCount(0);

    // Opening a stage shows its laps; another stage replaces it; the same stage closes it.
    const practiceLaps = evening.locator('[data-session-stage="practice"]').getByRole("button", { name: /laps?/ });
    await practiceLaps.press("Enter");
    await expect(practiceLaps).toHaveAttribute("aria-expanded", "true");
    await expect(page).toHaveURL(new RegExp(`open=${practice}(?:&|$)`));
    await expect(evening.getByRole("columnheader", { name: "Time" })).toBeVisible();
    await evening.locator('[data-session-stage="qualifying"]').click();
    await expect(page).toHaveURL(new RegExp(`open=${qualifying}(?:&|$)`));
    await expect(evening.locator('[data-session-stage="practice"]')).toHaveAttribute("data-state", "closed");
    await expect(page.locator("[data-session-panel]")).toHaveCount(1);
    await evening.locator('[data-session-stage="qualifying"]').click();
    await expect(page.locator("[data-session-panel]")).toHaveCount(0);

    // Back from analysis restores the open stage.
    await evening.locator('[data-session-stage="race"]').click();
    await evening.locator('[data-session-stage="race"]').getByRole("button", { name: "Analyse Session", exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/fm23/sessions/${race}/analyse/debrief`));
    await page.goBack();
    await expect(stageCard(page, "race").and(page.locator('[data-state="open"]'))).toBeVisible();
    await search.fill(note);

    // A failed change rolls back.
    await page.route("**/event-boundary", (route) => route.fulfill({ status: 404, contentType: "application/json", body: "{}" }));
    await evening.getByRole("button", { name: "Split into new event from here" }).click();
    await expect(page.getByRole("alert").filter({ hasText: "Could not change the event" })).toBeVisible();
    await expect(eventCards(page)).toHaveCount(2);
    await page.unroute("**/event-boundary");

    await evening.getByRole("button", { name: "Split into new event from here" }).click();
    await expect(eventCards(page)).toHaveCount(3);
    await page.reload({ waitUntil: "domcontentloaded" });
    await search.fill(note);
    await expect(eventCards(page)).toHaveCount(3);

    await page.locator(`[data-session-event="${race}"]`).getByRole("button", { name: "Merge with previous" }).click();
    await expect(eventCards(page)).toHaveCount(2);
    await page.locator(`[data-session-event="${laterRace}"]`).locator('[data-session-stage="race"]').click();
    await page.locator(`[data-session-event="${laterRace}"]`).getByRole("button", { name: "Merge with previous" }).click();
    await expect(eventCards(page)).toHaveCount(1);
    // Both races are now attempts of one stage.
    await evening.getByRole("button", { name: /^Attempt 1/ }).click();
    await expect(page).toHaveURL(new RegExp(`open=${race}(?:&|$)`));
    expect(browserErrors.errors.filter((error) => !error.includes("404"))).toEqual([]);
  } finally {
    await cleanDisposables(request, disposables);
  }
});

test("the view switch shows recordings as a list and remembers the choice", async ({ page }) => {
  await page.goto("/fm23/sessions?open=999999999", { waitUntil: "domcontentloaded" });
  await expect(eventCards(page).first()).toBeVisible();
  await expect(page.locator("[data-session-panel]")).toHaveCount(0);
  await page.getByRole("button", { name: "List", exact: true }).click();
  await expect(sessionRows(page).first()).toBeVisible();
  await expect(eventCards(page)).toHaveCount(0);
  await page.goto("/fm23/sessions", { waitUntil: "domcontentloaded" });
  await expect(sessionRows(page).first()).toBeVisible();
  await page.getByRole("button", { name: "Events", exact: true }).click();
  await expect(eventCards(page).first()).toBeVisible();
});

for (const width of [390, 1440]) test(`events fit a ${width}px screen`, async ({ page }) => {
  await page.setViewportSize({ width, height: 844 });
  await page.goto("/fm23/sessions", { waitUntil: "domcontentloaded" });
  await page.locator("[data-session-stage]").first().getByRole("button", { name: /laps?/ }).click();
  await expect(page.locator("[data-session-panel]")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
});
