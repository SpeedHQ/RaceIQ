import { expect, test } from "@playwright/test";

import { runtime } from "@raceiq/e2e-support/config/runtime";

import { SEEDED_GAME_CASES } from "@raceiq/e2e-support/support/seeded/cases";
import { collectBrowserErrors } from "@raceiq/e2e-support/support/browser-errors";
import { assertDisconnectReconnect } from "./connection";
import { RECORDING_BY_GAME } from "@raceiq/e2e-support/support/seeded/recordings";
import { assertRecordingChangesLiveChannels, assertRecordingChangesRawValue } from "./replay";

// Live replay drives the server's single pipeline; games run in parallel only when each worker owns a server.
test.describe.configure({ mode: runtime.seededLanes.length > 1 ? "parallel" : "serial" });

for (const game of SEEDED_GAME_CASES) {
  // Every game shares the dashboard's one websocket hook, so one game covers reconnect.
  const reconnects = game.gameId === "fm-2023";
  test(`${game.name} live channels${reconnects ? " and reconnect" : ""} use committed recording`, async ({ page, request }) => {
    test.setTimeout(95_000);
    const browserErrors = collectBrowserErrors(page);
    const livePath = "/live";
    await page.goto(livePath, { waitUntil: "domcontentloaded" });
    await assertRecordingChangesLiveChannels(page, request, game.gameId, RECORDING_BY_GAME[game.gameId]);

    if (game.gameId === "iracing") {
      await expect(page.locator('[data-live-dashboard-game="iracing"]')).toBeVisible();
      await expect(page.getByRole("heading", { name: "Waiting for iRacing telemetry", exact: true })).toBeVisible();
    }

    if (reconnects) await assertDisconnectReconnect(page, request, game.gameId);
    await page.goto(`/${game.prefix}/raw`, { waitUntil: "domcontentloaded" });
    await assertRecordingChangesRawValue(page, request, RECORDING_BY_GAME[game.gameId]);
    expect(browserErrors.errors, `unexpected ${game.gameId} live browser errors`).toEqual([]);
  });
}
