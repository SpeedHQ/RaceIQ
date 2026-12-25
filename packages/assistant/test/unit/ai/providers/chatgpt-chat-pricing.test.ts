import { expect, test } from "bun:test";
import { estimateChatGptApiCost } from "@raceiq/shared/integrations/ai/chatgpt-subscription";
import { chatGptReasoningLevels } from "@raceiq/shared/integrations/ai/openai-reasoning";
import { createChatGptPricingCache } from "@raceiq/assistant/ai/chatgpt-chat-pricing";
import { long, model, standard } from "../../../support/chatgpt-pricing";

test("fetches rates on demand, shares refresh, and retains valid rates during outage", async () => {
  let time = 0;
  let requests = 0;
  let failure = true;
  let output = 10;
  const getPricing = createChatGptPricingCache(async () => {
    requests++;
    return failure ? new Response(null, { status: 503 }) : Response.json({
      openai: { models: { [model]: { cost: { ...standard, output, tiers: [long] } } } },
    });
  }, () => time);
  expect(requests).toBe(0);
  expect(await getPricing()).toEqual({ fetchedAt: null, models: {} });
  expect(await getPricing()).toEqual({ fetchedAt: null, models: {} });
  expect(requests).toBe(1);
  failure = false;
  time += 60_000;
  const [first, concurrent] = await Promise.all([getPricing(), getPricing()]);
  expect(first).toBe(concurrent);
  expect(requests).toBe(2);
  expect(first.fetchedAt).toBe(time);
  expect(first.models[model]?.longContext).toEqual({ threshold: 272_000, input: 4, cachedInput: 0.2, output: 15 });
  time += 6 * 60 * 60_000 - 1;
  expect(await getPricing()).toBe(first);
  expect(requests).toBe(2);
  time++;
  failure = true;
  expect(await getPricing()).toBe(first);
  expect(await getPricing()).toBe(first);
  expect(requests).toBe(3);
  time += 60_000;
  failure = false;
  output = 12;
  expect((await getPricing()).models[model]?.output).toBe(12);
  expect(requests).toBe(4);
});

test("prices cached input once and applies context tiers per request", async () => {
  const getPricing = createChatGptPricingCache(async () => Response.json({
    openai: { models: { [model]: { cost: { ...standard, tiers: [long] } } } },
  }));
  const pricing = await getPricing();
  const request = { model, inputTokens: 272_000, cachedInputTokens: 500, outputTokens: 100 };
  expect(estimateChatGptApiCost([request], pricing)).toBeCloseTo(0.54405, 9);
  expect(estimateChatGptApiCost([request, { ...request, inputTokens: 272_001 }], pricing)).toBeCloseTo(1.631654, 9);
  expect(estimateChatGptApiCost([request, { ...request, model: "gpt-future" }], pricing)).toBeNull();
});

test("only offers documented efforts for the selected model", () => {
  expect(chatGptReasoningLevels(model)).toContain("high");
  expect(chatGptReasoningLevels(model)).not.toContain("none");
  expect(chatGptReasoningLevels("gpt-6-luna")).toContain("none");
  expect(chatGptReasoningLevels("gpt-99")).toEqual([]);
});
