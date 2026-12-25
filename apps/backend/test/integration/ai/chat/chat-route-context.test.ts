import { VOICE_REPLY_INSTRUCTION } from "@raceiq/assistant/ai/chat-stream-options";
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { eq } from "drizzle-orm";
import { RequestContext } from "@mastra/core/request-context";
import type { ProcessLLMRequestArgs } from "@mastra/core/processors";
import { db } from "@raceiq/db";
import { lapAnalyses, laps, sessions, tunes } from "@raceiq/db/schema";
import { getAnalysis, saveAnalysis } from "@raceiq/db/analysis-queries";
import { chatThreadId } from "@raceiq/assistant/ai/chat-agent";
import { LOCAL_CHAT_MAX_OUTPUT_TOKENS } from "@raceiq/assistant/ai/chat-stream-options";
import { CHAT_TURN_CONTEXT_KEY, CHAT_TURN_MESSAGES_KEY } from "@raceiq/assistant/ai/chat-message-context";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { initServerGameAdapters } from "../../../../src/games/init";
import { createChatRoutes } from "../../../../src/routes/laps/chat-routes";
import { buildLapChatInstructions, lapChatAgent, lapChatGroundingProcessor, lapChatPrepareStep, requiresCornerMetricsLookup, requiresLapInsightsLookup } from "../../../../src/mastra/agents/lap-chat";
import { assertLapInBoundScope, assertPrimaryLapInScope, bindLapScope } from "@raceiq/assistant/mastra/tools/lap-scope";
import { listSessionLapsTool } from "@raceiq/assistant/mastra/tools/session-laps";
import { getLapInsightsToolFor } from "@raceiq/assistant/mastra/tools/lap-insights";
import { lapOverviewContextKey, recalledLapOverview } from "@raceiq/assistant/mastra/tools/segment-gaps";
import { setupContextForLap } from "@raceiq/assistant/ai/lap-setup-context";
import { lapEvidenceVersion } from "@raceiq/assistant/ai/lap-evidence";
import { tuneChatRoutes } from "../../../../src/routes/tune-chat-routes";
import * as settingsModule from "@raceiq/runtime-config/settings";
import * as lapQueries from "@raceiq/backend-core/db/lap-read-queries";
import { comparisonRoutes } from "../../../../src/routes/laps/comparison-routes";
import * as providerKeys from "@raceiq/assistant/ai/openai-compatible-provider";

initGameAdapters();
initServerGameAdapters();

test("insight retrieval policy requires current-turn retrieval for diagnosis advice", () => {
  const context = new RequestContext();
  const prepareStep = lapChatPrepareStep(context, []);
  const cases: Array<[string, boolean]> = [
    ["Analyse my lap", true],
    ["Where am I losing time?", true],
    ["Why did I spin?", true],
    ["What should I change in my setup?", true],
    ["what about car balance", true],
    ["Hi, how are you?", false],
  ];
  for (const [text, expected] of cases) {
    context.set(CHAT_TURN_MESSAGES_KEY, [
      { role: "user", content: "Analyse my lap" },
      { role: "assistant", content: "Earlier findings." },
      { role: "user", content: text },
    ]);
    expect(requiresLapInsightsLookup(context)).toBe(expected);
    expect(prepareStep({ stepNumber: 0 })).toEqual(expected
      ? { toolChoice: "required", activeTools: ["get_lap_insights"] }
      : { toolChoice: "auto" });
  }
  context.set(CHAT_TURN_MESSAGES_KEY, [
    { role: "user", content: "Analyse my lap" },
    { role: "assistant", content: "Earlier findings." },
    { role: "user", content: "Give measured speeds for T1." },
  ]);
  expect(prepareStep({ stepNumber: 0 })).toEqual({
    toolChoice: "required",
    activeTools: ["get_corner_metrics"],
  });
  context.set(CHAT_TURN_MESSAGES_KEY, [{ role: "user", content: "How can I improve?" }]);
  expect(prepareStep({ stepNumber: 0 })).toEqual({ toolChoice: "required", activeTools: ["get_lap_insights"] });
  expect(prepareStep({ stepNumber: 1 })).toEqual({ toolChoice: "required", activeTools: ["get_segment_gaps"] });
  expect(prepareStep({ stepNumber: 2 })).toEqual({ toolChoice: "required", activeTools: ["get_corner_coaching"] });
  context.set(CHAT_TURN_MESSAGES_KEY, [{ role: "user", content: "Should I brake earlier at Clark Curve?" }]);
  expect(prepareStep({ stepNumber: 0 })).toEqual({ toolChoice: "required", activeTools: ["get_corner_coaching"] });
  expect(prepareStep({ stepNumber: 1 })).toEqual({ toolChoice: "none" });
  context.set(CHAT_TURN_MESSAGES_KEY, [{ role: "user", content: "Analyse my lap" }]);
  expect(prepareStep({ stepNumber: 1 })).toEqual({ toolChoice: "required", activeTools: ["get_segment_gaps"] });
});

test("follow-ups reuse completed evidence and retrieve only missing overview results", async () => {
  const context = new RequestContext();
  context.set(CHAT_TURN_MESSAGES_KEY, [{ role: "user", content: "Assess car balance" }]);
  const target = await makeLapFixture(3, "History");
  const current = { ...lap(target), sessionId: target.sessionId };
  const part = (name: string, output: object) => ({ type: `tool-${name}`, state: "output-available", output });
  const findings = { available: true, lapId: target.id, findings: [] };
  const evidence = await recalledLapOverview(current as never, [{ role: "assistant", parts: [
    part("get_lap_insights", findings),
    part("get_segment_gaps", { available: true, referenceLapId: -1 }),
  ] }]);
  expect(evidence).toEqual({ get_lap_insights: findings });
  context.set(lapOverviewContextKey, evidence);
  const prepare = lapChatPrepareStep(context, ["get_lap_insights", "get_segment_gaps", "get_corner_metrics"]);
  expect(prepare({ stepNumber: 0 })).toEqual({ toolChoice: "required", activeTools: ["get_segment_gaps"] });
  context.set(lapOverviewContextKey, { ...evidence, get_segment_gaps: { available: true } });
  expect(prepare({ stepNumber: 0 })).toEqual({ toolChoice: "auto", activeTools: ["get_corner_metrics"] });
  expect(await recalledLapOverview(current as never, [{ role: "assistant", parts: [
    part("get_lap_insights", { ...findings, lapId: -1 }),
    part("get_segment_gaps", { available: false }),
  ] }])).toEqual({});
});

test("questions about other laps fetch the session roster before answering", () => {
  const context = new RequestContext();
  const tools = ["list_session_laps", "get_lap_insights", "get_segment_gaps"];
  const prepare = lapChatPrepareStep(context, tools);
  const ask = (content: string) => context.set(CHAT_TURN_MESSAGES_KEY, [{ role: "user", content }]);
  const roster = { toolChoice: "required" as const, activeTools: ["list_session_laps"] };
  for (const text of ["What about other laps?", "I've been spinning out in other laps in the session.", "Check other laps in this session.", "Did I spin on lap 5?", "Check all my laps"]) {
    ask(text);
    expect(prepare({ stepNumber: 0 })).toEqual(roster);
    expect(prepare({ stepNumber: 1 })).toEqual({ toolChoice: "auto" });
  }
  context.set(lapOverviewContextKey, { get_lap_insights: { available: true }, get_segment_gaps: { available: true } });
  expect(prepare({ stepNumber: 1 })).toEqual({ toolChoice: "auto", activeTools: ["list_session_laps", "get_lap_insights"] });
  ask("Where should I brake on lap 5?");
  expect(prepare({ stepNumber: 0 })).toEqual(roster);
  expect(prepare({ stepNumber: 1 })).toEqual({ toolChoice: "required", activeTools: ["get_corner_coaching"] });
  ask("Give measured speeds for T3 on lap 5.");
  expect(prepare({ stepNumber: 0 })).toEqual(roster);
  expect(prepare({ stepNumber: 1 })).toEqual({ toolChoice: "required", activeTools: ["get_corner_metrics"] });
});

test("follow-up turns with a reused overview keep the lap chat agent's other tools active", async () => {
  type PreparedStep = { toolChoice?: string; activeTools?: string[] } | undefined;
  const agent = lapChatAgent as unknown as {
    getDefaultOptions(options: { requestContext: RequestContext }): Promise<{ prepareStep?: (step: { stepNumber: number }) => PreparedStep }>;
  };
  for (const gameId of ["f1-2025", "ac-evo"]) {
    const requestContext = bindLapScope(new RequestContext(), [1], gameId);
    requestContext.set(CHAT_TURN_MESSAGES_KEY, [{ role: "user", content: "Thanks. Anything else?" }]);
    requestContext.set(lapOverviewContextKey, { get_lap_insights: { available: true }, get_segment_gaps: { available: true } });
    const { prepareStep } = await agent.getDefaultOptions({ requestContext });
    const step = prepareStep?.({ stepNumber: 0 });
    expect(step?.toolChoice).toBe("auto");
    expect(step?.activeTools).toContain("get_corner_metrics");
    expect(step?.activeTools).toContain("get_racing_line_delta");
    expect(step?.activeTools).not.toContain("get_lap_insights");
    expect(step?.activeTools).not.toContain("get_segment_gaps");
    expect(step?.activeTools?.includes("compare_f1_setup_to_catalog")).toBe(gameId === "f1-2025");
  }
});

test("lap insights tool returns populated, empty, unavailable, and invalid results correctly", async () => {
  let requestedLapId = 0;
  const tool = getLapInsightsToolFor(async (lapId) => {
    requestedLapId = lapId;
    return [{
      id: "driving-brake-release",
      category: "driving",
      severity: "warning",
      label: "Brake release",
      detail: "Brake release appears abrupt.",
      frameIndices: [12, 15],
      occurrencePackets: [12],
      evidenceSource: "inferred",
      timeLossS: 0.2,
    }];
  });
  const scoped = { requestContext: bindLapScope(undefined, [42]) } as never;
  const populated = await tool.execute!({ lapId: 42 }, scoped);
  expect(requestedLapId).toBe(42);
  expect(populated).toMatchObject({
    available: true,
    lapId: 42,
    findings: [{ id: "driving-brake-release", frameIndices: [12, 15], evidenceSource: "inferred" }],
    warning: expect.stringContaining("unverified hints"),
  });
  const emptyTool = getLapInsightsToolFor(async () => []);
  expect(await emptyTool.execute!({ lapId: 42 }, scoped)).toMatchObject({
    available: true, lapId: 42, findings: [],
  });
  const missingTool = getLapInsightsToolFor(async () => null);
  expect(await missingTool.execute!({ lapId: 42 }, scoped)).toMatchObject({
    available: false, lapId: 42, findings: [], reason: expect.any(String),
  });
  const errorTool = getLapInsightsToolFor(async () => { throw new Error("analysis unavailable"); });
  expect(await errorTool.execute!({ lapId: 42 }, scoped)).toMatchObject({
    available: false, lapId: 42, findings: [], reason: "analysis unavailable",
  });
  const invalid = await tool.inputSchema!["~standard"].validate({ lapId: 0 });
  expect(invalid.issues).toBeDefined();
});

test("corner measurement lookup policy follows latest submitted request, not historical telemetry questions", () => {
  const context = new RequestContext();
  const cases: Array<[string, boolean]> = [
    ["For Turn 1, give my measured entry, minimum and exit speeds.", true],
    ["Give measured speeds for Turn 999.", true],
    ["Where do I brake for T2?", true],
    ["How should I adjust the setup for Turn 1?", false],
    ["Without tools, quote the current verdict and repeat my driver note.", false],
  ];
  for (const [text, expected] of cases) {
    context.set(CHAT_TURN_MESSAGES_KEY, [
      { role: "user", content: "Give measured speeds for Turn 1." },
      { role: "assistant", content: "Earlier measurements." },
      { role: "user", content: text },
    ]);
    expect(requiresCornerMetricsLookup(context)).toBe(expected);
  }
});

const fixtures: Array<{ id: number; sessionId: number; tuneId: number }> = [];

afterEach(async () => {
  for (const fixture of fixtures.splice(0)) {
    await db.delete(lapAnalyses).where(eq(lapAnalyses.lapId, fixture.id)).run();
    await db.delete(laps).where(eq(laps.id, fixture.id)).run();
    await db.delete(sessions).where(eq(sessions.id, fixture.sessionId)).run();
    await db.delete(tunes).where(eq(tunes.id, fixture.tuneId)).run();
  }
});

async function makeLapFixture(lapNumber: number, label: string) {
  const session = await db.insert(sessions).values({
    carId: "1", trackId: "19", gameId: "fm-2023", rawFile: null,
  }).returning({ id: sessions.id }).get();
  const tune = await db.insert(tunes).values({
    gameId: "fm-2023",
    name: `Test setup ${label}`,
    author: "route test",
    carId: "1",
    category: "race",
    trackId: "19",
    settings: JSON.stringify({ setupLabel: label }),
  }).returning({ id: tunes.id }).get();
  const lapRow = await db.insert(laps).values({
    sessionId: session!.id, tuneId: tune!.id, lapNumber, lapTime: 91.234, isValid: true,
  }).returning({ id: laps.id }).get();
  fixtures.push({ id: lapRow!.id, sessionId: session!.id, tuneId: tune!.id });
  const setupContext = setupContextForLap({
    id: lapRow!.id,
    gameId: "fm-2023",
    carId: "1",
    trackId: "19",
    carSetup: null,
    telemetry: [telemetry] as never,
  }, undefined, {
    id: tune!.id, gameId: "fm-2023", carId: "1", trackId: "19", settings: { setupLabel: label },
  });
  await saveAnalysis(lapRow!.id, JSON.stringify({
    verdict: `analysis-${label}`,
    evidenceVersion: lapEvidenceVersion,
    pace: [],
    handling: [],
    corners: [],
    technique: [],
    setup: [],
    setupProvenance: {
      gameId: setupContext.gameId ?? null,
      gameVersion: null,
      carModel: setupContext.carModel ?? null,
      carVersion: null,
      trackName: setupContext.trackName ?? null,
      setupVersion: setupContext.setupVersion ?? null,
      lapId: setupContext.lapId ?? null,
    },
  }), {
    inputTokens: 1, outputTokens: 1, costUsd: 0, durationMs: 1, model: "fixture",
  });
  return { id: lapRow!.id, sessionId: session!.id, lapNumber, tuneId: tune!.id };
}
function makeMemory() {
  const threads = new Map<string, Array<Record<string, unknown>>>();
  return {
    threads,
    getThreadById: async ({ threadId }: { threadId: string }) => threads.has(threadId) ? { id: threadId } : null,
    recall: async ({ threadId }: { threadId: string }) => ({ messages: threads.get(threadId) ?? [] }),
    saveMessages: async ({ threadId, messages }: { threadId: string; messages: Array<Record<string, unknown>> }) => {
      threads.set(threadId, [...(threads.get(threadId) ?? []), ...messages]);
      return { messages };
    },
    deleteMessages: async (ids: string[]) => {
      for (const [threadId, messages] of threads) threads.set(threadId, messages.filter((message) => !ids.includes(String(message.id))));
    },
    deleteThread: async (threadId: string) => { threads.delete(threadId); },
  };
}
const telemetry = {
  gameId: "fm-2023", carId: "1", trackId: "19", CarClass: 0, CarPerformanceIndex: 0, DrivetrainType: 0,
  TireTempFL: 32, TireTempFR: 32, TireTempRL: 32, TireTempRR: 32,
  TireWearFL: 0, TireWearFR: 0, TireWearRL: 0, TireWearRR: 0, Gear: 1,
  SuspensionTravelMFL: 0, SuspensionTravelMFR: 0, SuspensionTravelMRL: 0, SuspensionTravelMRR: 0,
};

function lap(fixture: { id: number; lapNumber: number; tuneId: number }) {
  return {
    id: fixture.id, lapNumber: fixture.lapNumber, lapTime: 91.234, isValid: true,
    telemetry: [telemetry], gameId: "fm-2023", trackId: "19", carId: "1",
    tuneId: fixture.tuneId,
  };
}

describe("lap chat route context and targeted removal", () => {
  test("session roster unlocks sibling laps read-only and leaves other sessions out", async () => {
    const current = await makeLapFixture(2, "CURRENT");
    const sibling = await makeLapFixture(1, "SIBLING");
    const outsider = await makeLapFixture(3, "OUTSIDER");
    await db.update(laps).set({ sessionId: current.sessionId }).where(eq(laps.id, sibling.id));
    const requestContext = bindLapScope(new RequestContext(), [current.id], "fm-2023");
    const result = await listSessionLapsTool.execute!({}, { requestContext } as never);
    expect(result).toMatchObject({ available: true, laps: [
      { lapId: sibling.id, lapNumber: 1, current: false },
      { lapId: current.id, lapNumber: 2, current: true },
    ] });
    expect(() => assertLapInBoundScope(requestContext, sibling.id)).not.toThrow();
    expect(() => assertPrimaryLapInScope(requestContext, sibling.id)).toThrow();
    expect(() => assertLapInBoundScope(requestContext, outsider.id)).toThrow();
  });

  test("reloads stored tool calls and results in order", async () => {
    const memory = makeMemory();
    const parts = [
      { type: "step-start" },
      { type: "tool-get_lap_insights", toolCallId: "lookup", state: "output-available", input: { lapId: 3 }, output: { available: true, findings: [] } },
      { type: "step-start" },
      { type: "tool-get_segment_gaps", toolCallId: "gaps", state: "output-error", input: {}, errorText: "Reference unavailable" },
      { type: "text", text: "No reference lap available." },
    ];
    memory.threads.set("lap-3", [{ id: "answer", role: "assistant", content: { format: 2, parts } }]);
    const app = createChatRoutes({ getChatMemory: (() => memory) as never });
    const response = await app.request("/api/laps/3/chat?gen=1");
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ messages: [{ id: "answer", role: "assistant", parts }] });
  });

  test("passes current lap, analysis and setup into real lap-chat instructions on each turn", async () => {
    const firstLap = await makeLapFixture(51, "SETUP-41");
    const secondLap = await makeLapFixture(62, "SETUP-52");
    const fixturesById = new Map([[firstLap.id, firstLap], [secondLap.id, secondLap]]);
    const memory = makeMemory();
    const turns: Array<{ context: string; messages: unknown }> = [];
    const app = createChatRoutes({
      getLapById: async (id) => lap(fixturesById.get(Number(id))!) as never,
      loadSettings: (() => ({ chatProvider: "openai", chatModel: "gpt-4o-mini", unit: "metric", temperatureUnit: "C", language: "en", chatThinkingBudget: 0 })) as never,
      resolveLapCorners: (async () => []) as never,
      resolveActiveThread: (async (base: string) => base) as never,
      ensureSystemPrompt: (async () => {}) as never,
      configureAiProviderEnvironment: (async () => {}) as never,
      getChatMemory: (() => memory) as never,
      lapChatAgent: ({
        stream: async (messages: unknown, options: { requestContext: RequestContext }) => {
          turns.push({
            context: String(options.requestContext.get(CHAT_TURN_CONTEXT_KEY)),
            messages,
          });
          return {};
        },
      } as never),
      streamAgentTurnResponse: (async () => new Response("ok")) as never,
    });

    for (const fixture of [firstLap, secondLap]) {
      const response = await app.request(`/api/laps/${fixture.id}/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messages: [{ id: `turn-${fixture.id}`, role: "user", parts: [{ type: "text", text: "follow up" }] }] }),
      });
      expect(response.status).toBe(200);
    }
    expect(turns).toHaveLength(2);
    expect(turns[0].context).toContain("Current lap: Lap #51 — 91.234s");
    expect(turns[0].context).toContain(`Internal lap reference (for RaceIQ tools only; never ask the driver to look it up): ${firstLap.id}`);
    expect(turns[0].context).toContain("Verdict: analysis-SETUP-41");
    expect(turns[0].context).toContain("Game-specific setup: setupLabel: SETUP-41");
    expect(turns[1].context).toContain("Current lap: Lap #62 — 91.234s");
    expect(turns[1].context).toContain(`Internal lap reference (for RaceIQ tools only; never ask the driver to look it up): ${secondLap.id}`);
    expect(turns[1].context).toContain("Verdict: analysis-SETUP-52");
    expect(turns[1].context).toContain("Game-specific setup: setupLabel: SETUP-52");
    expect(JSON.stringify(turns[0].messages)).toContain("follow up");
    expect(JSON.stringify(turns[1].messages)).toContain("follow up");

    const stored = await getAnalysis(firstLap.id);
    await db.update(lapAnalyses)
      .set({ analysis: JSON.stringify({ ...JSON.parse(stored!.analysis), evidenceVersion: "0:outdated" }) })
      .where(eq(lapAnalyses.lapId, firstLap.id));
    const outdatedResponse = await app.request(`/api/laps/${firstLap.id}/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ messages: [{ id: "turn-outdated", role: "user", parts: [{ type: "text", text: "follow up" }] }] }),
    });
    expect(outdatedResponse.status).toBe(200);
    expect(turns[2].context).toContain("Current lap: Lap #51 — 91.234s");
    expect(turns[2].context).not.toContain("analysis-SETUP-41");
  });

  test.each([
    ["gpt-6-luna", "medium", "medium", null],
    ["gpt-6-luna", "max", "max", null],
    ["gpt-6-luna", "none", "none", null],
    ["gpt-6-luna", "none", "none", "upstream"],
    ["gpt-4.1-mini", "high", undefined, "sdk"],
  ] as const)("streams OpenAI Responses on %s with %s reasoning (%s on wire, %s rejection)", async (model, level, reasoning, rejection) => {
    const fixture = await makeLapFixture(54, "OPENAI-RESPONSES");
    const settings = { ...settingsModule.loadSettings(), chatProvider: "openai", chatModel: model,
      chatReasoningLevel: level, aiReasoningLevel: "low" } as const;
    const settingsSpy = spyOn(settingsModule, "loadSettings").mockReturnValue(settings);
    const keySpy = spyOn(providerKeys, "getAiProviderApiKey").mockResolvedValue("test-key");
    const fetchSpy = spyOn(globalThis, "fetch").mockImplementation((async (_input: RequestInfo | URL, _init?: RequestInit) => {
      if (rejection === "upstream") {
        return Response.json({ error: { message: "Unsupported value: none", param: "reasoning.effort" } }, { status: 400 });
      }
      const item = { id: "msg_1", type: "message", role: "assistant", status: "completed",
        content: [{ type: "output_text", text: "OpenAI lap reply", annotations: [] }] };
      const response = { id: "resp_1", object: "response", status: "completed", created_at: 1,
        model, output: [item], usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } };
      const events = [
        { type: "response.created", response: { ...response, status: "in_progress", output: [] } },
        { type: "response.output_item.added", output_index: 0, item: { ...item, status: "in_progress", content: [] } },
        { type: "response.output_text.delta", output_index: 0, item_id: item.id, content_index: 0, delta: "OpenAI lap reply" },
        { type: "response.output_item.done", output_index: 0, item },
        { type: "response.completed", response },
      ];
      return new Response(events.map((event, sequence_number) =>
        `event: ${event.type}\ndata: ${JSON.stringify({ ...event, sequence_number })}\n\n`).join(""),
      { headers: { "Content-Type": "text/event-stream" } });
    }) as typeof fetch);

    try {
      const app = createChatRoutes({
        getLapById: async () => lap(fixture) as never,
        loadSettings: () => settings,
        configureAiProviderEnvironment: async () => "test-key",
      });
      const response = await app.request(`/api/laps/${fixture.id}/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messages: [{ id: `openai-turn-${fixture.id}`, role: "user", parts: [{ type: "text", text: "Hello" }] }] }),
      });
      expect(response.status).toBe(200);
      const body = await response.text();
      if (rejection) {
        expect(body).toContain("Choose another Reasoning level in Settings and retry.");
        expect(body).not.toContain("OpenAI lap reply");
      } else {
        expect(body).toContain("OpenAI lap reply");
      }
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      const [url, init] = fetchSpy.mock.calls[0];
      expect(String(url)).toBe("https://api.openai.com/v1/responses");
      const request = JSON.parse(String(init?.body));
      expect(request).toMatchObject({
        model,
        stream: true,
        store: false,
        tools: expect.arrayContaining([expect.objectContaining({ type: "function", name: "get_track_guide" })]),
      });
      if (reasoning) expect(request.reasoning).toMatchObject({ effort: reasoning });
      else expect(request).not.toHaveProperty("reasoning");
    } finally {
      fetchSpy.mockRestore();
      keySpy.mockRestore();
      settingsSpy.mockRestore();
    }
  });

  test("streams OpenAI-compatible chat with reasoning off and a bounded output budget", async () => {
    const fixture = await makeLapFixture(56, "LOCAL-QWEN");
    const settings = { ...settingsModule.loadSettings(), chatProvider: "openai-compatible", chatModel: "qwen3.5-9b",
      localEndpoint: "http://127.0.0.1:1234/v1", chatReasoningLevel: "high" } as const;
    const settingsSpy = spyOn(settingsModule, "loadSettings").mockReturnValue(settings as never);
    const fetchSpy = spyOn(globalThis, "fetch").mockImplementation((async (_input: RequestInfo | URL, _init?: RequestInit) => {
      const chunk = (delta: Record<string, unknown>, finish: string | null) =>
        `data: ${JSON.stringify({ id: "c1", object: "chat.completion.chunk", created: 1, model: "qwen3.5-9b", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
      return new Response(`${chunk({ role: "assistant", content: "Local lap reply" }, null)}${chunk({}, "stop")}data: [DONE]\n\n`,
        { headers: { "Content-Type": "text/event-stream" } });
    }) as typeof fetch);

    try {
      const app = createChatRoutes({
        getLapById: async () => lap(fixture) as never,
        loadSettings: () => settings as never,
        configureAiProviderEnvironment: async () => undefined as never,
      });
      const response = await app.request(`/api/laps/${fixture.id}/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messages: [{ id: "local-turn", role: "user", parts: [{ type: "text", text: "Hello" }] }] }),
      });
      expect(response.status).toBe(200);
      expect(await response.text()).toContain("Local lap reply");
      const [url, init] = fetchSpy.mock.calls[0];
      expect(String(url)).toBe("http://127.0.0.1:1234/v1/chat/completions");
      const request = JSON.parse(String(init?.body));
      expect(request.reasoning_effort).toBe("none");
      expect(request.max_tokens ?? request.max_completion_tokens).toBe(LOCAL_CHAT_MAX_OUTPUT_TOKENS);
    } finally {
      fetchSpy.mockRestore();
      settingsSpy.mockRestore();
    }
  });

  test("excludes mismatched and unreadable linked setups without losing lap or analysis context", async () => {
    const fixture = await makeLapFixture(55, "ASSOCIATION");
    const prompts: string[] = [];
    const app = createChatRoutes({
      getLapById: async () => lap(fixture) as never,
      loadSettings: (() => ({ chatProvider: "openai", chatModel: "gpt-4o-mini", unit: "metric", temperatureUnit: "C", language: "en", chatThinkingBudget: 0 })) as never,
      resolveLapCorners: (async () => []) as never,
      resolveActiveThread: (async (base: string) => base) as never,
      ensureSystemPrompt: (async () => {}) as never,
      configureAiProviderEnvironment: (async () => {}) as never,
      getChatMemory: (() => makeMemory()) as never,
      lapChatAgent: {
        stream: async (_messages, options) => {
          prompts.push(buildLapChatInstructions(options.requestContext));
          return {};
        },
      },
      streamAgentTurnResponse: (async () => new Response("ok")) as never,
    });
    for (const invalid of [
      { gameId: "ac-evo" },
      { carId: "2" },
      { trackId: "20" },
      { settings: "{malformed" },
      { settings: "[]" },
      { settings: "null" },
    ]) {
      await db.update(tunes).set({
        gameId: "fm-2023", carId: "1", trackId: "19",
        settings: JSON.stringify({ setupLabel: "UNRELATED-SETUP" }),
        ...invalid,
      }).where(eq(tunes.id, fixture.tuneId)).run();
      const response = await app.request(`/api/laps/${fixture.id}/chat`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messages: [{ id: "follow-up", role: "user", parts: [{ type: "text", text: "Explain this lap" }] }] }),
      });
      expect(response.status).toBe(200);
      const instructions = prompts.at(-1)!;
      expect(instructions).not.toContain("UNRELATED-SETUP");
      expect(instructions).toContain("Lap #55");
      expect(instructions).toContain("analysis-ASSOCIATION");
    }
  });

  test("targeted user-turn removal preserves other messages and clear only removes chat memory", async () => {
    const fixture = await makeLapFixture(51, "REMOVE");
    const threadId = chatThreadId(fixture.id);
    const memory = makeMemory();
    memory.threads.set(threadId, [
      { id: "target", role: "user", content: [{ type: "file", mediaType: "image/png", url: "data:image/png;base64,AA==" }] },
      { id: "answer", role: "assistant", content: "answer" },
      { id: "other", role: "user", content: "keep" },
    ]);
    const receivedMessages: unknown[][] = [];
    const app = createChatRoutes({
      getLapById: async () => lap(fixture) as never,
      getChatMemory: (() => memory) as never,
      resolveActiveThread: (async (base: string) => base) as never,
      loadSettings: (() => ({ chatProvider: "openai", chatModel: "gpt-4o-mini", unit: "metric", temperatureUnit: "C", language: "en", chatThinkingBudget: 0 })) as never,
      resolveLapCorners: (async () => []) as never,
      ensureSystemPrompt: (async () => {}) as never,
      configureAiProviderEnvironment: (async () => {}) as never,
      lapChatAgent: ({
        stream: async (messages: unknown[]) => {
          receivedMessages.push(messages);
          return {};
        },
      } as never),
      streamAgentTurnResponse: (async () => new Response("ok")) as never,
    });

    const removed = await app.request(`/api/laps/${fixture.id}/chat/messages/target`, { method: "DELETE" });
    expect(removed.status).toBe(200);
    expect((await memory.recall({ threadId })).messages.map((message) => message.id)).toEqual(["answer", "other"]);
    expect(JSON.stringify(await memory.recall({ threadId }))).not.toContain("data:image/png");

    const missing = await app.request(`/api/laps/${fixture.id}/chat/messages/unsaved-failed-turn`, { method: "DELETE" });
    expect(missing.status).toBe(200);
    const followup = await app.request(`/api/laps/${fixture.id}/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ messages: [
        { id: "answer", role: "assistant", parts: [{ type: "text", text: "answer" }] },
        { id: "other", role: "user", parts: [{ type: "text", text: "keep" }] },
      ] }),
    });
    expect(followup.status).toBe(200);
    expect(JSON.stringify(receivedMessages)).not.toContain("data:image/png");
    const reloaded = await app.request(`/api/laps/${fixture.id}/chat`);
    expect(JSON.stringify(await reloaded.json())).not.toContain("data:image/png");
    const analysisBeforeClear = await getAnalysis(fixture.id);
    expect(analysisBeforeClear).not.toBeNull();
    const cleared = await app.request(`/api/laps/${fixture.id}/chat`, { method: "DELETE" });
    expect(cleared.status).toBe(200);
    expect((await memory.recall({ threadId })).messages).toEqual([]);
    expect(await getAnalysis(fixture.id)).toEqual(analysisBeforeClear);
  });
  test("adds the spoken-style instruction only for voice turns", async () => {
    const systems: unknown[] = [];
    const app = createChatRoutes({
      getLapById: async () => lap({ id: 41, lapNumber: 1, tuneId: 1 }) as never,
      loadSettings: (() => ({ chatProvider: "openai", chatModel: "gpt-4o-mini", unit: "metric", temperatureUnit: "C", language: "en", chatThinkingBudget: 0 })) as never,
      resolveLapCorners: (async () => []) as never,
      resolveActiveThread: (async (base: string) => base) as never,
      ensureSystemPrompt: (async () => {}) as never,
      configureAiProviderEnvironment: (async () => {}) as never,
      getChatMemory: (() => makeMemory()) as never,
      lapChatAgent: ({
        stream: async (_messages: unknown, options: { system?: string }) => {
          systems.push(options.system);
          return {};
        },
      }) as never,
      streamAgentTurnResponse: (async () => new Response("ok")) as never,
    });
    for (const voice of [undefined, false, true]) {
      const response = await app.request("/api/laps/41/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messages: [{ id: "turn", role: "user", parts: [{ type: "text", text: "Pace?" }] }], ...(voice === undefined ? {} : { voice }) }),
      });
      expect(response.status).toBe(200);
    }
    expect(systems).toEqual([undefined, undefined, VOICE_REPLY_INSTRUCTION]);
  });

  test("rejects known text-only image models before provider setup or stream", async () => {
    let providerConfigured = false;
    let streamCalled = false;
    let model = "o3-mini";
    const memory = makeMemory();
    const app = createChatRoutes({
      getLapById: async () => lap({ id: 41, lapNumber: 51, tuneId: 0 }) as never,
      loadSettings: (() => ({ chatProvider: "openai", chatModel: model, unit: "metric", temperatureUnit: "celsius", language: "en", chatThinkingBudget: 0 })) as never,
      resolveLapCorners: (async () => []) as never,
      buildChatSystemPrompt: (() => "context") as never,
      resolveActiveThread: (async (base: string) => base) as never,
      ensureSystemPrompt: (async () => {}) as never,
      getChatMemory: (() => memory) as never,
      configureAiProviderEnvironment: (async () => { providerConfigured = true; }) as never,
      lapChatAgent: ({ stream: async () => { streamCalled = true; return {}; } } as never),
      streamAgentTurnResponse: (async () => new Response("ok")) as never,
    });
    const postImage = () => app.request("/api/laps/41/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ messages: [{ id: "image-turn", role: "user", parts: [{ type: "file", mediaType: "image/png", url: "data:image/png;base64,AA==" }] }] }),
    });
    expect((await postImage()).status).toBe(400);
    expect(providerConfigured).toBe(false);
    expect(streamCalled).toBe(false);
    model = "o5";
    expect((await postImage()).status).toBe(400);
    expect(providerConfigured).toBe(false);
    expect(streamCalled).toBe(false);
    model = "gpt-4o-mini";
    expect((await postImage()).status).toBe(200);
    expect(providerConfigured).toBe(true);
    expect(streamCalled).toBe(true);
  });

  test("gates image turns on the stored chat model with no default fallback", async () => {
    const streamedMessages: unknown[][] = [];
    let chatModel = "";
    const memory = makeMemory();
    const app = createChatRoutes({
      getLapById: async () => lap({ id: 41, lapNumber: 51, tuneId: 0 }) as never,
      loadSettings: (() => ({ chatProvider: "deepseek", chatModel, unit: "metric", temperatureUnit: "celsius", language: "en", chatThinkingBudget: 0 })) as never,
      resolveLapCorners: (async () => []) as never,
      buildChatSystemPrompt: (() => "context") as never,
      resolveActiveThread: (async (base: string) => base) as never,
      ensureSystemPrompt: (async () => {}) as never,
      getChatMemory: (() => memory) as never,
      configureAiProviderEnvironment: (async () => {}) as never,
      lapChatAgent: ({ stream: async (messages: unknown[]) => { streamedMessages.push(messages); return {}; } } as never),
      streamAgentTurnResponse: (async () => new Response("ok")) as never,
    });
    const post = (parts: unknown[]) => app.request("/api/laps/41/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ messages: [{ id: "turn", role: "user", parts }] }),
    });
    const imagePart = { type: "file", mediaType: "image/png", url: "data:image/png;base64,AA==" };

    // An empty stored model is fine for text; only image turns need a verified model.
    expect((await post([{ type: "text", text: "Explain my braking" }])).status).toBe(200);

    const unknown = await post([imagePart]);
    expect(unknown.status).toBe(400);
    expect(await unknown.json()).toEqual({
      error: "Image support for this chat model is unknown. Remove the image or choose a verified image-capable chat model.",
    });

    chatModel = "deepseek-v4-pro";
    const unsupported = await post([imagePart]);
    expect(unsupported.status).toBe(400);
    expect(await unsupported.json()).toEqual({
      error: "This chat model does not support images. Remove the image or choose a verified image-capable chat model.",
    });
    // Neither blocked image turn reached the model.
    expect(streamedMessages.filter((messages) => JSON.stringify(messages).includes("data:image/png"))).toHaveLength(0);

    chatModel = "deepseek-flash";
    expect((await post([imagePart])).status).toBe(200);
    expect(streamedMessages.filter((messages) => JSON.stringify(messages).includes("data:image/png"))).toHaveLength(1);
  });
});

function captureModelRequests() {
  const requests: string[] = [];
  const spy = spyOn(globalThis, "fetch").mockImplementation((async (_input: RequestInfo | URL, init?: RequestInit) => {
    requests.push(String(init?.body));
    const chunk = (delta: Record<string, unknown>, finish: string | null) =>
      `data: ${JSON.stringify({ id: "c1", object: "chat.completion.chunk", created: 1, model: "fake", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
    return new Response(`${chunk({ role: "assistant", content: "Brake later." }, null)}${chunk({}, "stop")}data: [DONE]\n\n`,
      { headers: { "Content-Type": "text/event-stream" } });
  }) as typeof fetch);
  return { requests, spy };
}

test("comparison chat adds the spoken-style instruction only for voice turns and never stores it", async () => {
  const first = await makeLapFixture(71, "VOICE-A");
  const second = await makeLapFixture(72, "VOICE-B");
  const settingsSpy = spyOn(settingsModule, "loadSettings").mockReturnValue({
    ...settingsModule.loadSettings(), chatProvider: "openai-compatible", chatModel: "fake", localEndpoint: "http://127.0.0.1:1234/v1",
  });
  const lapSpy = spyOn(lapQueries, "getLapsByIds").mockImplementation((async () => [lap(first), lap(second)]) as never);
  const model = captureModelRequests();
  const path = `/api/laps/${first.id}/compare/${second.id}/chat`;
  try {
    for (const voice of [undefined, false, true]) {
      const before = model.requests.length;
      const response = await comparisonRoutes.request(path, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messages: [{ id: `compare-${voice}-${first.id}`, role: "user", parts: [{ type: "text", text: "Where is B faster?" }] }], ...(voice === undefined ? {} : { voice }) }),
      });
      expect(response.status).toBe(200);
      await response.text();
      expect(model.requests.slice(before).some((body) => body.includes(VOICE_REPLY_INSTRUCTION))).toBe(voice === true);
    }
    const history = await (await comparisonRoutes.request(path)).text();
    expect(history).toContain("Where is B faster?");
    expect(history).not.toContain(VOICE_REPLY_INSTRUCTION);
  } finally {
    await comparisonRoutes.request(path, { method: "DELETE" });
    model.spy.mockRestore();
    lapSpy.mockRestore();
    settingsSpy.mockRestore();
  }
});

describe("tune chat image gate", () => {
  // The tune-chat route has no override seam, so the stored settings are
  // replaced at the module the route reads from. An empty chatModel must fail
  // before branch resolution (unknown experiment below proves nothing else ran).
  test("rejects an image turn with no stored chat model before touching the experiment", async () => {
    const settingsSpy = spyOn(settingsModule, "loadSettings").mockReturnValue({
      ...settingsModule.loadSettings(),
      chatProvider: "deepseek",
      chatModel: "",
    });
    try {
      const response = await tuneChatRoutes.request("/api/experiments/987654/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          headVersionId: null,
          messages: [{
            id: "image-turn",
            role: "user",
            parts: [{ type: "file", mediaType: "image/png", url: "data:image/png;base64,AA==" }],
          }],
        }),
      });
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({
        error: "Image support for this chat model is unknown. Remove the image or choose a verified image-capable chat model.",
      });
    } finally {
      settingsSpy.mockRestore();
    }
  });
});

describe("lap chat provider context precedence", () => {
  test("current context follows remembered answers and tool results without changing history", async () => {
    const requestContext = new RequestContext();
    requestContext.set(CHAT_TURN_CONTEXT_KEY, "Verdict: revised-925");
    requestContext.set(CHAT_TURN_MESSAGES_KEY, [
      { role: "user", parts: [{ type: "text", text: "Earlier request" }] },
      { role: "assistant", parts: [{ type: "text", text: "Earlier answer" }] },
      { role: "user", parts: [{ type: "text", text: "Look up measured Turn 1 speeds now." }] },
    ]);
    const prompt: ProcessLLMRequestArgs["prompt"] = [
      { role: "system", content: buildLapChatInstructions(requestContext) },
      { role: "user", content: [{ type: "text", text: "What did my analysis say?" }] },
      { role: "assistant", content: [{ type: "text", text: "Verdict: obsolete-824" }] },
      { role: "tool", content: [{
        type: "tool-result", toolCallId: "old-call", toolName: "get_lap_analysis",
        output: { type: "json", value: { available: true, analysis: { verdict: "obsolete-824" } } },
      }] },
    ];
    const process = lapChatGroundingProcessor.processLLMRequest;
    if (!process) throw new Error("Missing lap-chat request processor");
    const result = await process({ prompt, requestContext } as ProcessLLMRequestArgs);
    expect(result?.prompt?.slice(1, -1)).toEqual(prompt.slice(1));
    expect(result?.prompt?.[0]).toMatchObject({ role: "system" });
    expect(result?.prompt?.[0].content).not.toContain("Verdict: revised-925");
    const latest = result?.prompt?.at(-1);
    expect(latest?.role).toBe("user");
    if (latest?.role !== "user") throw new Error("Current context is not a user-role data message");
    const text = latest.content.find(part => part.type === "text")?.text;
    expect(text).toContain("Verdict: revised-925");
    expect(text).toContain("Look up measured Turn 1 speeds now.");
    expect(text).not.toContain("Earlier request");
    expect(prompt[0].role).toBe("system");
    expect(prompt[0].content).toContain("Verdict: revised-925");
    expect(prompt[2]).toMatchObject({ role: "assistant", content: [{ type: "text", text: "Verdict: obsolete-824" }] });
  });

  test("a tool continuation lacking agent instructions still receives current context", async () => {
    const requestContext = new RequestContext();
    requestContext.set(CHAT_TURN_CONTEXT_KEY, "Verdict: current-925");
    requestContext.set(CHAT_TURN_MESSAGES_KEY, [{ role: "user", parts: [{ type: "text", text: "Explain my current verdict." }] }]);
    const prompt: ProcessLLMRequestArgs["prompt"] = [
      { role: "system", content: "Workspace instructions" },
      { role: "assistant", content: [{ type: "text", text: "Earlier verdict: old-824" }] },
    ];
    const process = lapChatGroundingProcessor.processLLMRequest;
    if (!process) throw new Error("Missing lap-chat request processor");
    const result = await process({ prompt, requestContext } as ProcessLLMRequestArgs);
    expect(result?.prompt?.slice(0, 2)).toEqual(prompt);
    const latest = result?.prompt?.at(-1);
    expect(latest?.role).toBe("user");
    if (latest?.role !== "user") throw new Error("Current context is not a user-role data message");
    const text = latest.content.find(part => part.type === "text")?.text;
    expect(text).toContain("Verdict: current-925");
    expect(text).not.toContain("old-824");
  });
});
