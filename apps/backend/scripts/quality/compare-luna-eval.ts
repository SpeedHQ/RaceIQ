import { tmpdir } from "node:os";
import { basename, dirname, resolve } from "node:path";
import { createCompareEngineerAgent } from "@raceiq/assistant/mastra/agents/compare-engineer";
import { bindLapScope } from "@raceiq/assistant/mastra/tools/lap-scope";
import { createChatGptSubscriptionModel } from "@raceiq/assistant/ai/chatgpt-subscription-model";
import { RESOLVED_AI_MODEL_CONTEXT_KEY } from "@raceiq/assistant/ai/resolved-ai-internals";
import { InputsCompareSchema } from "@raceiq/assistant/ai/inputs-compare-prompt";
import { buildCompareEngineerRunOptions } from "@raceiq/assistant/ai/analysis-agent-options";
import { compareEvidence, compareEvidenceSession, compareEvidenceKey, compareTask } from "@raceiq/assistant/ai/compare-evidence";
import { claimedFasterLap } from "@raceiq/assistant/mastra/evals/scorers/compare-directionality";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { db } from "@raceiq/db";
import { initDb } from "@raceiq/db/init";
import { laps, sessions } from "@raceiq/db/schema";
import { createChatGptMacAccounts } from "../../src/runtime/chatgpt-subscription-accounts";
import { initServerGameAdapters } from "../../src/games/init";
import { setupEngineerTools } from "../../src/mastra/tools/setup-engineer";
import { resolveLapCorners, resolveLapSegments } from "../../src/tracks/corner-resolution";
import { ACC_MODEL_EVAL_CONFIG, buildModelEvalDatasetDefinitions, loadParsedModelEvalFixture } from "./model-eval-datasets";
import { auditCompareClaims } from "./compare-claim-audit";
import { auditGroundedCompare } from "./grounded-compare-audit";

const model = "gpt-6-luna";
const { DATA_DIR, EVAL_RACEIQ_ACCOUNT_DIR } = process.env;
if (!DATA_DIR || !EVAL_RACEIQ_ACCOUNT_DIR || resolve(DATA_DIR) === resolve(EVAL_RACEIQ_ACCOUNT_DIR) || dirname(resolve(DATA_DIR)) !== resolve(tmpdir()) || !/^raceiq-model-eval-[\w-]+$/.test(basename(DATA_DIR))) throw Error("Run through ai:model-eval --compare-luna to isolate the fixture database");
await initDb();
if (await db.select({ id: sessions.id }).from(sessions).limit(1).get()) throw Error("Refusing to use a populated fixture database");
initGameAdapters(); initServerGameAdapters();
const fixture = await loadParsedModelEvalFixture(ACC_MODEL_EVAL_CONFIG);
const session = await db.insert(sessions).values({ carId: fixture.carId, trackId: fixture.trackId, gameId: fixture.config.gameId, ownership: "mine" }).returning({ id: sessions.id }).get();
for (const lap of fixture.compareLaps) {
  await db.insert(laps).values({ id: lap.id, sessionId: session.id, lapNumber: lap.lapNumber, lapTime: lap.lapTime, isValid: lap.isValid, rawByteOffset: lap.rawByteOffset, rawFrameCount: lap.rawFrameCount, profileId: lap.profileId, tuneId: lap.tuneId, invalidReason: lap.invalidReason, sectorTimes: lap.sectors }).run();
}
const agent = createCompareEngineerAgent(resolveLapCorners, async () => ({ analysis: null, cached: false, error: "Fixture-backed evaluation: report generation unavailable" }), setupEngineerTools);
const accounts = createChatGptMacAccounts(EVAL_RACEIQ_ACCOUNT_DIR);
const [first, second] = fixture.compareLaps;
for (const [a, b] of [[first, second], [second, first]] as const) {
  const [, dataset] = await buildModelEvalDatasetDefinitions({ ...fixture, compareLaps: [a, b] }, 1);
  const prompt = dataset.items[0].input;
  if (typeof prompt !== "string" || !a.id || !b.id) throw Error("Invalid comparison fixture");
  const evidence = compareEvidence({ ...a, id: a.id, telemetry: a.packets, gameId: fixture.config.gameId }, { ...b, id: b.id, telemetry: b.packets, gameId: fixture.config.gameId }, await resolveLapSegments(fixture.trackId, fixture.config.gameId), false);
  for (let repeat = 1; repeat <= 3; repeat++) {
    const identity = { fixture: fixture.config.id, repeat, lapA: a.lapNumber, lapB: b.lapNumber, secondsA: a.lapTime, secondsB: b.lapTime, requestedModel: model };
    const models: (string | null)[] = [];
    const calls: unknown[] = [];
    try {
      const binding = await accounts.bindActive();
      const context = bindLapScope(undefined, [a.id, b.id], fixture.config.gameId);
      context.set(RESOLVED_AI_MODEL_CONTEXT_KEY, createChatGptSubscriptionModel(model, async () => ({ accessToken: await binding.token(), signal: binding.signal }), undefined, { onUsage: usage => models.push(usage?.model ?? null) }));
      const session = compareEvidenceSession(evidence);
      context.set(compareEvidenceKey, session.tools);
      const stream = await agent.stream(`${compareTask}\nRequested language: English. Preserve the two English source statements verbatim.`, { ...buildCompareEngineerRunOptions({ provider: "chatgpt-subscription", model, schema: session.focusSchema }), requestContext: context, abortSignal: AbortSignal.timeout(240000) } as never);
      for await (const part of stream.fullStream) {
        if (part.type === "tool-call") calls.push({ name: part.payload.toolName, args: part.payload.args });
        if (part.type === "error") throw part.payload.error;
      }
      if (await stream.finishReason !== "stop" || !models.length || models.some(value => value !== model)) throw Error("Incomplete response or unverified model identity");
      const selection = await stream.object ?? JSON.parse(await stream.text);
      const report = InputsCompareSchema.parse(session.render(selection, "en"));
      const expected = a.lapTime < b.lapTime ? "A" : "B";
      const findings = auditCompareClaims(prompt, report);
      const winnerCorrect = claimedFasterLap(report) === expected;
      const grounded = auditGroundedCompare(prompt, report, a.lapTime, b.lapTime, evidence.rows);
      console.log(JSON.stringify({ ...identity, status: "completed", models, calls, selection, winnerCorrect, findings, grounded, report }));
      if (!winnerCorrect || findings.some(f => f.status === "incorrect")) process.exitCode = 1;
    } catch (error) {
      console.log(JSON.stringify({ ...identity, status: "failed", models, calls, error: error instanceof Error ? error.message : String(error) }));
      process.exitCode = 1;
    }
  }
}
