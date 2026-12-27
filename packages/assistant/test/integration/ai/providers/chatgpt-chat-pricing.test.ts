import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "bun:test";
import { createChatGptPricingCache } from "@raceiq/assistant/ai/chatgpt-chat-pricing";
import { long, model, standard } from "../../../support/chatgpt-pricing";

test("reuses rates after restart and keeps expired rates until refresh succeeds", async () => {
  const directory = await mkdtemp(join(tmpdir(), "raceiq-chatgpt-pricing-"));
  const cachePath = join(directory, "cache", "pricing.json");
  let time = 1;
  let requests = 0;
  let output = 10;
  let available = true;
  const catalog = async () => {
    requests++;
    return available
      ? Response.json({ openai: { models: { [model]: { cost: { ...standard, output, tiers: [long] } } } } })
      : new Response(null, { status: 503 });
  };
  try {
    const cold = createChatGptPricingCache(catalog, () => time, cachePath);
    const [initial, requested] = await Promise.all([cold("boot"), cold()]);
    expect(requested).toBe(initial);
    expect(initial.models[model]?.output).toBe(10);
    expect(await createChatGptPricingCache(catalog, () => time, cachePath)("boot")).toEqual(initial);
    expect(requests).toBe(1);

    time += 6 * 60 * 60_000;
    available = false;
    const restarted = createChatGptPricingCache(catalog, () => time, cachePath);
    expect(await restarted("boot")).toEqual(initial);
    expect(requests).toBe(1);
    expect(await restarted()).toEqual(initial);
    expect(requests).toBe(2);

    time += 60_000;
    available = true;
    output = 12;
    const refreshed = await restarted();
    expect(refreshed.fetchedAt).toBe(time);
    expect(refreshed.models[model]?.output).toBe(12);
    expect(await createChatGptPricingCache(catalog, () => time, cachePath)()).toEqual(refreshed);
    expect(requests).toBe(3);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("ignores invalid disk rates and serves fetched rates even when disk is unavailable", async () => {
  const directory = await mkdtemp(join(tmpdir(), "raceiq-chatgpt-pricing-"));
  const cachePath = join(directory, "pricing.json");
  try {
    await writeFile(cachePath, JSON.stringify({ fetchedAt: 1, models: { [model]: { ...standard, cachedInput: -1 } } }));
    const offline = createChatGptPricingCache(async () => new Response(null, { status: 503 }), () => 2, cachePath);
    expect(await offline("boot")).toEqual({ fetchedAt: null, models: {} });

    const blockedPath = join(cachePath, "nested.json");
    const online = createChatGptPricingCache(async () => Response.json({
      openai: { models: { [model]: { cost: standard } } },
    }), () => 2, blockedPath);
    expect((await online()).models[model]).toEqual({ input: 2, cachedInput: 0.1, output: 10 });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
