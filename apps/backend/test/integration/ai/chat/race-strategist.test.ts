import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { Hono } from "hono";
import { createRacePlan, deleteRacePlan, racePlanRoutes } from "@raceiq/race-strategy-core/server";
import type { RacePlanBaseline } from "@raceiq/shared/racing/strategy/race-plan";
import * as settingsModule from "@raceiq/runtime-config/settings";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { generationThreadId, saveChatMessages } from "@raceiq/assistant/ai/chat-agent";
import { VOICE_REPLY_INSTRUCTION } from "@raceiq/assistant/ai/chat-stream-options";
import { createRacePlanChatRoutes } from "../../../../src/routes/race-plan-chat-routes";

initGameAdapters();

type ToolCall = { name: string; args: Record<string, unknown> };
type Script = (toolResults: number) => ToolCall | string;

const rate = (value: number, unit: string) => ({ value, unit, eligibleLaps: 8, source: "current-stint", provisional: false, unavailableReason: null });
const stats = (value: number) => ({ p50: value, p95: value });

const baseline = {
  gameId: "fm-2023", carId: "642", trackId: "5", pi: 800, fuelUnit: "tankFraction", compounds: ["soft", "soft", "soft", "soft"],
  fuel: rate(0.05, "tankFraction/lap"), tires: [0, 1, 2, 3].map(() => rate(0.001, "wearFraction/lap")),
  averageLapSeconds: 90, paceLaps: 8, weather: "dry",
  sources: [{
    id: "strategist-stint", sessionId: 1, gameId: "fm-2023", fuelUnit: "tankFraction", compounds: ["soft", "soft", "soft", "soft"], completedLaps: 8,
    averageLapSeconds: 90, fuel: rate(0.05, "tankFraction/lap"), tires: [0, 1, 2, 3].map(() => rate(0.001, "wearFraction/lap")),
    rateStatistics: { fuel: stats(0.05), tires: [0, 1, 2, 3].map(() => stats(0.001)) },
  }],
} as unknown as RacePlanBaseline;

const draft = {
  name: "Strategist", gameId: "fm-2023", carId: "642", trackId: "5", pi: 800, totalLaps: 30, fuelUnit: "tankFraction", notes: "",
  generation: { fuelCapacity: 1, fuelReserve: 0.02, energyReserveFraction: 0 },
  stints: [{ endLap: 30, startFuel: 1, compounds: [null, null, null, null], sourceSessionId: null, sourceStintId: null }],
};

function completion(step: ToolCall | string) {
  const chunk = (delta: Record<string, unknown>, finish: string | null) =>
    `data: ${JSON.stringify({ id: "c1", object: "chat.completion.chunk", created: 1, model: "fake", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
  const body = typeof step === "string"
    ? chunk({ role: "assistant", content: step }, null) + chunk({}, "stop")
    : chunk({ role: "assistant", tool_calls: [{ index: 0, id: `call-${step.name}`, type: "function", function: { name: step.name, arguments: JSON.stringify(step.args) } }] }, null) + chunk({}, "tool_calls");
  return new Response(`${body}data: [DONE]\n\n`, { headers: { "Content-Type": "text/event-stream" } });
}

/** Stands in for an OpenAI-compatible model: picks its next step from how many tool results it has seen. */
function scriptModel(script: Script) {
  return spyOn(globalThis, "fetch").mockImplementation((async (_input: RequestInfo | URL, init?: RequestInit) => {
    if (!init?.body) return new Response("", { status: 404 });
    const request = JSON.parse(String(init.body)) as { messages: { role: string }[] };
    return completion(script(request.messages.filter((message) => message.role === "tool").length));
  }) as typeof fetch);
}

function toolOutputs(stream: string) {
  return stream.split("\n").filter((line) => line.startsWith("data: {")).map((line) => JSON.parse(line.slice(6)) as { type: string; output?: unknown })
    .filter((event) => event.type === "tool-output-available").map((event) => event.output as Record<string, unknown>);
}

const settings = { ...settingsModule.loadSettings(), chatProvider: "openai-compatible", chatModel: "fake", localEndpoint: "http://127.0.0.1:1234/v1" } as const;
const app = new Hono()
  .route("/", createRacePlanChatRoutes({ loadSettings: () => settings as never, loadEvidence: async () => baseline }))
  .route("/", racePlanRoutes);

const post = (path: string, body: unknown) => app.request(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
const userTurn = (text: string) => [{ id: crypto.randomUUID(), role: "user", parts: [{ type: "text", text }] }];

let settingsSpy: { mockRestore(): void };
let fetchSpy: { mockRestore(): void } | null = null;
const plans: string[] = [];
beforeEach(() => { settingsSpy = spyOn(settingsModule, "loadSettings").mockReturnValue(settings as never); });
afterEach(async () => {
  fetchSpy?.mockRestore();
  fetchSpy = null;
  settingsSpy.mockRestore();
  for (const id of plans.splice(0)) await deleteRacePlan(id).catch(() => undefined);
});

describe("race strategist chat", () => {
  test("voice adds the spoken-style instruction to the model request but not to history", async () => {
    const requests: string[] = [];
    fetchSpy = spyOn(globalThis, "fetch").mockImplementation((async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (!init?.body) return new Response("", { status: 404 });
      requests.push(String(init.body));
      return completion("Box now.");
    }) as typeof fetch);
    const path = `/api/race-plans/drafts/${crypto.randomUUID()}/chat`;
    for (const voice of [undefined, false, true]) {
      const response = await post(path, {
        messages: [{ id: crypto.randomUUID(), role: "user", parts: [{ type: "text", text: "When do I stop?" }] }],
        draft, draftRevision: 1, ...(voice === undefined ? {} : { voice }),
      });
      expect(response.status).toBe(200);
      await response.text();
    }
    expect(requests.map((body) => body.includes(VOICE_REPLY_INSTRUCTION))).toEqual([false, false, true]);
    expect(await (await app.request(path)).text()).not.toContain(VOICE_REPLY_INSTRUCTION);
  });

  test("a thinking choice the model no longer offers is refused before the model is asked", async () => {
    const localEndpoint = "http://127.0.0.1:1238/v1";
    const chosen = { ...settings, localEndpoint, chatLocalReasoning: { endpoint: localEndpoint, model: "fake", option: "on" } };
    settingsSpy.mockRestore();
    settingsSpy = spyOn(settingsModule, "loadSettings").mockReturnValue(chosen as never);
    const generated: string[] = [];
    fetchSpy = spyOn(globalThis, "fetch").mockImplementation((async (input: RequestInfo | URL, init?: RequestInit) => {
      if (!init?.body) return Response.json({ models: [{ key: "fake", capabilities: {} }] });
      generated.push(String(input));
      return completion("Unexpected");
    }) as typeof fetch);
    const response = await createRacePlanChatRoutes({ loadSettings: () => chosen as never, loadEvidence: async () => baseline })
      .request(`/api/race-plans/drafts/${crypto.randomUUID()}/chat`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messages: userTurn("When do I stop?"), draft, draftRevision: 1 }),
      });
    expect([response.status, await response.json()]).toEqual([409, {
      error: "This model no longer offers Thinking: On. Choose Model default in Settings → AI and retry.",
    }]);
    expect(generated).toEqual([]);
  });

  test("simulates, edits the posted draft, and the conversation follows the plan once saved", async () => {
    fetchSpy = scriptModel((results) => results === 0 ? { name: "simulate_plan", args: { label: "one stop" } }
      : results === 1 ? { name: "update_plan_draft", args: { ops: [{ op: "applySimulation", simulationId: "sim-1" }], summary: "Split the race at one stop." } }
        : "One stop fits the tank.");
    const draftId = crypto.randomUUID();
    const response = await post(`/api/race-plans/drafts/${draftId}/chat`, { messages: userTurn("Make it a one-stop race"), draft, draftRevision: 7 });
    expect(response.status).toBe(200);
    const [simulation, edit] = toolOutputs(await response.text());
    expect(simulation).toMatchObject({ ok: true, simulationId: "sim-1", stops: 1, totalLaps: 30 });
    expect(edit).toMatchObject({ ok: true, baseRevision: 7, summary: "Split the race at one stop." });
    expect((edit!.draft as typeof draft).stints).toEqual((simulation!.stints as { endLap: number }[]).map(() => expect.anything()));
    expect((edit!.changes as { path: string }[]).map((change) => change.path)).toContain("stints");
    expect((edit!.draft as typeof draft).stints.at(-1)!.endLap).toBe(30);

    const draftHistory = await (await app.request(`/api/race-plans/drafts/${draftId}/chat`)).json() as { messages: { role: string }[] };
    expect(draftHistory.messages.map((message) => message.role)).toEqual(["user", "assistant"]);

    const savedStints = (edit!.draft as typeof draft).stints.map(({ endLap, startFuel, compounds }) => ({ endLap, startFuel, compounds, sourceSessionId: null, sourceStintId: null }));
    const plan = await createRacePlan({ ...draft, stints: savedStints } as never);
    plans.push(plan.id);
    expect(await (await post(`/api/race-plans/${plan.id}/chat/adopt`, { draftId })).json()).toEqual({ adopted: true });
    expect((await post(`/api/race-plans/${plan.id}/chat/adopt`, { draftId })).status).toBe(409);
    const planHistory = await (await app.request(`/api/race-plans/${plan.id}/chat`)).json() as { messages: unknown[] };
    expect(planHistory.messages).toHaveLength(2);
    expect(await (await app.request(`/api/race-plans/drafts/${draftId}/chat`)).json()).toEqual({ messages: [] });

    expect((await app.request(`/api/race-plans/${plan.id}`, { method: "DELETE" })).ok).toBe(true);
    plans.length = 0;
    expect(await (await app.request(`/api/race-plans/${plan.id}/chat`)).json()).toEqual({ messages: [] });
  });

  test("adopting a draft chat carries every message across all generations, not just the latest page", async () => {
    const draftId = crypto.randomUUID();
    const base = `race-plan-draft-${draftId}`;
    const entries = (prefix: string, count: number) => Array.from({ length: count }, (_, i) => ({ role: i % 2 === 0 ? "user" as const : "assistant" as const, markdown: `${prefix}-${i}` }));
    await saveChatMessages(base, entries("old", 60));
    await saveChatMessages(generationThreadId(base, 2), entries("new", 4));
    const plan = await createRacePlan({ ...draft } as never);
    plans.push(plan.id);
    expect(await (await post(`/api/race-plans/${plan.id}/chat/adopt`, { draftId })).json()).toEqual({ adopted: true });
    const planHistory = await (await app.request(`/api/race-plans/${plan.id}/chat`)).json() as { messages: unknown[] };
    expect(planHistory.messages).toHaveLength(64);
  });

  test("rejects edits the engine cannot back and leaves the draft untouched", async () => {
    fetchSpy = scriptModel((results) => results === 0
      ? { name: "update_plan_draft", args: { ops: [{ op: "setStint", index: 0, endLap: 29 }, { op: "applySimulation", simulationId: "sim-9" }], summary: "Use an unknown scenario." } }
      : "That scenario no longer exists.");
    const response = await post(`/api/race-plans/drafts/${crypto.randomUUID()}/chat`, { messages: userTurn("Apply it"), draft, draftRevision: 1 });
    expect(toolOutputs(await response.text())).toEqual([expect.objectContaining({ ok: false, opIndex: 1, reason: "unknown-simulation" })]);
  });

  test("a plan chat for a missing plan is not found", async () => {
    const response = await post("/api/race-plans/missing-plan/chat", { messages: userTurn("Hi"), draft, draftRevision: 1 });
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ code: "RACE_PLAN_NOT_FOUND" });
  });
});
