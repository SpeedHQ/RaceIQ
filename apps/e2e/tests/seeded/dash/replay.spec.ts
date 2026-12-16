import { expect, test, type APIResponse } from "@playwright/test";

import { collectBrowserErrors } from "@raceiq/e2e-support/support/browser-errors";

const FM_RECORDING = "fm-2023-2026-04-09T21-55-03-186Z";
test.describe.configure({ mode: "serial" });

async function assertReplayCompleted(responsePromise: Promise<APIResponse>): Promise<void> {
  expect((await responsePromise).ok(), "replay response ok").toBe(true);
}

test("dash/fm-2023 replay binds combo-1 values and combo-2 track flow", async ({ page, request }) => {
  const browserErrors = collectBrowserErrors(page);

  const combo1Replay = request.post(`/api/dev/replay/${FM_RECORDING}?packets=240&intervalMs=12`, { timeout: 60_000 });
  await page.goto("/overlays/combo-1", { waitUntil: "domcontentloaded" });

  const speedTile = page.getByText(/KM\/H|MPH/, { exact: false }).locator("..");
  const observedValues = new Set<string>();
  await expect
    .poll(
      async () => {
        const value = (await speedTile.innerText()).trim();
        if (value) observedValues.add(value);
        return observedValues.size;
      },
      { timeout: 20_000, intervals: [60, 80, 100] },
    )
    .toBeGreaterThan(1);

  await assertReplayCompleted(combo1Replay);
  await expect(page.getByText("Waiting for lap data…", { exact: true })).toHaveCount(0, { timeout: 20_000 });
  await expect(page.getByText("Waiting for tire data…", { exact: true })).toHaveCount(0, { timeout: 20_000 });

  const combo2Replay = request.post(`/api/dev/replay/${FM_RECORDING}?packets=120&intervalMs=12`, { timeout: 60_000 });
  await page.goto("/overlays/combo-2", { waitUntil: "domcontentloaded" });
  await expect(page.getByText("Waiting for track…", { exact: true })).toHaveCount(0, { timeout: 20_000 });
  await expect(page.getByText("No completed laps yet", { exact: true })).toBeVisible();

  await assertReplayCompleted(combo2Replay);
  await expect(page.locator("canvas[data-visual-ready='ready']")).toHaveCount(1);
  expect(browserErrors.errors, "unexpected browser errors in dash replay flow").toEqual([]);
});
