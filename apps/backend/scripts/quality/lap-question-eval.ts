import { parseArgs } from "node:util";
import { getAnalysis } from "@raceiq/backend-core/db/analysis-queries";
import { analysisRoutes } from "../../src/routes/laps/analysis-routes";
import { freshLapReport } from "./fresh-lap-report";
import { initDb } from "@raceiq/backend-core/db/index";
import { getLapById } from "@raceiq/backend-core/db/lap-read-queries";
import { loadSettings } from "@raceiq/backend-core/runtime/config/settings";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { initServerGameAdapters } from "../../src/games/init";
import { createChatRoutes } from "../../src/routes/laps/chat-routes";
import { startHttpServer } from "../../src/runtime/http-server";
import "../../src/runtime/chatgpt-subscription-runtime";

const { values } = parseArgs({ options: { "lmu-lap": { type: "string" } } });
const lmuLap = values["lmu-lap"];
if (lmuLap !== undefined && (!/^[1-9]\d*$/.test(lmuLap) || !Number.isSafeInteger(Number(lmuLap)))) {
  throw Error("--lmu-lap requires a positive integer lap ID");
}
const fixtures = lmuLap === undefined
  ? [{ id: 10, game: "f1-2025", seconds: 79.997 }, { id: 19, game: "ac-evo", seconds: 105.477 }]
  : [{ id: Number(lmuLap), game: "lmu", seconds: null }];
const cases = {
  slowest: ["Where am I slowest?", "Distinguish lowest speed from time lost. Name a measured location, or explain what comparison is missing."],
  faster: ["How do I go faster?", "Prioritize an actionable change supported by this lap. Do not promise an unmeasured gain."],
  setup: ["Is there an issue with my car setup?", "Separate handling symptoms from setup causes. Do not invent settings or diagnose a cause from one lap."],
  topTen: ["Give me my top 10 improvement points.", "Prioritize distinct, supported actions. Fewer than ten is valid. Flag duplication, padding and unsupported claims."],
  brakes: ["Am I braking wrong?", "Use measured brake or corner-entry evidence. Do not label normal braking as a fault."],
  followup: ["How do I know if that helped?", "Refer to the change suggested in the prior answer. Give a repeatable comparison and a measurable success criterion."],
};
const settings = loadSettings();
if (settings.chatProvider !== "chatgpt-subscription" || settings.chatModel !== "gpt-6-luna" || process.env.SERVER_HOST !== "127.0.0.1") throw Error("Configure loopback RaceIQ chat with gpt-6-luna subscription first");
if (lmuLap !== undefined && (!process.env.DATA_DIR || settings.aiProvider !== "chatgpt-subscription" || settings.aiModel !== settings.chatModel)) {
  throw Error("Use a disposable fixture DATA_DIR and configure gpt-6-luna for both analysis and chat");
}
await initDb(); initGameAdapters(); initServerGameAdapters();
let thread = "";
const app = createChatRoutes({ resolveActiveThread: async () => thread }).route("/", analysisRoutes);
const server = startHttpServer({ port: 0, staticDir: null, devPublicDir: null, app });
const origin = `http://127.0.0.1:${server.port}`;
async function ask(id: number, question: string) {
  if (lmuLap !== undefined && await getAnalysis(id)) throw Error("Chat requires a report-free LMU eval fixture");
  const started = performance.now();
  const response = await fetch(`${origin}/api/laps/${id}/chat`, { method: "POST", headers: { Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify({ messages: [{ role: "user", id: crypto.randomUUID(), parts: [{ type: "text", text: question }] }] }), signal: AbortSignal.timeout(180000) });
  const raw = await response.text();
  const ms = Math.round(performance.now() - started);
  if (!response.ok) throw Error(`Chat returned ${response.status}: ${raw.slice(0,200)}`);
  const events = raw.split("\n").filter(l => l.startsWith("data: {")).map(l => JSON.parse(l.slice(6)));
  const answer = events.filter(e => e.type === "text-delta").map(e => e.delta).join("");
  const finish = events.findLast(e => e.type === "finish");
  const calls = events.filter(e => e.type === "tool-input-available").map(e => ({ name: String(e.toolName), args: e.input }));
  const steps: { model: string; inputTokens: number; outputTokens: number }[] = finish?.messageMetadata?.subscriptionUsage ?? [];
  if (!answer || events.some(e => e.type === "error") || !steps.length || steps.some(s => s.model !== settings.chatModel)) throw Error(`Incomplete or unverified response: ${events.find(e => e.type === "error")?.errorText ?? finish?.finishReason}`);
  if (lmuLap !== undefined && calls.some(call => call.name === "generate_lap_analysis")) throw Error("Chat attempted report generation");
  const input = steps.reduce((a,s) => a + s.inputTokens,0), output = steps.reduce((a,s) => a + s.outputTokens,0);
  return { answer, calls, ms, turns: steps.length, input, output, usd: (input * 0.1 + output * 0.5) / 1e6 };
}
try {
  for (const f of fixtures) {
    const lap = await getLapById(f.id);
    if (!lap || lap.gameId !== f.game || (f.seconds !== null && lap.lapTime !== f.seconds)) throw Error(`Wrong fixture for ${f.game} #${f.id}`);
    if (f.game === "lmu" && !lap.telemetry.length) throw Error(`No recorded telemetry for LMU lap #${f.id}`);
    for (let repeat = 1; repeat <= 3; repeat++) for (const [test, [question, rubric]] of Object.entries(cases)) {
      thread = `eval-lap-${f.id}-${crypto.randomUUID()}`;
      try {
        const setup = test === "followup" ? await ask(f.id, cases.faster[0]) : null;
        const result = await ask(f.id, question);
        console.log(JSON.stringify({ phase: "chat", status: "completed", test, lap: f.id, repeat, question, rubric, ...result, setup }));
      } catch (e) {
        console.log(JSON.stringify({ phase: "chat", status: "failed", test, lap: f.id, repeat, pass: false, error: String(e) }));
        process.exitCode = 1;
      }
    }
    if (f.game === "lmu") {
      try {
        if (await getAnalysis(f.id)) throw Error("Expected a report-free LMU fixture before the report trial");
        const result = await freshLapReport(new URL(origin), f.id, "gpt-6-luna");
        console.log(JSON.stringify({ phase: "analysis", status: "completed", lap: f.id, ...result }));
      } catch (error) {
        console.log(JSON.stringify({ phase: "analysis", status: "failed", lap: f.id, error: String(error) }));
        process.exitCode = 1;
      }
    }
  }
} finally { server.stop(true); }
