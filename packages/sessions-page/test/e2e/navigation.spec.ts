import { expect, test } from "@playwright/test";
import { collectBrowserErrors } from "@raceiq/e2e-support/support/browser-errors";
import { lapsFor, sessionRows, sessionsFor, useSessionsListView } from "@raceiq/e2e-support/support/session-fixtures";

test.beforeEach(({ context }) => useSessionsListView(context));

test("sessions sort laps and compare selected seeded laps", async ({ page, request }) => {
  const browserErrors = collectBrowserErrors(page);
  const sessions = await sessionsFor(request, "fm-2023");
  const laps = await lapsFor(request, "fm-2023");
  const targetSessionIndex = sessions.findIndex((session) => laps.filter((lap) => lap.sessionId === session.id && lap.isValid).length >= 2);
  expect(targetSessionIndex, "seeded session with two valid laps").toBeGreaterThanOrEqual(0);
  expect(targetSessionIndex, "two-lap seeded session must be on first page").toBeLessThan(25);
  await page.goto("/fm23/sessions", { waitUntil: "domcontentloaded" });
  const first = (await sessionRows(page)).nth(targetSessionIndex);
  await first.click();
  const lapTable = page.locator("[data-session-laps] table").last();
  await expect(lapTable.getByRole("columnheader", { name: "Time" })).toBeVisible();
  await expect(lapTable.getByRole("columnheader", { name: "Tires", exact: true })).toHaveCount(0);
  await expect(lapTable.getByRole("button", { name: "Replay", exact: true }).first()).toBeVisible();
  await expect(lapTable.getByRole("columnheader", { name: /^S\d+$/ }).first()).toBeVisible();
  await expect(lapTable.getByRole("button", { name: /Add note/ }).first()).toBeVisible();
  const lapSort = lapTable.getByRole("columnheader", { name: /Lap/ }).getByRole("button");
  const previousOrder = await lapTable.locator("tr").filter({ has: page.getByRole("button", { name: "Replay", exact: true }) }).allTextContents();
  await lapSort.focus();
  await page.keyboard.press("Enter");
  await expect(lapSort.locator("..")).toHaveAttribute("aria-sort", /ascending|descending/);
  const nextOrder = await lapTable.locator("tr").filter({ has: page.getByRole("button", { name: "Replay", exact: true }) }).allTextContents();
  expect(nextOrder).not.toEqual(previousOrder);
  const lapRows = page.locator("[data-session-laps] tbody tr").filter({ has: page.getByRole("button", { name: "Replay", exact: true }) });
  await expect(lapRows.nth(0)).toBeVisible();
  await expect(lapRows.nth(1)).toBeVisible();
  await lapRows.nth(0).getByRole("checkbox").check();
  await lapRows.nth(1).getByRole("checkbox").check();
  await page.getByRole("button", { name: "Compare laps", exact: true }).click();
  await expect(page).toHaveURL(/\/fm23\/compare\?/);
  expect(browserErrors.errors).toEqual([]);
});

test("session lap table shows the tyre compound the game recorded", async ({ page, request }) => {
  const browserErrors = collectBrowserErrors(page);
  const sessions = await sessionsFor(request, "f1-2025");
  const laps = await lapsFor(request, "f1-2025");
  const lap = laps.find((candidate) => candidate.tyreCompound);
  if (!lap?.tyreCompound) throw new Error("seeded F1 25 lap with a tyre compound is missing");
  const sessionIndex = sessions.findIndex((session) => session.id === lap.sessionId);
  expect(sessionIndex, "compound lap's session must be on first page").toBeGreaterThanOrEqual(0);
  expect(sessionIndex).toBeLessThan(25);
  await page.goto("/f125/sessions", { waitUntil: "domcontentloaded" });
  await (await sessionRows(page)).nth(sessionIndex).click();
  const lapTable = page.locator("[data-session-laps] table").last();
  await expect(lapTable.getByRole("columnheader", { name: "Tires", exact: true })).toBeVisible();
  const compound = lap.tyreCompound.charAt(0).toUpperCase() + lap.tyreCompound.slice(1).replaceAll("_", " ");
  await expect(lapTable.getByRole("cell", { name: compound, exact: true }).first()).toBeVisible();
  expect(browserErrors.errors).toEqual([]);
});

test("replaying an available seeded lap opens analysis and AI panel", async ({ page, request }) => {
  const browserErrors = collectBrowserErrors(page);
  const sessions = await sessionsFor(request, "fm-2023");
  const laps = await lapsFor(request, "fm-2023");
  const replayTarget = sessions.slice(0, 25).flatMap((session, sessionIndex) => {
    const visibleLaps = laps
      .filter((lap) => lap.sessionId === session.id)
      .sort((left, right) => left.lapNumber - right.lapNumber)
      .slice(0, 15);
    const lapIndex = visibleLaps.findIndex((lap) => lap.isValid && lap.telemetryAvailable && (lap.rawFrameCount ?? 0) > 0);
    return lapIndex < 0 ? [] : [{ sessionIndex, lapIndex, lap: visibleLaps[lapIndex]! }];
  })[0];
  expect(replayTarget, "visible seeded lap with available telemetry").toBeDefined();
  if (!replayTarget) throw new Error("No visible seeded lap with available telemetry");

  await page.goto("/fm23/sessions", { waitUntil: "domcontentloaded" });
  await (await sessionRows(page)).nth(replayTarget.sessionIndex).click();
  await page
    .locator("[data-session-laps] tbody tr")
    .filter({ has: page.getByRole("button", { name: "Replay", exact: true }) })
    .nth(replayTarget.lapIndex)
    .getByRole("button", { name: "Replay", exact: true })
    .click();
  await expect(page).toHaveURL(`/fm23/sessions/${replayTarget.lap.sessionId}/replay/${replayTarget.lap.id}`);
  await expect(page.getByRole("heading", { name: "Metrics at Cursor" })).toBeVisible({ timeout: 30_000 });
  await page.getByRole("button", { name: "AI Analysis", exact: true }).click();
  await expect(page.getByText("AI not set up", { exact: true })).toBeVisible();
  expect(browserErrors.errors).toEqual([]);
});
