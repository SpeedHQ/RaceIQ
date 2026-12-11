import { expect, test } from "@playwright/test";

import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import { gameRows, openAnalyseLap } from "./fixtures";

test("Analyse names the corner where a track-limits lap left the track", async ({ page, request }) => {
  test.setTimeout(60_000);
  const laps = await gameRows<LapMeta>(request, "laps", "ac-evo");
  const lap = laps.find((candidate) => /track limits/i.test(candidate.invalidReason ?? ""));
  if (!lap) throw new Error("Missing seeded AC Evo track-limits lap");

  await openAnalyseLap(page, lap, "ac-evo");
  await page.locator('[data-panel-toggle="replay-insights-panel"]').click();
  const panel = page.locator("#replay-insights-panel");
  const finding = panel.getByRole("button", { name: /^Wheels Off Track The car left the track \d+ times?: .*Paddock Hill Bend/ });
  await expect(finding).toBeVisible();
  await expect(panel.getByRole("button", { name: "Next Wheels Off Track event" })).toBeEnabled();
});
