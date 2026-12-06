#!/usr/bin/env bun
import { createHash } from "node:crypto";
import { initDb } from "@raceiq/backend-core/db/index";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { RequestContext } from "@mastra/core/request-context";
import { RESOLVED_AI_MODEL_CONTEXT_KEY } from "@raceiq/assistant/ai/resolved-ai-internals";
import { getMastraModelId } from "@raceiq/assistant/mastra/model";
import { SCORER_THRESHOLDS } from "@raceiq/assistant/mastra/evals/index";
import { initServerGameAdapters } from "../../src/games/init";
import { mastra } from "../../src/mastra/index";
import { buildSetupEngineerModelEvalDefinition, setupEngineerModelEvalModelIds, syncSetupEngineerModelEvalDataset } from "./setup-engineer-model-eval";

await initDb();
initGameAdapters();
initServerGameAdapters();

const endpoint = (process.env.EVAL_LOCAL_ENDPOINT ?? "http://localhost:1234/v1").replace(/\/+$/, "");
const requested = process.argv.slice(2).filter((arg) => arg.trim());
const modelIds = setupEngineerModelEvalModelIds(requested);
const experimentSetId = new Date().toISOString().replace(/[:.]/g, "-");
const definition = buildSetupEngineerModelEvalDefinition();
const { dataset, version } = await syncSetupEngineerModelEvalDataset(mastra, definition);
const sourceVersionResult = Bun.spawnSync(["git", "rev-parse", "HEAD"], { stdout: "pipe", stderr: "pipe" });
const sourceVersion = sourceVersionResult.exitCode === 0 ? new TextDecoder().decode(sourceVersionResult.stdout).trim() : "";
if (!sourceVersion) throw new Error("Setup model eval failed: unable to resolve sourceVersion");
const firstMetadata = definition.items[0]?.metadata;
const sessionId = firstMetadata && typeof firstMetadata === "object" && "sessionId" in firstMetadata && typeof firstMetadata.sessionId === "number" ? firstMetadata.sessionId : 9001;
for (const modelId of modelIds) {
  const model = getMastraModelId({ provider: "openai-compatible", model: modelId, localEndpoint: endpoint });
  const experimentRequestContext = { [RESOLVED_AI_MODEL_CONTEXT_KEY]: model, gameId: "acc", sessionId };
  const requestContext = new RequestContext(Object.entries(experimentRequestContext));
  const agent = mastra.getAgent("setup-engineer");
  const instructions = await agent.getInstructions({ requestContext: requestContext as never });
  const promptFingerprint = createHash("sha256").update(JSON.stringify({ instructions, items: definition.items.map(({ externalId, input }) => ({ externalId, input })) })).digest("hex");
  const summary = await dataset.startExperiment({ targetType: "agent", targetId: "setup-engineer", scorers: [...definition.scorerIds], requestContext: experimentRequestContext, metadata: { modelId, agent: "setup-engineer", fixtureIds: ["acc-setup-confirmation"], repeatCount: 1, endpoint, experimentSetId, datasetVersion: version, sourceVersion, promptFingerprint }, provenance: { source: "local", sourceId: "raceiq-oss-setup-model-eval", sourceVersion, metadata: { promptFingerprint } }, grouping: { experimentSetId, comparisonId: definition.id, variantId: `${modelId}@${promptFingerprint.slice(0, 12)}` }, maxConcurrency: 1, maxRetries: 0, itemTimeout: 300_000, onEvent: (event: unknown) => console.log(JSON.stringify({ model: modelId, agent: "setup-engineer", event })) });
  const failingScores = summary.results.flatMap((result) => result.scores.length
    ? result.scores.filter((score) => typeof score.score !== "number" || score.score < (SCORER_THRESHOLDS[score.scorerId] ?? 1)).map((score) => `${score.scorerId}=${score.score ?? "missing"}`)
    : [`${result.itemId}: no scores`]);
  console.log(`Setup experiment ${summary.experimentId}: ${modelId} ${summary.status}${failingScores.length ? `; below threshold: ${failingScores.join(", ")}` : ""}`);
  if (summary.status !== "completed" || failingScores.length) process.exitCode = 1;
}
