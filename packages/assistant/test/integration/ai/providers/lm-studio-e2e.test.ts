import { Agent } from "@mastra/core/agent";
import { createTool } from "@mastra/core/tools";
import { expect, test } from "bun:test";
import { z } from "zod";

import { getOpenAiCompatibleModelsDetailed, runOpenAiCompatible } from "@raceiq/assistant/ai/providers";
import { buildCompareEngineerRunOptions, buildLapAnalysisRunOptions } from "@raceiq/assistant/ai/analysis-agent-options";
import { resolveAi } from "@raceiq/assistant/ai/ai-runtime";
import { buildChatStreamOptions } from "@raceiq/assistant/ai/chat-stream-options";
import { LM_STUDIO_REASONING_WIRE } from "@raceiq/assistant/ai/lm-studio-metadata";
import { checkLmStudioReasoning } from "@raceiq/assistant/ai/lm-studio-reasoning";
import { createModelContext, getModel } from "@raceiq/assistant/ai/model-provider";
import { getLocalApiKey } from "@raceiq/assistant/ai/openai-compatible-provider";
import { loadSettings } from "@raceiq/runtime-config/settings";
import type { LocalReasoningOption, LocalReasoningSelection } from "@raceiq/shared/integrations/ai/local-reasoning";

const runLocalLmStudio = process.env.LM_STUDIO_E2E === "1" && !process.env.CI;
const endpoint = process.env.LM_STUDIO_BASE_URL || "http://localhost:1234/v1";
const nativeBase = endpoint.replace(/\/+$/, "").replace(/\/v1$/, "");

test.skipIf(!runLocalLmStudio)("LM Studio loads a Qwen model and completes an OpenAI-compatible request", async () => {
  const apiKey = await getLocalApiKey();
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

  const catalogResponse = await fetch(`${nativeBase}/api/v1/models`, { headers });
  expect(catalogResponse.ok).toBe(true);
  const catalog = await catalogResponse.json() as {
    models?: Array<{ key?: string; id?: string; type?: string }>;
  };
  const models = catalog.models ?? [];
  const requestedModel = process.env.LM_STUDIO_MODEL;
  const qwen = models.find((model) => (model.key || model.id || "").toLowerCase().includes("qwen"));
  const model = requestedModel || qwen?.key || qwen?.id;
  if (!model) throw new Error("LM Studio model catalog must contain Qwen; set LM_STUDIO_MODEL to override");

  const loadResponse = await fetch(`${nativeBase}/api/v1/models/load`, {
    method: "POST",
    headers,
    body: JSON.stringify({ model }),
  });
  const loadBody = await loadResponse.text();
  expect(loadResponse.ok, `LM Studio failed loading ${model}: ${loadBody}`).toBe(true);

  const modelResult = await getOpenAiCompatibleModelsDetailed(endpoint, apiKey);
  expect(modelResult.error).toBeNull();
  expect(modelResult.models.some((candidate) => candidate.id === model)).toBe(true);

  const result = await runOpenAiCompatible({
    endpoint,
    apiKey,
    model,
    prompt: "Reply with exactly: LM Studio OK",
    temperature: 0,
    maxOutputTokens: 32,
  });

  expect(result.usage.model).toBe(model);
  expect(result.analysis.trim()).toContain("LM Studio OK");
}, 120_000);

const CANDIDATES: Record<LocalReasoningOption, string[]> = { on: ["on", "medium"], off: ["off", "none"] };
const RUNS = 3;

async function advertisedOptions(model: string, apiKey: string | undefined): Promise<string[]> {
  const catalog = await (await fetch(`${nativeBase}/api/v1/models`, { headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {} })).json() as {
    models?: { key?: string; capabilities?: { reasoning?: { allowed_options?: string[] } } }[];
  };
  const reasoning = catalog.models?.find(({ key }) => key === model)?.capabilities?.reasoning;
  console.info(`[live check] ${model} capabilities.reasoning: ${JSON.stringify(reasoning)}`);
  return reasoning?.allowed_options ?? [];
}

/** The first candidate LM Studio applies in every run, or null. */
async function findWorkingValue(option: LocalReasoningOption, model: string, apiKey: string | undefined): Promise<string | null> {
  const resultFor = async (value: string) => {
    const outcome = await checkLmStudioReasoning({ endpoint, apiKey, model, option, wire: { on: value, off: value } });
    return "result" in outcome ? outcome.result : outcome.code;
  };
  console.info(`[live check] ${option} with an invalid value: ${await resultFor("raceiq-invalid")}`);
  let working: string | null = null;
  for (const value of CANDIDATES[option]) {
    const results: string[] = [];
    for (let run = 0; run < RUNS; run++) results.push(await resultFor(value));
    console.info(`[live check] ${option} as "${value}": ${results.join(", ")}`);
    if (results.every((result) => result === "applied")) working ??= value;
  }
  return working;
}

/** One streamed chat with a tool call, one lap analysis and one comparison; each must end with a usable answer. */
async function runEveryFeature(model: string, selection: LocalReasoningSelection | null, wire: typeof LM_STUDIO_REASONING_WIRE) {
  const settings = {
    ...loadSettings(), localEndpoint: endpoint,
    aiProvider: "openai-compatible" as const, aiModel: model, aiLocalReasoning: selection,
    chatProvider: "openai-compatible" as const, chatModel: model, chatLocalReasoning: selection,
  };
  let toolRuns = 0;
  const contextFor = async (feature: "analysis" | "chat") => createModelContext(await resolveAi(feature, settings, undefined, undefined, wire))!;
  const agentFor = (feature: "analysis" | "chat") => new Agent({
    id: `live-${feature}`,
    name: "Live check",
    instructions: "You are a race engineer. Use read_tyres when asked about tyres.",
    model: ({ requestContext }) => getModel(feature, requestContext),
    ...(feature === "chat" ? {
      tools: {
        read_tyres: createTool({
          id: "read_tyres", description: "Read tyre wear per corner", inputSchema: z.object({}),
          execute: async () => { toolRuns++; return { frontLeft: 0.31, frontRight: 0.12, rearLeft: 0.1, rearRight: 0.1 }; },
        }),
      },
    } : {}),
  });

  const stream = await agentFor("chat").stream("Call read_tyres, then tell me which tyre is most worn.", {
    requestContext: await contextFor("chat"), ...buildChatStreamOptions("openai-compatible", model, settings),
  });
  expect((await stream.text).trim()).not.toBe("");
  expect(toolRuns).toBeGreaterThan(0);

  const requestContext = await contextFor("analysis");
  const analyst = agentFor("analysis");
  const lap = await analyst.generate("Lap time 91.2 s. The driver braked 12 m early into turn 1 and lost 0.3 s. Write the report.", {
    requestContext,
    ...buildLapAnalysisRunOptions({ provider: "openai-compatible", model, structuringModel: await getModel("analysis", requestContext) }),
  });
  expect(lap.object).toHaveProperty("verdict");
  const comparison = await analyst.generate("Lap A brakes 12 m later than lap B into turn 1 and is 0.3 s faster. Give a one-sentence verdict.", {
    requestContext,
    ...buildCompareEngineerRunOptions({ provider: "openai-compatible", model, schema: z.object({ verdict: z.string().min(1) }) }),
  });
  expect(comparison.object).toHaveProperty("verdict");
}

test.skipIf(!runLocalLmStudio)("LM Studio applies the thinking values RaceIQ sends", async () => {
  const model = process.env.LM_STUDIO_MODEL || "qwen/qwen3.5-9b";
  const apiKey = await getLocalApiKey() || undefined;
  const options = await advertisedOptions(model, apiKey);
  const wire = {
    on: options.includes("on") ? await findWorkingValue("on", model, apiKey) : null,
    off: options.includes("off") ? await findWorkingValue("off", model, apiKey) : null,
  };
  console.info(`[live check] values for LM_STUDIO_REASONING_WIRE: ${JSON.stringify(wire)}`);
  for (const option of ["on", "off"] as const) {
    if (LM_STUDIO_REASONING_WIRE[option] !== null) expect(wire[option]).toBe(LM_STUDIO_REASONING_WIRE[option]);
  }

  await runEveryFeature(model, null, wire);
  if (wire.on !== null) await runEveryFeature(model, { endpoint, model, option: "on" }, wire);
}, 1_800_000);
