import { expect, test } from "bun:test";
import { readZip } from "@raceiq/backend-core/archive/bounded-unzip";
import { generateLapAnalysis, type GenerateLapAnalysisDeps } from "../../../../src/ai/generate-lap-analysis";
import { initServerGameAdapters } from "../../../../src/games/init";
import { diagnosticsRoutes } from "../../../../src/routes/system/diagnostics-routes";

initServerGameAdapters();

function failingDeps(error: Error): GenerateLapAnalysisDeps {
  const unused = async () => { throw new Error("unused"); };
  return {
    getLapById: async () => ({
      id: 7, lapTime: 91.2, gameId: "fm-2023", trackId: "1", telemetry: [{ DistanceTraveled: 0 }, { DistanceTraveled: 100 }],
    }) as never,
    resolveLapCorners: async () => [],
    getOrComputeLapMetrics: async () => null,
    getAnalysis: async () => null,
    saveAnalysis: async () => {},
    loadSettings: () => ({
      aiProvider: "openai-compatible", aiModel: "test-model", localEndpoint: "http://localhost:1234/v1",
      unit: "metric", temperatureUnit: "C", language: "en", aiThinkingBudget: null,
    }) as never,
    resolveTrack: () => ({ segments: [], sectors: {} }) as never,
    resolveAi: async () => ({
      feature: "analysis", provider: "openai-compatible", model: "test-model", generateText: unused, generateStructured: unused,
    }),
    getRuntimeContextLength: async () => undefined,
    runAiStructured: async () => { throw error; },
  };
}

test("exports lap analysis generation failures in diagnostic logs", async () => {
  const marker = `lap-analysis-diagnostic-${crypto.randomUUID()}`;
  const result = await generateLapAnalysis(
    7,
    { regenerate: true },
    failingDeps(new Error(marker)),
  );
  expect(result.error).toBe(marker);

  const response = await diagnosticsRoutes.request("/api/diagnostics");
  expect(response.status).toBe(200);
  const archive = await readZip(new Uint8Array(await response.arrayBuffer()));
  const logs = new TextDecoder().decode(archive["logs.txt"]);
  const line = logs.split("\n").find(
    (candidate) =>
      candidate.includes(marker) &&
      candidate.includes('"event":"llm-error"') &&
      candidate.includes('"operation":"lap-analysis"'),
  );
  expect(line).toBeDefined();
  expect(line).toMatch(/ ERROR \[raceiq\] llm-error\t/);
});
