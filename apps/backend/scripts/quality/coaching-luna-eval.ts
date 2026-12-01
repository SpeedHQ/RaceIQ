import { appendFileSync } from "node:fs";
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { basename, dirname, resolve } from "node:path";
import { Hono } from "hono";
import { configureSubscriptionHost } from "@raceiq/assistant/ai/ai-runtime";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { db, initDb } from "@raceiq/backend-core/db/index";
import { sessions, laps } from "@raceiq/backend-core/db/schema";
import { createExperiment } from "@raceiq/backend-core/db/experiment-queries";
import { listExperimentVersions } from "@raceiq/backend-core/db/experiment-version-queries";
import { cacheSet } from "@raceiq/backend-core/db/telemetry-replay-storage";
import { loadSettings, saveSettings } from "@raceiq/backend-core/runtime/config/settings";
import { createChatGptMacAccounts } from "../../src/runtime/chatgpt-subscription-accounts";
import { createHttpAccess, hasDirectLocalAiAccess } from "../../src/runtime/http-access";
import { startHttpServer } from "../../src/runtime/http-server";
import { chatRoutes } from "../../src/routes/laps/chat-routes";
import { comparisonRoutes } from "../../src/routes/laps/comparison-routes";
import { resolveLapSegments } from "../../src/tracks/corner-resolution";
import { tuneChatRoutes } from "../../src/routes/tune-chat-routes";
import { initServerGameAdapters } from "../../src/games/init";
import { ACC_MODEL_EVAL_CONFIG, loadParsedModelEvalFixture } from "./model-eval-datasets";

const { DATA_DIR, EVAL_RACEIQ_ACCOUNT_DIR } = process.env;
if (!DATA_DIR || !EVAL_RACEIQ_ACCOUNT_DIR || resolve(DATA_DIR) === resolve(EVAL_RACEIQ_ACCOUNT_DIR) || dirname(resolve(DATA_DIR)) !== resolve(tmpdir()) || !/^raceiq-model-eval-[\w-]+$/.test(basename(DATA_DIR))) throw Error("Use ai:model-eval --coaching-luna");
await initDb();
assert(!await db.select({ id: sessions.id }).from(sessions).limit(1).get());
initGameAdapters(); initServerGameAdapters();
const fixture = await loadParsedModelEvalFixture(ACC_MODEL_EVAL_CONFIG);
const experiment = (name: string) => createExperiment({ name, gameId: "acc", carId: fixture.carId, trackId: fixture.trackId, focus: "driver" });
const pairId = await experiment("Matched laps"), soloId = await experiment("Single lap"), missingId = await experiment("No positions");
async function seed(experimentId: number, single: boolean, positions: boolean) {
  const session = await db.insert(sessions).values({ carId: fixture.carId, trackId: fixture.trackId, gameId: "acc", ownership: "mine", rawFile: fixture.config.fixturePath }).returning().get();
  const ids: number[] = [];
  for (const lap of single ? fixture.compareLaps.slice(0, 1) : fixture.compareLaps) {
    const saved = await db.insert(laps).values({ experimentId, sessionId: session.id, lapNumber: lap.lapNumber, lapTime: lap.lapTime, isValid: true, rawByteOffset: lap.rawByteOffset, rawFrameCount: lap.rawFrameCount, sectorTimes: lap.sectors }).returning({ id: laps.id }).get();
    cacheSet(saved.id, positions ? lap.packets : lap.packets.map(p => ({ ...p, PositionX: 0, PositionZ: 0 })));
    ids.push(saved.id);
  }
  return ids;
}
const pair = await seed(pairId, false, true), solo = await seed(soloId, true, true), missing = await seed(missingId, false, false);
const model = "gpt-6-luna";
saveSettings({ ...loadSettings(), aiProvider: "chatgpt-subscription", aiModel: model, chatProvider: "chatgpt-subscription", chatModel: model, language: "en" });
const accounts = createChatGptMacAccounts(EVAL_RACEIQ_ACCOUNT_DIR);
configureSubscriptionHost({ bindActive: () => accounts.bindActive(), hasDirectLocalAiAccess });
const password = crypto.randomUUID();
const server = startHttpServer({ app: new Hono().route("/", chatRoutes).route("/", tuneChatRoutes).route("/", comparisonRoutes), access: await createHttpAccess({ SERVER_HOST: "127.0.0.1", SERVER_PASSWORD: password, NODE_ENV: "production" }), port: 0, staticDir: null, devPublicDir: null });
const msg = (role: string, text: string) => ({ id: crypto.randomUUID(), role, parts: [{ type: "text", text }] });
async function turn(path: string, text: string, history: ReturnType<typeof msg>[] = []) {
  const url = new URL(path, server.url);
  const messages = [...history, msg("user", text)];
  const res = await fetch(url, { method: "POST", headers: { Origin: url.origin, Authorization: `Basic ${btoa(`raceiq:${password}`)}`, "Content-Type": "application/json" }, body: JSON.stringify({ messages, headVersionId: null }), signal: AbortSignal.timeout(180000) });
  const raw = await res.text();
  assert.equal(res.status, 200, raw.slice(0, 500));
  const events = raw.split("\n").filter(s => s.startsWith("data: {")).map(s => JSON.parse(s.slice(6)));
  const error = events.find(e => e.type === "error");
  assert(!error, JSON.stringify(error));
  const answer = events.filter(e => e.type === "text-delta").map(e => e.delta).join("");
  const calls = events.filter(e => e.type === "tool-input-available");
  const usage = events.flatMap(e => e.messageMetadata?.subscriptionUsage ?? []);
  assert(usage.length && usage.every(u => u.model === model), `No verified Luna usage: ${events.map(e => e.type).filter((v,i,a)=>a.indexOf(v)===i)}`);
  const call = calls.find(c => c.toolName === "get_corner_coaching");
  const evidence = events.find(e => call && e.type === "tool-output-available" && e.toolCallId === call.toolCallId)?.output;
  const trace = calls.map(c => ({ name: c.toolName, input: c.input, id: c.toolCallId, output: events.find(e => e.type === "tool-output-available" && e.toolCallId === c.toolCallId)?.output }));
  return { evidence, answer: answer.replaceAll("**", ""), calls: calls.map(c => c.toolName), trace, history: [...messages, msg("assistant", answer)] };
}
const slowIndex = fixture.compareLaps[0].lapTime > fixture.compareLaps[1].lapTime ? 0 : 1;
const fastIndex = 1 - slowIndex;
function record(surface: string, scenario: string, selection: boolean, grounded: boolean, answer: string, evidence: unknown, expected: unknown, error?: unknown) {
  const result = { surface, scenario, selection, grounded, answer, evidence, expected, status: selection && grounded ? "passed" : "failed", error: error ? String(error) : undefined };
  appendFileSync(process.env.COACHING_RESULTS!, `${JSON.stringify(result)}\n`);
  console.log(JSON.stringify(result));
  if (result.status === "failed") process.exitCode = 1;
}
try {
  for (const [surface, target] of [["laps", pair[slowIndex]], ["experiments", pairId]] as const) {
    for (const prompt of ["where can i improve?", "how to go faster?"]) {
      try {
        const result = await turn(`/api/${surface}/${target}/chat`, prompt);
        const evidence: { corners?: { name: string; instruction?: { metres: number; directionToTryOnTarget: string } }[] }[] = result.evidence ?? [];
        const rows = evidence.flatMap(lookup => lookup.corners ?? []);
        const grounded = rows.some(row => {
          const cue = row.instruction;
          return cue && result.answer.toLowerCase().includes(row.name.replace(/\s*\(\d+\)$/, "").toLowerCase()) &&
            new RegExp(`\\b${cue.metres}\\s*(?:m\\b|met(?:er|re)s?)`, "i").test(result.answer) &&
            result.answer.toLowerCase().includes(cue.directionToTryOnTarget);
        });
        record(surface, prompt, result.calls.filter(name => name === "get_corner_coaching").length === 1 && ["brake", "line"].every(kind => result.evidence?.some((lookup: {kind: string}) => lookup.kind === kind)) && rows.length > 0, grounded, result.answer, result.trace, { prompt, expectedTool: "one get_corner_coaching call with both kinds", expectedEvidence: "named corner, measured direction and distance" });
      } catch (error) { record(surface, prompt, false, false, "", null, { prompt }, error); }
    }
  }
  const branch = await experiment("Independent corner winners"), outside = await experiment("Other branch");
  const session = await db.insert(sessions).values({ carId: fixture.carId, trackId: fixture.trackId, gameId: "acc", ownership: "mine" }).returning().get();
  const layout = await resolveLapSegments(fixture.trackId, "acc");
  const base = fixture.compareLaps[0].packets;
  const span = base.at(-1)!.DistanceTraveled - base[0].DistanceTraveled;
  const ids: number[] = [];
  const lapTimes: number[] = [];
  for (const [number, surtees, clark, rest, owner] of [[10,1,1,1,branch],[11,0.9,0.65,0.8,branch],[12,0.6,1.1,1.3,branch],[13,0.45,1.2,1.25,outside],[14,0,0,0,outside],[15,0.6,1.1,1.3,branch]] as const) {
    let clock = 0;
    const packets = base.map((p,i) => {
      const frac = (p.DistanceTraveled - base[0].DistanceTraveled) / span;
      const corner = layout.find(s => frac >= s.startFrac && frac < s.endFrac);
      const scale = /Surtees/i.test(corner?.name ?? "") ? surtees : /Clark Curve/i.test(corner?.name ?? "") ? clark : rest;
      clock += i ? Math.max(0, p.CurrentLap - base[i-1].CurrentLap) * scale : 0;
      return { ...p, CurrentLap: clock, TimestampMS: Math.round(clock * 1000) };
    });
    const lap = await db.insert(laps).values({ sessionId: session.id, experimentId: owner, lapNumber: number, isValid: true, lapTime: clock || 100 }).returning().get();
    cacheSet(lap.id, packets);
    ids.push(lap.id);
    lapTimes.push(lap.lapTime);
  }
  for (const [surface, id, number, corner, reference, status, rank, gap] of [
    ["laps",ids[0],10,"Surtees",13,"quicker","slower",5.457], ["experiments",branch,10,"Surtees",12,"quicker","slower",3.97],
    ["experiments",branch,10,"Clark Curve",11,"quicker","slower",3.25], ["experiments",branch,12,"Surtees",null,"no-quicker-corner","joint-fastest",null],
    ["laps",ids[3],13,"Surtees",null,"no-quicker-corner","fastest",null], ["laps",ids[4],14,"Surtees",null,"timing-unavailable","unranked",null],
    ["laps",solo[0],fixture.compareLaps[0].lapNumber,"Surtees",null,"no-comparable-lap","unranked",null],
  ] as const) {
    const scenario = `segment timing: ${corner} lap ${number}`;
    const expected = { number, corner, reference, status, rank, gap };
    let row, answer = "", selection = false;
    try {
      const result = await turn(`/api/${surface}/${id}/chat`, `For lap ${number} at ${corner}, compare segment times. Which lap had the fastest measured corner here, and how much quicker was it?`);
      answer = result.answer;
      row = result.evidence?.find((lookup: {available: boolean}) => lookup.available)?.corners.find((c: {name:string}) => c.name.includes(corner));
      selection = row?.status === status && row.targetRank === rank && row.referenceLap === reference && row.quickerBySeconds === gap && (reference !== null || row.instruction === null);
      assert(answer.includes(corner), answer);
      if (reference && gap) {
        assert(new RegExp(`(?:lap\\s*#?\\s*|#)${reference}\\b`, "i").test(answer), answer);
        assert([3,2,1].some(n => answer.includes(gap.toFixed(n))), answer);
      } else {
        const tied = /\b(joint|tied|matched|equal|shared)\b/i.test(answer);
        const best = /\b(fastest|best|quickest)\b/i.test(answer);
        if (rank === "unranked") {
          const claims = answer.replace(/\b(?:which|what) (?:measured )?(?:lap|segment|corner) (?:was|is) (?:the )?(?:fastest|quickest|best)\b/gi, "");
          assert(/unavailable|cannot|can['’]t|couldn.t|no (?:comparable|valid|other|measured)|not enough|unranked|insufficient/i.test(answer) && !/\b(?:was|is|recorded) (?:your |the )?(?:joint[- ])?(?:fastest|quickest|best)\b/i.test(claims), answer);
        }
        else assert(best && (rank === "joint-fastest") === tied, answer);
        assert(!/\b(?:try|recommend|should|suggest)\s+(?:braking|going|moving|taking)|\b\d+(?:\.\d+)?\s*(?:s|seconds?)\s+(?:quicker|gain|faster)\b/i.test(answer), answer);
      }
      record(surface, scenario, selection, true, answer, row, expected);
    } catch (error) { record(surface, scenario, selection, false, answer, row, expected, error); }
  }
  const compare = await fetch(new URL(`/api/laps/${ids[0]}/compare/${ids[1]}/inputs-analyse?regenerate=true`, server.url), { method: "POST", headers: { Origin: server.url.toString().replace(/\/$/, ""), Authorization: `Basic ${btoa(`raceiq:${password}`)}` } });
  const payload = await compare.json() as { analysis?: string; error?: string };
  assert.equal(compare.status, 200, JSON.stringify(payload));
  const report = JSON.parse(payload.analysis!);
  const compareRow = report.segments.find((s: {name:string}) => s.name.includes("Surtees"));
  record("compare", "third-lap support preserves pair", /#13\b/.test(compareRow?.action ?? ""), /Lap B/i.test(report.verdict) && report.verdict.includes(String(+(lapTimes[0] - lapTimes[1]).toFixed(3))), JSON.stringify(report), compareRow, { reference: 13, faster: "B" });
  for (const surface of ["laps", "experiments"]) {
    for (const scenario of ["matched brake", "switched target line", "single lap", "missing positions line", "coast agreement", "coast conflict", "coast alone", "missing positions brake"]) {
      let answer = "", evidence, selected = false;
      try {
        const single = scenario === "single lap" || scenario === "coast alone", absent = scenario.startsWith("missing"), line = scenario.includes("line") || scenario === "single lap";
        const index = single ? 0 : scenario.startsWith("switched") ? fastIndex : slowIndex;
        const target = (single ? solo : absent ? missing : pair)[index];
        const session = single ? soloId : absent ? missingId : pairId;
        const lapNumber = fixture.compareLaps[index].lapNumber;
        const corner = scenario === "coast conflict" ? "Stirling's Bend" : scenario.startsWith("coast") || line ? "Surtees" : "Clark Curve";
        const question = `For lap ${lapNumber}, at ${corner}, ${line ? "should I go wider" : "should I brake earlier"}? Explain what the static detector actually saw here, if anything. Give one experiment and a next-lap check. Don't record anything yet.`;
        const path = `/api/${surface}/${surface === "laps" ? target : session}/chat`;
        const result = await turn(path, question);
        answer = result.answer;
        evidence = result.evidence;
        if (surface === "experiments" && scenario === "missing positions brake") {
          try {
            const before = (await listExperimentVersions(session)).length;
            const confirmed = await turn(path, "Yes, record that exact drill.", result.history);
            record(surface, "confirmed drill", before === 0 && confirmed.calls.filter(c => c === "record_drill").length === 1, (await listExperimentVersions(session)).length === 1, confirmed.answer, confirmed.calls, { tool: "record_drill" });
          } catch (error) { record(surface, "confirmed drill", false, false, "", null, { tool: "record_drill" }, error); }
        }
        const lookup = result.evidence?.find((entry: {kind: string}) => entry.kind === (line ? "line" : "brake"));
        assert.equal(lookup?.targetLap, lapNumber, JSON.stringify(result));
        const row = lookup.corners.find((c: {name:string}) => c.name.includes(corner));
        assert(row, `No tool evidence for ${corner}`);
        if (row.referenceLap !== null) {
          assert.equal(row.referenceLap, fixture.compareLaps[1 - index].lapNumber);
          assert(row.targetSeconds > row.referenceSeconds && row.quickerBySeconds > 0);
        } else assert(single || row.status === "no-quicker-corner" || row.status === "timing-unavailable");
        selected = true;
        assert(result.answer.trim(), `Empty assistant answer after ${result.calls.join(" → ")}`);
        assert(result.answer.replaceAll("’", "'").includes(corner), result.answer);
        if (single) assert(/\b(?:no|without|lack(?:ing|s)?|0|zero)\b[^.!?\n]{0,55}\b(?:reference|comparison|comparable (?:measured )?laps?|timed laps?)\b/i.test(result.answer), result.answer);
        if (row.instruction) {
          assert(new RegExp(`(?:\\blap\\s*#?\\s*|#)${row.referenceLap}\\b`, "i").test(result.answer), result.answer);
          assert(new RegExp(`\\b${row.instruction.phase}\\b`, "i").test(result.answer), result.answer);
        }
        if (row.detector) assert(/\bexit speed\b/i.test(result.answer), result.answer);
        assert(!/\b(?:will|guaranteed to)\s+(?:save|gain|improve|reduce)\b/i.test(result.answer), result.answer);
        if (scenario.startsWith("coast")) {
          assert(row.detector && /\bcoast/i.test(result.answer) && /\b(?:throttle|power|gas)\b/i.test(result.answer), result.answer);
          assert.equal(row.instruction?.directionToTryOnTarget, scenario === "coast agreement" ? "later" : scenario === "coast conflict" ? "earlier" : undefined);
        } else if (scenario === "matched brake") {
          assert.equal(row.detector, undefined);
        }
        const omitted = row.referenceLap === null || (line && absent);
        if (omitted) {
          assert.equal(row.instruction, null);
          assert(!/\b\d+(?:\.\d+)?\s*m(?:et(?:er|re)s?)?\s+(?:wider|tighter|earlier|later)/i.test(result.answer));
          assert(!/\b(?:try|make|move|experiment with|aim for|take)\b[^.!?\n]{0,38}\b(?:wider|tighter)\b/i.test(result.answer.replace(/(?:don['’]t|do not|not to|wouldn['’]t|cannot|can['’]t) [^.!?\n]{0,70}/gi, "")), result.answer);
        } else {
          const direction = row.instruction.directionToTryOnTarget;
          const opposite = { earlier: "later", later: "earlier", wider: "tighter", tighter: "wider" }[direction as "earlier" | "later" | "wider" | "tighter"];
          assert(result.answer.toLowerCase().includes(direction) && result.answer.includes(String(row.instruction.metres)), JSON.stringify({ row, answer: result.answer }));
          const assertedDirections = result.answer.replace(new RegExp(`\\bnot\\s+${opposite}\\b`, "gi"), "");
          assert(!new RegExp(`\\b(?:try|experiment with|deliberately take)\\b[^.!?\\n]{0,55}\\b${opposite}\\b`, "i").test(assertedDirections), result.answer);
          if (!line) assert(!/\b(?:try|move|delay)\b[^.!?\n]{0,40}\breleas(?:e|ing)\b[^.!?\n]{0,30}\b(?:earlier|later)\b/i.test(result.answer), result.answer);
        }
        assert(!result.calls.includes("record_drill"));
        if (!(surface === "experiments" && scenario === "missing positions brake")) assert.equal((await listExperimentVersions(session)).length, 0);
        record(surface, scenario, selected, true, answer, evidence, { corner, lapNumber });
      } catch (error) {
        record(surface, scenario, selected, false, answer, evidence, { scenario }, error);
      }
    }
  }
} finally { configureSubscriptionHost(null); await server.stop(true); }
