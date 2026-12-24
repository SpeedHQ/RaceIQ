#!/usr/bin/env bun
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { createHash } from "node:crypto";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { initServerGameAdapters } from "../../src/games/init";
import { db } from "@raceiq/db";
import { initDb } from "@raceiq/db/init";
import { sessions, laps } from "@raceiq/db/schema";
import { RESOLVED_AI_MODEL_CONTEXT_KEY } from "@raceiq/assistant/ai/resolved-ai-internals";
import { getMastraModelId } from "@raceiq/assistant/mastra/model";
import { bindLapScope } from "@raceiq/assistant/mastra/tools/lap-scope";
import { bindReportLap } from "@raceiq/assistant/mastra/tools/lap-evidence";
import { getLapById } from "@raceiq/backend-core/db/lap-read-queries";
import { getOrComputeLapMetrics } from "@raceiq/backend-core/lap-analysis/metrics-store";
import { buildCompareEngineerRunOptions, buildLapAnalysisRunOptions } from "@raceiq/assistant/ai/analysis-agent-options";
import { InputsCompareSchema } from "@raceiq/assistant/ai/inputs-compare-prompt";
import { MODEL_EVAL_FIXTURES, loadParsedModelEvalFixture, buildModelEvalDatasetDefinitions, syncModelEvalDataset, type ModelEvalGroundTruth } from "./model-eval-datasets";
import { modelEvalModelIds } from "./model-eval-config";
import { RequestContext } from "@mastra/core/request-context";
import { candidateLifecycleCommands } from "./model-eval-lifecycle";
import { buildModelRecommendation, renderModelRecommendationMarkdown } from "./model-eval-recommendation";
import { mastra } from "../../src/mastra/index";
const REPEAT_COUNT = 3;
const baseURL = (process.env.EVAL_LOCAL_ENDPOINT ?? "http://localhost:1234/v1").replace(/\/+$/, "");
const judgeEnabled = process.env.EVAL_LOCAL_JUDGE === "1";
const judgeModel = process.env.EVAL_JUDGE_MODEL ?? "google/gemma-4-e2b";
const args = process.argv.slice(2);
let compareToExperimentSetId: string | undefined;
const models: string[] = [];
for (const arg of args) {
  if (arg.startsWith("--compare-set=")) {
    const value = arg.slice("--compare-set=".length).trim();
    if (!value) throw new Error("--compare-set requires non-empty experimentSetId");
    compareToExperimentSetId = value;
  } else if (arg.startsWith("--")) throw new Error(`Unknown flag: ${arg}`);
  else if (arg.trim()) models.push(arg.trim());
}
const modelIds = modelEvalModelIds(models, judgeEnabled, judgeModel);
const experimentSetId = new Date().toISOString().replace(/[:.]/g, "-");
const fixtureId = process.env.EVAL_FIXTURE_ID ?? "acc-brands-hatch-2026-04-10";
const fixture = MODEL_EVAL_FIXTURES[fixtureId];
if (!fixture) throw new Error(`Model eval setup failed: unknown fixture "${fixtureId}"`);
function canonical(value: unknown): string {
  const seen = new Set<object>();
  const encode = (v: unknown): unknown => {
    if (v === undefined || typeof v === "function" || typeof v === "symbol") throw new Error("prompt contains unsupported value");
    if (typeof v === "number" && !Number.isFinite(v)) throw new Error("prompt contains non-finite number");
    if (v && typeof v === "object") { if (seen.has(v)) throw new Error("prompt contains cycle"); seen.add(v); const out = Array.isArray(v) ? v.map(encode) : Object.fromEntries(Object.keys(v).sort().map(k => [k, encode((v as Record<string, unknown>)[k])])); seen.delete(v); return out; }
    return v;
  };
  return JSON.stringify(encode(value));
}
async function ensureLocalModelServer(): Promise<void> {
  const endpoint = new URL(baseURL);
  if (!["localhost", "127.0.0.1"].includes(endpoint.hostname)) return;
  try {
    const response = await fetch(`${baseURL}/models`);
    if (response.ok) return;
  } catch {}
  const port = endpoint.port || "1234";
  const started = Bun.spawnSync(["lms", "server", "start", "--port", port], { stdout: "inherit", stderr: "inherit" });
  if (started.exitCode !== 0) throw new Error(`Model eval preflight failed: could not start LM Studio server on port ${port}`);
  for (let attempt = 0; attempt < 30; attempt++) {
    try {
      const response = await fetch(`${baseURL}/models`);
      if (response.ok) return;
    } catch {}
    await Bun.sleep(1000);
  }
  throw new Error(`Model eval preflight failed: LM Studio server did not become ready on port ${port}`);
}
await ensureLocalModelServer();
const response = await fetch(`${baseURL}/models`);
if (!response.ok) throw new Error(`Model eval preflight failed: HTTP ${response.status}`);
await initDb(); initGameAdapters(); initServerGameAdapters();
const parsed = await loadParsedModelEvalFixture(fixture);
const fixtureLaps = [parsed.analystLap, ...parsed.compareLaps];
await db.insert(sessions).values({ carId: parsed.carId, trackId: parsed.trackId, gameId: parsed.config.gameId, ownership: "mine" }).onConflictDoNothing().run();
for (const lap of fixtureLaps) {
  if (typeof lap.id !== "number" || lap.id <= 0) throw new Error(`Model eval fixture ${fixture.id} missing persisted lap ID`);
  await db.insert(laps).values({ id: lap.id, sessionId: 1, lapNumber: lap.lapNumber, lapTime: lap.lapTime, isValid: lap.isValid, rawByteOffset: lap.rawByteOffset, rawFrameCount: lap.rawFrameCount, profileId: lap.profileId, tuneId: lap.tuneId, invalidReason: lap.invalidReason, sectorTimes: lap.sectors }).onConflictDoNothing().run();
}
const reportLapId = parsed.analystLap.id as number;
const reportLap = await getLapById(reportLapId);
if (!reportLap) throw new Error(`Model eval fixture ${fixture.id} lap ${reportLapId} not readable`);
const reportInsights = (await getOrComputeLapMetrics(reportLapId))?.insights ?? [];
const definitions = await buildModelEvalDatasetDefinitions(parsed, REPEAT_COUNT);
const synced = await Promise.all(definitions.map(definition => syncModelEvalDataset(mastra, definition)));
const sourceVersionResult = Bun.spawnSync(["git", "rev-parse", "HEAD"], { stdout: "pipe", stderr: "pipe" });
const sourceVersion = sourceVersionResult.exitCode === 0 ? new TextDecoder().decode(sourceVersionResult.stdout).trim() : "";
if (!sourceVersion) throw new Error("Model eval setup failed: unable to resolve sourceVersion");
const experiments: { id: string; modelId: string; agent: string; status: string; promptFingerprint: string }[] = [];
for (const modelId of modelIds) {
  for (const command of candidateLifecycleCommands(modelIds, modelId)) {
    const result = Bun.spawnSync(command, { stdout: "ignore", stderr: "pipe" });
    if (command[1] === "load" && result.exitCode !== 0) throw new Error(`Model eval candidate setup failed: could not load ${modelId}`);
  }
  for (let index = 0; index < synced.length; index++) {
  const definition = definitions[index]; const { dataset, version } = synced[index];
  const modelConfig = { provider: "openai-compatible", model: modelId, localEndpoint: baseURL }; const model = getMastraModelId(modelConfig);
  const requestContext = new RequestContext(); requestContext.set(RESOLVED_AI_MODEL_CONTEXT_KEY, model); const experimentRequestContext = { [RESOLVED_AI_MODEL_CONTEXT_KEY]: model };
  const lapIds = [...new Set(definition.items.flatMap(item => (item.groundTruth as ModelEvalGroundTruth).lapIds))];
  const scopedContexts = new WeakSet<object>();
  const agent = mastra.getAgent(definition.targetId);
  // The eval swaps the registered agent's model and default options for one experiment, then restores them.
  const patchableAgent = agent as unknown as { model: unknown; getDefaultOptions: unknown };
  const originalModel = patchableAgent.model;
  const originalDefaultOptions = patchableAgent.getDefaultOptions;
  // Mastra copies the experiment's plain requestContext record into a fresh RequestContext per item and
  // resolves the model with that instance, so lap scope and the report lap can only be bound here.
  patchableAgent.model = ({ requestContext: itemContext }: { requestContext: RequestContext }) => {
    if (!scopedContexts.has(itemContext)) {
      scopedContexts.add(itemContext);
      bindLapScope(itemContext, lapIds, parsed.config.gameId);
      if (definition.targetId === "lap-analyst") bindReportLap(itemContext, reportLap, reportInsights);
    }
    return model;
  };
  // Mastra experiments call the agent without per-item generate options, so production run options ride in as
  // agent defaults. Items are prebuilt full-report prompts, so compare uses InputsCompareSchema instead of the
  // per-request focus schema.
  const runOptions = definition.targetId === "lap-analyst"
    ? buildLapAnalysisRunOptions({ provider: modelConfig.provider, model: modelId, structuringModel: model })
    : buildCompareEngineerRunOptions({ provider: modelConfig.provider, model: modelId, schema: InputsCompareSchema });
  patchableAgent.getDefaultOptions = () => runOptions;
  try {
    const instructions = await agent.getInstructions({ requestContext: requestContext as never });
    const promptFingerprint = createHash("sha256").update(canonical({ instructions, items: definition.items.map(({ externalId, input }) => ({ externalId, input })) })).digest("hex");
    const summary = await dataset.startExperiment({ targetType: "agent", targetId: definition.targetId, scorers: [...definition.scorerIds], requestContext: experimentRequestContext, metadata: { modelId, agent: definition.targetId, fixtureIds: [fixtureId], repeatCount: REPEAT_COUNT, endpoint: baseURL, judgeModel, sourceVersion, promptFingerprint, datasetVersion: version }, provenance: { source: "local", sourceId: "raceiq-oss-model-eval", sourceVersion, metadata: { promptFingerprint } }, grouping: { experimentSetId, comparisonId: definition.id, variantId: `${modelId}@${promptFingerprint.slice(0, 12)}` }, maxConcurrency: 1, maxRetries: 0, itemTimeout: 300_000, onEvent: (event: unknown) => console.log(JSON.stringify({ model: modelId, agent: definition.targetId, event })) });
    experiments.push({ id: summary.experimentId, modelId, agent: definition.targetId, status: summary.status, promptFingerprint });
    console.log(`Experiment ${summary.experimentId}: ${modelId} ${definition.targetId} ${summary.status}`);
  } finally {
    patchableAgent.model = originalModel;
    patchableAgent.getDefaultOptions = originalDefaultOptions;
  }
}
  Bun.spawnSync(["lms", "unload", modelId], { stdout: "ignore", stderr: "ignore" });
}
if (judgeEnabled) {
  Bun.spawnSync(["lms", "unload", "--all"], { stdout: "ignore", stderr: "ignore" });
  if (Bun.spawnSync(["lms", "load", judgeModel, "--context-length", "131072", "--parallel", "1", "--yes"], { stdout: "ignore", stderr: "pipe" }).exitCode !== 0) throw new Error(`Model eval judge setup failed: could not load ${judgeModel}`);
  const correctness = await mastra.datasets.create({ id: `raceiq-model-eval-correctness-${experimentSetId}`, name: `RaceIQ correctness ${experimentSetId}`, targetType: "workflow", targetIds: [], scorerIds: ["telemetry-correctness"] });
  for (const experiment of experiments) { const target = definitions.findIndex(definition => definition.targetId === experiment.agent); const results = await synced[target].dataset.listExperimentResults({ experimentId: experiment.id, page: 0, perPage: 1000 }); for (const result of results.results ?? []) if (result.output != null) await correctness.addItem({ input: { answer: result.output }, groundTruth: result.groundTruth, metadata: { candidateExperimentId: experiment.id, candidateResultId: String(result.id), candidateItemId: result.itemId, modelId: experiment.modelId, agent: experiment.agent, caseId: result.metadata?.caseId, repeat: result.metadata?.repeat } }); }
  const correctnessSummary = await correctness.startExperiment({ task: ({ input }) => (input as { answer: unknown }).answer, scorers: ["telemetry-correctness"], metadata: { experimentSetId, phase: "correctness", judgeModel }, grouping: { experimentSetId, comparisonId: correctness.id, variantId: `correctness@${experimentSetId}` }, maxConcurrency: 1, maxRetries: 0, itemTimeout: 300_000 });
  console.log(`Correctness experiment ${correctnessSummary.experimentId}: ${correctnessSummary.status}`);
}
const report = await buildModelRecommendation(mastra, experimentSetId, definitions.reduce((count, definition) => count + definition.items.length, 0), compareToExperimentSetId);
const outDir = resolve(process.cwd(), "packages/test-fixtures/artifacts/model-evals"); await mkdir(outDir, { recursive: true });
const stem = `${modelIds.map(m => m.replace(/[^A-Za-z0-9._-]+/g, "-")).join("__")}__${experimentSetId}`;
await Bun.write(`${outDir}/${stem}.json`, JSON.stringify(report, null, 2));
await Bun.write(`${outDir}/${stem}.md`, renderModelRecommendationMarkdown(report));
console.log(`JSON: packages/test-fixtures/artifacts/model-evals/${stem}.json`); console.log(`Markdown: packages/test-fixtures/artifacts/model-evals/${stem}.md`);
if (experiments.some(e => e.status !== "completed")) process.exitCode = 1;
if (!judgeEnabled) console.log("No recommendation made: correctness judge disabled (set EVAL_LOCAL_JUDGE=1 to grade correctness and recommend a model).");
else if (!report.summaries.some(summary => summary.eligible)) process.exitCode = 1;
