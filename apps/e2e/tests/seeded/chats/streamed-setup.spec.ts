import { expect, test } from "@playwright/test";
import { z } from "zod";

const SEEDED_CHAT_STREAM = [
  { type: "text-start", id: "seeded-text" },
  { type: "text-delta", id: "seeded-text", delta: "Seeded streamed reply" },
  { type: "text-end", id: "seeded-text" },
].map((part) => `data: ${JSON.stringify(part)}\n\n`).join("") + "data: [DONE]\n\n";

test("Setup chat submits a prompt and renders a streamed response", async ({ page, request }) => {
  const experimentsResponse = await request.get("/api/experiments?gameId=f1-2025");
  expect(experimentsResponse.ok(), "seeded F1 tuning experiments").toBe(true);
  const experiment = z.array(z.object({ id: z.number() })).parse(await experimentsResponse.json())[0];
  if (!experiment) throw new Error("Missing seeded F1 experiment for streamed chat");

  await page.route("**/api/settings", async (route) => {
    const response = await route.fetch();
    const settings = (await response.json()) as Record<string, unknown>;
    await route.fulfill({
      response,
      json: { ...settings, aiProvider: "openai-compatible", aiModel: "seeded-e2e", chatProvider: "chatgpt-subscription", chatModel: "gpt-6.2-sol", chatSubscriptionReasoningLevel: "high", chatGptSubscriptionConnected: true },
    });
  });
  let submittedPrompt = "";
  await page.route(`**/api/experiments/${experiment.id}/chat*`, async (route) => {
    if (route.request().method() !== "POST") return route.fulfill({ json: { messages: [] } });
    submittedPrompt = route.request().postData() ?? "";
    await route.fulfill({
      contentType: "text/event-stream",
      headers: { "cache-control": "no-cache", "x-vercel-ai-ui-message-stream": "v1" },
      body: SEEDED_CHAT_STREAM,
    });
  });

  await page.goto(`/f125/experiments/${experiment.id}`, { waitUntil: "domcontentloaded" });
  const prompt = "Explain this seeded setup";
  const messageInput = page.getByRole("textbox", { name: "Message input" });
  await expect(messageInput).toBeVisible({ timeout: 30_000 });
  await messageInput.fill(prompt);
  const migrationClose = page.getByRole("dialog", { name: "Historical lap classification" }).getByRole("button", { name: "Close" });
  if (await migrationClose.isVisible()) await migrationClose.click();
  await page.getByRole("button", { name: "Send message" }).click();
  await expect.poll(() => submittedPrompt).toContain(prompt);
  await expect(page.getByText("Seeded streamed reply", { exact: true })).toBeVisible();
});
