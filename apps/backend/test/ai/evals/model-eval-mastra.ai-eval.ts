import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { Mastra } from "@mastra/core";
import { MastraScorer } from "@mastra/core/evals";
import { MastraCompositeStore } from "@mastra/core/storage";
import { DuckDBStore } from "@mastra/duckdb";
import { LibSQLStore } from "@mastra/libsql";
import { Observability, DefaultExporter } from "@mastra/observability";
import { RESOLVED_AI_MODEL_CONTEXT_KEY } from "@raceiq/assistant/ai/resolved-ai-internals";
import { MockLanguageModelV3, convertArrayToReadableStream } from "ai/test";
import { compareEngineerAgent } from "../../../src/mastra/agents/compare-engineer";

const mockText = "persistence test passed.";
const usage = {
  inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 4, text: 4, reasoning: undefined },
};
const finishReason = { unified: "stop" as const, raw: "stop" };
const deterministicModel = new MockLanguageModelV3({
  doGenerate: { content: [{ type: "text", text: mockText }], finishReason, usage, warnings: [] },
  doStream: async () => ({
    stream: convertArrayToReadableStream([
      { type: "stream-start" as const, warnings: [] },
      { type: "text-start" as const, id: "text-1" },
      { type: "text-delta" as const, id: "text-1", delta: mockText },
      { type: "text-end" as const, id: "text-1" },
      { type: "finish" as const, finishReason, usage },
    ]),
  }),
});
const originalCompareEngineerModel = (compareEngineerAgent as unknown as { model: unknown }).model;
// Keep transport deterministic while exercising production agent registration.
(compareEngineerAgent as unknown as { model: unknown }).model = () => deterministicModel;

/**
 * Owns every store and closes it before returning. LibSQL stays in memory:
 * on Windows its native client keeps SQLite files open after close() until
 * garbage collection, which made temp-dir cleanup fail with EBUSY.
 */
async function runPersistedExperiment(directory: string): Promise<void> {
  const libsql = new LibSQLStore({ id: "native-test-storage", url: ":memory:" });
  const duckdb = new DuckDBStore({ path: join(directory, "observability.duckdb") });
  let mastra: Mastra | undefined;
  try {
    const scorer = new MastraScorer({
      id: "native-test-deterministic",
      description: "Deterministic persistence test scorer",
    })
      .generateScore(() => 1)
      .generateReason(() => "deterministic pass");
    mastra = new Mastra({
      agents: { "compare-engineer": compareEngineerAgent },
      scorers: { [scorer.id]: scorer },
      storage: new MastraCompositeStore({
        id: "native-test-composite",
        default: libsql,
        domains: { observability: await duckdb.getStore("observability") },
      }),
      observability: new Observability({
        configs: {
          default: { serviceName: "native-test", exporters: [new DefaultExporter()] },
        },
      }),
    });
    const dataset = await mastra.datasets.create({
      id: "native-compare-engineer-test",
      name: "Native compare engineer persistence test",
      targetType: "agent",
      targetIds: ["compare-engineer"],
      scorerIds: [scorer.id],
    });
    const item = await dataset.addItem({
      externalId: "native-test-item",
      input: "Reply with exactly: persistence test passed.",
    });
    const requestContext = {
      get: (key: string) => key === RESOLVED_AI_MODEL_CONTEXT_KEY ? deterministicModel : undefined,
      [RESOLVED_AI_MODEL_CONTEXT_KEY]: deterministicModel,
    };
    const summary = await dataset.startExperiment({
      targetType: "agent",
      targetId: "compare-engineer",
      scorers: [scorer.id],
      requestContext,
      maxConcurrency: 1,
      maxRetries: 0,
    });
    expect(summary.status).toBe("completed");

    const persisted = await dataset.listExperimentResults({
      experimentId: summary.experimentId,
      page: 0,
      perPage: 10,
    });
    expect(persisted.results).toHaveLength(1);
    const result = persisted.results[0];
    expect(result.itemId).toBe(item.id);
    expect(result.traceId).toEqual(expect.any(String));
    expect(result.traceId).not.toBe("");

    const storage = await mastra.getStorage();
    const scores = await storage?.getStore("scores");
    expect(scores).toBeDefined();
    const persistedScores = await scores!.listScoresByRunId({
      runId: summary.experimentId,
      pagination: { page: 0, perPage: 10 },
    });
    expect(persistedScores.scores).toHaveLength(1);
    expect(persistedScores.scores[0]?.score).toBe(1);
  } finally {
    await mastra?.shutdown();
    await duckdb.close();
    await libsql.close();
  }
}

describe("Mastra native evaluation targets", () => {
  test("persists production agent experiment result, trace, and score", async () => {
    const directory = await mkdtemp(join(tmpdir(), "raceiq-mastra-test-"));
    try {
      await runPersistedExperiment(directory);
    } finally {
      (compareEngineerAgent as unknown as { model: unknown }).model = originalCompareEngineerModel;
      await rm(directory, { recursive: true, force: true });
    }
  });
});
