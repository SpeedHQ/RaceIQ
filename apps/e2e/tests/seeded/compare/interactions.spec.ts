import { expect, test, type Locator, type Page } from "@playwright/test";

import { collectBrowserErrors } from "@raceiq/e2e-support/support/browser-errors";
import { completeOnboarding } from "@raceiq/e2e-support/support/tunes";
import { SEEDED_GAME_CASES } from "@raceiq/e2e-support/support/seeded/cases";
import { assertSynchronizedCursors } from "./charts";
import { compareQuery, getDistinctPair } from "@raceiq/e2e-support/compare/interaction-helpers";
import { alignedRequestMatches, ALIGNED_TELEMETRY_ENDPOINT, lapOptionLabel } from "@raceiq/e2e-support/compare/helpers";

const game = SEEDED_GAME_CASES.find((candidate) => candidate.gameId === "fm-2023");
if (!game) throw new Error("fm-2023 seeded case missing");

async function selectUniqueLap(page: Page, select: Locator, label: string) {
  await select.click();
  const listboxId = await select.getAttribute("aria-controls");
  expect(listboxId, "lap listbox").not.toBeNull();
  const option = page.locator(`[id="${listboxId}"]`).getByRole("option", { name: label, exact: true });
  await expect(option, "lap identity is unique across sessions").toHaveCount(1);
  await option.click();
  await expect(select).toHaveValue(label);
}

test(`${game.name} Compare renders distinct seeded traces, swaps laps in order, and keeps synchronized controls`, async ({ page, request }) => {
  test.setTimeout(60_000);
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await completeOnboarding(page);
  const browserErrors = collectBrowserErrors(page);
  const pair = await getDistinctPair(request, game.gameId);

  let releaseLoading!: () => void;
  const loadingGate = new Promise<void>((resolve) => {
    releaseLoading = resolve;
  });
  await page.route(ALIGNED_TELEMETRY_ENDPOINT, async (route) => {
    const body = route.request().postDataJSON() as { ids?: number[]; step?: number } | null;
    if (body?.step === 1 && body.ids?.[0] === pair.lapA.id && body.ids?.[1] === pair.lapB.id) await loadingGate;
    await route.continue();
  });

  await page.goto(`/${game.prefix}/compare?${compareQuery(pair)}&view=compare`, { waitUntil: "domcontentloaded" });
  const originalStorage = await page.evaluate(() => ({
    mapWidth: localStorage.getItem("compare-left-column-width"),
    aiPanel: localStorage.getItem("compare-ai-panel-open"),
  }));
  try {
    const workspace = page.getByTestId("lap-compare-workspace");
    await expect(workspace).toBeVisible();
    await expect(workspace.getByRole("status", { name: "Loading comparison data..." })).toBeVisible();
    const initialResponse = page.waitForResponse((response) => alignedRequestMatches(response, pair.lapA.id, pair.lapB.id, 1));
    releaseLoading();
    expect((await initialResponse).ok(), `${game.name} initial comparison load`).toBe(true);
    await page.unroute(ALIGNED_TELEMETRY_ENDPOINT);
    await expect(workspace.locator(".uplot").first()).toBeVisible({ timeout: 30_000 });
    await expect(workspace.getByText("Time Delta")).toBeVisible();
    const initialParams = new URL(page.url()).searchParams;
    expect(initialParams.get("lapA"), "lapA from URL query").toBe(String(pair.lapA.id));
    expect(initialParams.get("lapB"), "lapB from URL query").toBe(String(pair.lapB.id));

    const lapB = page.getByRole("combobox", { name: "Lap B", exact: true });
    await lapB.click();
    await page
      .getByRole("option", {
        name: lapOptionLabel(pair.lapA),
        exact: true,
      })
      .click();
    await expect(page.getByText("Select two different laps to compare")).toBeVisible();

    await lapB.click();
    await page
      .getByRole("option", {
        name: lapOptionLabel(pair.lapB),
        exact: true,
      })
      .click();
    await expect(workspace.locator(".uplot").first()).toBeVisible({ timeout: 30_000 });
    await expect(workspace.getByTestId("compare-time-delta")).toBeVisible();
    await expect(workspace.getByText("Gaining", { exact: true })).toBeVisible();
    await expect(workspace.getByText("Losing", { exact: true })).toBeVisible();
    await expect(workspace.getByRole("tabpanel", { name: "Focus View", exact: true }).getByText("Overview", { exact: true })).toBeVisible();
    await expect(workspace.getByText("Zoomed", { exact: true })).toBeVisible();
    await assertSynchronizedCursors(page);

    const followMode = page.getByRole("switch", { name: /Fixed View|Follow View/ });
    await expect(followMode).toHaveAttribute("aria-checked", "false");
    await followMode.click();
    await expect(followMode).toHaveAttribute("aria-checked", "true");
    await followMode.click();
    await expect(followMode).toHaveAttribute("aria-checked", "false");

    const lapA = page.getByRole("combobox", { name: "Lap A", exact: true });
    const lapALabel = lapOptionLabel(pair.lapA);
    const lapBLabel = lapOptionLabel(pair.lapB);
    await selectUniqueLap(page, lapA, lapBLabel);
    await expect(page.getByText("Select two different laps to compare")).toBeVisible();
    const swapResponse = page.waitForResponse((response) => alignedRequestMatches(response, pair.lapB.id, pair.lapA.id, 1));
    await selectUniqueLap(page, lapB, lapALabel);
    await swapResponse;
    const swappedParams = new URL(page.url()).searchParams;
    expect(swappedParams.get("lapA"), "lapA after swap").toBe(String(pair.lapB.id));
    expect(swappedParams.get("lapB"), "lapB after swap").toBe(String(pair.lapA.id));

    const resizeHandle = page.getByRole("separator", { name: "Resize track map" });
    await expect(resizeHandle).toBeVisible();
    const widthBefore = Number(await resizeHandle.getAttribute("aria-valuenow"));
    await resizeHandle.press("ArrowRight");
    await expect(resizeHandle).toHaveAttribute("aria-valuenow", String(widthBefore + 16));
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(workspace.locator(".uplot").first()).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole("separator", { name: "Resize track map" })).toHaveAttribute("aria-valuenow", String(widthBefore + 16));
    await expect(page.getByText("Select two different laps to compare")).toHaveCount(0);
    await expect(workspace.getByText("Time Delta")).toBeVisible();
    await expect(lapA).toHaveValue(lapBLabel);
    await expect(lapB).toHaveValue(lapALabel);

    const aiToggle = page.getByRole("button", { name: /AI Analysis/ });
    await expect(aiToggle).toBeVisible();
    await aiToggle.click();
    await expect(page.getByRole("region", { name: "AI Analysis" })).toBeVisible();


    expect(browserErrors.errors, `unexpected browser errors before injected Compare failure in ${game.name}`).toEqual([]);
    const errorBody = JSON.stringify({ error: "Seeded compare failure" });
    await page.route(ALIGNED_TELEMETRY_ENDPOINT, async (route) => {
      const body = route.request().postDataJSON() as { ids?: number[]; step?: number } | null;
      if (body?.step !== 1 || body.ids?.[0] !== pair.lapB.id || body.ids?.[1] !== pair.lapA.id) return route.continue();
      await route.fulfill({ status: 503, contentType: "application/json", body: errorBody });
    });
    const failedResponse = page.waitForResponse((response) => alignedRequestMatches(response, pair.lapB.id, pair.lapA.id, 1));
    await page.reload({ waitUntil: "domcontentloaded" });
    const failure = await failedResponse;
    expect(failure.status(), `${game.name} injected comparison response`).toBe(503);
    expect(await failure.json()).toEqual({ error: "Seeded compare failure" });
    await expect(page.getByText("Failed to load comparison data", { exact: true })).toBeVisible();
    await expect(workspace.locator(".uplot")).toHaveCount(0);
    await page.unroute(ALIGNED_TELEMETRY_ENDPOINT);

    const recoveredResponse = page.waitForResponse((response) => alignedRequestMatches(response, pair.lapB.id, pair.lapA.id, 1));
    await page.reload({ waitUntil: "domcontentloaded" });
    expect((await recoveredResponse).ok(), `${game.name} comparison recovers through real endpoint`).toBe(true);
    await expect(workspace.getByTestId("compare-time-delta")).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText("Failed to load comparison data", { exact: true })).toHaveCount(0);
    await expect(page.getByRole("region", { name: "AI Analysis" })).toBeVisible();

    const expectedFailureUrl = new URL(ALIGNED_TELEMETRY_ENDPOINT, page.url()).toString();
    const expectedResourceError = "console.error: Failed to load resource: the server responded with a status of 503 (Service Unavailable)";
    expect(
      browserErrors.errors.filter((error) => error !== expectedResourceError && !error.includes(`http 503: ${expectedFailureUrl}`)),
      `unexpected browser errors in ${game.name} Compare flow`,
    ).toEqual([]);
  } finally {
    await page.evaluate(({ mapWidth, aiPanel }) => {
      if (mapWidth === null) localStorage.removeItem("compare-left-column-width");
      else localStorage.setItem("compare-left-column-width", mapWidth);
      if (aiPanel === null) localStorage.removeItem("compare-ai-panel-open");
      else localStorage.setItem("compare-ai-panel-open", aiPanel);
    }, originalStorage);
  }
});
