import { expect, test } from "@playwright/test";
import { collectBrowserErrors } from "@raceiq/e2e-support/support/browser-errors";
import { ExperimentSchema, SEEDED_CHAT_STREAM } from "./helpers";
import { z } from "zod";

test("Setup chat submits a prompt and renders a streamed response", async ({ page, request }) => {
  const browserErrors = collectBrowserErrors(page);
  const experimentsResponse = await request.get("/api/experiments?gameId=f1-2025");
  expect(experimentsResponse.ok(), "seeded F1 tuning experiments").toBe(true);
  const experiment = z.array(ExperimentSchema).parse(await experimentsResponse.json())[0];
  if (!experiment) throw new Error("Missing seeded F1 experiment for streamed chat");

  const threadId = `tune-session-${experiment.id}`;
  let compacted = false;
  await page.route(`**/api/chats/${threadId}/generations`, (route) =>
    route.fulfill({
      json: {
        activeThreadId: compacted ? `${threadId}~g2` : threadId,
        generations: compacted
          ? [
              { threadId, generation: 1, active: false },
              { threadId: `${threadId}~g2`, generation: 2, active: true },
            ]
          : [{ threadId, generation: 1, active: true }],
      },
    }),
  );
  await page.route(`**/api/chats/${threadId}/compact`, async (route) => {
    compacted = true;
    await route.fulfill({ json: { generation: 2 } });
  });

  await page.route("**/api/settings", async (route) => {
    const response = await route.fetch();
    const settings = (await response.json()) as Record<string, unknown>;
    await route.fulfill({
      response,
      json: { ...settings, aiProvider: "openai-compatible", aiModel: "seeded-e2e", chatProvider: "chatgpt-subscription", chatModel: "gpt-6.2-sol", chatSubscriptionReasoningLevel: "high", chatGptSubscriptionConnected: true },
    });
  });
  await page.route("**/api/ai-chat-pricing", (route) => route.fulfill({
    json: { fetchedAt: 1_790_000_000_000, models: { "gpt-6.2-sol": { input: 2, cachedInput: 0.1, output: 10 } } },
  }));
  const chatStream = SEEDED_CHAT_STREAM.replace("data: [DONE]", [
    `data: ${JSON.stringify({
      type: "finish",
      messageMetadata: {
        reasoning: { durationMs: 154 },
        usage: { inputTokens: 1000, outputTokens: 100, totalTokens: 1100 },
        subscriptionUsage: [{ model: "gpt-6.2-sol", inputTokens: 1000, cachedInputTokens: 500, outputTokens: 100 }],
      },
    })}`,
    "", "data: [DONE]",
  ].join("\n"));

  let submittedPrompt = "";
  await page.route(`**/api/experiments/${experiment.id}/chat*`, async (route) => {
    if (route.request().method() !== "POST") {
      const generation = new URL(route.request().url()).searchParams.get("gen");
      if (generation === "2") {
        await route.fulfill({ json: { messages: [] } });
      } else {
        await route.fulfill({ json: { messages: [
          { id: "plain", role: "assistant", parts: [{ type: "text", text: "No reasoning recorded" }] },
          { id: "timed", role: "assistant", metadata: { reasoning: { durationMs: 112 } }, parts: [{ type: "reasoning", text: "" }, { type: "text", text: "Saved reply" }] },
        ] } });
      }
      return;
    }
    submittedPrompt = route.request().postData() ?? "";
    await route.fulfill({
      status: 200,
      contentType: "text/event-stream",
      headers: {
        "cache-control": "no-cache",
        "x-vercel-ai-ui-message-stream": "v1",
      },
      body: 'data: {"type":"reasoning-start","id":"r"}\n\ndata: {"type":"reasoning-end","id":"r"}\n\n' + chatStream,
    });
  });

  await page.goto(`/f125/experiments/${experiment.id}`, { waitUntil: "domcontentloaded" });
  const prompt = "Explain this seeded setup";
  const messageInput = page.getByRole("textbox", { name: "Message input" });
  await expect(messageInput).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText("Thought for 112 ms", { exact: true })).toBeVisible();
  await expect(page.getByText(/^Thought for /)).toHaveCount(1);
  await expect(page.locator('[data-slot="reasoning-trigger"]')).toHaveCount(0);
  const send = page.getByRole("button", { name: "Send message" });
  await expect(send).toBeDisabled();
  const inputBounds = (await messageInput.boundingBox())!;
  const sendBounds = (await send.boundingBox())!;
  expect(sendBounds.y).toBeGreaterThanOrEqual(inputBounds.y + inputBounds.height);
  expect(sendBounds.x).toBeGreaterThan(inputBounds.x + inputBounds.width / 2);
  expect(sendBounds.x + sendBounds.width).toBeLessThanOrEqual(inputBounds.x + inputBounds.width);
  await expect(page.getByText("Reasoning level: High", { exact: true })).toBeVisible();
  await expect(page.getByText("8 / 922k", { exact: true })).toBeVisible();
  await messageInput.fill(prompt);
  const migrationClose = page.getByRole("dialog", { name: "Historical lap classification" }).getByRole("button", { name: "Close" });
  if (await migrationClose.isVisible()) await migrationClose.click();
  await send.click();
  await expect.poll(() => submittedPrompt).toContain(prompt);
  await expect(page.getByText("Seeded streamed reply", { exact: true })).toBeVisible();
  await expect(page.getByText("Thought for 154 ms", { exact: true })).toBeVisible();
  await expect(page.locator('[data-slot="reasoning-trigger"]')).toHaveCount(0);
  await expect(page.getByText("1k / 922k", { exact: true })).toBeVisible();
  await expect(page.getByText("Estimated API cost: $0.00205", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Send message" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Compact & New chat" })).toHaveCount(0);
  await page.getByRole("button", { name: "Chat actions" }).click();
  await page.getByRole("menuitem", { name: "Compact & New chat" }).click();
  await expect.poll(() => compacted).toBe(true);
  await expect(page.getByText("gen 2/2", { exact: true })).toBeVisible();
  await expect(page.getByText("Seeded streamed reply", { exact: true })).toHaveCount(0);
  await expect(page.getByText(/Estimated API cost:/)).toHaveCount(0);
  expect(browserErrors.errors, "unexpected browser errors during streamed chat").toEqual([]);
});
