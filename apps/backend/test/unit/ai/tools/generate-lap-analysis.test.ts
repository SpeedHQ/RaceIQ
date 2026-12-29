import { describe, expect, test } from "bun:test";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";

import {
  generateLapAnalysis,
  type GenerateLapAnalysisDeps,
} from "../../../../src/ai/generate-lap-analysis";
import { runAiStructured } from "@raceiq/assistant/ai/model-provider";
import { OpenAiProviderAdapter, resolvedAiFromAdapter } from "@raceiq/assistant/ai/provider-adapters";
import { lapEvidenceVersion } from "@raceiq/assistant/ai/lap-evidence";
import { initServerGameAdapters } from "../../../../src/games/init";

initServerGameAdapters();

const validAnalysis = JSON.stringify({
  verdict: "Recorded lap [lap]",
  pace: [],
  handling: [],
  corners: [],
  technique: [],
  setup: [],
});

const lap = {
  id: 7,
  lapTime: 91.2,
  gameId: "fm-2023" as const,
  trackId: "1",
  telemetry: [{ DistanceTraveled: 0 }, { DistanceTraveled: 100 }],
};

function makeDeps(
  options: {
    cached?: string;
    generated?: string;
    generateError?: Error;
    onSave?: (analysis: string) => void;
  } = {},
): GenerateLapAnalysisDeps & { generateCalls: number; saves: string[] } {
  let generateCalls = 0;
  const saves: string[] = [];
  let cached = options.cached
    ? {
        analysis: options.cached,
        inputTokens: 1,
        outputTokens: 2,
        costUsd: 0,
        durationMs: 3,
        model: "test-model",
        staleReason: null,
      }
    : null;
  const deps: GenerateLapAnalysisDeps & {
    generateCalls: number;
    saves: string[];
  } = {
    generateCalls,
    saves,
    getLapById: async () => lap as never,
    resolveLapCorners: async () => [],
    getOrComputeLapMetrics: async () => null,
    getAnalysis: async () => cached,
    saveAnalysis: async (_lapId, analysis) => {
      saves.push(analysis);
      options.onSave?.(analysis);
      cached = {
        analysis,
        inputTokens: 1,
        outputTokens: 2,
        costUsd: 0,
        durationMs: 3,
        model: "test-model",
        staleReason: null,
      };
    },
    loadSettings: () =>
      ({
        aiProvider: "openai-compatible",
        aiModel: "test-model",
        localEndpoint: "http://localhost:1234/v1",
        unit: "metric",
        temperatureUnit: "C",
        language: "en",
        aiThinkingBudget: null,
      }) as never,
    resolveTrack: () => ({ segments: [], sectors: {} }) as never,
    resolveAi: async () => ({
      feature: "analysis",
      provider: "openai-compatible",
      model: "test-model",
      generateText: async () => {
        throw new Error("unused");
      },
      generateStructured: async () => {
        throw new Error("unused");
      },
    }),
    getRuntimeContextLength: async () => undefined,
    runAiStructured: async () => {
      generateCalls++;
      if (options.generateError) throw options.generateError;
      return {
        analysis: options.generated ?? validAnalysis,
        usage: {
          inputTokens: 4,
          outputTokens: 5,
          costUsd: 0,
          durationMs: 6,
          model: "test-model",
        },
      };
    },
  };
  Object.defineProperty(deps, "generateCalls", { get: () => generateCalls });
  return deps;
}

describe("generateLapAnalysis", () => {
  test.each(["f1-2025", "fm-2023"] as const)("excludes source frames and attaches an uncited critical finding for %s", async gameId => {
    const deps = makeDeps({ cached: validAnalysis });
    deps.getLapById = async () => ({ ...lap, gameId, telemetry: [{ DistanceTraveled: 900, rawSampleMarker: 987654321 }] }) as never;
    deps.getOrComputeLapMetrics = async () => ({
      lapId: 7, algoVersion: 4, insightVersion: 11, computedAt: "", segmentStats: [],
      insights: [{ id: "susp-overload", category: "suspension", severity: "critical", label: "Suspension overload", detail: "Suspension overloaded", frameIndices: [0], occurrencePackets: [0] }],
    });
    deps.runAiStructured = async (_ai, { prompt }) => {
      expect(prompt).not.toContain("rawSampleMarker");
      expect(prompt).not.toContain("987654321");
      const packet = JSON.parse(prompt.split("\n").at(-1)!);
      expect(packet["alert-susp-overload"]).toMatchObject({ count: 1 });
      expect(packet["alert-susp-overload"]).not.toHaveProperty("locations");
      expect(packet).not.toHaveProperty("racingLine");
      return { analysis: validAnalysis, usage: { inputTokens: 1, outputTokens: 1, costUsd: 0, durationMs: 1, model: "test-model" } };
    };
    const stale = await generateLapAnalysis(7, { cacheOnly: true }, deps);
    expect(stale).toMatchObject({ cached: true, outdated: true, usage: { inputTokens: 1, outputTokens: 2, durationMs: 3, model: "test-model" } });
    expect(JSON.parse(stale.analysis!).verdict).toBe(JSON.parse(validAnalysis).verdict);
    expect(deps.saves).toHaveLength(0);
    const result = await generateLapAnalysis(7, {}, deps);
    expect(result.cached).toBe(false);
    expect(result).not.toHaveProperty("outdated");
    expect(JSON.parse(result.analysis!).handling).toEqual([expect.objectContaining({ assessment: "critical", detail: "Suspension overloaded" })]);
    expect(deps.saves).toHaveLength(1);
    const refreshed = await generateLapAnalysis(7, { cacheOnly: true }, deps);
    expect(refreshed.cached).toBe(true);
    expect(refreshed).not.toHaveProperty("outdated");
  });
  test("keeps grounded verdict sentences and drops only ungrounded items", async () => {
    const deps = makeDeps({ generated: JSON.stringify({
      ...JSON.parse(validAnalysis),
      verdict: "Recorded lap [7] [sic]. Right-rear hot [alert-tire-overheat-RL].",
      pace: [{ label: "Pace", value: "slow", detail: "Slow without a citation", assessment: "warning" }],
    }) });
    deps.getOrComputeLapMetrics = async () => ({
      lapId: 7, algoVersion: 4, insightVersion: 12, computedAt: "", segmentStats: [],
      insights: [{ id: "tire-overheat-RL", category: "tires", severity: "warning", label: "Tire Overheat", detail: "RL exceeded 110°C (peak 115°C)", frameIndices: [0], occurrencePackets: [0] }],
    });
    const report = JSON.parse((await generateLapAnalysis(7, {}, deps)).analysis!);
    expect(report.verdict).toBe("Recorded lap [sic]. RL exceeded 110°C (peak 115°C)");
    expect(report.pace).toEqual([]);
  });
  test("retains detector-owned temperature and inferred ABS when generated prose reverses the wheel", async () => {
    const wrong = "Right-rear reached 115°C [alert-tire-overheat-RL]";
    const deps = makeDeps({ generated: JSON.stringify({ ...JSON.parse(validAnalysis), verdict: wrong, handling: [{ label: "Right-rear", value: "115°C", detail: wrong, assessment: "warning" }] }) });
    deps.getOrComputeLapMetrics = async () => ({
      lapId: 7, algoVersion: 4, insightVersion: 12, computedAt: "", segmentStats: [], unavailableDetectors: ["tire-lockup"],
      insights: [
        { id: "tire-overheat-RL", category: "tires", severity: "warning", label: "Tire Overheat", detail: "RL exceeded 110°C (peak 115°C)", frameIndices: [0], occurrencePackets: [0] },
        { id: "driving-abs-activation", category: "driving", severity: "info", label: "Possible ABS Activation", detail: "1 possible ABS intervention inferred from wheel-speed pulsing under braking", evidenceSource: "inferred", frameIndices: [0], occurrencePackets: [0] },
      ],
    });
    const result = await generateLapAnalysis(7, {}, deps);
    expect(result.analysis).not.toBeNull();
    expect(result.analysis).not.toContain("Right-rear");
    expect(result.analysis).toContain("RL exceeded 110°C (peak 115°C)");
    expect(result.analysis).toContain("possible ABS intervention inferred");
  });
  test("reuses valid cache without generation", async () => {
    const deps = makeDeps({ cached: JSON.stringify({ ...JSON.parse(validAnalysis), evidenceVersion: lapEvidenceVersion }) });
    const result = await generateLapAnalysis(7, {}, deps);

    expect(result.cached).toBe(true);
    expect(result).not.toHaveProperty("outdated");
    expect(deps.generateCalls).toBe(0);
    const output = JSON.parse(result.analysis!);
    expect(output.setup).toEqual([]);
    expect(output.setupProvenance).toMatchObject({ gameId: "fm-2023", lapId: 7, setupVersion: null });
  });

  test("serves a different evidence version only to cache-only reads, flagged outdated", async () => {
    const deps = makeDeps({ cached: JSON.stringify({ ...JSON.parse(validAnalysis), evidenceVersion: "0:older" }) });
    const cacheOnly = await generateLapAnalysis(7, { cacheOnly: true }, deps);
    expect(cacheOnly).toMatchObject({ cached: true, outdated: true });
    expect(JSON.parse(cacheOnly.analysis!).evidenceVersion).toBe("0:older");
    expect(deps.generateCalls).toBe(0);
    const preflight = await generateLapAnalysis(7, { regenerate: true, cacheOnly: true, preflight: true }, deps);
    expect(preflight).toEqual(expect.objectContaining({ analysis: null, cached: false }));
    expect(preflight).not.toHaveProperty("outdated");
  });

  test("never serves a malformed cached row, even cache-only", async () => {
    const result = await generateLapAnalysis(7, { cacheOnly: true }, makeDeps({ cached: "{not json" }));
    expect(result.analysis).toBeNull();
    expect(result.cached).toBe(false);
    expect(result).not.toHaveProperty("outdated");
  });

  test("later-lap corner highlights use lap-relative fractions", async () => {
    const deps = makeDeps({ cached: validAnalysis });
    deps.getLapById = async () => ({
      ...lap,
      telemetry: [{ DistanceTraveled: 3520 }, { DistanceTraveled: 4520 }],
    }) as never;
    deps.resolveLapCorners = async () => [{
      index: 1, label: "T1", distanceStart: 200, distanceEnd: 300,
    }];
    const result = await generateLapAnalysis(7, { cacheOnly: true }, deps);
    expect(result.cornerFracs).toEqual([{ label: "T1", startFrac: 0.2, endFrac: 0.3 }]);
  });

  test("drops unsupported cached setup recommendations before returning them", async () => {
    const cached = JSON.stringify({
      evidenceVersion: lapEvidenceVersion,
      verdict: "Clean lap", pace: [], handling: [], corners: [], technique: [],
      setup: [{ component: "Front Anti-Roll Bar", symptom: "x", fix: "x", current: "3", target: "4", direction: "increase" }],
    });
    const result = await generateLapAnalysis(7, {}, makeDeps({ cached }));
    expect(result.cached).toBe(true);
    expect(JSON.parse(result.analysis!).setup).toEqual([]);
  });

  test("does not cache unsupported generated setup recommendations", async () => {
    const generated = JSON.stringify({
      verdict: "Recorded lap [lap]", pace: [], handling: [], corners: [], technique: [],
      setup: [{ component: "Front Anti-Roll Bar", symptom: "x", fix: "x", current: "3", target: "4", direction: "increase" }],
    });
    const deps = makeDeps({ generated });
    const result = await generateLapAnalysis(7, { regenerate: true }, deps);
    expect(result.analysis && JSON.parse(result.analysis).setup).toEqual([]);
    expect(JSON.parse(deps.saves[0]!).setup).toEqual([]);
  });


  test("validates linked AC-EVO tune recommendations against that lap's setup snapshot", async () => {
    const deps = makeDeps({
      generated: JSON.stringify({
        verdict: "Recorded lap [lap]", pace: [], handling: [], corners: [], technique: [],
        setup: [{
          component: "Front Anti-Roll Bar", symptom: "balance [setup]", fix: "Increase one click",
          current: "3 clicks", target: "3 clicks", direction: "increase",
        }],
      }),
    });
    deps.getLapById = async () => ({
      ...lap, gameId: "ac-evo", carId: "42", trackId: "7", tuneId: 9,
    } as never);
    deps.getDbTune = async () => ({
      id: 9, gameId: "ac-evo", carId: "42", trackId: "7", settings: JSON.stringify({ frontARB: 2 }),
      strengths: null, weaknesses: null, bestTracks: null, strategies: null,
    }) as never;
    deps.getGame = (() => ({
      getCarName: () => "audi_r8_lms_gt3_evo_2",
      getTrackName: () => "Test track",
    })) as never;

    const result = await generateLapAnalysis(7, { regenerate: true }, deps);
    const analysis = JSON.parse(result.analysis!);
    expect(analysis.setup).toEqual([expect.objectContaining({ current: "2 clicks", target: "3 clicks" })]);
    expect(analysis.setupProvenance).toMatchObject({
      gameId: "ac-evo", carModel: "audi_r8_lms_gt3_evo_2", trackName: "Test track", lapId: 7,
    });
  });
  test("analyses a lap whose linked setup is damaged", async () => {
    const deps = makeDeps();
    deps.getLapById = async () => ({ ...lap, gameId: "ac-evo", carId: "42", trackId: "7", tuneId: 9 } as never);
    deps.getDbTune = async () => ({ id: 9, gameId: "ac-evo", carId: "42", trackId: "7", settings: "{broken" }) as never;
    const result = await generateLapAnalysis(7, { regenerate: true }, deps);
    expect(result.error).toBeUndefined();
    expect(result.analysis).not.toBeNull();
  });

  test("returns missing lap error", async () => {
    const deps = makeDeps();
    deps.getLapById = async () => null;

    const result = await generateLapAnalysis(404, {}, deps);

    expect(result.error).toBe("Lap not found");
    expect(deps.generateCalls).toBe(0);
  });

  test("returns preflight error before regeneration for a missing lap", async () => {
    const deps = makeDeps();
    deps.getLapById = async () => null;

    const result = await generateLapAnalysis(
      404,
      { regenerate: true, cacheOnly: true },
      deps,
    );

    expect(result.error).toBe("Lap not found");
    expect(result.analysis).toBeNull();
    expect(deps.generateCalls).toBe(0);
  });

  test("returns provider setup errors before opening regeneration stream", async () => {
    const deps = makeDeps();
    deps.resolveAi = async () => {
      throw new Error("provider unavailable");
    };

    const result = await generateLapAnalysis(
      7,
      { regenerate: true, cacheOnly: true, preflight: true },
      deps,
    );

    expect(result.error).toBe("provider unavailable");
    expect(result.analysis).toBeNull();
    expect(deps.generateCalls).toBe(0);
  });
  test("uses Mastra structured output and caches canonical object", async () => {
    const deps = makeDeps();
    deps.generate = async () => {
      return { object: JSON.parse(validAnalysis) };
    };
    deps.runAiStructured = async (_ai, _input, runMastra) => {
      const response = await runMastra(undefined as never) as { object: unknown };
      return {
        analysis: JSON.stringify(response.object),
        usage: {
          inputTokens: 4,
          outputTokens: 5,
          costUsd: 0,
          durationMs: 6,
          model: "test-model",
        },
      };
    };

    const result = await generateLapAnalysis(7, { regenerate: true }, deps);

    expect(result.error).toBeUndefined();
    expect(result.cached).toBe(false);
    expect(JSON.parse(result.analysis!)).toMatchObject({ ...JSON.parse(validAnalysis), verdict: "Recorded lap" });
    expect(deps.saves).toHaveLength(1);
  });

  test.each([
    ["gpt-6-luna", "medium", "medium", null],
    ["gpt-6-luna", "xhigh", "xhigh", null],
    ["gpt-6-luna", "none", "none", null],
    ["gpt-6-luna", "none", "none", "upstream"],
    ["gpt-5.4-mini", "xhigh", "xhigh", null],
    ["gpt-4.1-mini", "medium", undefined, null],
    ["gpt-4.1-mini", "high", undefined, "sdk"],
  ] as const)("runs structured analysis with tools on %s with %s reasoning", async (model, level, reasoning, rejection) => {
    const deps = makeDeps();
    const settings = deps.loadSettings!();
    deps.loadSettings = () => ({ ...settings, aiProvider: "openai", aiModel: model, aiReasoningLevel: level, chatReasoningLevel: "low" });
    deps.resolveAi = async () => resolvedAiFromAdapter(
      new OpenAiProviderAdapter({ feature: "analysis", model, apiKey: "test-key" }),
    );
    deps.runAiStructured = runAiStructured;

    const originalFetch = globalThis.fetch;
    const requests: Array<{ url: string; body: Record<string, unknown> }> = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      requests.push({ url: String(input), body: JSON.parse(String(init?.body)) });
      if (rejection === "upstream") {
        return Response.json({ error: { message: "This model does not support reasoning effort none.", param: "reasoning.effort" } }, { status: 400 });
      }
      const output = requests.length === 1 && rejection !== "sdk"
        ? [{ type: "function_call", id: "fc_1", call_id: "call_1", name: "read_report_windows", arguments: '{"ranges":[{"start":0,"end":0.1}],"channels":["motion.speed"]}', status: "completed" }]
        : [{ type: "message", id: "msg_1", role: "assistant", status: "completed", content: [{ type: "output_text", text: validAnalysis, annotations: [] }] }];
      return Response.json({
        id: `resp_${requests.length}`,
        object: "response",
        status: "completed",
        created_at: 1,
        model,
        output,
        usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
      });
    }) as typeof fetch;

    try {
      const result = await generateLapAnalysis(7, { regenerate: true }, deps);
      for (const { url, body } of requests) {
        expect(url).toBe("https://api.openai.com/v1/responses");
        expect(body).toMatchObject({ model, store: false });
        if (reasoning) expect(body.reasoning).toMatchObject({ effort: reasoning });
        else expect(body).not.toHaveProperty("reasoning");
        expect(body).not.toHaveProperty("reasoning_effort");
      }
      expect(requests[0].body.tools).toContainEqual(expect.objectContaining({ type: "function", name: "read_report_windows" }));
      if (rejection) {
        expect(requests).toHaveLength(1);
        expect(result.error).toContain("Choose another Reasoning level in Settings and retry.");
        expect(deps.saves).toHaveLength(0);
        return;
      }
      expect(result.error).toBeUndefined();
      expect(JSON.parse(result.analysis!)).toMatchObject({ ...JSON.parse(validAnalysis), verdict: "Recorded lap" });
      expect(deps.saves).toHaveLength(1);
      expect(requests).toHaveLength(2);
      expect(requests[1].body.input).toContainEqual(expect.objectContaining({
        type: "function_call_output",
        call_id: "call_1",
        output: expect.stringContaining('"windows":'),
      }));
    } finally {
      globalThis.fetch = originalFetch;
    }
  });


  test("rejects malformed and schema-invalid output without caching", async () => {
    const malformedDeps = makeDeps({ generated: "not-json" });
    const malformed = await generateLapAnalysis(
      7,
      { regenerate: true },
      malformedDeps,
    );
    expect(malformed.error).toContain("invalid analysis structure");
    expect(malformedDeps.saves).toHaveLength(0);

    const schemaDeps = makeDeps({
      generated: JSON.stringify({ verdict: "missing required arrays" }),
    });
    const schemaInvalid = await generateLapAnalysis(
      7,
      { regenerate: true },
      schemaDeps,
    );
    expect(schemaInvalid.error).toContain("invalid analysis structure");
    expect(schemaDeps.saves).toHaveLength(0);
  });

  test("adds the runtime context length to an invalid-output error only when it is known", async () => {
    const message = "Model produced invalid analysis structure. Not cached. Try again or switch model.";
    const deps = makeDeps({ generated: "not-json" });
    deps.getRuntimeContextLength = async () => 4096;
    const known = await generateLapAnalysis(7, { regenerate: true }, deps);
    expect(known.error).toBe(`${message} Runtime context: ${(4096).toLocaleString()} tokens.`);

    deps.getRuntimeContextLength = async () => {
      throw new Error("endpoint offline");
    };
    const unknown = await generateLapAnalysis(7, { regenerate: true }, deps);
    expect(unknown.error).toBe(message);
  });

  test("uses track sector times when available and still reports without them", async () => {
    let prompt = "";
    const deps = makeDeps();
    deps.getGame = (() => ({ nativeSectors: false })) as never;
    deps.resolveTrack = () => ({ segments: [], sectors: { s1End: 0.3, s2End: 0.6 } }) as never;
    deps.computeLapSectors = () => [30, 31, 32];
    deps.runAiStructured = async (_ai, input) => {
      prompt = input.prompt;
      return { analysis: validAnalysis, usage: { inputTokens: 1, outputTokens: 1, costUsd: 0, durationMs: 1, model: "test-model" } };
    };
    await generateLapAnalysis(7, { regenerate: true }, deps);
    expect(JSON.parse(prompt.split("\n").at(-1)!)).toMatchObject({
      "sector-1": { seconds: 30, startFraction: 0 },
      "sector-2": { seconds: 31, startFraction: 0.3 },
      "sector-3": { seconds: 32, startFraction: 0.6 },
    });

    deps.computeLapSectors = () => {
      throw new Error("bad geometry");
    };
    const result = await generateLapAnalysis(7, { regenerate: true }, deps);
    expect(result.error).toBeUndefined();
    expect(result.analysis).not.toBeNull();
    expect(JSON.parse(prompt.split("\n").at(-1)!)).not.toHaveProperty("sector-1");
  });

  test("records provider token counts reported under prompt and completion names", async () => {
    const deps = makeDeps();
    deps.runAiStructured = async () => ({
      analysis: validAnalysis,
      usage: { promptTokens: 11, completionTokens: 12, costUsd: 0.25, durationMs: 13 },
    }) as never;
    const result = await generateLapAnalysis(7, { regenerate: true }, deps);
    expect(result.usage).toEqual({ inputTokens: 11, outputTokens: 12, costUsd: 0.25, durationMs: 13, model: "test-model" });
  });

  test("serves a report from before lap re-detection only to cache-only reads, with the reason", async () => {
    const analysis = JSON.stringify({ ...JSON.parse(validAnalysis), evidenceVersion: lapEvidenceVersion });
    const deps = makeDeps();
    deps.getAnalysis = async () => ({
      analysis, inputTokens: 1, outputTokens: 2, costUsd: 0, durationMs: 3, model: "test-model", staleReason: "lap-redetected",
    });
    const cacheOnly = await generateLapAnalysis(7, { cacheOnly: true }, deps);
    expect(cacheOnly).toMatchObject({ cached: true, outdated: true, staleReason: "lap-redetected" });
    expect(deps.generateCalls).toBe(0);
    const refreshed = await generateLapAnalysis(7, {}, deps);
    expect(refreshed.cached).toBe(false);
    expect(deps.generateCalls).toBe(1);
  });

  test.each([
    { name: "another car", tune: { gameId: "ac-evo", carId: "43", trackId: "7" } },
    { name: "another track", tune: { gameId: "ac-evo", carId: "42", trackId: "8" } },
  ])("ignores a linked tune for $name", async ({ tune }) => {
    let prompt = "";
    const deps = makeDeps();
    deps.getLapById = async () => ({ ...lap, gameId: "ac-evo", carId: "42", trackId: "7", tuneId: 9 }) as never;
    deps.getDbTune = async () => ({ id: 9, ...tune, settings: JSON.stringify({ frontARB: 2 }) }) as never;
    deps.getGame = (() => ({ getCarName: () => "Test car", getTrackName: () => "Test track" })) as never;
    deps.runAiStructured = async (_ai, input) => {
      prompt = input.prompt;
      return { analysis: validAnalysis, usage: { inputTokens: 1, outputTokens: 1, costUsd: 0, durationMs: 1, model: "test-model" } };
    };
    const result = await generateLapAnalysis(7, { regenerate: true }, deps);
    expect(result.hasTune).toBe(true);
    expect(JSON.parse(prompt.split("\n").at(-1)!)).not.toHaveProperty("setup");
  });

  test("explicit regeneration bypasses valid cache", async () => {
    const deps = makeDeps({
      cached: validAnalysis,
      generated: JSON.stringify({
        verdict: "Regenerated [lap]",
        pace: [],
        handling: [],
        corners: [],
        technique: [],
        setup: [],
      }),
    });

    const result = await generateLapAnalysis(7, { regenerate: true }, deps);

    expect(result.cached).toBe(false);
    expect(JSON.parse(result.analysis!).verdict).toBe("Regenerated");
    expect(deps.generateCalls).toBe(1);
    expect(deps.saves).toHaveLength(1);
  });

  test("failed regeneration leaves prior valid cache untouched", async () => {
    const deps = makeDeps({
      cached: validAnalysis,
      generateError: new Error("provider unavailable"),
    });

    const result = await generateLapAnalysis(7, { regenerate: true }, deps);

    expect(result.error).toBe("provider unavailable");
    expect(deps.saves).toHaveLength(0);
    expect((await deps.getAnalysis!(7))?.analysis).toBe(validAnalysis);
  });

  test("returns upstream provider detail instead of generic bad request", async () => {
    const providerError = Object.assign(new Error("Bad Request"), {
      statusCode: 400,
      responseBody: JSON.stringify({
        error: {
          code: 400,
          message: "request exceeds available context size",
          status: "INVALID_ARGUMENT",
        },
      }),
    });

    const result = await generateLapAnalysis(
      7,
      { regenerate: true },
      makeDeps({ generateError: providerError }),
    );

    expect(result.error).toBe(
      "Bad Request: request exceeds available context size",
    );
  });
});

test("uses every native sector in iRacing analysis context", async () => {
  let prompt = "";
  const times = [10, 11, 12, 13, 14, 15];
  const sectorStarts = [0, 0.17, 0.34, 0.51, 0.68, 0.84];
  const deps = Object.assign(makeDeps(), {
    getLapById: async () =>
      ({
        ...lap,
        gameId: "iracing",
        telemetry: Array.from({ length: 60 }, (_, index) => ({
          DistanceTraveled: index * 10,
          CurrentLap: index / 2,
          iracing: {
            lapDistancePct: index / 59,
            sectorStarts: [0, 0.34, 0.67],
          },
        })),
      }) as never,
    getGame: () => ({
      nativeSectors: true,
      getNativeSectorLayout: (packet: TelemetryPacket) => packet.iracing,
    }),
    computeNativeSectorTimeline: () => ({
      sectorCount: 6,
      times,
      boundaryIndices: [10, 20, 30, 40, 50],
      sectorStarts,
    }),
    resolveTrack: () => ({ segments: [], sectors: {} }),
    runAiStructured: async (_ai: unknown, input: { prompt: string }) => {
      prompt = input.prompt;
      return { analysis: validAnalysis, usage: { inputTokens: 1, outputTokens: 1, costUsd: 0, durationMs: 1, model: "test-model" } };
    },
  });

  await generateLapAnalysis(7, { regenerate: true }, deps);

  const facts = JSON.parse(prompt.split("\n").at(-1)!);
  times.forEach((seconds, index) => {
    expect(facts[`sector-${index + 1}`]).toEqual({ seconds, startFraction: sectorStarts[index] });
  });
});
