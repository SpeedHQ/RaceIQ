import { bindLapScope } from "@raceiq/assistant/mastra/tools/lap-scope";
import { createHash } from "node:crypto";

import type { GameId } from "@raceiq/shared/games/ids";
import { tryGetGame } from "@raceiq/shared/games/registry";
import { loadSettings } from "@raceiq/runtime-config/settings";
import { toClientAiError, type ClientAiError } from "@raceiq/assistant/ai/provider-error";
import { configureAiProviderEnvironment } from "@raceiq/assistant/ai/openai-compatible-provider";
import { driverProfilerAgent } from "../ai/agents";
import { buildDriverProfilerPrompt } from "./prompt";
import {
  getDriverProfileSummaryJsonSchema,
  parseDriverProfileSummary,
  type DriverProfileSummary,
} from "@raceiq/shared/integrations/ai/driver-profile-summary";
import { buildGoogleProviderOptions } from "@raceiq/assistant/ai/google-provider-options";
import type { DriverFingerprint } from "./fingerprint";
import { loadDriverProfile } from "./load";
import { Effect } from "effect";
import { isSessionActive } from "@raceiq/backend-core/session-capture/session-activity";
import { loadDriverProfileOverview } from "./load-overview";
import {
  createDriverProfileRun,
  findDriverProfileRunByScopePool,
  getDriverProfileRun,
  listDriverProfileRuns,
  saveDriverProfile,
  updateDriverProfileRun,
  type DriverProfileRunRow,
  type DriverProfileRunStatus,
  type DriverProfileScopeKey,
} from "@raceiq/db/driver-profile-queries";
import { getLapMetaForProfileScope } from "@raceiq/backend-core/db/lap-read-queries";
import type { AnalysisUsage } from "@raceiq/db/analysis-queries";
import { defaultModelFor } from "@raceiq/assistant/ai/provider-capabilities";
import type { AiProvider, ResolvedAi } from "@raceiq/assistant/ai/ai-types";
import { resolveAi } from "@raceiq/assistant/ai/ai-runtime";
import { createModelContext } from "@raceiq/assistant/ai/model-provider";
import { consumeMastraGeneration } from "@raceiq/assistant/ai/stream-mastra-generation";

export type DriverProfileScope = Pick<DriverProfileScopeKey, "gameId" | "carId" | "trackId">;
export type DriverProfileState = DriverProfileRunStatus | "disabled" | "not-configured";

export interface DriverProfileRunResult {
  status: DriverProfileState;
  run: DriverProfileRunRow | null;
  summary?: DriverProfileSummary;
  fingerprint?: DriverFingerprint;
  usage?: AnalysisUsage;
  error?: string;
}

export interface DriverProfileRunOptions {
  /** Explicit/manual runs may regenerate a successful pool. */
  force?: boolean;
  trigger?: "manual" | "background" | "retry";
}

const BACKGROUND_LAP_BATCH = 5;
/** Bump when the prompt or summary shape changes, so earlier runs read as out of date. */
const DRIVER_PROFILE_PROMPT_VERSION = 2;

export function driverProfilePoolKey(lapIds: readonly number[]): string {
  return createHash("sha1")
    .update(`driver-trend-summary-v${DRIVER_PROFILE_PROMPT_VERSION}|${lapIds.slice(0, 60).sort((a, b) => a - b).join(",")}`)
    .digest("hex")
    .slice(0, 16);
}

function scopeKey(scope: DriverProfileScope): string {
  return JSON.stringify([scope.gameId, scope.carId ?? null, scope.trackId ?? null]);
}
const pendingLaps = new Map<string, { count: number; poolKey: string }>();
const activeRuns = new Map<string, Promise<DriverProfileRunResult>>();
export function resolveDriverProfileScopeNames(scope: DriverProfileScope): { gameName: string } {
  const game = tryGetGame(scope.gameId);
  return { gameName: game?.displayName ?? scope.gameId };
}

function now(): string {
  return new Date().toISOString();
}

function normalizedError(err: unknown): { message: string; details: ClientAiError | null } {
  const details = toClientAiError(err);
  return { message: details.message || "Driver profile generation failed", details };
}
function logDriverProfileFailure(runId: number, model: string, error: string): void {
  console.error(`[AI] Driver profile run ${runId} failed (model=${model}): ${error}`);
}
function logDriverProfileOutput(
  runId: number,
  model: string,
  result: { text?: unknown; object?: unknown; reasoning?: unknown; finishReason?: unknown; usage?: unknown },
): void {
  let output = typeof result.text === "string" ? result.text : "";
  if (!output && typeof result.reasoning === "string") output = `[reasoning-only] ${result.reasoning}`;
  if (result.object !== undefined) {
    try {
      output = JSON.stringify(result.object) ?? "<empty>";
    } catch {
      output = "[unserializable object]";
    }
  }
  const finishReason = typeof result.finishReason === "string" ? result.finishReason : "<unknown>";
  const usage = result.usage === undefined ? "<none>" : JSON.stringify(result.usage);
  console.error(
    `[AI] Driver profile run ${runId} raw output (model=${model}, finishReason=${finishReason}, usage=${usage}, resultKeys=${Object.keys(result).join(",")}): ${output || "<empty>"}`,
  );
}
async function failDriverProfileRun(
  scope: DriverProfileScope,
  runId: number,
  fingerprint: DriverFingerprint,
  error: string,
  durationMs: number,
): Promise<DriverProfileRunResult> {
  await updateDriverProfileRun(runId, scopeKey(scope), "running", {
    status: "failed",
    error,
    fingerprint: JSON.stringify(fingerprint),
    durationMs,
    completedAt: now(),
  });
  return { status: "failed", run: await getDriverProfileRun(runId), fingerprint, error };
}

async function providerConfiguration(): Promise<
  | { ok: true; provider: AiProvider; model: string; thinkingBudget: number | null }
  | { ok: false; reason: string }
> {
  const settings = loadSettings();
  const provider = settings.driverProfileProvider;
  if (!provider) return { ok: false, reason: "No driver-profile AI provider is configured." };
  await configureAiProviderEnvironment(provider, settings.localEndpoint || "http://localhost:1234/v1");

  const model = settings.driverProfileModel || defaultModelFor(provider);
  if (!model) return { ok: false, reason: "Choose an available ChatGPT model in Settings → Driver Profile." };
  return { ok: true, provider, model, thinkingBudget: settings.driverProfileThinkingBudget };
}
async function getDriverProfileConfiguration(): Promise<{
  enabled: boolean;
  configured: boolean;
  reason?: string;
}> {
  const settings = loadSettings();
  const config = await providerConfiguration();
  return config.ok
    ? { enabled: settings.driverProfileBackgroundEnabled, configured: true }
    : { enabled: settings.driverProfileBackgroundEnabled, configured: false, reason: config.reason };
}

async function runDriverProfileInternal(
  scope: DriverProfileScope,
  options: DriverProfileRunOptions,
): Promise<DriverProfileRunResult> {
  const config = await providerConfiguration();
  if (!config.ok) return { status: "not-configured", run: null, error: config.reason };
  let subscription: ResolvedAi | undefined;
  if (config.provider === "chatgpt-subscription") {
    try {
      subscription = await resolveAi("driverProfile", loadSettings(), options.trigger === "background" ? "background-driver-profile" : undefined);
    } catch (error) {
      return { status: "not-configured", run: null, error: toClientAiError(error).message };
    }
  }

  const candidates = await getLapMetaForProfileScope(scope.gameId);
  const poolKey = driverProfilePoolKey(candidates.map((lap) => lap.id));
  const existing = await findDriverProfileRunByScopePool(scope, poolKey);
  if (existing && (existing.status === "queued" || existing.status === "running")) {
    if (!options.force) return { status: existing.status, run: existing };
    await updateDriverProfileRun(existing.id, scopeKey(scope), existing.status, {
      status: "failed",
      error: "Superseded by an explicit profile run.",
      completedAt: now(),
    });
  }
  if (existing?.status === "succeeded" && !options.force) {
    return { status: "succeeded", run: existing };
  }

  const runId = await createDriverProfileRun(scope, { poolKey, model: config.model, status: "queued" });
  await updateDriverProfileRun(runId, scopeKey(scope), "queued", { status: "running", startedAt: now() });

  const startedAt = Date.now();
  let fingerprint: DriverFingerprint | null = null;
  try {
    fingerprint = await loadDriverProfile({ gameId: scope.gameId, computeMissingInsights: options.trigger !== "background" });
    if (!fingerprint.ok) {
      return await failDriverProfileRun(
        scope,
        runId,
        fingerprint,
        "Not enough valid laps to build a driver profile.",
        Date.now() - startedAt,
      );
    }

    const overview = await loadDriverProfileOverview({ gameId: scope.gameId });
    const prompt = buildDriverProfilerPrompt({
      overview,
      language: loadSettings().language,
    });
    const result = subscription
      ? await consumeMastraGeneration(driverProfilerAgent.stream(prompt, {
        requestContext: bindLapScope(createModelContext(subscription), fingerprint.laps.lapIds, scope.gameId),
        modelSettings: { maxRetries: 0 },
        structuredOutput: { schema: getDriverProfileSummaryJsonSchema(), jsonPromptInjection: false },
      }), true).then(({ object, usage }) => ({ text: JSON.stringify(object), usage }))
      : await driverProfilerAgent.generate(prompt, {
      requestContext: bindLapScope(undefined, fingerprint.laps.lapIds, scope.gameId),
      modelSettings: { maxOutputTokens: loadSettings().driverProfileMaxOutputTokens, temperature: 0 },
      providerOptions: {
        openai: {
          responseFormat: {
            type: "json_schema",
            jsonSchema: {
              name: "driver_profile_summary",
              strict: true,
              schema: getDriverProfileSummaryJsonSchema() as Record<string, never>,
            },
          },
        } as never,
        google: buildGoogleProviderOptions(
          config.model,
          getDriverProfileSummaryJsonSchema() as Record<string, unknown>,
          config.thinkingBudget,
        ) as never,
      },
    });

    const parsed = parseDriverProfileSummary(typeof result.text === "string" ? result.text : "");
    if (!parsed.success) {
      logDriverProfileOutput(runId, config.model, result);
      logDriverProfileFailure(
        runId,
        config.model,
        "Model produced output that did not match the expected driver profile summary shape.",
      );
      return await failDriverProfileRun(
        scope,
        runId,
        fingerprint,
        "Model produced output that did not match the expected driver profile summary shape.",
        Date.now() - startedAt,
      );
    }

    const summary = parsed.data;
    const uncited = new Set(overview.faults.map((fault) => fault.id));
    if (!summary.advice.every((item) => uncited.delete(item.faultId))) {
      const error = "Model advice cited a fault that is not listed, or cited one more than once.";
      logDriverProfileOutput(runId, config.model, result);
      logDriverProfileFailure(runId, config.model, error);
      return await failDriverProfileRun(scope, runId, fingerprint, error, Date.now() - startedAt);
    }
    const rawUsage = (result.usage ?? {}) as Record<string, unknown>;
    const number = (key: string): number => (typeof rawUsage[key] === "number" ? (rawUsage[key] as number) : 0);
    const usage: AnalysisUsage = {
      inputTokens: number("inputTokens") || number("promptTokens"),
      outputTokens: number("outputTokens") || number("completionTokens"),
      costUsd: 0,
      durationMs: Date.now() - startedAt,
      model: config.model,
    };

    // A background generation can finish after more laps arrive. Never let it
    // replace a cache or successful run produced for the newer pool.
    const latestCandidates = await getLapMetaForProfileScope(scope.gameId);
    if (driverProfilePoolKey(latestCandidates.map((lap) => lap.id)) !== poolKey) {
      return await failDriverProfileRun(
        scope,
        runId,
        fingerprint,
        "Profile data changed while generation was running; stale result discarded.",
        usage.durationMs,
      );
    }
    const history = await listDriverProfileRuns(scope, 100);
    if (history.some((item) => item.id > runId && item.status === "succeeded")) {
      return await failDriverProfileRun(
        scope,
        runId,
        fingerprint,
        "A newer successful profile run already exists; stale result discarded.",
        usage.durationMs,
      );
    }

    await saveDriverProfile(scope, {
      poolKey,
      fingerprint: JSON.stringify(fingerprint),
      plan: JSON.stringify(summary),
      usage,
    });
    await updateDriverProfileRun(runId, scopeKey(scope), "running", {
      status: "succeeded",
      fingerprint: JSON.stringify(fingerprint),
      plan: JSON.stringify(summary),
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      costUsd: usage.costUsd,
      durationMs: usage.durationMs,
      model: usage.model,
      completedAt: now(),
    });
    return {
      status: "succeeded",
      run: await getDriverProfileRun(runId),
      summary,
      fingerprint,
      usage,
    };
  } catch (err) {
    const normalized = normalizedError(err);
    await updateDriverProfileRun(runId, scopeKey(scope), "running", {
      status: "failed",
      error: JSON.stringify(normalized.details ?? { message: normalized.message }),
      fingerprint: fingerprint ? JSON.stringify(fingerprint) : null,
      durationMs: Date.now() - startedAt,
      completedAt: now(),
    });
    return { status: "failed", run: await getDriverProfileRun(runId), fingerprint: fingerprint ?? undefined, error: normalized.message };
  }
}

export function runDriverProfile(
  scope: DriverProfileScope,
  options: DriverProfileRunOptions = {},
): Promise<DriverProfileRunResult> {
  const key = scopeKey(scope);
  const active = activeRuns.get(key);
  if (active) return active;
  const promise = runDriverProfileInternal(scope, options).finally(() => {
    activeRuns.delete(key);
  });
  activeRuns.set(key, promise);
  return promise;
}

const awaitingRecordingEnd = new Set<string>();

const recordingEnded = Effect.gen(function* () {
  while (isSessionActive()) yield* Effect.sleep("1 second");
});

function scheduleScope(scope: DriverProfileScope, poolKey: string): void {
  const key = scopeKey(scope);
  const pending = pendingLaps.get(key);
  pendingLaps.set(key, { count: (pending?.count ?? 0) + 1, poolKey });
  const next = pendingLaps.get(key);
  if (!next || next.count < BACKGROUND_LAP_BATCH || awaitingRecordingEnd.has(key)) return;
  awaitingRecordingEnd.add(key);
  void Effect.runPromise(recordingEnded).then(() => {
    awaitingRecordingEnd.delete(key);
    pendingLaps.delete(key);
    return runDriverProfile(scope, { trigger: "background" });
  }).catch((err) => {
    console.error("[AI] Background driver profile run failed:", err);
  });
}

/**
 * Non-blocking notification boundary called after any lap is persisted.
 * It intentionally does no work when background profiling is disabled.
 */
export function notifyDriverProfileLap(gameId: GameId): void {
  const settings = loadSettings();
  if (!settings.driverProfileBackgroundEnabled) return;
  void getLapMetaForProfileScope(gameId)
    .then((globalLaps) => {
      scheduleScope({ gameId }, driverProfilePoolKey(globalLaps.map((lap) => lap.id)));
    })
    .catch((err) => {
      console.error("[AI] Failed to schedule background driver profile:", err);
    });
}

export async function getDriverProfileRunStatus(scope: DriverProfileScope, limit = 50): Promise<{
  state: DriverProfileState;
  enabled: boolean;
  configured: boolean;
  reason?: string;
  latest: DriverProfileRunRow | null;
  runs: DriverProfileRunRow[];
}> {
  const runs = await listDriverProfileRuns(scope, limit);
  const config = await getDriverProfileConfiguration();
  const latest = runs[0] ?? null;
  return {
    enabled: config.enabled,
    configured: config.configured,
    state: !config.configured ? "not-configured" : latest?.status ?? (!config.enabled ? "disabled" : "succeeded"),
    reason: config.reason,
    latest,
    runs,
  };
}

