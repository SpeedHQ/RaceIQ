import { cornerInputSummary } from "./driver-inputs";
import { bindLapScope } from "@raceiq/assistant/mastra/tools/lap-scope";
import { bindReportLap } from "../mastra/tools/lap-evidence";
import { buildLapAnalysisRunOptions } from "./analysis-agent-options";
import { tryGetServerGame } from "@raceiq/game-sdk/games/registry";
import { setupContextForLap, type LinkedLapTuneSetup } from "@raceiq/assistant/ai/lap-setup-context";
import { getLapById, type LapWithTelemetry } from "@raceiq/backend-core/db/lap-read-queries";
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
import type { TrackSectors } from "@raceiq/shared/racing/tracks/sectors";
import { getAnalystJsonSchema, sanitizeAnalystOutput, type SetupValidationContext } from "@raceiq/game-sdk/ai/schemas";
import { formatClientAiErrorMessage, toClientAiError } from "@raceiq/assistant/ai/provider-error";
import { resolveAi } from "@raceiq/assistant/ai/ai-runtime";
import { runAiStructured } from "@raceiq/assistant/ai/model-provider";
import { getOpenAiCompatibleModelsDetailed } from "@raceiq/assistant/ai/providers";
import type { StructuredRequest, ResolvedAi } from "@raceiq/assistant/ai/ai-types";
import { logLlmEvent } from "@raceiq/assistant/ai/diagnostic-logging";
import { getResolvedAiInternals } from "@raceiq/assistant/ai/resolved-ai-internals";

interface AnalysisUsage {
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  durationMs: number;
  model: string;
}
interface CornerFraction {
  label: string;
  startFrac: number;
  endFrac: number;
}
// fallow-ignore-next-line unused-type -- declaration emit names this type in the inferred type of generateLapAnalysis in the backend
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

type StoredAnalysis = AnalysisUsage & { analysis: string; staleReason: AnalysisStaleReason | null };
type StoredReport = Pick<LapAnalysisResult, "analysis" | "cached" | "outdated" | "staleReason" | "usage">;

const invalidAnalysisError =
  "Model produced invalid analysis structure. Not cached. Try again or switch model.";


async function getRuntimeContextLength(endpoint: string, model: string): Promise<number | undefined> {
  const result = await getOpenAiCompatibleModelsDetailed(endpoint);
  return result.models.find((candidate) => candidate.id === model)?.contextLength;
}

function failedAnalysis(error: string, cornerFracs: CornerFraction[] = [], hasTune = false): LapAnalysisResult {
  return { analysis: null, cached: false, cornerFracs, hasTune, error };
}

async function readLinkedTune(lap: LapWithTelemetry, tuneId: number, readTune: typeof getDbTune): Promise<LinkedLapTuneSetup | undefined> {
  const tune = await readTune(tuneId);
  if (!tune || tune.gameId !== lap.gameId || tune.carId !== lap.carId) return undefined;
  if (tune.trackId != null && tune.trackId !== lap.trackId) return undefined;
  let settings: unknown;
  try {
    settings = JSON.parse(tune.settings);
  } catch {
    settings = undefined;
  }
  return {
    id: tune.id,
    gameId: tune.gameId,
    carId: tune.carId,
    trackId: tune.trackId,
    settings,
  };
}

function usableStoredReport(
  stored: StoredAnalysis,
  setupContext: SetupValidationContext,
  allowOutdated: boolean | undefined,
): StoredReport | null {
  const report = sanitizeAnalystOutput(stored.analysis, setupContext, { requireMatchingProvenance: true });
  if (!report.success) return null;
  const staleReason = stored.staleReason ?? undefined;
  const current = !staleReason && isCurrentLapReport(report.data);
  if (!current && !allowOutdated) return null;
  return {
    analysis: JSON.stringify(report.data),
    cached: true,
    ...(current ? {} : { outdated: true, ...(staleReason ? { staleReason } : {}) }),
    usage: {
      inputTokens: stored.inputTokens,
      outputTokens: stored.outputTokens,
      costUsd: stored.costUsd,
      durationMs: stored.durationMs,
      model: stored.model,
    },
  };
}

function nativePromptSectors(
  lap: LapWithTelemetry,
  getSectorLayout: Parameters<typeof computeNativeSectorTimeline>[2],
  deps: GenerateLapAnalysisDeps,
): PromptSectors | undefined {
  const timeline = (
    deps.computeNativeSectorTimeline ?? computeNativeSectorTimeline
  )(lap.telemetry, lap.lapTime, getSectorLayout);
  if (!timeline || timeline.times.length < 2) return undefined;
  return { times: timeline.times, sectorStarts: timeline.sectorStarts };
}

async function trackPromptSectors(
  lap: LapWithTelemetry,
  sectors: TrackSectors,
  deps: GenerateLapAnalysisDeps,
): Promise<PromptSectors | undefined> {
  const { s1End, s2End } = sectors;
  if (!s1End || !s2End || !lap.gameId || lap.trackId == null) return undefined;
  const times = await (deps.computeLapSectors ?? computeLapSectors)(
    lap.trackId,
    lap.gameId,
    lap.telemetry,
    lap.lapTime,
    { sectors, policy: tryGetServerGame(lap.gameId)?.lapPolicy },
  );
  if (!times || times.length < 3) return undefined;
  return { times, sectorStarts: [0, s1End, s2End] };
}

async function findPromptSectors(
  lap: LapWithTelemetry,
  track: { sectors: TrackSectors },
  deps: GenerateLapAnalysisDeps,
): Promise<PromptSectors | undefined> {
  try {
    const game = lap.gameId ? (deps.getGame ?? getGame)(lap.gameId) : undefined;
    if (game?.nativeSectors && game.getNativeSectorLayout) {
      return nativePromptSectors(lap, game.getNativeSectorLayout, deps);
    }
    return await trackPromptSectors(lap, track.sectors, deps);
  } catch {
    // Sector times are optional context.
    return undefined;
  }
}

async function describeInvalidAnalysis(ai: ResolvedAi, endpoint: string, deps: GenerateLapAnalysisDeps): Promise<string> {
  if (ai.provider !== "openai-compatible") return invalidAnalysisError;
  try {
    const contextLength = await (
      deps.getRuntimeContextLength ?? getRuntimeContextLength
    )(endpoint, ai.model);
    if (contextLength) return `${invalidAnalysisError} Runtime context: ${contextLength.toLocaleString()} tokens.`;
  } catch {
    // Context discovery is diagnostic only.
  }
  return invalidAnalysisError;
}

function toAnalysisUsage(rawUsage: Record<string, unknown>, model: string, startedAt: number): AnalysisUsage {
  const numberFor = (...keys: string[]) =>
    keys
      .map((key) => rawUsage[key])
      .find((value): value is number => typeof value === "number") ?? 0;
  return {
    inputTokens: numberFor("inputTokens", "promptTokens"),
    outputTokens: numberFor("outputTokens", "completionTokens"),
    costUsd: numberFor("costUsd"),
    durationMs: numberFor("durationMs") || Date.now() - startedAt,
    model,
  };
}

export function createGenerateLapAnalysis(resolveLapCorners: ResolveLapCorners, generateDefault: AgentGenerate, streamSubscription: AgentGenerate) {
return async function generateLapAnalysis(
  lapId: number,
  options: {
    regenerate?: boolean;
    cacheOnly?: boolean;
    preflight?: boolean;
  } = {},
  deps: GenerateLapAnalysisDeps = {},
): Promise<LapAnalysisResult> {
  const findLap = deps.getLapById ?? getLapById;
  const findCorners = deps.resolveLapCorners ?? resolveLapCorners;
  const readAnalysis = deps.getAnalysis ?? getAnalysis;
  const writeAnalysis = deps.saveAnalysis ?? saveAnalysis;
  const lap = await findLap(lapId);
  if (!lap) return failedAnalysis("Lap not found");
  if (lap.telemetry.length === 0) return failedAnalysis("No telemetry data");
  const linkedTune = lap.tuneId
    ? await readLinkedTune(lap, lap.tuneId, deps.getDbTune ?? getDbTune)
    : undefined;
  const setupContext = setupContextForLap(lap, deps.getGame ?? getGame, linkedTune);

  const corners = await findCorners(lap.trackId, lap.gameId, lap.telemetry);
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
    const stored = await readAnalysis(lapId);
    const report = stored && usableStoredReport(stored, setupContext, options.cacheOnly);
    if (report) return { ...report, cornerFracs, hasTune };
    if (options.cacheOnly && !options.preflight)
      return { analysis: null, cached: false, cornerFracs, hasTune };
  }

  const settings = (deps.loadSettings ?? loadSettings)();
  const track = (deps.resolveTrack ?? resolveTrack)(lap.gameId, lap.trackId);
  const sectors = await findPromptSectors(lap, track, deps);

  let ai: ResolvedAi;
  try {
    ai = await (deps.resolveAi ?? resolveAi)("analysis", settings);
  } catch (err) {
    const error = formatClientAiErrorMessage(toClientAiError(err));
    logLlmEvent("llm-error", {
      provider: settings.aiProvider || "unconfigured",
      model: settings.aiModel || "unconfigured",
      operation: "lap-analysis.resolve",
      request: { lapId },
      error: err,
    });
    return failedAnalysis(error, cornerFracs, hasTune);
  }

  if (options.preflight) {
    return { analysis: null, cached: false, cornerFracs, hasTune };
  }
  const metrics = await (deps.getOrComputeLapMetrics ?? getOrComputeLapMetrics)(lapId);
  const evidence = buildLapEvidence(lap, setupContext, metrics, sectors);
  evidence.facts.driverInputs = cornerInputSummary(lap.telemetry, corners).trim();
  const prompt = lapEvidencePrompt(evidence, settings.unit, settings.temperatureUnit, settings.language);
  const model = ai.model;
  const startedAt = Date.now();
  try {
    const schema = getAnalystJsonSchema();
    const input: StructuredRequest<unknown> = {
      prompt,
      schema,
      schemaName: "analyst_output",
      maxOutputTokens: 8192,
      temperature: 0,
    };
    const diagnostic = {
      provider: ai.provider,
      model,
      operation: "lap-analysis",
      request: { lapId, ...input },
    };
    logLlmEvent("llm-request", diagnostic);
    const generationOptions = buildLapAnalysisRunOptions({
      provider: ai.provider,
      model,
      reasoningLevel: settings.aiReasoningLevel,
      thinkingBudget: settings.aiThinkingBudget,
      structuringModel: getResolvedAiInternals(ai)?.model,
    });
    const generate =
      deps.generate ??
      (ai.provider === "chatgpt-subscription" ? streamSubscription : generateDefault);
    const runStructured = deps.runAiStructured ?? runAiStructured;
    const result = await runStructured(ai, input, (requestContext) =>
      generate(prompt, { ...generationOptions, requestContext: bindReportLap(bindLapScope(requestContext, [lapId], lap.gameId, lap.trackId), lap, metrics?.insights ?? []) }),
    );
    const parsed = sanitizeAnalystOutput(result.analysis, setupContext);
    const report = parsed.success ? attachMeasuredFindings(parsed.data, evidence, lapId) : null;
    if (!report || !hasGroundedReferences(report, evidence)) {
      const error = await describeInvalidAnalysis(ai, settings.localEndpoint, deps);
      logLlmEvent("llm-error", {
        ...diagnostic,
        response: result,
        error: new Error(error),
      });
      return failedAnalysis(error, cornerFracs, hasTune);
    }
    const text = JSON.stringify({ ...stripCitations(report, evidence), evidenceVersion: lapEvidenceVersion });

    const usage = toAnalysisUsage((result.usage ?? {}) as Record<string, unknown>, model, startedAt);
    await writeAnalysis(lapId, text, usage);
    logLlmEvent("llm-response", { ...diagnostic, response: result });
    return { analysis: text, cached: false, usage, cornerFracs, hasTune };
  } catch (err) {
    logLlmEvent("llm-error", {
      provider: ai.provider,
      model,
      operation: "lap-analysis",
      request: { lapId, prompt },
      error: err,
    });
    return failedAnalysis(formatClientAiErrorMessage(toClientAiError(err)), cornerFracs, hasTune);
  }
}
}
