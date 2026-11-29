import { parseArgs } from "node:util";
import { AnalystOutputSchema } from "@raceiq/backend-core/ai/output-schema";

const { values } = parseArgs({ args: process.argv.slice(2), options: {
  provider: { type: "string" }, model: { type: "string", default: "gpt-6-luna" },
  server: { type: "string", default: "http://127.0.0.1:3117" }, laps: { type: "string" },
  repeats: { type: "string", default: "2" }, full: { type: "boolean", default: false },
} });
const server = new URL(values.server!);
if (server.protocol !== "http:" || !["localhost", "127.0.0.1", "[::1]"].includes(server.hostname) || server.username || server.password) throw new Error("Use the loopback RaceIQ server URL");
const repeats = Number(values.repeats);
const cases = values.laps?.split(",").map(entry => {
  const match = /^([a-z0-9-]+):([1-9]\d*)$/.exec(entry);
  if (!match || !Number.isSafeInteger(Number(match[2]))) throw new Error("Expected gameId:lapId");
  return { gameId: match[1], lapId: Number(match[2]) };
});
if (!cases?.length || !Number.isSafeInteger(repeats) || repeats < (values.full ? 0 : 1)) throw new Error("Supply --laps=gameId:lapId[,gameId:lapId] and a valid repeat count");
async function request(path: string, init?: RequestInit) {
  const response = await fetch(new URL(path, server), { ...init, redirect: "error", signal: AbortSignal.timeout(300000), headers: { Origin: server.origin, ...init?.headers } });
  if (!response.ok) throw new Error(`RaceIQ ${path}: HTTP ${response.status}`);
  return response;
}
async function checkProvider() {
  const settings = await (await request("/api/settings")).json();
  if (settings.aiProvider !== "chatgpt-subscription" || settings.aiModel !== values.model || !settings.chatGptSubscriptionConnected) throw new Error(`Select ${values.model} and connect ChatGPT Subscription in this RaceIQ instance`);
}
await checkProvider();
for (const { gameId, lapId } of cases) {
  for (let run = 1; run <= repeats + Number(values.full); run++) {
    const mode = run <= repeats ? "compact" : "full";
    const identity = { gameId, lapId, run, mode, provider: values.provider, requestedModel: values.model };
    try {
      await checkProvider();
      if (mode === "compact") {
        const lines = (await (await request(`/api/laps/${lapId}/analyse?regenerate=true`, { method: "POST" })).text()).trim().split("\n").map(line => JSON.parse(line));
        const result = lines.findLast(item => item.type === "result");
        if (!result) throw new Error(lines.findLast(item => item.type === "error")?.message ?? "No completed report");
        if (result.cached || result.usage?.model !== values.model) throw new Error("Cached run or unexpected response model");
        const report = AnalystOutputSchema.parse(JSON.parse(result.analysis));
        console.log(JSON.stringify({ ...identity, status: "completed", usage: result.usage, report }));
      } else {
        const lap = await (await request(`/api/laps/${lapId}`, { headers: { "X-Game-Id": gameId } })).json();
        if (!Array.isArray(lap.telemetry) || !lap.telemetry.length) throw new Error("No recorded frames");
        const prompt = `Analyze this ${lap.gameId} lap (${lap.lapTime} seconds). Identify issues and distinguish measured facts from inference. Return a structured lap report. Complete ordered telemetry frames:\n${JSON.stringify(lap.telemetry)}`;
        const response = await request("/studio-api/agents/lap-analyst/stream", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ messages: [{ role: "user", content: prompt }] }) });
        const events = (await response.text()).split("\n").filter(line => line.startsWith("data: {")).map(line => JSON.parse(line.slice(6)));
        const error = events.find(event => event.type === "error");
        if (error) throw new Error(typeof error.payload?.error === "string" ? error.payload.error : "Provider returned a stream error");
        const report = events.filter(event => event.type === "text-delta").map(event => event.payload?.text ?? "").join("");
        const end = events.findLast(event => event.type === "finish");
        if (!report || end?.payload?.response?.modelId !== values.model) throw new Error("No verifiable full-telemetry model response");
        console.log(JSON.stringify({ ...identity, status: "completed", frames: lap.telemetry.length, usage: end.payload.usage, report }));
      }
    } catch (error) {
      console.log(JSON.stringify({ ...identity, status: "failed", error: error instanceof Error ? error.message : String(error) }));
      process.exitCode = 1;
    }
  }
}
