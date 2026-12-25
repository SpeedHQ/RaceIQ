import { afterEach, expect, test } from "bun:test";
import { Agent } from "@mastra/core/agent";
import { createModelContext, getModel } from "@raceiq/assistant/ai/model-provider";
import { DeepSeekProviderAdapter, OpenAiCompatibleProviderAdapter, resolvedAiFromAdapter } from "@raceiq/assistant/ai/provider-adapters";
import { DEEPSEEK_AGENT_DEFAULTS } from "@raceiq/assistant/mastra/model";

const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; });

const providers = [
  { name: "DeepSeek", url: "https://api.deepseek.com/chat/completions", ai: () => resolvedAiFromAdapter(new DeepSeekProviderAdapter({ feature: "chat", model: "deepseek-flash", apiKey: "test-key" })) },
  { name: "an OpenAI-compatible server", url: "http://127.0.0.1:9/v1/chat/completions", ai: () => resolvedAiFromAdapter(new OpenAiCompatibleProviderAdapter({ feature: "chat", model: "local-model", apiKey: "test-key", endpoint: "http://127.0.0.1:9/v1" })) },
];

const sse = [{ delta: { role: "assistant", content: "Norris is ahead." }, finish_reason: null }, { delta: {}, finish_reason: "stop" }]
  .map((choice) => `data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 0, model: "m", choices: [{ index: 0, ...choice }] })}\n\n`).join("") + "data: [DONE]\n\n";

test.each(providers)("$name streams its answer on the caller's own signal", async ({ url, ai }) => {
  const sent: { url: string; authorization: string | null; signal: unknown }[] = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    sent.push({ url: String(input), authorization: new Headers(init?.headers).get("authorization"), signal: init?.signal });
    return new Response(sse, { headers: { "content-type": "text/event-stream" } });
  }) as typeof fetch;
  const { signal } = new AbortController();
  const agent = new Agent({
    id: "request-signal-test",
    name: "Request signal test",
    instructions: "Answer.",
    model: ({ requestContext }) => getModel("chat", requestContext),
    defaultOptions: DEEPSEEK_AGENT_DEFAULTS,
  });
  const output = await agent.stream("Who is ahead?", { requestContext: createModelContext(ai(), undefined, signal), abortSignal: signal });
  expect(await output.text).toBe("Norris is ahead.");
  expect(sent).toHaveLength(1);
  expect(sent[0]).toMatchObject({ url, authorization: "Bearer test-key" });
  expect(sent[0]!.signal).toBe(signal);
});
