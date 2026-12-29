import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, test, type APIRequestContext } from "@playwright/test";
import { z } from "zod";
import { StintsResponseSchema } from "@raceiq/shared/racing/strategy/strategy-schemas";
import type { StintSummary } from "@raceiq/shared/racing/live/strategy";
import { getTireCompoundOptions } from "@raceiq/shared/racing/live/tire-thresholds";
import { ingestNativeRun } from "./native-source";
import { IsolatedServer } from "@raceiq/e2e-support/server/isolated-server";

type Step = { tool: string; args: Record<string, unknown> } | string;
type ChatMessage = { role: string };

const steps: Step[] = [
  { tool: "simulate_plan", args: { label: "short stints", generation: { fuelCapacity: 0.12 } } },
  { tool: "update_plan_draft", args: { ops: [{ op: "applySimulation", simulationId: "sim-1" }], summary: "Shorten the stints." } },
  "Shorter stints fit the small tank.",
];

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
      const results = messages.slice(lastUser + 1).filter((message) => message.role === "tool").length;
      response.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
      response.end(completion(steps[Math.min(results, steps.length - 1)]!));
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

test("a driver generates a plan, lets the strategist change it, saves it and finds plan and conversation again", async ({ browser, playwright }, testInfo) => {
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
    const strategist = page.getByTestId("race-strategist");
    const pits = planner.getByLabel("Pit / finish lap");
    const pitLaps = () => pits.evaluateAll((inputs) => inputs.map((input) => (input as HTMLInputElement).value));
    await expect(planner).toBeVisible();
    await expect(strategist).toBeVisible();
    const generated = await pits.count();

    const message = strategist.getByRole("textbox", { name: "Message input", exact: true });
    await message.fill("Use shorter stints");
    await message.press("Enter");
    await expect(strategist.getByTestId("strategist-edit")).toHaveAttribute("data-status", "applied");
    await expect.poll(() => pits.count()).toBeGreaterThan(generated);
    const edited = await pitLaps();

    await planner.getByRole("button", { name: "Save plan", exact: true }).click();
    await expect(planner.getByRole("status").filter({ hasText: "Plan saved" })).toBeVisible();
    await planner.getByLabel("Notes").fill("Not worth keeping");
    await page.getByRole("button", { name: "Back to race plans", exact: true }).click();
    await page.getByRole("button", { name: "Discard changes", exact: true }).click();
    await page.getByTestId("saved-strategies-table").getByRole("button", { name: "Strategist plan", exact: true }).click();
    await expect(planner.getByLabel("Notes")).toHaveValue("");
    expect(await pitLaps()).toEqual(edited);
    await expect(strategist).toContainText("Use shorter stints");
    await expect(strategist.getByTestId("strategist-edit")).toHaveAttribute("data-status", "applied");
  } finally {
    await context.close();
    await api.dispose();
    await runtime.stop();
    await closeServer(model.server);
  }
});
