import { describe, expect, test } from "bun:test";
import { buildModelRecommendation, renderModelRecommendationMarkdown } from "../../../../scripts/quality/model-eval-recommendation";
import type { ModelRecommendationReport, ModelRecommendationSummary } from "../../../../scripts/quality/model-eval-recommendation";

const EXPERIMENT_SET = "set-1";
const MODEL = "local/model";
const analystOutput = { verdict: "Solid lap.", pace: [], handling: [], corners: [], technique: [], setup: [] };
const compareOutput = {
  verdict: "Lap A brakes later.",
  segments: [{ name: "Paddock Hill", throttle: "Earlier.", brake: "Later.", steering: "Same.", action: "Brake 10m later.", severity: "minor" }],
  coaching: [],
};
type ScoreRow = { datasetItemId: string; scorerId: string; score: number; reason?: string };
type CandidateCase = { caseId?: string; correctness: number };

function fakeMastra(cases: { analyst: CandidateCase; compare: CandidateCase }) {
  const candidate = (experimentId: string, resultId: string, itemId: string, output: unknown, { caseId }: CandidateCase) => ({
    experiment: { id: experimentId, status: "completed", metadata: { modelId: MODEL, sourceVersion: "sha", promptFingerprint: "fp" } },
    result: { id: resultId, itemId, metadata: { ...(caseId === undefined ? {} : { caseId }), repeat: 1 }, groundTruth: { truth: {} }, output, startedAt: "2026-01-01T00:00:00.000Z", completedAt: "2026-01-01T00:00:01.000Z" },
    scores: [
      { datasetItemId: itemId, scorerId: "output-shape", score: 1 },
      { datasetItemId: itemId, scorerId: "check-no-tool-errors", score: 1 },
    ] satisfies ScoreRow[],
  });
  const analyst = candidate("exp-analyst", "res-analyst", "item-analyst", analystOutput, cases.analyst);
  const compare = candidate("exp-compare", "res-compare", "item-compare", compareOutput, cases.compare);
  const dataset = (run: { experiment: unknown; result: unknown }) => ({
    listExperiments: async () => ({ experiments: [run.experiment] }),
    listExperimentResults: async () => ({ results: [run.result] }),
  });
  const correctnessResults = [analyst, compare].map((run) => ({ id: `corr-${run.result.id}`, itemId: `corr-item-${run.result.id}`, metadata: { candidateExperimentId: run.experiment.id, candidateResultId: run.result.id } }));
  const scoresByRun: Record<string, ScoreRow[]> = {
    [analyst.experiment.id]: analyst.scores,
    [compare.experiment.id]: compare.scores,
    "exp-correctness": [
      { datasetItemId: "corr-item-res-analyst", scorerId: "telemetry-correctness", score: cases.analyst.correctness, reason: "judge" },
      { datasetItemId: "corr-item-res-compare", scorerId: "telemetry-correctness", score: cases.compare.correctness, reason: "judge" },
    ],
  };
  const datasets: Record<string, unknown> = {
    "raceiq-model-eval-lap-analyst": dataset(analyst),
    "raceiq-model-eval-compare-engineer": dataset(compare),
    [`raceiq-model-eval-correctness-${EXPERIMENT_SET}`]: {
      listExperiments: async () => ({ experiments: [{ id: "exp-correctness" }] }),
      listExperimentResults: async () => ({ results: correctnessResults }),
    },
  };
  return {
    datasets: { get: async ({ id }: { id: string }) => datasets[id] },
    getStorage: async () => ({ getStore: async () => ({ listScoresByRunId: async ({ runId }: { runId: string }) => ({ scores: scoresByRun[runId] ?? [] }) }) }),
  } as never;
}

describe("buildModelRecommendation", () => {
  test("joins correctness scores by scorer id and recommends a passing model", async () => {
    const report = await buildModelRecommendation(fakeMastra({ analyst: { caseId: "lap", correctness: 1 }, compare: { caseId: "compare", correctness: 0.9 } }), EXPERIMENT_SET, 2);
    const [summary] = report.summaries;
    expect(summary.failedGates).toEqual([]);
    expect(summary.eligible).toBe(true);
    expect(summary.correctnessScore).toBeCloseTo(0.95);
    expect(summary.analystScore).toBe(1);
    expect(report.recommendationIds).toEqual([MODEL]);
  });

  test("rejects a model whose correctness is below 0.80", async () => {
    const report = await buildModelRecommendation(fakeMastra({ analyst: { caseId: "lap", correctness: 0.5 }, compare: { caseId: "compare", correctness: 0.5 } }), EXPERIMENT_SET, 2);
    const [summary] = report.summaries;
    expect(summary.eligible).toBe(false);
    expect(summary.failedGates).toContain("telemetry correctness >= 0.80");
    expect(report.recommendationIds).toEqual([]);
  });

  test("records a result without caseId as a failure", async () => {
    const report = await buildModelRecommendation(fakeMastra({ analyst: { correctness: 1 }, compare: { caseId: "compare", correctness: 1 } }), EXPERIMENT_SET, 2);
    expect(report.failures).toContainEqual(expect.objectContaining({ modelId: MODEL, stage: "result", message: "missing caseId/repeat" }));
    expect(report.summaries[0].eligible).toBe(false);
  });
});

describe("renderModelRecommendationMarkdown", () => {
  test("renders token and throughput metrics in ranked table", () => {
    const summary: ModelRecommendationSummary = {
      modelId: "model", eligible: true, failedGates: [], overallScore: 0.9,
      analystScore: 0.9, compareScore: 0.9, correctnessScore: 1, passRate: 1, validOutputRate: 1,
      meanLatencyMs: 1200, meanInputTokens: 100, meanOutputTokens: 40, meanReasoningTokens: 20,
      meanTotalTokens: 160, meanTokensPerSecond: 50, scorerStats: [],
    };
    const report = {
      schemaVersion: 2, experimentSetId: "set", createdAt: new Date().toISOString(), sourceVersion: "sha",
      datasets: [], experiments: [], summaries: [summary], ranking: ["model"], recommendationIds: ["model"],
      evidence: [], failures: [], comparisons: [],
    } satisfies ModelRecommendationReport;
    const markdown = renderModelRecommendationMarkdown(report);
    expect(markdown).toContain("Input tok | Output tok | Reasoning tok | Total tok | tok/s");
    expect(markdown).toContain("| 1 | model | yes | 0.900 | 0.900 | 0.900 | 1.000 | 100.0% | 1200 ms | 100.0 | 40.0 | 20.0 | 160.0 | 50.0 |");
  });
});
