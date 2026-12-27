import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";
import { collectBrowserErrors } from "@raceiq/e2e-support/support/browser-errors";
import { useSessionsListView } from "@raceiq/e2e-support/support/session-fixtures";
import type { OpponentLapCatalog } from "@raceiq/lap-replay-contracts";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import { fixturePath } from "../../../support/fixtures";

test("a recorded opponent lap of an imported LMU session replays and compares", async ({ page, context, request }) => {
  test.setTimeout(180_000);
  await useSessionsListView(context);
  const browserErrors = collectBrowserErrors(page);
  const imported = await request.post("/api/laps/import", {
    timeout: 120_000,
    multipart: {
      file: { name: "lmu-real-opponents.bin.gz", mimeType: "application/octet-stream", buffer: readFileSync(fixturePath("sessions/lmu-real-opponents-2026-10-22.bin.gz")) },
      ownership: "mine",
    },
  });
  expect(imported.ok(), await imported.text()).toBe(true);
  const { sessionId } = (await imported.json() as { laps: { sessionId: number }[] }).laps[0]!;
  try {
    const laps = await (await request.get(`/api/laps?gameId=lmu&sessionId=${sessionId}`)).json() as LapMeta[];
    await expect.poll(async () => {
      const response = await request.get(`/api/laps/${laps[0]!.id}/opponent-laps`, { headers: { "X-Game-Id": "lmu" } });
      return response.ok() ? (await response.json() as OpponentLapCatalog).indexState : response.status();
    }, { timeout: 120_000 }).toBe("ready");

    const sessionRow = page.locator("[data-session-row]").filter({ hasText: "Bahrain Outer Circuit" }).first();
    const opponent = page.locator('[data-testid="opponent-session"]:visible').filter({ hasText: "Monsieur PTITRAIN" }).first();
    const scene = page.locator("[data-spectate-scene]");
    await page.goto("/lmu/sessions", { waitUntil: "domcontentloaded" });
    await sessionRow.click();
    await opponent.locator("[aria-controls]").click();
    await opponent.getByRole("button", { name: /^Replay/ }).first().click();
    await expect(page.getByTestId("opponent-lap-replay")).toHaveAttribute("data-opponent-state", "ready", { timeout: 60_000 });
    await expect(scene).toHaveAttribute("data-scene-ready", "true", { timeout: 60_000 });

    await page.goto("/lmu/sessions", { waitUntil: "domcontentloaded" });
    await sessionRow.click();
    await expect(opponent.locator("[aria-controls]")).toHaveAttribute("aria-expanded", "true");
    await opponent.getByRole("button", { name: /^Compare/ }).first().click();
    await expect(page.getByTestId("opponent-comparison")).toContainText("Monsieur PTITRAIN", { timeout: 60_000 });
    await expect(scene).toHaveAttribute("data-scene-ready", "true", { timeout: 60_000 });
    expect(browserErrors.errors).toEqual([]);
  } finally {
    await request.post("/api/sessions/bulk-delete", { data: { ids: [sessionId] } });
  }
});
