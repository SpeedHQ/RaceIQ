import { expect, test } from "@playwright/test";
import { getSeededLapMeta } from "@raceiq/e2e-support/support/seeded/laps";

test("local Codex lap analysis requests consent and displays the returned comment", async ({ page, request }) => {
  const target = await getSeededLapMeta(request, "fm-2023");
  const path = `/api/laps/${target.id}/analyse`;
  expect((await request.get(`${path}/codex-availability`)).ok()).toBe(true);
  let calls = 0;
  await page.route(`**${path}/codex-availability`, (route) => route.fulfill({ json: { available: true } }));
  await page.route(`**${path}?provider=codex`, (route) => {
    calls++;
    expect(route.request().method()).toBe("POST");
    return route.fulfill({
      contentType: "application/x-ndjson",
      body: JSON.stringify({
        type: "result",
        analysis: JSON.stringify({ verdict: "The Codex result verifies the selected lap.", pace: [], handling: [], corners: [], technique: [], setup: [] }),
        cached: false,
        usage: { model: "codex-cli:gpt-6-luna", inputTokens: 1, outputTokens: 1, costUsd: 0, durationMs: 100 },
        cornerFracs: [], hasTune: false,
      }) + "\n",
    });
  });

  await page.goto(`/fm23/sessions/${target.sessionId}/replay/${target.id}?ai=1`, { waitUntil: "domcontentloaded" });
  const run = page.getByRole("button", { name: "Analyse with Codex", exact: true });
  await expect(run).toBeVisible();
  const cancelled = page.waitForEvent("dialog").then(async (dialog) => {
    expect(dialog.message()).toContain("Send measured data from this lap");
    await dialog.dismiss();
  });
  await run.click();
  await cancelled;
  expect(calls).toBe(0);

  const confirmed = page.waitForEvent("dialog").then((dialog) => dialog.accept());
  await run.click();
  await confirmed;
  await expect(page.getByRole("button", { name: /Codex.*View/i })).toBeVisible();
  await page.getByRole("button", { name: /Codex.*View/i }).click();
  await expect(page.getByText("The Codex result verifies the selected lap.")).toBeVisible();
  expect(calls).toBe(1);
});
