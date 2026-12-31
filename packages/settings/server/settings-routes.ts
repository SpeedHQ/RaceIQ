import { resolveRecordingDirectory } from "@raceiq/runtime-config/recording-directory";
import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import { existsSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { PUBLIC_DIR, IS_COMPILED } from "@raceiq/runtime-config/paths";

import { DEFAULT_LOCAL_ENDPOINT, LOCAL_REASONING_OPTIONS, normalizeLocalEndpoint, type LocalModelReasoning } from "@raceiq/shared/integrations/ai/local-reasoning";
import { GameIdQuerySchema } from "@raceiq/shared/platform/http/route-schemas";
import { wsManager } from "@raceiq/backend-core/runtime/websocket-manager";
import { lapDetector } from "@raceiq/backend-core/telemetry/live-pipeline";
import { loadSettings, saveSettings, PanelLayoutKeySchema, PanelLayoutSchema } from "@raceiq/runtime-config/settings";
import { getSecret, setSecret } from "@raceiq/backend-core/runtime/platform/keystore";
import { isDesktopStartupOwned, isLaunchOnLoginSupported } from "@raceiq/runtime-config/platform/launch-on-login";
import { getKeepRunningWhenClosed, getStartAtLogin } from "@raceiq/runtime-config/platform/desktop-window";
import { getLapStats } from "@raceiq/backend-core/db/lap-read-queries";
import { getRunningGame } from "@raceiq/backend-core/games/running-game";
import { getTrackLengthMeters } from "@raceiq/backend-core/tracks/info";
import { getLMUTrack } from "@raceiq/game-lmu-metadata/catalog";
import { withOnboardingOverride } from "@raceiq/backend-core/runtime/options";

import { getAnthropicModelsDetailed, getDeepSeekModelsDetailed, getGeminiModelsDetailed, getOpenAiCompatibleModelsDetailed, getOpenAiModelsDetailed, getProviders } from "@raceiq/assistant/ai/providers";
import type { LmStudioReasoningWire } from "@raceiq/assistant/ai/lm-studio-metadata";
import { checkLmStudioReasoning } from "@raceiq/assistant/ai/lm-studio-reasoning";
import { getAiProviderApiKey, getLocalApiKey } from "@raceiq/assistant/ai/openai-compatible-provider";
import { isSupportedAiProvider } from "@raceiq/assistant/ai/provider-capabilities";
import { getChatGptCatalog } from "@raceiq/assistant/ai/chatgpt-subscription-catalog";
import { getChatGptPricing } from "@raceiq/assistant/ai/chatgpt-chat-pricing";
import { ChatGptAccountError, type ChatGptSubscriptionState } from "@raceiq/shared/integrations/ai/chatgpt-subscription";
import { CHATGPT_SUBSCRIPTION_PROVIDER } from "@raceiq/shared/integrations/ai/chatgpt-subscription";
import type { AiProvider } from "@raceiq/assistant/ai/ai-features";
import { applySettingsPlan, parseSettingsUpdate, planSettingsUpdate } from "./settings-update";

/** App-owned services the settings routes depend on; supplied at the registration site. */
interface SettingsRoutesDeps {
  udpListener: {
    readonly receiving: boolean;
    readonly packetsPerSec: number;
    readonly droppedPackets: number;
    readonly port: number;
    restart(port: number): Promise<void>;
  };
  chatGptAccounts: {
    state(): Promise<ChatGptSubscriptionState>;
    bindActive(): Promise<Parameters<typeof getChatGptCatalog>[0]>;
  } | null;
  isTrustedLocalRequest(request: Request): boolean;
  hasDirectLocalAiAccess(): boolean;
  checkAutomaticLiveEngineerVoicePackUpdate(): Promise<unknown>;
  lmStudioReasoning?: { wire?: LmStudioReasoningWire; checkTimeoutMs?: number };
}

const MODELS_CACHE_TTL_MS = 5 * 60 * 1000;
const MODELS_EMPTY_RETRY_MS = 10 * 1000;
type ModelOption = { id: string; name: string };
type LocalModelOption = ModelOption & { contextLength?: number; reasoning?: LocalModelReasoning | null };
type ModelList<T extends ModelOption = ModelOption> = { models: T[]; error: string | null };
const cachedKeyedModels = new Map<AiProvider, { key: string; models: ModelOption[]; at: number }>();
let cachedLocalModels: { endpoint: string; key: string; models: LocalModelOption[]; at: number } | null = null;
let cachedLocalEmpty: { endpoint: string; key: string; at: number } | null = null;
type AiProviderDiscovery = {
  id: string;
  name: string;
  ready?: boolean;
  error?: string | null;
};


async function getAiProviderDiscovery(): Promise<AiProviderDiscovery[]> {
  return getProviders().filter(({ id }) => id !== CHATGPT_SUBSCRIPTION_PROVIDER);
}

function shouldCheckCredentialStatus(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.RACEIQ_E2E !== "1";
}

async function getApiKeyFlags() {
  const canCheck = shouldCheckCredentialStatus();
  const isSet = async (read: () => Promise<string | undefined>) => canCheck && !!(await read());
  const geminiApiKeySet = await isSet(() => getSecret("gemini-api-key"));
  const openaiApiKeySet = await isSet(() => getSecret("openai-api-key"));
  const anthropicApiKeySet = await isSet(() => getSecret("anthropic-api-key"));
  const openaiCompatibleApiKeySet = await isSet(getLocalApiKey);
  const deepseekApiKeySet = await isSet(() => getSecret("deepseek-api-key"));
  return { openaiCompatibleApiKeySet, deepseekApiKeySet, geminiApiKeySet, openaiApiKeySet, anthropicApiKeySet };
}

function isActiveAccountConnected({ accounts, activeAccountId }: ChatGptSubscriptionState): boolean {
  return accounts.some((account) => account.id === activeAccountId && account.session === "connected");
}


const SILENT_LOG: Pick<Console, "info" | "warn"> = { info: () => {}, warn: () => {} };

function freshKeyedModels(provider: AiProvider, key: string): ModelOption[] | null {
  const cached = cachedKeyedModels.get(provider);
  return cached?.key === key && Date.now() - cached.at < MODELS_CACHE_TTL_MS ? cached.models : null;
}

/** Models of a provider that needs an API key; `fallback` is listed until a fetch returns models. */
async function listKeyedModels(
  provider: AiProvider,
  { label, fetchModels, forceRefresh, fallback = [], log = SILENT_LOG }: {
    label: string;
    fetchModels: (apiKey: string) => Promise<ModelList>;
    forceRefresh: boolean;
    fallback?: ModelOption[];
    log?: Pick<Console, "info" | "warn">;
  },
): Promise<ModelList> {
  const key = await getAiProviderApiKey(provider);
  if (!key) {
    log.warn(`[AI] ${label} API key missing while fetching model list`);
    cachedKeyedModels.delete(provider);
    return { models: fallback, error: `${label} API key not set.` };
  }
  const freshModels = forceRefresh ? null : freshKeyedModels(provider, key);
  if (freshModels) {
    log.info(`[AI] ai-models ${provider} cache hit`);
    return { models: freshModels, error: null };
  }
  log.info(`[AI] ai-models ${provider} cache miss`);
  const { models, error } = await fetchModels(key);
  if (models.length > 0) {
    cachedKeyedModels.set(provider, { key, models, at: Date.now() });
    return { models, error };
  }
  // Read again: another request may have filled the cache during the fetch.
  const lastSuccessful = cachedKeyedModels.get(provider);
  if (lastSuccessful?.key !== key) return { models: fallback, error };
  log.warn(`[AI] ${label} fetch returned empty; keeping last successful cached models`);
  return { models: lastSuccessful.models, error };
}

const REASONING_CHECK_STATUS = {
  reasoning_not_advertised: 409,
  reasoning_not_available: 409,
  server_error: 502,
  server_unreachable: 503,
  check_timeout: 504,
} as const;

async function listLocalModels(endpoint: string, forceRefresh: boolean, reasoningWire?: LmStudioReasoningWire): Promise<ModelList<LocalModelOption>> {
  const localKey = await getLocalApiKey();
  const key = localKey || "";
  const isSameServer = (entry: { endpoint: string; key: string }) => entry.endpoint === endpoint && entry.key === key;
  const isFresh = (entry: { endpoint: string; key: string; at: number }, ttlMs: number) =>
    !forceRefresh && isSameServer(entry) && Date.now() - entry.at < ttlMs;
  // An old thinking control would describe a server that no longer answers.
  const lastSuccessfulModels = () => cachedLocalModels && isSameServer(cachedLocalModels)
    ? cachedLocalModels.models.map(({ reasoning: _reasoning, ...model }) => model)
    : [];

  if (cachedLocalModels && isFresh(cachedLocalModels, MODELS_CACHE_TTL_MS)) {
    console.info("[AI] ai-models local cache hit");
    cachedLocalModels.at = Date.now();
    cachedLocalEmpty = null;
    return { models: cachedLocalModels.models, error: null };
  }
  if (cachedLocalEmpty && isFresh(cachedLocalEmpty, MODELS_EMPTY_RETRY_MS)) {
    console.info("[AI] ai-models local recent-empty cache hit");
    cachedLocalEmpty.at = Date.now();
    return { models: lastSuccessfulModels(), error: null };
  }
  console.info("[AI] ai-models local cache miss");
  const { models, error } = await getOpenAiCompatibleModelsDetailed(endpoint, localKey || undefined, reasoningWire);
  if (models.length > 0) {
    cachedLocalModels = { endpoint, key, models, at: Date.now() };
    cachedLocalEmpty = null;
    return { models, error };
  }
  cachedLocalEmpty = { endpoint, key, at: Date.now() };
  return { models: lastSuccessfulModels(), error };
}

export function createSettingsRoutes({ udpListener, chatGptAccounts, isTrustedLocalRequest, hasDirectLocalAiAccess, checkAutomaticLiveEngineerVoicePackUpdate, lmStudioReasoning }: SettingsRoutesDeps) {
  return new Hono()
  // GET /api/status
  .get("/api/status", (c) => {
    const session = lapDetector.session;
    const runningGame = getRunningGame();
    return c.json({
      udpReceiving: udpListener.receiving,
      packetsPerSec: udpListener.packetsPerSec,
      connectedClients: wsManager.connectedClients,
      droppedPackets: udpListener.droppedPackets,
      udpPort: udpListener.port,
      detectedGame: runningGame
        ? { id: runningGame.id, name: runningGame.shortName }
        : null,
      currentSession: session
        ? {
            id: session.sessionId,
            carId: session.carId,
            trackId: session.trackId,
            createdAt: "",
          }
        : null,
    });
  })

  // GET /api/settings
  .get("/api/settings", async (c) => {
    const settings = withOnboardingOverride(loadSettings());
    const apiKeyFlags = await getApiKeyFlags();
    const subscriptionState = chatGptAccounts && isTrustedLocalRequest(c.req.raw) ? await chatGptAccounts.state() : null;
    const keepRunningWhenClosed = getKeepRunningWhenClosed();
    const startAtLogin = getStartAtLogin();
    return c.json({
      ...settings,
      resolvedRecordingDirectory: resolveRecordingDirectory(),
      udpPort: udpListener.port,
      ...apiKeyFlags,
      chatGptSubscriptionConnected: subscriptionState !== null && isActiveAccountConnected(subscriptionState),
      isCompiled: IS_COMPILED,
      launchOnLoginSupported: startAtLogin !== undefined || isLaunchOnLoginSupported(),
      launchOnLogin: startAtLogin ?? settings.launchOnLogin,
      launchOnLoginOwner: isDesktopStartupOwned() ? "desktop" : "server",
      ...(keepRunningWhenClosed === undefined ? {} : { keepRunningWhenClosed }),
    });
  })

  .get("/api/ai-chat-pricing", async (c) => c.json(await getChatGptPricing()))

  // GET /api/ai-providers — available providers
  .get("/api/ai-providers", async (c) => {
    c.header("Cache-Control", "no-store");
    const providers = await getAiProviderDiscovery();
    if (!chatGptAccounts || !isTrustedLocalRequest(c.req.raw)) return c.json(providers);
    const state = await chatGptAccounts.state();
    if (state.availability !== "available") return c.json(providers);
    return c.json([...providers, { id: CHATGPT_SUBSCRIPTION_PROVIDER, name: "ChatGPT subscription", ready: isActiveAccountConnected(state) }]);
  })

  // GET /api/ai-models — available models per provider
  .get("/api/ai-models", async (c) => {
    const forceRefresh = c.req.query("refresh") === "1";
    console.info(`[AI] ai-models request refresh=${forceRefresh ? "1" : "0"} providers=${c.req.query("providers") ?? "<settings>"}`);

    const settings = loadSettings();
    const requestedProviders = new Set(
      (c.req.query("providers") ?? "")
        .split(",")
        .map((p) => p.trim())
        .filter(isSupportedAiProvider),
    );
    const wants = (provider: AiProvider, ...selected: unknown[]) =>
      requestedProviders.size > 0 ? requestedProviders.has(provider) : selected.includes(provider);

    let gemini: ModelList = { models: [], error: null };
    if (wants("gemini", settings.aiProvider, settings.chatProvider)) {
      gemini = await listKeyedModels("gemini", { label: "Gemini", fetchModels: getGeminiModelsDetailed, forceRefresh, log: console });
    } else {
      console.info("[AI] ai-models gemini fetch skipped (provider not gemini)");
    }

    // Static fallback keeps the picker usable before a successful fetch.
    let deepseek: ModelList = {
      models: [
        { id: "deepseek-flash", name: "DeepSeek Flash" },
        { id: "deepseek-v4-pro", name: "DeepSeek V4 Pro" },
      ],
      error: null,
    };
    if (wants("deepseek", settings.aiProvider, settings.chatProvider, settings.autoTuneProvider, settings.driverProfileProvider)) {
      deepseek = await listKeyedModels("deepseek", {
        label: "DeepSeek",
        forceRefresh,
        fallback: deepseek.models,
        fetchModels: async (apiKey) => {
          const { models, error } = await getDeepSeekModelsDetailed(apiKey);
          return { models: models.map(({ id, name }) => ({ id, name })), error };
        },
      });
    }

    let openAi: ModelList = { models: [], error: null };
    if (wants("openai", settings.aiProvider, settings.chatProvider)) {
      openAi = await listKeyedModels("openai", { label: "OpenAI", fetchModels: getOpenAiModelsDetailed, forceRefresh });
    }

    let anthropic: ModelList = { models: [], error: null };
    if (wants("anthropic", settings.aiProvider, settings.chatProvider)) {
      anthropic = await listKeyedModels("anthropic", { label: "Anthropic", fetchModels: getAnthropicModelsDetailed, forceRefresh });
    }

    let local: ModelList<LocalModelOption> = { models: [], error: null };
    const wantsLocal = wants("openai-compatible", settings.aiProvider, settings.chatProvider);
    if (wantsLocal) {
      local = await listLocalModels(settings.localEndpoint || DEFAULT_LOCAL_ENDPOINT, forceRefresh, lmStudioReasoning?.wire);
    } else {
      console.info("[AI] ai-models local fetch skipped (provider not local)");
    }

    const subscription = requestedProviders.has(CHATGPT_SUBSCRIPTION_PROVIDER);
    const subscriptionResult = subscription && chatGptAccounts && isTrustedLocalRequest(c.req.raw)
      ? await chatGptAccounts.bindActive().then((grant) => getChatGptCatalog(grant, forceRefresh))
        .then((models) => ({ models, error: null }),
          (error: unknown) => ({ models: [], error: error instanceof ChatGptAccountError ? error.code : "upstream_unavailable" }))
      : { models: [], error: subscription ? "unavailable" : null };
    if (subscription) c.header("Cache-Control", "no-store");

    return c.json({
      "gemini": gemini.models,
      "openai": openAi.models,
      "anthropic": anthropic.models,
      // Live catalogue when available, otherwise the built-in model list.
      "deepseek": deepseek.models,
      "openai-compatible": local.models,
      ...(wantsLocal ? { "_localEndpoint": normalizeLocalEndpoint(settings.localEndpoint) } : {}),
      ...(subscription ? { [CHATGPT_SUBSCRIPTION_PROVIDER]: subscriptionResult.models } : {}),
      "_errors": { gemini: gemini.error, openai: openAi.error, anthropic: anthropic.error, "openai-compatible": local.error, deepseek: deepseek.error,
        ...(subscription ? { [CHATGPT_SUBSCRIPTION_PROVIDER]: subscriptionResult.error } : {}) },
    });
  })

  // POST /api/ai-reasoning-check — tries a thinking option on the saved local server
  .post("/api/ai-reasoning-check", zValidator("json", z.object({
    model: z.string().trim().min(1).max(512),
    option: z.enum(LOCAL_REASONING_OPTIONS),
  }).strict(), (result, c) => {
    if (!result.success) return c.json({ code: "invalid_request" as const, error: "Invalid thinking check request." }, 400);
  }), async (c) => {
    const { model, option } = c.req.valid("json");
    const outcome = await checkLmStudioReasoning({
      endpoint: normalizeLocalEndpoint(loadSettings().localEndpoint),
      apiKey: await getLocalApiKey() || undefined,
      model,
      option,
      signal: c.req.raw.signal,
      wire: lmStudioReasoning?.wire,
      timeoutMs: lmStudioReasoning?.checkTimeoutMs,
    });
    return "code" in outcome ? c.json(outcome, REASONING_CHECK_STATUS[outcome.code]) : c.json(outcome);
  })

  // PUT /api/ai-key — store or clear an AI provider API key
  .put("/api/ai-key", zValidator("json", z.object({
    provider: z.enum(["gemini", "openai", "deepseek", "openai-compatible", "anthropic", "local"]),
    apiKey: z.string().max(8192).refine((value) => !value.includes("\0")),
  }).strict()), async (c) => {
    const body = c.req.valid("json");
    try {
      await setSecret(`${body.provider}-api-key`, body.apiKey);
      return c.json({ ok: true });
    } catch {
      // OS helper errors may contain credential-bearing command arguments.
      return c.json({ ok: false, error: "Failed to store API key" }, 500);
    }
  })

  // PUT /api/settings/panel-layouts/:key — replaces one workspace's desktop panel arrangement
  .put("/api/settings/panel-layouts/:key", zValidator("param", z.object({ key: PanelLayoutKeySchema })), zValidator("json", PanelLayoutSchema), (c) => {
    const { key } = c.req.valid("param");
    const settings = loadSettings();
    settings.panelLayouts = { ...settings.panelLayouts, [key]: c.req.valid("json") };
    saveSettings(settings);
    return c.json({ ok: true });
  })

  // PUT /api/settings
  .put("/api/settings", async (c) => {
    const update = parseSettingsUpdate(await c.req.json());
    if (!update) return c.json({ error: "Invalid settings" }, 400);
    const plan = await planSettingsUpdate(update, {
      chatGptAccounts,
      hasDirectLocalAiAccess,
      isTrustedRequest: () => isTrustedLocalRequest(c.req.raw),
    });
    if ("rejection" in plan) return c.json(plan.rejection.body, plan.rejection.status);
    const startedAt = performance.now();

    try {
      await applySettingsPlan(plan, { udpListener, checkAutomaticLiveEngineerVoicePackUpdate });
      const durationMs = Math.round(performance.now() - startedAt);
      console.info(`[Settings] PUT /api/settings saved in ${durationMs}ms`);
      return c.json({ ...plan.merged, resolvedRecordingDirectory: resolveRecordingDirectory() });
    } catch (err) {
      const durationMs = Math.round(performance.now() - startedAt);
      console.error(`[Settings] PUT /api/settings failed in ${durationMs}ms`, err instanceof Error ? err.message : String(err));
      return c.json({ error: `Failed to bind to port ${plan.merged.udpPort}` }, 500);
    }
  })

  // GET /api/wheels
  .get("/api/wheels", (c) => {
    const wheelsDir = resolve(PUBLIC_DIR, "wheels");
    if (!existsSync(wheelsDir)) return c.json([]);
    const files = readdirSync(wheelsDir).filter((f) =>
      /\.(svg|webp|png|jpg|jpeg)$/i.test(f),
    );
    files.sort((a, b) => {
      const aSimple = a.toLowerCase().startsWith("simple");
      const bSimple = b.toLowerCase().startsWith("simple");
      if (aSimple && !bSimple) return -1;
      if (!aSimple && bSimple) return 1;
      return a.localeCompare(b);
    });
    return c.json(
      files.map((f) => {
        const name = f.substring(0, f.lastIndexOf("."));
        return { id: f, name, src: `/wheels/${f}` };
      }),
    );
  })

  // GET /api/stats
  .get("/api/stats", zValidator("query", GameIdQuerySchema), async (c) => {
    const { gameId } = c.req.valid("query");
    const stats = await getLapStats(gameId);

    let totalDistanceMeters = 0;
    for (const { gameId: trackGameId, trackId, count } of stats.lapsByTrack) {
      const trackLen = trackGameId === "lmu" && typeof trackId === "string"
        ? (getLMUTrack(trackId)?.lengthKm ?? 0) * 1_000
        : typeof trackId === "number" ? getTrackLengthMeters(trackGameId, String(trackId)) : null;
      if (trackLen !== null) {
        totalDistanceMeters += trackLen * count;
      }
    }

    return c.json({
      totalLaps: stats.totalLaps,
      validLaps: stats.validLaps,
      totalDistanceMeters,
      totalTimeSec: stats.totalTimeSec,
      uniqueTracks: stats.uniqueTracks,
      uniqueCars: stats.uniqueCars,
    });
  });
}

export type SettingsRoutes = ReturnType<typeof createSettingsRoutes>;
