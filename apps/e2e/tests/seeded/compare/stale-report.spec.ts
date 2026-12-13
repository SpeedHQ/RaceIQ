import { createClient } from "@libsql/client";
import { resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { runtime } from "@raceiq/e2e-support/config/runtime";
import { SEEDED_GAME_CASES } from "@raceiq/e2e-support/support/seeded/cases";
import { compareQuery, getDistinctPair } from "@raceiq/e2e-support/compare/interaction-helpers";

const game = SEEDED_GAME_CASES.find((candidate) => candidate.gameId === "f1-2025")!;
const REDETECTED_NOTICE_TEXT = "This report was generated before the lap was re-detected. Regenerate for an up-to-date report.";

test("re-detected lap keeps its compare report and shows the reason-specific notice", async ({ page, request }) => {
  const pair = await getDistinctPair(request, game.gameId);
  const [lo, hi] = [Math.min(pair.lapA.id, pair.lapB.id), Math.max(pair.lapA.id, pair.lapB.id)];
  const kind = `inputs-evidence-v3-${pair.lapA.id < pair.lapB.id ? "forward" : "reverse"}`;
  const endpoint = `/api/laps/${pair.lapA.id}/compare/${pair.lapB.id}/inputs-analyse?cacheOnly=true`;
  const database = createClient({ url: `file:${resolve(runtime.seeded.dataDir, "app.db")}` });
  try {
    await database.execute({
      sql: "INSERT INTO compare_analyses (lap_a_id, lap_b_id, kind, analysis, model, stale_reason) VALUES (?, ?, ?, ?, 'e2e-redetected', 'lap-redetected')",
      args: [lo, hi, kind, JSON.stringify({ segments: [], coaching: [] })],
    });

    const cached = await (await request.post(endpoint)).json() as { cached: boolean; outdated?: boolean; staleReason?: string };
    expect(cached).toMatchObject({ cached: true, outdated: true, staleReason: "lap-redetected" });

    await page.goto(`/${game.prefix}/compare?${compareQuery(pair)}&view=compare`);
    const toggle = page.locator('[data-panel-toggle="compare-ai-panel"]');
    await expect(toggle).toBeEnabled({ timeout: 30_000 });
    if (await toggle.getAttribute("aria-pressed") !== "true") await toggle.click();
    const notice = page.locator("#compare-ai-panel").getByRole("status").filter({ hasText: REDETECTED_NOTICE_TEXT });
    await expect(notice).toBeVisible({ timeout: 30_000 });
    await expect(notice.getByRole("button", { name: "Regenerate", exact: true })).toBeVisible();
  } finally {
    await database.execute({ sql: "DELETE FROM compare_analyses WHERE lap_a_id = ? AND lap_b_id = ? AND kind = ?", args: [lo, hi, kind] });
    database.close();
  }
});
