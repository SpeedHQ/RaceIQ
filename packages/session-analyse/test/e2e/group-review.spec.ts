import { expect, test, type APIRequestContext } from "@playwright/test";
import type { LapMeta, SessionRecap } from "@raceiq/shared/racing/sessions/types";
import { collectBrowserErrors } from "@raceiq/e2e-support/support/browser-errors";
import { SEEDED_GAME_CASES } from "@raceiq/e2e-support/support/seeded/cases";

async function findDebriefSession(request: APIRequestContext) {
  for (const { gameId, prefix } of SEEDED_GAME_CASES) {
    const lapsResponse = await request.get(`/api/laps?gameId=${gameId}`);
    expect(lapsResponse.ok()).toBe(true);
    const laps = (await lapsResponse.json()) as LapMeta[];
    for (const sessionId of new Set(laps.filter((lap) => lap.isValid).map((lap) => lap.sessionId))) {
      const reviewResponse = await request.get(`/api/laps/review?gameId=${gameId}&sessionId=${sessionId}&limit=5`);
      if (((await reviewResponse.json()) as LapMeta[]).length === 0) continue;
      const recapResponse = await request.get(`/api/sessions/${sessionId}/recap?gameId=${gameId}`);
      expect(recapResponse.ok()).toBe(true);
      const recap = (await recapResponse.json()) as SessionRecap;
      if (recap.bestLapId != null && recap.sectors) return { prefix, recap };
    }
  }
  throw new Error("Seed needs a reviewable session with sectors");
}

test("a session review shows the recorded session and opens the replay of its best lap", async ({ page, request }) => {
  const { prefix, recap } = await findDebriefSession(request);
  const browserErrors = collectBrowserErrors(page);
  // The seeded laps do not all have findings, so the finding that links to the replay is fixed.
  await page.route("**/api/laps/*/insights", (route) => route.fulfill({
    json: { insights: [{ id: "large", category: "driving", severity: "info", label: "Finding large", detail: "Evidence large", frameIndices: [40], occurrencePackets: [40], timeLossS: 0.18 }] },
  }));
  await page.goto(`/${prefix}/sessions/${recap.sessionId}/analyse`, { waitUntil: "domcontentloaded" });
  const debrief = page.getByTestId("session-debrief");
  const minutes = Math.floor(recap.bestLapSec! / 60);
  await expect(debrief.getByTestId("debrief-best-lap")).toHaveText(`${minutes}:${(recap.bestLapSec! - minutes * 60).toFixed(3).padStart(6, "0")}`, { timeout: 30_000 });
  await expect(debrief.getByText(`${recap.lapsValid}/${recap.lapsTotal}`, { exact: true })).toBeVisible();
  await expect(debrief.getByTestId("debrief-track-map")).toBeVisible();
  await debrief.getByRole("link", { name: "View lap: Finding large", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/sessions/${recap.sessionId}/replay/${recap.bestLapId}\\?.*cursor=40`));
  await expect(page.getByRole("heading", { name: "Metrics at Cursor" })).toBeVisible({ timeout: 30_000 });
  expect(browserErrors.errors).toEqual([]);
});
