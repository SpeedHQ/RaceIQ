import { resolveRecordingDirectory } from "@raceiq/runtime-config/recording-directory";
import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import { existsSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { PUBLIC_DIR, IS_COMPILED } from "@raceiq/runtime-config/paths";

import { GameIdQuerySchema } from "@raceiq/shared/platform/http/route-schemas";
import { featureFlags } from "@raceiq/shared/platform/runtime/feature-flags";
import { isRadioEnabledForAnyGame } from "@raceiq/shared/racing/radio-callouts";
import { wsManager } from "@raceiq/backend-core/runtime/websocket-manager";
import { lapDetector } from "@raceiq/backend-core/telemetry/live-pipeline";
import { loadSettings, saveSettings, PartialSettingsSchema, PanelLayoutKeySchema, PanelLayoutSchema } from "@raceiq/runtime-config/settings";
import { setRecordingFrequencyHz } from "@raceiq/game-sdk/runtime/config/recording-frequency";
import { isRecordingRetentionPolicyValid } from "@raceiq/shared/platform/runtime/recording-frequency";
import { getSecret, setSecret } from "@raceiq/backend-core/runtime/platform/keystore";
import { enableLaunchOnLogin, disableLaunchOnLogin, getLaunchOnLoginExeDir, isDesktopStartupOwned, isLaunchOnLoginSupported } from "@raceiq/runtime-config/platform/launch-on-login";
import { getKeepRunningWhenClosed, setKeepRunningWhenClosed } from "@raceiq/runtime-config/platform/desktop-window";
import { getLapStats } from "@raceiq/backend-core/db/lap-read-queries";
import { setCacheMaxBytes } from "@raceiq/backend-core/db/telemetry-replay-storage";
import { getRunningGame } from "@raceiq/backend-core/games/running-game";
import { getTrackLengthMeters } from "@raceiq/backend-core/tracks/info";
import { getLMUTrack } from "@raceiq/game-lmu-metadata/catalog";
import { withOnboardingOverride } from "@raceiq/backend-core/runtime/options";

import { getAnthropicModelsDetailed, getDeepSeekModelsDetailed, getGeminiModelsDetailed, getOpenAiCompatibleModelsDetailed, getOpenAiModelsDetailed, getProviders } from "@raceiq/assistant/ai/providers";
import { getAiProviderApiKey, getLocalApiKey } from "@raceiq/assistant/ai/openai-compatible-provider";
import { isSupportedAiProvider } from "@raceiq/assistant/ai/provider-capabilities";
import { getChatGptCatalog } from "@raceiq/assistant/ai/chatgpt-subscription-catalog";
import { getChatGptPricing } from "@raceiq/assistant/ai/chatgpt-chat-pricing";
import { ChatGptAccountError, type ChatGptSubscriptionState } from "@raceiq/shared/integrations/ai/chatgpt-subscription";
import { CHATGPT_SUBSCRIPTION_ERROR_STATUS, CHATGPT_SUBSCRIPTION_PROVIDER, chatGptRecoveryMessage } from "@raceiq/shared/integrations/ai/chatgpt-subscription";
import { selectedAiSettings } from "@raceiq/assistant/ai/ai-runtime";
import { subscriptionCatalogFeature, type AiFeature } from "@raceiq/assistant/ai/ai-features";

/** App-owned services the settings routes depend on; supplied at the registration site. */
export interface SettingsRoutesDeps {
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
}

const subscriptionFeatures = ["analysis", "chat", "autoTune", "driverProfile", "raceEngineer"] as const satisfies readonly AiFeature[];
const MODELS_CACHE_TTL_MS = 5 * 60 * 1000;
const MODELS_EMPTY_RETRY_MS = 10 * 1000;
let cachedGeminiModels: { key: string; models: { id: string; name: string }[]; at: number } | null = null;
let cachedOpenAiModels: { key: string; models: { id: string; name: string }[]; at: number } | null = null;
let cachedAnthropicModels: { key: string; models: { id: string; name: string }[]; at: number } | null = null;
let cachedDeepseekModels: { key: string; models: { id: string; name: string }[]; at: number } | null = null;
let cachedLocalModels: { endpoint: string; key: string; models: { id: string; name: string; contextLength?: number }[]; at: number } | null = null;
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


export function createSettingsRoutes({ udpListener, chatGptAccounts, isTrustedLocalRequest, hasDirectLocalAiAccess, checkAutomaticLiveEngineerVoicePackUpdate }: SettingsRoutesDeps) {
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
    let hasGeminiKey = false;
    let hasOpenaiKey = false;
    let hasAnthropicKey = false;
    let hasOpenAiCompatibleKey = false;
    let hasDeepseekKey = false;
    if (shouldCheckCredentialStatus()) {
      hasGeminiKey = !!(await getSecret("gemini-api-key"));
      hasOpenaiKey = !!(await getSecret("openai-api-key"));
      hasAnthropicKey = !!(await getSecret("anthropic-api-key"));
      hasOpenAiCompatibleKey = !!(await getLocalApiKey());
      hasDeepseekKey = !!(await getSecret("deepseek-api-key"));
    }
    const subscriptionState = chatGptAccounts && isTrustedLocalRequest(c.req.raw) ? await chatGptAccounts.state() : null;
    const chatGptSubscriptionConnected = subscriptionState?.accounts.some((account) =>
      account.id === subscriptionState.activeAccountId && account.session === "connected") ?? false;
    const keepRunningWhenClosed = getKeepRunningWhenClosed();
    return c.json({
      ...settings,
      resolvedRecordingDirectory: resolveRecordingDirectory(),
      udpPort: udpListener.port,
      ...(featureFlags().gt7 && process.env.GT7_UDP_PORT !== undefined ? { gt7UdpPortOverride: Number(process.env.GT7_UDP_PORT) } : {}),
      openaiCompatibleApiKeySet: hasOpenAiCompatibleKey,
      deepseekApiKeySet: hasDeepseekKey,
      geminiApiKeySet: hasGeminiKey,
      openaiApiKeySet: hasOpenaiKey,
      anthropicApiKeySet: hasAnthropicKey,
      chatGptSubscriptionConnected,
      isCompiled: IS_COMPILED,
      launchOnLoginSupported: isLaunchOnLoginSupported(),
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
    const ready = state.accounts.some((account) => account.id === state.activeAccountId && account.session === "connected");
    return c.json([...providers, { id: CHATGPT_SUBSCRIPTION_PROVIDER, name: "ChatGPT subscription", ready }]);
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
    const useRequestedProviders = requestedProviders.size > 0;
    const shouldFetchGemini = useRequestedProviders
      ? requestedProviders.has("gemini")
      : settings.aiProvider === "gemini" || settings.chatProvider === "gemini";
    let geminiModels: { id: string; name: string }[] = [];
    let geminiError: string | null = null;
    if (shouldFetchGemini) {
      const geminiKey = await getSecret("gemini-api-key");
      if (geminiKey) {
        const geminiCacheHit = !forceRefresh
          && cachedGeminiModels
          && cachedGeminiModels.key === geminiKey
          && (Date.now() - cachedGeminiModels.at) < MODELS_CACHE_TTL_MS;
        if (geminiCacheHit && cachedGeminiModels) {
          console.info("[AI] ai-models gemini cache hit");
          geminiModels = cachedGeminiModels.models;
        } else {
          console.info("[AI] ai-models gemini cache miss");
          const fetchedGemini = await getGeminiModelsDetailed(geminiKey);
          geminiError = fetchedGemini.error;
          const fetchedGeminiModels = fetchedGemini.models;
          if (fetchedGeminiModels.length > 0) {
            geminiModels = fetchedGeminiModels;
            cachedGeminiModels = { key: geminiKey, models: geminiModels, at: Date.now() };
          } else if (cachedGeminiModels && cachedGeminiModels.key === geminiKey) {
            console.warn("[AI] Gemini fetch returned empty; keeping last successful cached models");
            geminiModels = cachedGeminiModels.models;
          } else {
            geminiModels = [];
          }
        }
      } else {
        console.warn("[AI] Gemini API key missing while fetching model list");
        geminiError = "Gemini API key not set.";
        cachedGeminiModels = null;
      }
    } else {
      console.info("[AI] ai-models gemini fetch skipped (provider not gemini)");
    }

    const shouldFetchDeepSeek = useRequestedProviders
      ? requestedProviders.has("deepseek")
      : settings.aiProvider === "deepseek" || settings.chatProvider === "deepseek"
        || settings.autoTuneProvider === "deepseek" || settings.driverProfileProvider === "deepseek";
    // Static fallback keeps the picker usable before a successful fetch.
    let deepseekModels: { id: string; name: string }[] = [
      { id: "deepseek-flash", name: "DeepSeek Flash" },
      { id: "deepseek-v4-pro", name: "DeepSeek V4 Pro" },
    ];
    let deepseekError: string | null = null;
    if (shouldFetchDeepSeek) {
      const deepseekKey = await getSecret("deepseek-api-key");
      if (!deepseekKey) {
        deepseekError = "DeepSeek API key not set.";
        cachedDeepseekModels = null;
      } else if (!forceRefresh && cachedDeepseekModels?.key === deepseekKey
        && Date.now() - cachedDeepseekModels.at < MODELS_CACHE_TTL_MS) {
        deepseekModels = cachedDeepseekModels.models;
      } else {
        const fetchedDeepSeek = await getDeepSeekModelsDetailed(deepseekKey);
        deepseekError = fetchedDeepSeek.error;
        if (fetchedDeepSeek.models.length > 0) {
          deepseekModels = fetchedDeepSeek.models.map((m) => ({ id: m.id, name: m.name }));
          cachedDeepseekModels = { key: deepseekKey, models: deepseekModels, at: Date.now() };
        } else if (cachedDeepseekModels?.key === deepseekKey) {
          deepseekModels = cachedDeepseekModels.models;
        }
      }
    }

    const shouldFetchOpenAi = useRequestedProviders
      ? requestedProviders.has("openai")
      : settings.aiProvider === "openai" || settings.chatProvider === "openai";
    let openAiModels: { id: string; name: string }[] = [];
    let openAiError: string | null = null;
    if (shouldFetchOpenAi) {
      const openAiKey = await getAiProviderApiKey("openai");
      if (!openAiKey) {
        openAiError = "OpenAI API key not set.";
        cachedOpenAiModels = null;
      } else if (!forceRefresh && cachedOpenAiModels?.key === openAiKey
        && Date.now() - cachedOpenAiModels.at < MODELS_CACHE_TTL_MS) {
        openAiModels = cachedOpenAiModels.models;
      } else {
        const fetchedOpenAi = await getOpenAiModelsDetailed(openAiKey);
        openAiError = fetchedOpenAi.error;
        openAiModels = fetchedOpenAi.models.length > 0
          ? fetchedOpenAi.models
          : cachedOpenAiModels?.key === openAiKey ? cachedOpenAiModels.models : [];
        if (fetchedOpenAi.models.length > 0) {
          cachedOpenAiModels = { key: openAiKey, models: openAiModels, at: Date.now() };
        }
      }
    }

    const shouldFetchAnthropic = useRequestedProviders
      ? requestedProviders.has("anthropic")
      : settings.aiProvider === "anthropic" || settings.chatProvider === "anthropic";
    let anthropicModels: { id: string; name: string }[] = [];
    let anthropicError: string | null = null;
    if (shouldFetchAnthropic) {
      const anthropicKey = await getAiProviderApiKey("anthropic");
      if (!anthropicKey) {
        anthropicError = "Anthropic API key not set.";
        cachedAnthropicModels = null;
      } else if (!forceRefresh && cachedAnthropicModels?.key === anthropicKey
        && Date.now() - cachedAnthropicModels.at < MODELS_CACHE_TTL_MS) {
        anthropicModels = cachedAnthropicModels.models;
      } else {
        const fetchedAnthropic = await getAnthropicModelsDetailed(anthropicKey);
        anthropicError = fetchedAnthropic.error;
        anthropicModels = fetchedAnthropic.models.length > 0
          ? fetchedAnthropic.models
          : cachedAnthropicModels?.key === anthropicKey ? cachedAnthropicModels.models : [];
        if (fetchedAnthropic.models.length > 0) {
          cachedAnthropicModels = { key: anthropicKey, models: anthropicModels, at: Date.now() };
        }
      }
    }



    const shouldFetchLocal = useRequestedProviders
      ? requestedProviders.has("openai-compatible")
      : settings.aiProvider === "openai-compatible" || settings.chatProvider === "openai-compatible";
    let localModels: { id: string; name: string; contextLength?: number }[] = [];
    let localError: string | null = null;
    if (shouldFetchLocal) {
      const endpoint = settings.localEndpoint || "http://localhost:1234/v1";
      const localKey = await getLocalApiKey();
      const localCacheKey = localKey || "";
      const localCacheHit = !forceRefresh
        && cachedLocalModels
        && cachedLocalModels.endpoint === endpoint
        && cachedLocalModels.key === localCacheKey
        && (Date.now() - cachedLocalModels.at) < MODELS_CACHE_TTL_MS;
      const localEmptyRecent = !forceRefresh
        && cachedLocalEmpty
        && cachedLocalEmpty.endpoint === endpoint
        && cachedLocalEmpty.key === localCacheKey
        && (Date.now() - cachedLocalEmpty.at) < MODELS_EMPTY_RETRY_MS;
      let fetchedLocal: Awaited<ReturnType<typeof getOpenAiCompatibleModelsDetailed>>;
      if (localCacheHit && cachedLocalModels) {
        console.info("[AI] ai-models local cache hit");
        fetchedLocal = { models: cachedLocalModels.models, error: null };
      } else if (localEmptyRecent) {
        console.info("[AI] ai-models local recent-empty cache hit");
        fetchedLocal = { models: [], error: localError };
      } else {
        console.info("[AI] ai-models local cache miss");
        fetchedLocal = await getOpenAiCompatibleModelsDetailed(endpoint, localKey || undefined);
      }
      localError = fetchedLocal.error;
      const fetchedLocalModels = fetchedLocal.models;
      localModels = fetchedLocalModels.length > 0
        ? fetchedLocalModels
        : (cachedLocalModels && cachedLocalModels.endpoint === endpoint && cachedLocalModels.key === localCacheKey ? cachedLocalModels.models : []);
      if (fetchedLocalModels.length > 0) {
        cachedLocalModels = { endpoint, key: localCacheKey, models: localModels, at: Date.now() };
        cachedLocalEmpty = null;
      } else if (!localCacheHit) {
        cachedLocalEmpty = { endpoint, key: localCacheKey, at: Date.now() };
      }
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
      "gemini": geminiModels,
      "openai": openAiModels,
      "anthropic": anthropicModels,
      // Live catalogue when available, otherwise the built-in model list.
      "deepseek": deepseekModels,
      "openai-compatible": localModels,
      ...(subscription ? { [CHATGPT_SUBSCRIPTION_PROVIDER]: subscriptionResult.models } : {}),
      "_errors": { gemini: geminiError, openai: openAiError, anthropic: anthropicError, "openai-compatible": localError, deepseek: deepseekError,
        ...(subscription ? { [CHATGPT_SUBSCRIPTION_PROVIDER]: subscriptionResult.error } : {}) },
    });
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
    const body = await c.req.json();
    if (typeof body !== "object" || body === null || Array.isArray(body)) {
      return c.json({ error: "Invalid settings" }, 400);
    }
    const rawBody = body as Record<string, unknown>;
    const parsed = PartialSettingsSchema.safeParse(rawBody);
    if (!parsed.success) return c.json({error: "Invalid settings"}, 400);
    const parseResult = parsed.data;
    const current = loadSettings();
    if (Object.hasOwn(rawBody, "gt7UdpPort") && parseResult.gt7UdpPort !== current.gt7UdpPort && (!featureFlags().gt7 || process.env.GT7_UDP_PORT !== undefined)) {
      return c.json({ error: "GT7 port setting unavailable while the feature is disabled or the environment overrides the port" }, 409);
    }
    if (Object.hasOwn(rawBody, "recordingDirectory") && rawBody.recordingDirectory !== current.recordingDirectory) {
      return c.json({ error: "Use recording folder relocation", code: "RELOCATION_REQUIRED" }, 409);
    }
    if (Object.hasOwn(rawBody, "pocketTtsPath") && rawBody.pocketTtsPath !== current.pocketTtsPath && !isTrustedLocalRequest(c.req.raw)) {
      return c.json({ code: "forbidden", error: "Use the local RaceIQ desktop session." }, 403);
    }
    // Only merge keys explicitly sent in the request body (Zod partial applies defaults for missing fields)
    const provided: Record<string, unknown> = {};
    for (const key of Object.keys(rawBody)) {
      if (key in parseResult) provided[key] = (parseResult as Record<string, unknown>)[key];
    }
    if (provided.launchOnLogin === true && isDesktopStartupOwned()) {
      return c.json({ error: "Backend launch on login is not supported", code: "LAUNCH_ON_LOGIN_UNSUPPORTED" }, 409);
    }
    if (provided.keepRunningWhenClosed !== undefined && !isDesktopStartupOwned()) {
      return c.json({ error: "Keep running when closed is only available in the desktop app", code: "KEEP_RUNNING_UNSUPPORTED" }, 409);
    }
    const keepRunningWhenClosed = provided.keepRunningWhenClosed;
    delete provided.keepRunningWhenClosed;
    const merged = { ...current, ...provided };
    const subscriptionsToCheck = subscriptionFeatures.flatMap((feature) => {
      const next = selectedAiSettings(merged, feature);
      if (next.provider !== CHATGPT_SUBSCRIPTION_PROVIDER) return [];
      const prev = selectedAiSettings(current, feature);
      const enablesProfile = feature === "driverProfile" && merged.driverProfileBackgroundEnabled && !current.driverProfileBackgroundEnabled;
      return enablesProfile || next.provider !== prev.provider || next.model !== prev.model ? [{ feature, model: next.model }] : [];
    });
    if (subscriptionsToCheck.length) {
      if (!hasDirectLocalAiAccess()) return c.json({ code: "forbidden", error: "Use the local RaceIQ desktop session." }, 403);
      if (!chatGptAccounts) return c.json({ code: "unavailable", error: "ChatGPT is not available on this installation." }, 503);
      try {
        const binding = await chatGptAccounts.bindActive();
        const catalog = await getChatGptCatalog(binding);
        for (const { feature, model } of subscriptionsToCheck) {
          if (!catalog.some((entry) => entry.id === model && entry.features.includes(subscriptionCatalogFeature(feature)))) {
            return c.json({ code: "model_unavailable", error: "Choose an available ChatGPT model in Settings." }, 409);
          }
        }
      } catch (error) {
        const code = error instanceof ChatGptAccountError ? error.code : "upstream_unavailable";
        return c.json({ code, error: chatGptRecoveryMessage(error) ?? "ChatGPT did not complete the request. Try again." }, CHATGPT_SUBSCRIPTION_ERROR_STATUS[code]);
      }
    }
    if (!isRecordingRetentionPolicyValid(merged)) {
      return c.json({
        code: "INVALID_RETENTION_POLICY",
        error: "Automatic deletion must be scheduled after automatic downsampling.",
      }, 400);
    }
    const startedAt = performance.now();

    try {
      if ("udpPort" in provided && merged.udpPort !== udpListener.port) {
        await udpListener.restart(merged.udpPort);
      }
      if (merged.wsRefreshRate) {
        wsManager.setRefreshRate(merged.wsRefreshRate);
      }
      if (typeof merged.cacheMaxMB === "number") {
        setCacheMaxBytes(merged.cacheMaxMB * 1024 * 1024);
      }
      if (typeof keepRunningWhenClosed === "boolean") setKeepRunningWhenClosed(keepRunningWhenClosed);
      if ("launchOnLogin" in provided && isLaunchOnLoginSupported()) {
        if (merged.launchOnLogin) {
          enableLaunchOnLogin(getLaunchOnLoginExeDir());
        } else {
          disableLaunchOnLogin();
        }
      }
      saveSettings(merged);
      setRecordingFrequencyHz(merged.recordingFrequencyHz);
      const audioJustEnabled = !isRadioEnabledForAnyGame(current) && isRadioEnabledForAnyGame(merged);
      if (audioJustEnabled) void checkAutomaticLiveEngineerVoicePackUpdate().catch(() => {});
      if (provided.onboardingComplete) {
        wsManager.broadcastNotification({ type: "onboarding_complete" });
      }
      const durationMs = Math.round(performance.now() - startedAt);
      console.info(`[Settings] PUT /api/settings saved in ${durationMs}ms`);
      return c.json({ ...merged, resolvedRecordingDirectory: resolveRecordingDirectory() });
    } catch (err) {
      const durationMs = Math.round(performance.now() - startedAt);
      console.error(`[Settings] PUT /api/settings failed in ${durationMs}ms`, err instanceof Error ? err.message : String(err));
      return c.json({ error: `Failed to bind to port ${merged.udpPort}` }, 500);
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
        const name = f.substring(0, f.lastIndexOf("./index"));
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
