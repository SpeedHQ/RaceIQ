import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { AnalystOutputSchema } from "@raceiq/game-sdk/ai/output-schema";

import { getSeededLapTarget } from "@raceiq/e2e-support/support/seeded/laps";
import { getAlternateSeededLap, openAnalyseLap } from "./fixtures";

const runQwenE2E = process.env.LM_STUDIO_E2E === "1" && !process.env.CI;
const model = () => process.env.LM_STUDIO_MODEL || "qwen/qwen3.5-9b";
const endpoint = () => process.env.LM_STUDIO_BASE_URL || "http://localhost:1234/v1";

async function configureQwen(request: APIRequestContext): Promise<Record<string, unknown>> {
  const originalResponse = await request.get("/api/settings");
  expect(originalResponse.ok()).toBe(true);
  const original = await originalResponse.json() as Record<string, unknown>;
  const response = await request.put("/api/settings", {
    data: { aiProvider: "openai-compatible", aiModel: model(), chatProvider: "openai-compatible", chatModel: model(), localEndpoint: endpoint() },
  });
  expect(response.ok()).toBe(true);
  return original;
}

async function sendThroughChatUi(page: Page, path: string): Promise<{ ok: boolean; status: number }> {
  const responsePromise = page.waitForResponse((response) => response.url().includes(path) && response.request().method() === "POST", { timeout: 120_000 });
  await expect(page.getByRole("textbox", { name: "Message input" })).toBeVisible({ timeout: 30_000 });
  await page.getByRole("textbox", { name: "Message input" }).fill("Reply briefly: OK");
  await page.getByRole("button", { name: "Send message" }).click();
  const response = await responsePromise;
  await expect(page.getByRole("button", { name: "Send message", exact: true })).toBeVisible({ timeout: 180_000 });
  await expect(page.locator('[data-slot="aui-message-error-message"]')).toHaveCount(0);
  await expect(page.locator('[data-slot="aui_assistant-message-content"]:visible').last()).not.toBeEmpty();
  return { ok: response.ok(), status: response.status() };
}


test("Analyse calls Qwen through frontend and returns structured output", async ({ page, request }) => {
  test.skip(!runQwenE2E, "LM_STUDIO_E2E=1 and CI unset required");
  test.setTimeout(260_000);
  const original = await configureQwen(request);
  const lap = await getSeededLapTarget(request, "fm-2023");
  try {
    await request.delete(`/api/laps/${lap.id}/analyse`);
    await openAnalyseLap(page, lap);
    const response = await page.evaluate(async (id) => {
      const result = await fetch(`/api/laps/${id}/analyse?regenerate=true`, { method: "POST" });
      return { ok: result.ok, status: result.status, body: await result.text() };
    }, lap.id);
    expect(response.ok, `Analyse request failed (${response.status})`).toBe(true);
    const event = response.body.trim().split("\n").map((line) => JSON.parse(line)).findLast((item: { type?: string }) => item.type === "result") as { analysis?: string; cached?: boolean } | undefined;
    expect(event?.cached).toBe(false);
    const analysis = AnalystOutputSchema.parse(JSON.parse(event!.analysis!));
    expect(analysis.verdict.trim()).not.toBe("");
  } finally {
    await request.delete(`/api/laps/${lap.id}/analyse`);
    await request.put("/api/settings", { data: original });
  }
});

test("Analyse lap chat calls Qwen through frontend", async ({ page, request }) => {
  test.skip(!runQwenE2E, "LM_STUDIO_E2E=1 and CI unset required");
  test.setTimeout(320_000);
  const original = await configureQwen(request);
  const lap = await getSeededLapTarget(request, "fm-2023");
  try {
    expect((await request.delete(`/api/laps/${lap.id}/chat`)).ok()).toBe(true);
    await page.goto(`/fm23/sessions/${lap.sessionId}/replay/${lap.id}?ai=1`, { waitUntil: "domcontentloaded" });
    const response = await sendThroughChatUi(page, `/api/laps/${lap.id}/chat`);
    expect(response.ok, `Lap chat failed (${response.status})`).toBe(true);
    const reportUrl = `/api/laps/${lap.id}/analyse`;
    const cached = await request.post(`${reportUrl}?cacheOnly=true`);
    expect((await cached.json()).cached).toBe(false);
    const answer = page.locator('[data-slot="aui_assistant-message-content"]:visible').last();
    const text = await answer.innerText();
    const button = page.getByRole("button", { name: "Analyse Lap", exact: true });
    await page.route(`**${reportUrl}`, route => route.fulfill({ status: 503, json: { error: "Report unavailable" } }), { times: 1 });
    await button.click();
    await expect(page.getByText("Report unavailable")).toBeVisible();
    await expect(answer).toHaveText(text);
    await expect(page.getByRole("textbox", { name: "Message input" })).toBeEditable();
    const finished = page.waitForResponse(response => response.url().endsWith(reportUrl) && response.request().method() === "POST");
    await page.getByRole("button", { name: "Retry" }).click();
    const events = (await (await finished).text()).trim().split("\n").map(line => JSON.parse(line));
    expect(events.findLast(event => event.type === "result")?.cached).toBe(false);
    await expect(answer).toHaveText(text);
    await expect(page.getByRole("textbox", { name: "Message input" })).toBeEditable();
  } finally {
    await request.delete(`/api/laps/${lap.id}/chat`);
    await request.put("/api/settings", { data: original });
  }
});

test("Compare chat calls Qwen through frontend", async ({ page, request }) => {
  test.skip(!runQwenE2E, "LM_STUDIO_E2E=1 and CI unset required");
  test.setTimeout(260_000);
  const original = await configureQwen(request);
  const lap = await getSeededLapTarget(request, "fm-2023");
  const alternate = await getAlternateSeededLap(request, lap);
  try {
    for (const id of [lap.id, alternate.id]) {
      expect((await request.delete(`/api/laps/${id}/analyse`)).ok()).toBe(true);
    }
    expect((await request.delete(`/api/laps/${lap.id}/compare/${alternate.id}/chat`)).ok()).toBe(true);
    await page.goto(`/fm23/compare?track=${encodeURIComponent(lap.trackId)}&carA=${encodeURIComponent(lap.carId)}&carB=${encodeURIComponent(alternate.carId)}&lapA=${lap.id}&lapB=${alternate.id}&ai=1`, { waitUntil: "domcontentloaded" });
    await expect(page.getByRole("button", { name: "Analyse Lap", exact: true })).toHaveCount(0);
    const response = await sendThroughChatUi(page, `/api/laps/${lap.id}/compare/${alternate.id}/chat`);
    expect(response.ok, `Compare chat failed (${response.status})`).toBe(true);
    for (const id of [lap.id, alternate.id]) {
      const report = await request.post(`/api/laps/${id}/analyse?cacheOnly=true`);
      expect(await report.json()).toMatchObject({ cached: false });
    }
  } finally {
    await request.delete(`/api/laps/${lap.id}/compare/${alternate.id}/chat`);
    await request.delete(`/api/laps/${lap.id}/analyse`);
    await request.delete(`/api/laps/${alternate.id}/analyse`);
    await request.put("/api/settings", { data: original });
  }
});

test("Experiment setup chat calls Qwen through frontend", async ({ page, request }) => {
  test.skip(!runQwenE2E, "LM_STUDIO_E2E=1 and CI unset required");
  test.setTimeout(200_000);
  const original = await configureQwen(request);
  let experimentId: number | undefined;
  try {
    const experimentsResponse = await request.get("/api/experiments?gameId=f1-2025");
    expect(experimentsResponse.ok()).toBe(true);
    const experiments = await experimentsResponse.json() as Array<{ id: number }>;
    experimentId = experiments[0]?.id;
    expect(experimentId, "seeded experiment required for setup chat").toBeDefined();
    await page.goto(`/f125/experiments/${experimentId}`, { waitUntil: "domcontentloaded" });
    const response = await sendThroughChatUi(page, `/api/experiments/${experimentId}/chat`);
    expect(response.ok, `Experiment chat failed (${response.status})`).toBe(true);
  } finally {
    if (experimentId !== undefined) await request.delete(`/api/chats/tune-session-${experimentId}`);
    await request.put("/api/settings", { data: original });
  }
});
