import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { z } from "zod";
import { RacePlanSchema, RacePlansResponseSchema } from "@raceiq/race-strategy-core/contracts/race-plan";
import { StintsResponseSchema } from "@raceiq/race-strategy-core/contracts/strategy-schemas";
import type { StintSummary } from "@raceiq/shared/racing/live/strategy";
import { getTireCompoundOptions } from "@raceiq/shared/racing/live/tire-thresholds";
import { ingestNativeRun } from "./native-source";
import { IsolatedServer } from "@raceiq/e2e-support/server/isolated-server";

type Step = { tool: string; args: Record<string, unknown> } | string;
type ChatMessage = { role: string; content?: unknown };

const NOTES = "Save fuel behind the safety car";
const scripts: Record<"stops" | "notes", Step[]> = {
  stops: [
    { tool: "simulate_plan", args: { label: "short stints", generation: { fuelCapacity: 0.12 } } },
    { tool: "update_plan_draft", args: { ops: [{ op: "applySimulation", simulationId: "sim-1" }], summary: "Shorten the stints." } },
    "Shorter stints fit the small tank.",
  ],
  notes: [
    { tool: "update_plan_draft", args: { ops: [{ op: "setNotes", notes: NOTES }], summary: "Add a fuel note." } },
    "Note added.",
  ],
};

function chunk(delta: Record<string, unknown>, finish: string | null) {
  return `data: ${JSON.stringify({ id: "c1", object: "chat.completion.chunk", created: 1, model: "fake", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
}
function completion(step: Step) {
  const body = typeof step === "string"
    ? chunk({ role: "assistant", content: step }, null) + chunk({}, "stop")
    : chunk({ role: "assistant", tool_calls: [{ index: 0, id: `call-${step.tool}`, type: "function", function: { name: step.tool, arguments: JSON.stringify(step.args) } }] }, null) + chunk({}, "tool_calls");
  return `${body}data: [DONE]\n\n`;
}

/** Scripted OpenAI-compatible model: the step follows how many tool results arrived since the latest user message. */
async function startFakeModel() {
  const server = createServer((request, response) => {
    let raw = "";
    request.on("data", (part: Buffer) => { raw += part.toString(); });
    request.on("end", () => {
      if (request.method === "GET" && request.url?.endsWith("/models")) { response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ object: "list", data: [{ id: "fake", object: "model" }] })); return; }
      if (request.method !== "POST" || !request.url?.endsWith("/chat/completions")) { response.writeHead(404).end(); return; }
      const { messages } = JSON.parse(raw) as { messages: ChatMessage[] };
      const lastUser = messages.map((message) => message.role).lastIndexOf("user");
      const variant = JSON.stringify(messages[lastUser]?.content ?? "").toLowerCase().includes("note") ? "notes" : "stops";
      const results = messages.slice(lastUser + 1).filter((message) => message.role === "tool").length;
      const script = scripts[variant];
      response.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
      response.end(completion(script[Math.min(results, script.length - 1)]!));
    });
  });
  await new Promise<void>((accept) => server.listen(0, "127.0.0.1", accept));
  return { server, endpoint: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1` };
}
const closeServer = (server: Server) => new Promise<void>((accept) => { server.close(() => accept()); server.closeAllConnections(); });

const sessionsSchema = z.array(z.object({ id: z.number().int() }));
async function newestSessionId(api: APIRequestContext) {
  const response = await api.get("/api/sessions?gameId=fm-2023");
  expect(response.ok(), await response.text()).toBe(true);
  return sessionsSchema.parse(await response.json()).sort((a, b) => b.id - a.id)[0]!.id;
}
async function stints(api: APIRequestContext, sessionId: number) {
  const response = await api.get(`/api/sessions/${sessionId}/stints`, { headers: { "X-Game-Id": "fm-2023" } });
  expect(response.ok(), await response.text()).toBe(true);
  return StintsResponseSchema.parse(await response.json()).stints;
}
async function savedPlans(api: APIRequestContext) {
  return RacePlansResponseSchema.parse(await (await api.get("/api/race-plans", { headers: { "X-Game-Id": "fm-2023" } })).json()).plans;
}

async function sendToStrategist(page: Page, text: string) {
  const input = page.getByTestId("race-strategist").getByRole("textbox", { name: "Message input", exact: true });
  await input.fill(text);
  await input.press("Enter");
}

test("S1 strategist edits the unsaved draft, supports undo and re-apply, and its conversation follows the saved plan", async ({ browser, playwright }, testInfo) => {
  test.setTimeout(300_000);
  const model = await startFakeModel();
  const runtime = await IsolatedServer.start(testInfo.outputPath("test-data-race-strategist"));
  const api = await playwright.request.newContext({ baseURL: runtime.apiURL });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const page = await context.newPage();
  try {
    const sourceRun = { carId: 639, trackId: 5, pi: 800, firstLap: 7, initialFuel: 0.9, laps: Array.from({ length: 6 }, () => ({ fuelUsed: 0.03, wear: [0.002, 0.002, 0.002, 0.002] as [number, number, number, number] })) };
    await ingestNativeRun(sourceRun, runtime.udpPort);
    const sessionId = await newestSessionId(api);
    await ingestNativeRun({ ...sourceRun, initialFuel: 0.85, timestampMs: 500_000 }, runtime.udpPort);
    const isEvidence = (stint: StintSummary) => stint.status !== "active" && stint.fuel.value != null && stint.tires.every((tire) => tire.value != null);
    await expect.poll(async () => (await stints(api, sessionId)).some(isEvidence)).toBe(true);
    const evidenceId = (await stints(api, sessionId)).find(isEvidence)!.id;
    await runtime.stop();
    const rows = await runtime.databaseStatement("SELECT payload FROM strategy_stints WHERE id=? AND session_id=?", [evidenceId, sessionId]) as { payload: string }[];
    const compound = getTireCompoundOptions("fm-2023")[0]!;
    await runtime.databaseStatement("UPDATE strategy_stints SET payload=? WHERE id=? AND session_id=?", [
      JSON.stringify({ ...JSON.parse(rows[0]!.payload), compounds: [compound, compound, compound, compound] }), evidenceId, sessionId,
    ], true);
    await runtime.restart();
    expect((await api.put("/api/settings", { data: { chatProvider: "openai-compatible", chatModel: "fake", localEndpoint: model.endpoint } })).ok()).toBe(true);

    await page.goto(`${runtime.baseURL}/fm23/strategy?sessionId=${sessionId}`);
    await page.getByRole("button", { name: "Generate race plan", exact: true }).click();
    const generator = page.getByTestId("race-strategy-generator");
    await generator.getByLabel("Plan name").fill("Strategist plan");
    await generator.getByLabel("Total laps").fill("10");
    await generator.getByLabel("Fuel tank capacity (%)").fill("100");
    await generator.getByLabel("Fuel reserve at each stop (%)").fill("1");
    await generator.getByRole("button", { name: "Generate race plan", exact: true }).click();
    const planner = page.getByTestId("race-strategy-planner");
    const pits = planner.getByLabel("Pit / finish lap");
    await expect(planner).toBeVisible();
    const strategist = page.getByTestId("race-strategist");
    await expect(strategist).toBeVisible();
    await expect(planner.locator("[data-strategist-changed]")).toHaveCount(0);
    const initial = await pits.evaluateAll((inputs) => inputs.map((input) => (input as HTMLInputElement).value));

    await sendToStrategist(page, "Use shorter stints");
    const edits = strategist.getByTestId("strategist-edit");
    await expect(edits).toHaveCount(1);
    await expect(edits.first()).toHaveAttribute("data-status", "applied");
    await expect(strategist).toContainText("Simulated");
    await expect(strategist).toContainText("Shorten the stints.");
    await expect(pits).not.toHaveCount(initial.length);
    expect(await pits.count()).toBeGreaterThan(initial.length);
    const edited = await pits.evaluateAll((inputs) => inputs.map((input) => (input as HTMLInputElement).value));
    expect(edited.at(-1)).toBe("10");
    await expect(planner.locator("[data-strategist-changed]").first()).toBeVisible();
    expect(await savedPlans(api)).toEqual([]);

    await edits.first().getByRole("button", { name: "Undo", exact: true }).click();
    await expect(edits.first()).toHaveAttribute("data-status", "undone");
    await expect(edits.first()).toContainText("Undone.");
    await expect.poll(() => pits.evaluateAll((inputs) => inputs.map((input) => (input as HTMLInputElement).value))).toEqual(initial);
    await edits.first().getByRole("button", { name: "Apply anyway", exact: true }).click();
    await expect(edits.first()).toHaveAttribute("data-status", "applied");
    await expect.poll(() => pits.evaluateAll((inputs) => inputs.map((input) => (input as HTMLInputElement).value))).toEqual(edited);
    expect(await savedPlans(api)).toEqual([]);

    await sendToStrategist(page, "Add a note about fuel");
    await expect(edits).toHaveCount(2);
    await expect(edits.nth(1)).toHaveAttribute("data-status", "applied");
    await expect(planner.getByLabel("Notes")).toHaveValue(NOTES);
    await expect(pits).toHaveCount(edited.length);
    expect(await savedPlans(api)).toEqual([]);

    await planner.getByRole("button", { name: "Save plan", exact: true }).click();
    await expect(planner.getByRole("status").filter({ hasText: "Plan saved" })).toBeVisible();
    const [saved] = await savedPlans(api);
    expect(saved).toBeDefined();
    expect(saved!.notes).toBe(NOTES);
    expect(saved!.stints.map((stint) => String(stint.endLap))).toEqual(edited);
    await expect.poll(async () => (await (await api.get(`/api/race-plans/${saved!.id}/chat`)).json() as { messages: unknown[] }).messages.length).toBe(4);

    const openSaved = async () => {
      await page.reload();
      await page.getByTestId("saved-strategies-table").getByRole("button", { name: saved!.name, exact: true }).click();
      await expect(page.getByTestId("race-strategy-planner")).toBeVisible();
      return page.getByTestId("race-strategist").getByTestId("strategist-edit");
    };
    const reopened = await openSaved();
    await expect(page.getByTestId("race-strategist")).toContainText("Use shorter stints");
    await expect(page.getByTestId("race-strategist")).toContainText("Add a note about fuel");
    await expect(reopened).toHaveCount(2);
    await expect(reopened.first()).toHaveAttribute("data-status", "applied");
    await expect(reopened.nth(1)).toHaveAttribute("data-status", "applied");

    const { id, createdAt: _created, updatedAt: _updated, ...fields } = RacePlanSchema.parse(await (await api.get(`/api/race-plans/${saved!.id}`)).json());
    const first = fields.stints[0]!;
    const revert = await api.put(`/api/race-plans/${id}`, { data: {
      ...fields, notes: "",
      stints: [{ endLap: fields.totalLaps, startFuel: first.startFuel, compounds: first.compounds, sourceSessionId: first.sourceSessionId, sourceStintId: first.sourceStintId }],
    } });
    expect(revert.ok(), await revert.text()).toBe(true);
    const stale = await openSaved();
    await expect(stale).toHaveCount(2);
    await expect(stale.first()).toHaveAttribute("data-status", "stale");
    await expect(stale.nth(1)).toHaveAttribute("data-status", "stale");
    await expect(stale.first()).toContainText("Not applied: the plan changed after this was suggested.");
    const reopenedPits = page.getByTestId("race-strategy-planner").getByLabel("Pit / finish lap");
    await expect(reopenedPits).toHaveCount(1);
    await stale.first().getByRole("button", { name: "Apply anyway", exact: true }).click();
    await expect(stale.first()).toHaveAttribute("data-status", "applied");
    await expect.poll(() => reopenedPits.evaluateAll((inputs) => inputs.map((input) => (input as HTMLInputElement).value))).toEqual(edited);
    expect((await savedPlans(api)).find((plan) => plan.id === id)!.stints).toHaveLength(1);
  } finally {
    await context.close();
    await api.dispose();
    await runtime.stop();
    await closeServer(model.server);
  }
});
