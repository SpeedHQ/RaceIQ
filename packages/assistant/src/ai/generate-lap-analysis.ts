import { cornerInputSummary } from "./driver-inputs";
import { bindLapScope } from "@raceiq/assistant/mastra/tools/lap-scope";
import { bindReportLap } from "../mastra/tools/lap-evidence";
import { buildLapAnalysisRunOptions } from "./analysis-agent-options";
import { tryGetServerGame } from "@raceiq/game-sdk/games/registry";
import { setupContextForLap, type LinkedLapTuneSetup } from "@raceiq/assistant/ai/lap-setup-context";
import { getLapById } from "@raceiq/backend-core/db/lap-read-queries";
import type { ResolveLapCorners } from "@raceiq/assistant/mastra/tools/corner-metrics";
import { getAnalysis, saveAnalysis } from "@raceiq/db/analysis-queries";
import type { AnalysisStaleReason } from "@raceiq/shared/racing/laps/lap-reprocess";
import { getTuneById as getDbTune } from "@raceiq/db/tune-queries";
import { getOrComputeLapMetrics } from "@raceiq/backend-core/lap-analysis/metrics-store";
import { loadSettings } from "@raceiq/runtime-config/settings";
import type { PromptSectors } from "./analyst-prompt";
import { attachMeasuredFindings, buildLapEvidence, hasGroundedReferences, isCurrentLapReport, lapEvidencePrompt, lapEvidenceVersion, stripCitations } from "./lap-evidence";
import { resolveTrack } from "@raceiq/backend-core/tracks/info";
import { computeNativeSectorTimeline, computeLapSectors } from "@raceiq/telemetry-core/processor/sectors";
import { getGame } from "@raceiq/shared/games/registry";
import { getAnalystJsonSchema, sanitizeAnalystOutput } from "@raceiq/game-sdk/ai/schemas";
import { formatClientAiErrorMessage, toClientAiError } from "@raceiq/assistant/ai/provider-error";
import { resolveAi } from "@raceiq/assistant/ai/ai-runtime";
import { runAiStructured } from "@raceiq/assistant/ai/model-provider";
import { getOpenAiCompatibleModelsDetailed } from "@raceiq/assistant/ai/providers";
import type { AiResult, StructuredRequest, ResolvedAi } from "@raceiq/assistant/ai/ai-types";
import { logLlmEvent } from "@raceiq/assistant/ai/diagnostic-logging";
import { getResolvedAiInternals } from "@raceiq/assistant/ai/resolved-ai-internals";

export interface AnalysisUsage {
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  durationMs: number;
  model: string;
}
export interface CornerFraction {
  label: string;
  startFrac: number;
  endFrac: number;
}
export interface LapAnalysisResult {
  analysis: string | null;
  cached: boolean;
  outdated?: boolean;
  staleReason?: AnalysisStaleReason;
  usage?: AnalysisUsage;
  cornerFracs: CornerFraction[];
  hasTune: boolean;
  error?: string;
}

type AgentGenerate = (
  prompt: string,
  options: Record<string, unknown>,
) => Promise<unknown>;
export interface GenerateLapAnalysisDeps {
  getLapById?: typeof getLapById;
  resolveLapCorners?: ResolveLapCorners;
  getAnalysis?: typeof getAnalysis;
  saveAnalysis?: typeof saveAnalysis;
  getDbTune?: typeof getDbTune;
  computeLapSectors?: typeof computeLapSectors;
  computeNativeSectorTimeline?: typeof computeNativeSectorTimeline;
  getGame?: typeof getGame;
  loadSettings?: typeof loadSettings;
  getOrComputeLapMetrics?: typeof getOrComputeLapMetrics;
  resolveTrack?: typeof resolveTrack;
  resolveAi?: typeof resolveAi;
  getRuntimeContextLength?: (endpoint: string, model: string) => Promise<number | undefined>;
  runAiStructured?: typeof runAiStructured;
  generate?: AgentGenerate;
}

/** Per-request adapter, injected only by the direct lap-analysis HTTP action. */
export type AlternateLapAnalysis = {
  provider: string;
  model: string;
  generate(input: StructuredRequest<object>): Promise<AiResult>;
};

const invalidAnalysisError =
  "Model produced invalid analysis structure. Not cached. Try again or switch model.";


async function getRuntimeContextLength(endpoint: string, model: string): Promise<number | undefined> {
  const result = await getOpenAiCompatibleModelsDetailed(endpoint);
  return result.models.find((candidate) => candidate.id === model)?.contextLength;
}

export function createGenerateLapAnalysis(resolveLapCorners: ResolveLapCorners, generateDefault: AgentGenerate, streamSubscription: AgentGenerate) {
return async function generateLapAnalysis(
  lapId: number,
  options: {
    regenerate?: boolean;
    cacheOnly?: boolean;
    preflight?: boolean;
    alternate?: AlternateLapAnalysis;
  } = {},
  deps: GenerateLapAnalysisDeps = {},
): Promise<LapAnalysisResult> {
  const findLap = deps.getLapById ?? getLapById;
  const findCorners = deps.resolveLapCorners ?? resolveLapCorners;
  const readAnalysis = deps.getAnalysis ?? getAnalysis;
  const writeAnalysis = deps.saveAnalysis ?? saveAnalysis;
  const lap = await findLap(lapId);
  if (!lap)
    return {
      analysis: null,
      cached: false,
      cornerFracs: [],
      hasTune: false,
      error: "Lap not found",
    };
  if (lap.telemetry.length === 0)
    return {
      analysis: null,
      cached: false,
      cornerFracs: [],
      hasTune: false,
      error: "No telemetry data",
    };
  let linkedTune: LinkedLapTuneSetup | undefined;
  if (lap.tuneId) {
    const dbTune = await (deps.getDbTune ?? getDbTune)(lap.tuneId);
    if (dbTune && dbTune.gameId === lap.gameId && dbTune.carId === lap.carId &&
      (dbTune.trackId == null || dbTune.trackId === lap.trackId)) {
      linkedTune = {
        id: dbTune.id,
        gameId: dbTune.gameId,
        carId: dbTune.carId,
        trackId: dbTune.trackId,
        settings: JSON.parse(dbTune.settings),
      };
    }
  }
  const setupContext = setupContextForLap(lap, deps.getGame ?? getGame, linkedTune);

  const trackIdentity = lap.trackId;
  const corners = await findCorners(trackIdentity, lap.gameId, lap.telemetry);
  const totalDist =
    lap.telemetry.length > 1
      ? lap.telemetry[lap.telemetry.length - 1].DistanceTraveled -
        lap.telemetry[0].DistanceTraveled
      : 1;
  const cornerFracs = corners.map((corner) => ({
    label: corner.label,
    startFrac: Math.max(0, corner.distanceStart / totalDist),
    endFrac: Math.min(1, corner.distanceEnd / totalDist),
  }));
  const hasTune = !!lap.tuneId || (lap.gameId === "f1-2025" && !!lap.carSetup);

  if (!options.regenerate) {
    const cached = await readAnalysis(lapId);
    const cachedAnalysis = sanitizeAnalystOutput(cached?.analysis, setupContext, { requireMatchingProvenance: true });
    const staleReason = cached?.staleReason ?? undefined;
    const current = cachedAnalysis.success && !staleReason && isCurrentLapReport(cachedAnalysis.data);
    if (cached && cachedAnalysis.success && (current || options.cacheOnly)) {
      return {
        analysis: JSON.stringify(cachedAnalysis.data),
        cached: true,
        ...(current ? {} : { outdated: true, ...(staleReason ? { staleReason } : {}) }),
        usage: {
          inputTokens: cached.inputTokens,
          outputTokens: cached.outputTokens,
          costUsd: cached.costUsd,
          durationMs: cached.durationMs,
          model: cached.model,
        },
        cornerFracs,
        hasTune,
      };
    }
    if (options.cacheOnly && !options.preflight)
      return { analysis: null, cached: false, cornerFracs, hasTune };
  }

  const settings = (deps.loadSettings ?? loadSettings)();
  let sectors: PromptSectors | undefined;
  const track = (deps.resolveTrack ?? resolveTrack)(
    lap.gameId,
    trackIdentity,
  );
  try {
    const game = lap.gameId ? (deps.getGame ?? getGame)(lap.gameId) : undefined;
    if (game?.nativeSectors && game.getNativeSectorLayout) {
      const timeline = (
        deps.computeNativeSectorTimeline ?? computeNativeSectorTimeline
      )(lap.telemetry, lap.lapTime, game.getNativeSectorLayout);
      if (timeline && timeline.times.length >= 2) {
        sectors = {
          times: timeline.times,
          sectorStarts: timeline.sectorStarts,
        };
      }
    } else if (
      track.sectors.s1End &&
      track.sectors.s2End &&
      lap.gameId &&
      trackIdentity != null
    ) {
      const times = await (deps.computeLapSectors ?? computeLapSectors)(
        trackIdentity,
        lap.telemetry,
        lap.lapTime,
        { sectors: track.sectors, policy: tryGetServerGame(lap.gameId)?.lapPolicy },
      );
      if (times && times.length >= 3) {
        sectors = {
          times,
          sectorStarts: [0, track.sectors.s1End, track.sectors.s2End],
        };
      }
    }
  } catch {
    // Sector times are optional context.
  }


  const alternate = options.alternate;
  let ai: ResolvedAi | undefined;
  try {
    if (!alternate) ai = await (deps.resolveAi ?? resolveAi)("analysis", settings);
  } catch (err) {
    const error = formatClientAiErrorMessage(toClientAiError(err));
    logLlmEvent("llm-error", {
      provider: settings.aiProvider || "unconfigured",
      model: settings.aiModel || "unconfigured",
      operation: "lap-analysis.resolve",
      request: { lapId },
      error: err,
    });
    return {
      analysis: null,
      cached: false,
      cornerFracs,
      hasTune,
      error,
    };
  }

  if (options.preflight) {
    return { analysis: null, cached: false, cornerFracs, hasTune };
  }
  const metrics = await (deps.getOrComputeLapMetrics ?? getOrComputeLapMetrics)(lapId);
  const evidence = buildLapEvidence(lap, setupContext, metrics, sectors);
  evidence.facts.driverInputs = cornerInputSummary(lap.telemetry, corners).trim();
  const prompt = lapEvidencePrompt(evidence, settings.unit, settings.temperatureUnit, settings.language);
  const model = alternate?.model ?? ai?.model ?? "unconfigured";
  const startedAt = Date.now();
  try {
    const schema = getAnalystJsonSchema();
    const input: StructuredRequest<object> = {
      prompt,
      schema,
      schemaName: "analyst_output",
      maxOutputTokens: 8192,
      temperature: 0,
    };
    const diagnostic = {
      provider: alternate?.provider ?? ai?.provider ?? "unconfigured",
      model,
      operation: "lap-analysis",
      // Never persist outbound Codex telemetry in diagnostic logs.
      request: alternate ? { lapId } : { lapId, ...input },
    };
    // The Codex operation is deliberately not registered as a shared provider:
    // tools, chat, comparison and background jobs cannot select it.
    const generateWithDefaultProvider = async (resolved: ResolvedAi | undefined) => {
      if (!resolved) throw new Error("No lap analysis provider available.");
      logLlmEvent("llm-request", diagnostic);
      const generationOptions = buildLapAnalysisRunOptions({
        provider: resolved.provider,
        model,
        reasoningLevel: settings.aiReasoningLevel,
        thinkingBudget: settings.aiThinkingBudget,
        structuringModel: getResolvedAiInternals(resolved)?.model,
      });
      const generate =
        deps.generate ??
        (resolved.provider === "chatgpt-subscription" ? streamSubscription : generateDefault);
      const runStructured = deps.runAiStructured ?? runAiStructured;
      return runStructured(resolved, input, (requestContext) =>
        generate(prompt, { ...generationOptions, requestContext: bindReportLap(bindLapScope(requestContext, [lapId], lap.gameId), lap, metrics?.insights ?? []) }));
    };
    const result = alternate ? await alternate.generate(input) : await generateWithDefaultProvider(ai);
    const parsed = sanitizeAnalystOutput(result.analysis, setupContext);
    const report = parsed.success ? attachMeasuredFindings(parsed.data, evidence, lapId) : null;
    if (!report || !hasGroundedReferences(report, evidence)) {
      let error = invalidAnalysisError;
      if (ai?.provider === "openai-compatible") {
        try {
          const contextLength = await (
            deps.getRuntimeContextLength ?? getRuntimeContextLength
          )(settings.localEndpoint, model);
          if (contextLength) {
            error += ` Runtime context: ${contextLength.toLocaleString()} tokens.`;
          }
        } catch {
          // Context discovery is diagnostic only.
        }
      }
      if (!alternate) logLlmEvent("llm-error", {
        ...diagnostic,
        response: result,
        error: new Error(error),
      });
      return {
        analysis: null,
        cached: false,
        cornerFracs,
        hasTune,
        error,
      };
    }
    const text = JSON.stringify({ ...stripCitations(report, evidence), evidenceVersion: lapEvidenceVersion });

    const rawUsage = (result.usage ?? {}) as Record<string, unknown>;
    const numberFor = (...keys: string[]) =>
      keys
        .map((key) => rawUsage[key])
        .find((value): value is number => typeof value === "number") ?? 0;
    const usage: AnalysisUsage = {
      inputTokens: numberFor("inputTokens", "promptTokens"),
      outputTokens: numberFor("outputTokens", "completionTokens"),
      costUsd: numberFor("costUsd"),
      durationMs: numberFor("durationMs") || Date.now() - startedAt,
      model,
    };
    await writeAnalysis(lapId, text, usage);
    if (!alternate) logLlmEvent("llm-response", { ...diagnostic, response: result });
    return { analysis: text, cached: false, usage, cornerFracs, hasTune };
  } catch (err) {
    if (!alternate) logLlmEvent("llm-error", {
      provider: ai?.provider ?? "unconfigured",
      model,
      operation: "lap-analysis",
      request: { lapId, prompt },
      error: err,
    });
    return {
      analysis: null,
      cached: false,
      cornerFracs,
      hasTune,
      error: formatClientAiErrorMessage(toClientAiError(err)),
    };
  }
}
}
