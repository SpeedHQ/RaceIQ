import { Agent } from "@mastra/core/agent";
import { createTool } from "@mastra/core/tools";
import { buildCompareEngineerRunOptions, buildLapAnalysisRunOptions } from "@raceiq/assistant/ai/analysis-agent-options";
import type { AiFeature } from "@raceiq/assistant/ai/ai-features";
import { resolveAi } from "@raceiq/assistant/ai/ai-runtime";
import { buildChatStreamOptions } from "@raceiq/assistant/ai/chat-stream-options";
import { createModelContext, getModel } from "@raceiq/assistant/ai/model-provider";
import { formatClientAiErrorMessage, toClientAiError } from "@raceiq/assistant/ai/provider-error";
import * as keystore from "@raceiq/backend-core/runtime/platform/keystore";
import { loadSettings, type AppSettings } from "@raceiq/runtime-config/settings";
import type { LocalReasoningOption } from "@raceiq/shared/integrations/ai/local-reasoning";
import { afterAll, afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { z } from "zod";

const getSecret = spyOn(keystore, "getSecret").mockResolvedValue("");
afterAll(() => getSecret.mockRestore());

const MODEL = "qwen/qwen3.5-9b";
const WIRE = { on: "wire-on", off: "wire-off" };
const REPORT = JSON.stringify({ verdict: "Brake later", pace: [], handling: [], corners: [], technique: [], setup: [] });

type ChatBody = { reasoning_effort?: string; max_tokens?: number; stream?: boolean; tools?: unknown[]; response_format?: unknown; messages: { role: string }[] };

function streamed(deltas: object[], finish: string) {
  const chunk = (delta: object, finish_reason: string | null) =>
    `data: ${JSON.stringify({ id: "c1", object: "chat.completion.chunk", created: 1, model: MODEL, choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
  return new Response(`${deltas.map((delta) => chunk(delta, null)).join("")}${chunk({}, finish)}data: [DONE]\n\n`,
    { headers: { "Content-Type": "text/event-stream" } });
}

/** A chat thinks and calls its tool, then thinks and answers; every other request gets a report. */
function answer(body: ChatBody): Response {
  if (!body.stream) {
    return Response.json({
      id: "c1", object: "chat.completion", created: 1, model: MODEL,
      choices: [{ index: 0, message: { role: "assistant", content: REPORT }, finish_reason: "stop" }],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    });
  }
  if (!body.tools?.length) return streamed([{ role: "assistant", content: REPORT }], "stop");
  if (body.messages.some(({ role }) => role === "tool")) {
    return streamed([{ role: "assistant", reasoning_content: "private thought" }, { content: "Tyres are fine." }], "stop");
  }
  return streamed([
    { role: "assistant", reasoning_content: "private thought" },
    { tool_calls: [{ index: 0, id: "call-1", type: "function", function: { name: "read_tyres", arguments: "{}" } }] },
  ], "tool_calls");
}

const lmStudio = (reasoning: unknown, contextLength = 32_768) => ({
  models: [{ key: MODEL, capabilities: { reasoning }, loaded_instances: [{ id: MODEL, config: { context_length: contextLength } }] }],
});

let server: ReturnType<typeof Bun.serve>;
let native: object | null;
let nativeStatus: number;
let nativeRequests: number;
let reject: Response | null;
let bodies: ChatBody[];
let toolRuns: number;

beforeEach(() => {
  native = lmStudio({ allowed_options: ["off", "on"], default: "on" });
  // Model details are remembered per server and key, and a port can be used again.
  getSecret.mockResolvedValue(crypto.randomUUID());
  nativeStatus = 404;
  nativeRequests = 0;
  reject = null;
  bodies = [];
  toolRuns = 0;
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      if (new URL(request.url).pathname !== "/v1/chat/completions") {
        nativeRequests++;
        return native ? Response.json(native) : new Response("No model details", { status: nativeStatus });
      }
      const body = await request.json() as ChatBody;
      bodies.push(body);
      return reject?.clone() ?? answer(body);
    },
  });
});
afterEach(() => server.stop(true));

const endpoint = () => `${server.url}v1`;
const choose = (option: LocalReasoningOption, model = MODEL) => ({ endpoint: endpoint(), model, option });

function settingsWith(overrides: Partial<AppSettings> = {}): AppSettings {
  return {
    ...loadSettings(),
    localEndpoint: endpoint(),
    aiProvider: "openai-compatible",
    aiModel: MODEL,
    chatProvider: "openai-compatible",
    chatModel: MODEL,
    ...overrides,
  };
}

function agentFor(feature: AiFeature) {
  return new Agent({
    id: `reasoning-${feature}`,
    name: "Reasoning test",
    instructions: "Answer the driver.",
    model: ({ requestContext }) => getModel(feature, requestContext),
    tools: {
      read_tyres: createTool({
        id: "read_tyres",
        description: "Read tyre state",
        inputSchema: z.object({}),
        execute: async () => { toolRuns++; return { wear: 0.1 }; },
      }),
    },
  });
}

const contextFor = async (feature: AiFeature, settings: AppSettings) =>
  createModelContext(await resolveAi(feature, settings, undefined, undefined, WIRE))!;

async function analyseLap(settings: AppSettings) {
  const requestContext = await contextFor("analysis", settings);
  const structuringModel = await getModel("analysis", requestContext);
  return agentFor("analysis").generate("Review the lap", {
    requestContext, ...buildLapAnalysisRunOptions({ provider: "openai-compatible", model: MODEL, structuringModel }),
  });
}

async function compareLaps(settings: AppSettings) {
  return agentFor("analysis").generate("Compare the laps", {
    requestContext: await contextFor("analysis", settings),
    ...buildCompareEngineerRunOptions({ provider: "openai-compatible", model: MODEL, schema: z.object({ verdict: z.string() }) }),
  });
}

async function chat(settings: AppSettings) {
  const stream = await agentFor("chat").stream("How are my tyres?", {
    requestContext: await contextFor("chat", settings), ...buildChatStreamOptions("openai-compatible", MODEL, settings),
  });
  let text = "";
  let error: unknown;
  for await (const part of stream.fullStream) {
    if (part.type === "text-delta") text += part.payload.text;
    if (part.type === "error") error = part.payload.error;
  }
  return { text, error };
}

const driverText = (error: unknown) => formatClientAiErrorMessage(toClientAiError(error));
const efforts = () => bodies.map((body) => body.reasoning_effort);

test("each section sends its own thinking choice, and the structuring pass sends none", async () => {
  const settings = settingsWith({ aiLocalReasoning: choose("on"), chatLocalReasoning: choose("off") });

  expect((await analyseLap(settings)).object).toMatchObject({ verdict: "Brake later" });
  expect(bodies.filter((body) => body.response_format).map((body) => body.reasoning_effort)).toEqual([undefined]);
  expect(bodies.filter((body) => !body.response_format).map((body) => body.reasoning_effort)).toEqual(["wire-on"]);

  bodies = [];
  expect((await compareLaps(settings)).object).toMatchObject({ verdict: "Brake later" });
  expect(efforts()).toEqual(["wire-on"]);

  bodies = [];
  expect((await chat(settings)).text).toContain("Tyres are fine.");
  expect(efforts()).toEqual(["wire-off", "wire-off"]);
});

test("model default sends no thinking value to a model that names its options", async () => {
  const settings = settingsWith();
  expect((await analyseLap(settings)).object).toMatchObject({ verdict: "Brake later" });
  expect((await compareLaps(settings)).object).toMatchObject({ verdict: "Brake later" });
  expect((await chat(settings)).text).toContain("Tyres are fine.");
  expect(bodies.length).toBeGreaterThan(3);
  for (const body of bodies) expect(body).not.toHaveProperty("reasoning_effort");
});

test.each([
  ["a gateway without LM Studio routes", () => null],
  ["a gateway that lists OpenAI models on every route", () => ({ object: "list", data: [{ id: MODEL, object: "model" }] })],
  ["an LM Studio model without thinking options", () => lmStudio(undefined)],
])("%s gets the same requests as before", async (_name, metadata) => {
  native = metadata();
  const settings = settingsWith();
  await analyseLap(settings);
  await compareLaps(settings);
  await chat(settings);
  expect(bodies.filter((body) => !body.response_format).map((body) => [body.reasoning_effort, body.max_tokens])).toEqual([
    ["none", 8192], ["medium", 8192], ["none", 4096], ["none", 4096],
  ]);
});

test("features without a thinking choice keep their requests on a thinking model", async () => {
  const requestContext = await contextFor("compaction", settingsWith({ chatLocalReasoning: choose("on") }));
  await agentFor("compaction").generate("Summarise", { requestContext, providerOptions: { openai: { reasoningEffort: "none" } } });
  expect(efforts()).toEqual(["none"]);
});

test.each([
  ["thinking by default with room", { allowed_options: ["off", "on"], default: "on" }, 32_768, null, 8192],
  ["thinking by default in a small context", { allowed_options: ["off", "on"], default: "on" }, 8192, null, 4096],
  ["not thinking by default", { allowed_options: ["off", "on"], default: "off" }, 32_768, null, 4096],
  ["switched on", { allowed_options: ["off", "on"], default: "off" }, 32_768, "on", 8192],
  ["switched off", { allowed_options: ["off", "on"], default: "on" }, 32_768, "off", 4096],
] as const)("a chat model %s gets a fitting output limit", async (_name, reasoning, contextLength, option, limit) => {
  native = lmStudio(reasoning, contextLength);
  await chat(settingsWith({ chatLocalReasoning: option && choose(option) }));
  expect(bodies.map((body) => body.max_tokens)).toEqual([limit, limit]);
});

test.each([
  ["model default", null],
  ["on", "on"],
] as const)("a streamed chat with thinking %s runs its tool once and keeps thoughts out of the answer", async (_name, option) => {
  const { text, error } = await chat(settingsWith({ chatLocalReasoning: option && choose(option) }));
  expect(error).toBeUndefined();
  expect(text).toBe("Tyres are fine.");
  expect(toolRuns).toBe(1);
});

test("a rejected thinking value names the setting to change and is not retried", async () => {
  const message = "LM Studio rejected Thinking: On. Choose Model default in Settings → AI and retry.";
  const settings = settingsWith({ aiLocalReasoning: choose("on"), chatLocalReasoning: choose("on") });
  reject = Response.json({ error: "Invalid value for 'reasoning_effort'" }, { status: 400 });
  for (const analyse of [analyseLap, compareLaps]) {
    bodies = [];
    const error = await analyse(settings).catch((failure: unknown) => failure);
    expect(driverText(error)).toBe(message);
    expect(efforts()).toEqual(["wire-on"]);
  }
  bodies = [];
  expect(driverText((await chat(settings)).error)).toBe(message);
  expect(efforts()).toEqual(["wire-on"]);
});

test("a rejection that is not about thinking keeps its own text", async () => {
  reject = Response.json({ error: { message: "Context length exceeded" } }, { status: 400 });
  const { error } = await chat(settingsWith({ chatLocalReasoning: choose("on") }));
  expect(driverText(error)).not.toContain("Thinking: On");
});

test("a choice the model no longer offers stops before the request", async () => {
  native = lmStudio({ allowed_options: ["on"], default: "on" });
  const settings = settingsWith({ chatLocalReasoning: choose("off") });
  await expect(resolveAi("chat", settings, undefined, undefined, WIRE)).rejects.toThrow(
    "This model no longer offers Thinking: Off. Choose Model default in Settings → AI and retry.",
  );
  expect(bodies).toEqual([]);
});

test("a checked choice is still sent when the model details cannot be read", async () => {
  native = null;
  await chat(settingsWith({ chatLocalReasoning: choose("on") }));
  expect(efforts()).toEqual(["wire-on", "wire-on"]);
});

test("a choice for another model or server is never sent", async () => {
  await chat(settingsWith({ chatLocalReasoning: choose("on", "other/model") }));
  await chat(settingsWith({ chatLocalReasoning: { ...choose("on"), endpoint: "http://127.0.0.1:9/v1" } }));
  expect(efforts()).toEqual([undefined, undefined, undefined, undefined]);
});

test("a request without a thinking value, such as a chat title, is sent as it is", async () => {
  const requestContext = await contextFor("chat", settingsWith({ chatLocalReasoning: choose("on") }));
  await agentFor("chat").generate("Name this chat", { requestContext, modelSettings: { maxOutputTokens: 4096 } });
  expect(bodies.map((body) => body.max_tokens)).toEqual([4096]);
  expect(bodies[0]).not.toHaveProperty("reasoning_effort");
});

test("a model that was loaded after the first chat gets room to think", async () => {
  native = { models: [{ key: MODEL, capabilities: { reasoning: { allowed_options: ["off", "on"], default: "on" } }, loaded_instances: [] }] };
  await chat(settingsWith());
  expect(bodies.map((body) => body.max_tokens)).toEqual([4096, 4096]);
  bodies = [];
  native = lmStudio({ allowed_options: ["off", "on"], default: "on" });
  await chat(settingsWith());
  expect(bodies.map((body) => body.max_tokens)).toEqual([8192, 8192]);
});

test("a gateway that refuses to list model details is not asked again for every chat", async () => {
  native = null;
  nativeStatus = 401;
  await chat(settingsWith());
  const asked = nativeRequests;
  await chat(settingsWith());
  expect(asked).toBeGreaterThan(0);
  expect(nativeRequests).toBe(asked);
  expect(efforts()).toEqual(["none", "none", "none", "none"]);
});
