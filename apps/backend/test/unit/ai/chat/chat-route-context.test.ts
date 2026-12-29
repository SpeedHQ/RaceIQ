import { describe, expect, test } from "bun:test";
import { RequestContext } from "@mastra/core/request-context";
import type { ProcessLLMRequestArgs } from "@mastra/core/processors";
import { CHAT_TURN_CONTEXT_KEY, CHAT_TURN_MESSAGES_KEY } from "@raceiq/assistant/ai/chat-message-context";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { initServerGameAdapters } from "../../../../src/games/init";
import { buildLapChatInstructions, lapChatAgent, lapChatGroundingProcessor, lapChatPrepareStep, requiresCornerMetricsLookup, requiresLapInsightsLookup } from "../../../../src/mastra/agents/lap-chat";
import { bindLapScope } from "@raceiq/assistant/mastra/tools/lap-scope";
import { getLapInsightsToolFor } from "@raceiq/assistant/mastra/tools/lap-insights";
import { lapOverviewContextKey } from "@raceiq/assistant/mastra/tools/segment-gaps";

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
