import { createClient } from "@libsql/client";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { resolve } from "node:path";
import { expect, test, type APIRequestContext, type Locator, type Page } from "@playwright/test";

import { runtime } from "@raceiq/e2e-support/config/runtime";
import { getSeededLapMeta, type SeededLap } from "@raceiq/e2e-support/support/seeded/laps";

test.describe.configure({ mode: "serial" });

const OUTDATED_VERDICT = "Outdated fixture report from older lap evidence";
const REGENERATED_VERDICT = "Regenerated fixture report from current lap evidence";
const NOTICE_TEXT = "Generated from older lap evidence. Regenerate for an up-to-date report.";
const REDETECTED_NOTICE_TEXT = "This report was generated before the lap was re-detected. Regenerate for an up-to-date report.";
const REDETECTED_VERDICT = "Fixture report kept after the lap was re-detected";

type FixtureMode = "report" | "reject";

interface ModelFixture {
  endpoint: string;
  setMode: (mode: FixtureMode) => void;
  requestCount: () => number;
  close: () => Promise<void>;
}

// OpenAI-compatible upstream. It cites every finding the evidence prompt marks as
// required so the backend grounding gate accepts the report. Rejections use HTTP
// 400 because the provider client does not retry client errors.
async function startModelFixture(): Promise<ModelFixture> {
  let mode: FixtureMode = "report";
  let requests = 0;
  const server: Server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      if (req.method !== "POST") {
        res.writeHead(404).end();
        return;
      }
      requests++;
      res.setHeader("content-type", "application/json");
      if (mode === "reject") {
        res.writeHead(400).end(JSON.stringify({ error: { message: "fixture upstream rejected" } }));
        return;
      }
      const required = body.match(/Required findings: ([^."\\]+)\./)?.[1].split(",").map((key) => key.trim()).filter(Boolean) ?? [];
      const verdict = [`${REGENERATED_VERDICT} [lap].`, ...required.map((key) => `Finding [${key}].`)].join(" ");
      const report = { verdict, pace: [], handling: [], corners: [], technique: [], setup: [] };
      res.writeHead(200).end(JSON.stringify({
        id: "fixture",
        object: "chat.completion",
        created: 1,
        model: "fixture",
        choices: [{ index: 0, message: { role: "assistant", content: JSON.stringify(report) }, finish_reason: "stop" }],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      }));
    });
  });
  const listening = Promise.withResolvers<void>();
  server.listen(0, "127.0.0.1", listening.resolve);
  await listening.promise;
  const { port } = server.address() as AddressInfo;
  return {
    endpoint: `http://127.0.0.1:${port}/v1`,
    setMode: (next) => (mode = next),
    requestCount: () => requests,
    close: () => {
      const closed = Promise.withResolvers<void>();
      server.close(() => closed.resolve());
      return closed.promise;
    },
  };
}

async function seedOutdatedReport(request: APIRequestContext, lapId: number): Promise<void> {
  expect((await request.delete(`/api/laps/${lapId}/analyse`)).ok()).toBe(true);
  const report = { verdict: OUTDATED_VERDICT, pace: [], handling: [], corners: [], technique: [], setup: [], evidenceVersion: "0:e2e-outdated" };
  const database = createClient({ url: `file:${resolve(runtime.seeded.dataDir, "app.db")}` });
  try {
    await database.execute({
      sql: "INSERT INTO lap_analyses (lap_id, analysis, input_tokens, output_tokens, cost_usd, duration_ms, model) VALUES (?, ?, 10, 20, 0, 1000, 'e2e-outdated')",
      args: [lapId, JSON.stringify(report)],
    });
  } finally {
    database.close();
  }
  const cached = await (await request.post(`/api/laps/${lapId}/analyse?cacheOnly=true`)).json() as { cached: boolean; outdated?: boolean };
  expect(cached).toMatchObject({ cached: true, outdated: true });
}

async function seedRedetectedReport(request: APIRequestContext, lapId: number): Promise<void> {
  expect((await request.delete(`/api/laps/${lapId}/analyse`)).ok()).toBe(true);
  const database = createClient({ url: `file:${resolve(runtime.seeded.dataDir, "app.db")}` });
  try {
    await database.execute({
      sql: "INSERT INTO lap_analyses (lap_id, analysis, input_tokens, output_tokens, cost_usd, duration_ms, model, stale_reason) VALUES (?, ?, 10, 20, 0, 1000, 'e2e-redetected', 'lap-redetected')",
      args: [lapId, JSON.stringify({ verdict: REDETECTED_VERDICT, pace: [], handling: [], corners: [], technique: [], setup: [] })],
    });
  } finally {
    database.close();
  }
  const cached = await (await request.post(`/api/laps/${lapId}/analyse?cacheOnly=true`)).json() as { cached: boolean; outdated?: boolean; staleReason?: string };
  expect(cached).toMatchObject({ cached: true, outdated: true, staleReason: "lap-redetected" });
}

// `?ai=1` opens the AI panel on load; the panel's open state is otherwise kept in a cookie.
async function openAiPanel(page: Page, lap: SeededLap): Promise<void> {
  await page.goto(`/fm23/sessions/${lap.sessionId}/replay/${lap.id}?ai=1`, { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("heading", { name: "Metrics at Cursor" })).toBeVisible({ timeout: 30_000 });
}

const outdatedNotice = (scope: Page | Locator) => scope.getByRole("status").filter({ hasText: NOTICE_TEXT });
const summaryRow = (page: Page) => page.getByRole("button", { name: /Analysis complete/ });

let fixture: ModelFixture;
let lap: SeededLap;
let originalAi: { aiProvider: unknown; aiModel: unknown; localEndpoint: unknown };

test.beforeAll(async ({ request }) => {
  lap = await getSeededLapMeta(request, "fm-2023");
  fixture = await startModelFixture();
  const settings = await (await request.get("/api/settings")).json() as Record<string, unknown>;
  originalAi = { aiProvider: settings.aiProvider, aiModel: settings.aiModel, localEndpoint: settings.localEndpoint };
  const configured = await request.put("/api/settings", { data: { aiProvider: "openai-compatible", aiModel: "fixture", localEndpoint: fixture.endpoint } });
  expect(configured.ok()).toBe(true);
});

test.afterAll(async ({ request }) => {
  try {
    if (lap) {
      // The server shows a failed run for a minute after it ends, so a later test on this lap would open on that error.
      fixture.setMode("report");
      const replaced = await request.post(`/api/laps/${lap.id}/analyse?regenerate=true`);
      await replaced.body();
      expect(await (await request.get(`/api/laps/${lap.id}/analyse/status`)).json()).toEqual({ status: "finished" });
      await request.delete(`/api/laps/${lap.id}/analyse`);
    }
    if (originalAi) await request.put("/api/settings", { data: originalAi });
  } finally {
    await fixture?.close();
  }
});

test("outdated report shows a notice and Regenerate replaces it with a current report", async ({ page, request }) => {
  fixture.setMode("report");
  await seedOutdatedReport(request, lap.id);
  await openAiPanel(page, lap);

  await expect(summaryRow(page)).toBeVisible({ timeout: 30_000 });
  await expect(outdatedNotice(page)).toBeVisible();
  await summaryRow(page).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText(OUTDATED_VERDICT)).toBeVisible();
  const dialogNotice = outdatedNotice(dialog);
  await expect(dialogNotice).toBeVisible();

  const before = fixture.requestCount();
  await dialogNotice.getByRole("button", { name: "Regenerate", exact: true }).click();
  await expect(page.getByRole("dialog").getByText(REGENERATED_VERDICT, { exact: false })).toBeVisible({ timeout: 90_000 });
  expect(fixture.requestCount()).toBeGreaterThan(before);
  await expect(outdatedNotice(page)).toHaveCount(0);
  await expect(page.getByText(OUTDATED_VERDICT)).toHaveCount(0);

  const cached = await (await request.post(`/api/laps/${lap.id}/analyse?cacheOnly=true`)).json() as { cached: boolean; analysis: string };
  expect(cached.cached).toBe(true);
  expect(cached).not.toHaveProperty("outdated");
  expect(JSON.parse(cached.analysis).verdict).toContain(REGENERATED_VERDICT);

  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(summaryRow(page)).toBeVisible({ timeout: 30_000 });
  await expect(outdatedNotice(page)).toHaveCount(0);
  await summaryRow(page).click();
  await expect(page.getByRole("dialog").getByText(REGENERATED_VERDICT, { exact: false })).toBeVisible();
});

test("re-detected lap keeps its report and shows the reason-specific notice", async ({ page, request }) => {
  fixture.setMode("report");
  await seedRedetectedReport(request, lap.id);
  await openAiPanel(page, lap);

  const notice = page.getByRole("status").filter({ hasText: REDETECTED_NOTICE_TEXT });
  await expect(summaryRow(page)).toBeVisible({ timeout: 30_000 });
  await expect(notice).toBeVisible();
  await expect(outdatedNotice(page)).toHaveCount(0);
  await summaryRow(page).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText(REDETECTED_VERDICT)).toBeVisible();
  await expect(dialog.getByRole("status").filter({ hasText: REDETECTED_NOTICE_TEXT })).toBeVisible();
  await expect(notice.getByRole("button", { name: "Regenerate", exact: true }).first()).toBeVisible();
});

test("failed regeneration keeps the outdated report and notice", async ({ page, request }) => {
  fixture.setMode("reject");
  await seedOutdatedReport(request, lap.id);
  await openAiPanel(page, lap);

  const notice = outdatedNotice(page);
  await expect(notice).toBeVisible({ timeout: 30_000 });
  const before = fixture.requestCount();
  await notice.getByRole("button", { name: "Regenerate", exact: true }).click();
  await expect(page.getByRole("button", { name: "Retry", exact: true })).toBeVisible({ timeout: 90_000 });
  expect(fixture.requestCount()).toBeGreaterThan(before);
  await expect(outdatedNotice(page)).toBeVisible();

  const cached = await (await request.post(`/api/laps/${lap.id}/analyse?cacheOnly=true`)).json() as { outdated?: boolean };
  expect(cached.outdated).toBe(true);

  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(outdatedNotice(page)).toBeVisible({ timeout: 30_000 });
  await summaryRow(page).click();
  await expect(page.getByRole("dialog").getByText(OUTDATED_VERDICT)).toBeVisible();
  await expect(outdatedNotice(page.getByRole("dialog"))).toBeVisible();
});
