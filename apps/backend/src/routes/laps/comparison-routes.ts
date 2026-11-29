import { bindLapScope } from "@raceiq/assistant/mastra/tools/lap-scope";
import { defaultModelFor } from "@raceiq/assistant/ai/provider-capabilities";
import { MessageList } from "@mastra/core/agent";
import { zValidator } from "@hono/zod-validator";
import { Hono } from "hono";

import type { GameId } from "@raceiq/shared/games/ids";
import { gateChatImages } from "@raceiq/shared/integrations/ai/chat-vision";
import { openAiReasoningEffort } from "@raceiq/shared/integrations/ai/openai-reasoning";
import { getLapsByIds } from "@raceiq/backend-core/db/lap-read-queries";
import { deleteCompareAnalysis, getAnalysis, getCompareAnalysis, saveCompareAnalysis } from "@raceiq/backend-core/db/analysis-queries";
import { sanitizeAnalystOutput } from "@raceiq/backend-core/ai/schemas";
import { extractJson } from "@raceiq/assistant/ai/extract-json";
import { compareLaps } from "@raceiq/backend-core/lap-analysis/comparison";
import { getOrComputeLapInsightsBatch } from "@raceiq/backend-core/lap-analysis/metrics-store";
import { loadSettings } from "@raceiq/backend-core/runtime/config/settings";
import { resolveLapCorners, resolveLapSegments } from "../../tracks/corner-resolution";
import { buildCompareInsightsBlock } from "@raceiq/assistant/ai/insight-format";
import { buildCompareChatSystemPrompt } from "@raceiq/assistant/ai/compare-chat-prompt";
import { buildInputsComparePrompt, InputsCompareSchema, type PromptSegment } from "@raceiq/assistant/ai/inputs-compare-prompt";
import { compareChatAgent, compareEngineerAgent } from "../../ai/agents";
import { buildGoogleReasoningProviderOptions, buildGoogleThinkingProviderOptions } from "@raceiq/assistant/ai/google-provider-options";
import { beginAnalysisRun, finishAnalysisRun, getAnalysisRun } from "@raceiq/assistant/ai/analysis-run-registry";
import { streamAgentTurnResponse } from "@raceiq/assistant/ai/agent-stream";
import type { ChatGptRequestUsage } from "@raceiq/shared/integrations/ai/chatgpt-subscription";
import {
  CHAT_RESOURCE_ID,
  compareChatThreadId,
  generationThreadId,
  getChatMemory,
  ensureSystemPrompt,
  listThreadGenerations,
  resolveActiveThread,
} from "@raceiq/assistant/ai/chat-agent";
import { configureAiProviderEnvironment } from "@raceiq/assistant/ai/openai-compatible-provider";
import { CHAT_TURN_CONTEXT_KEY } from "@raceiq/assistant/ai/chat-message-context";
import { AnalyseQuerySchema, ChatBodySchema, CompareParamsSchema } from "./support";
import { linkedTuneSetupForLap, setupContextForLap } from "@raceiq/assistant/ai/lap-setup-context";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { resolveAi } from "@raceiq/assistant/ai/ai-runtime";
import { createModelContext } from "@raceiq/assistant/ai/model-provider";
import { consumeMastraGeneration } from "@raceiq/assistant/ai/stream-mastra-generation";
import { toClientAiError } from "@raceiq/assistant/ai/provider-error";
const inputsAnalysisRunKey = (idA: number, idB: number) =>
  `inputs:${Math.min(idA, idB)}:${Math.max(idA, idB)}`;


async function loadComparisonLaps(id1: number, id2: number) {
  const laps = await getLapsByIds([id1, id2], { parallelSessionDecodes: true });
  const byId = new Map(laps.map((lap) => [lap.id, lap]));
  return [byId.get(id1) ?? null, byId.get(id2) ?? null] as const;
}
type ComparisonLapContext = {
  id: number;
  gameId?: GameId | null;
  carId?: string | null;
  trackId?: string | null;
  carSetup?: string | null;
  telemetry: TelemetryPacket[];
  tuneId?: number | null;
};

async function sanitizeLapAnalysis(lap: ComparisonLapContext, analysis: string): Promise<string | undefined> {
  const linkedTune = await linkedTuneSetupForLap({ ...lap, gameId: lap.gameId ?? undefined });
  const context = setupContextForLap({
    id: lap.id,
    gameId: lap.gameId ?? undefined,
    carId: lap.carId,
    trackId: lap.trackId,
    carSetup: lap.carSetup,
    telemetry: lap.telemetry,
  }, undefined, linkedTune);
  const sanitized = sanitizeAnalystOutput(analysis, context, { requireMatchingProvenance: true });
  return sanitized.success ? JSON.stringify(sanitized.data) : undefined;
}

export const comparisonRoutes = new Hono()

  .get("/api/laps/:id1/compare/:id2/inputs-analyse/status", zValidator("param", CompareParamsSchema), (c) => {
    const { id1, id2 } = c.req.valid("param");
    return c.json(getAnalysisRun(inputsAnalysisRunKey(id1, id2)) ?? { status: "none" });
  })
  .post("/api/laps/:id1/compare/:id2/inputs-analyse", zValidator("param", CompareParamsSchema), zValidator("query", AnalyseQuerySchema), async (c) => {
    const { id1, id2 } = c.req.valid("param");
    const { regenerate, cacheOnly } = c.req.valid("query");
    if (id1 === id2) return c.json({ error: "Cannot compare a lap with itself" }, 400);

    // Cache lookup first
    if (!regenerate) {
      const cached = await getCompareAnalysis(id1, id2, "inputs");
      if (cached) {
        return c.json({
          analysis: cached.analysis,
          cached: true,
          usage: {
            inputTokens: cached.inputTokens,
            outputTokens: cached.outputTokens,
            costUsd: cached.costUsd,
            durationMs: cached.durationMs,
            model: cached.model,
          },
        });
      }
      if (cacheOnly) return c.json({ analysis: null, cached: false });
    }

    const [lapA, lapB] = await loadComparisonLaps(id1, id2);
    if (!lapA) return c.json({ error: `Lap ${id1} not found` }, 404);
    if (!lapB) return c.json({ error: `Lap ${id2} not found` }, 404);
    if (lapA.telemetry.length === 0 || lapB.telemetry.length === 0) return c.json({ error: "One or both laps have no telemetry data" }, 400);

    const trackIdentity = lapA.trackId ?? "";
    const trackSegments = await resolveLapSegments(trackIdentity, lapA.gameId);
    const corners = await resolveLapCorners(trackIdentity, lapA.gameId, lapA.telemetry, {
      segments: trackSegments,
    });

    const comparison = compareLaps(lapA.telemetry, lapB.telemetry, corners);

    const settings = loadSettings();

    // Named track segments (corners + straights) for the per-segment breakdown.
    // Game-specific, and carrying the official turn numbers so the breakdown
    // names corners the same way the map and the track guide do.
    const segments: PromptSegment[] | null =
      trackSegments.map((s) => ({
        name: s.name,
        type: s.type === "corner" ? ("corner" as const) : ("straight" as const),
        startFrac: s.startFrac,
        endFrac: s.endFrac,
        number: s.number,
        covers: s.covers,
        group: s.group,
        direction: s.direction,
      })) ?? null;

    const insights = await getOrComputeLapInsightsBatch([id1, id2]);

    const prompt = buildInputsComparePrompt(
      {
        id: id1,
        lapNumber: lapA.lapNumber,
        lapTime: lapA.lapTime,
        isValid: lapA.isValid,
        carId: lapA.carId,
        trackId: lapA.trackId,
        gameId: lapA.gameId as GameId | undefined,
      },
      {
        id: id2,
        lapNumber: lapB.lapNumber,
        lapTime: lapB.lapTime,
        isValid: lapB.isValid,
        carId: lapB.carId,
        trackId: lapB.trackId,
        gameId: lapB.gameId as GameId | undefined,
      },
      comparison,
      segments,
      undefined,
      buildCompareInsightsBlock("Lap A", lapA.telemetry, insights.get(id1) ?? []) +
        buildCompareInsightsBlock("Lap B", lapB.telemetry, insights.get(id2) ?? []),
    );

    // Set provider env vars before calling Mastra (the dynamic model resolver
    // reads settings at request time but env-based API keys must be in scope).
    if (!settings.aiProvider) {
      return c.json({ error: "No AI provider selected. Choose one in Settings → AI Analysis." }, 400);
    }
    await configureAiProviderEnvironment(settings.aiProvider, settings.localEndpoint || "http://localhost:1234/v1");
    const inputsRunKey = inputsAnalysisRunKey(id1, id2);
    if (!beginAnalysisRun(inputsRunKey)) {
      return c.json({ error: "Inputs comparison already in progress" }, 409);
    }

    try {
      const start = performance.now();
      const subscription = settings.aiProvider === "chatgpt-subscription";
      const requestContext = bindLapScope(subscription ? createModelContext(await resolveAi("analysis", settings)) : undefined, [id1, id2], lapA.gameId === lapB.gameId ? lapA.gameId : undefined);
      const options = {
        requestContext,
        structuredOutput: {
          schema: InputsCompareSchema,
          // LM Studio only accepts `response_format: json_schema` (it rejects
          // json_object), and for reasoning models such as qwen3.5 it emits the
          // schema-constrained JSON into `reasoning_content` while leaving
          // `content` empty — so no object is ever parsed and this route throws.
          // Prompt injection keeps the answer on the plain-text channel, which
          // those models fill normally. Hosted providers parse native structured
          // output fine, so only the local path opts in.
          ...(settings.aiProvider === "openai-compatible" || settings.aiProvider === "anthropic" ? { jsonPromptInjection: true } : {}),
        },
        // Every other AI route already caps output and disables reasoning on
        // local models (analyse, lap chat, compare chat). This one did not, so
        // a thinking model such as qwen3.5 could reason unboundedly and push the
        // request past Bun.serve's 255s idleTimeout — surfacing to the client as
        // a bare "socket hang up" from the Vite proxy.
        modelSettings: {
          // Leave enough output budget for the full structured comparison.
          maxOutputTokens: settings.aiProvider === "deepseek" ? 16384 : 8192,
          temperature: 0,
        },
        providerOptions: {
          openai: { reasoningEffort: openAiReasoningEffort(settings.aiProvider, settings.aiReasoningLevel) },
          google: buildGoogleThinkingProviderOptions(
            settings.aiModel || "gemini-flash-latest",
            settings.aiThinkingBudget,
          ) as never,
        },
      };
      const result = subscription
        ? await consumeMastraGeneration(compareEngineerAgent.stream(prompt, { ...options, modelSettings: { maxRetries: 0 } }), true)
        : await compareEngineerAgent.generate(prompt, options);
      const durationMs = Math.round(performance.now() - start);

      let object = (result as any).object;
      if (!object) {
        // Providers that receive the schema as prompt text (DeepSeek, Anthropic,
        // local servers) may answer with valid JSON wrapped in prose or fences.
        // Parse that instead of failing the whole comparison.
        const raw = typeof (result as any).text === "string" ? (result as any).text : "";
        if (raw.trim()) {
          try {
            object = InputsCompareSchema.parse(JSON.parse(extractJson(raw)));
          } catch (parseError) {
            console.warn(
              "[InputsCompare] structured output fallback failed:",
              parseError instanceof Error ? parseError.message.slice(0, 200) : String(parseError).slice(0, 200),
              "| raw:",
              raw.slice(0, 400),
            );
            object = undefined;
          }
        } else {
          console.warn("[InputsCompare] structured output missing and text channel was empty");
        }
      }
      if (!object) {
        throw new Error(
          settings.aiProvider === "openai-compatible"
            ? `Model "${settings.aiModel}" returned no output matching the expected structure. Some local models do not reliably emit structured JSON — try another model in Settings → AI Analysis.`
            : "Compare engineer returned no structured object",
        );
      }

      // Merge server-authoritative segment types into the model response so
      // named corners never appear as "straight". Match by name first; fall
      // back to positional order (both lists are emitted in the same order).
      if (Array.isArray(object.segments) && segments) {
        const byName = new Map(segments.map((s) => [s.name, s.type]));
        object.segments = object.segments.map((seg: any, i: number) => ({
          ...seg,
          type: byName.get(seg.name) ?? segments[i]?.type ?? "straight",
        }));
      }
      const analysisJson = JSON.stringify(object);
      const totalUsage = (result as any).totalUsage ?? (result as any).usage ?? {};
      const usage = {
        inputTokens: totalUsage.inputTokens ?? totalUsage.promptTokens ?? 0,
        outputTokens: totalUsage.outputTokens ?? totalUsage.completionTokens ?? 0,
        costUsd: 0,
        durationMs,
        model: settings.aiModel || settings.aiProvider,
      };
      await saveCompareAnalysis(id1, id2, analysisJson, usage, "inputs");
      return c.json({ analysis: analysisJson, cached: false, usage });
    } catch (err: any) {
      console.error("[InputsCompare] Failed:", err.message);
      return c.json({ error: err.message }, err.message.includes("timed out") ? 504 : 500);
    } finally {
      finishAnalysisRun(inputsRunKey);
    }
  })

  .delete("/api/laps/:id1/compare/:id2/inputs-analyse", zValidator("param", CompareParamsSchema), async (c) => {
    const { id1, id2 } = c.req.valid("param");
    try {
      await deleteCompareAnalysis(id1, id2, "inputs");
    } catch (err: any) {
      console.error("[InputsCompare] Failed to clear:", err.message);
    }
    return c.json({ ok: true });
  })

  .get("/api/laps/:id1/compare/:id2/chat", zValidator("param", CompareParamsSchema), async (c) => {
    const { id1, id2 } = c.req.valid("param");
    try {
      const memory = getChatMemory();
      const base = compareChatThreadId(id1, id2);
      const genParam = Number(c.req.query("gen"));
      const threadId = Number.isInteger(genParam) && genParam >= 1
        ? generationThreadId(base, genParam)
        : await resolveActiveThread(base);
      const thread = await memory.getThreadById({ threadId });
      if (!thread) return c.json({ messages: [] });
      const result = await memory.recall({ threadId });
      const raw = result.messages ?? [];

      const list = new MessageList({ threadId, resourceId: CHAT_RESOURCE_ID });
      list.add(raw, "memory");
      const uiMessages = list.get.all.aiV5
        .ui()
        .filter((m) => m.role === "user" || m.role === "assistant");

      return c.json({ messages: uiMessages });
    } catch (err: any) {
      console.error("[CompareChat] Failed to load messages:", err.message);
      return c.json({ messages: [] });
    }
  })

  .post("/api/laps/:id1/compare/:id2/chat", zValidator("param", CompareParamsSchema), zValidator("json", ChatBodySchema), async (c) => {
    const { id1, id2 } = c.req.valid("param");
    const { messages } = c.req.valid("json");
    if (id1 === id2) return c.json({ error: "Cannot compare a lap with itself" }, 400);

    const [lapA, lapB] = await loadComparisonLaps(id1, id2);
    if (!lapA) return c.json({ error: `Lap ${id1} not found` }, 404);
    if (!lapB) return c.json({ error: `Lap ${id2} not found` }, 404);
    if (lapA.telemetry.length === 0 || lapB.telemetry.length === 0) return c.json({ error: "One or both laps have no telemetry data" }, 400);

    const cachedA = await getAnalysis(id1);
    const cachedB = await getAnalysis(id2);
    if (!cachedA || !cachedB) {
      return c.json({ error: "Both laps must be analysed before chatting. Run analysis on each lap first." }, 400);
    }

    const trackIdentity = lapA.trackId;
    const corners = await resolveLapCorners(trackIdentity, lapA.gameId, lapA.telemetry);

    const comparison = compareLaps(lapA.telemetry, lapB.telemetry, corners);

    const insights = await getOrComputeLapInsightsBatch([id1, id2]);

    const [analysisA, analysisB] = await Promise.all([
      sanitizeLapAnalysis(lapA, cachedA.analysis),
      sanitizeLapAnalysis(lapB, cachedB.analysis),
    ]);
    if (!analysisA || !analysisB) {
      return c.json({ error: "One or both cached analyses are invalid. Run analysis again before chatting." }, 400);
    }
    const settings = loadSettings();
    const systemPrompt = buildCompareChatSystemPrompt(
      {
        id: id1,
        lapNumber: lapA.lapNumber,
        lapTime: lapA.lapTime,
        isValid: lapA.isValid,
        carId: lapA.carId,
        trackId: lapA.trackId,
        gameId: lapA.gameId as GameId | undefined,
      },
      {
        id: id2,
        lapNumber: lapB.lapNumber,
        lapTime: lapB.lapTime,
        isValid: lapB.isValid,
        carId: lapB.carId,
        trackId: lapB.trackId,
        gameId: lapB.gameId as GameId | undefined,
      },
      comparison,
      analysisA,
      analysisB,
      settings.unit,
      settings.temperatureUnit,
      settings.language,
      buildCompareInsightsBlock("Lap A", lapA.telemetry, insights.get(id1) ?? []) +
        buildCompareInsightsBlock("Lap B", lapB.telemetry, insights.get(id2) ?? []),
    );

    const chatProvider = settings.chatProvider;
    if (!chatProvider) {
      return c.json({ error: "No AI provider selected. Choose one in Settings → AI Chat." }, 400);
    }

    const chatModelLabel = settings.chatModel
      || (defaultModelFor(chatProvider));
    // Gate on the stored model, never on the defaulted label: an empty
    // chatModel must not resolve to an image-capable model implicitly.
    const imageGate = gateChatImages(chatProvider, settings.chatModel, messages);
    if (!imageGate.allowed) {
      return c.json({ error: "This chat model has no verified image support. Remove the image or choose an image-capable chat model." }, 400);
    }
    await configureAiProviderEnvironment(chatProvider, settings.localEndpoint || "http://localhost:1234/v1");

    const threadId = await resolveActiveThread(compareChatThreadId(id1, id2));
    await ensureSystemPrompt(threadId, systemPrompt);
    const turnStartedAt = Date.now();
    try {
      const requestContext = bindLapScope(undefined, [id1, id2], lapA.gameId === lapB.gameId ? lapA.gameId : undefined);
      const subscriptionUsage: (ChatGptRequestUsage | null)[] | undefined = chatProvider === "chatgpt-subscription" ? [] : undefined;
      if (subscriptionUsage) createModelContext(await resolveAi("chat", settings, undefined, (usage) => subscriptionUsage.push(usage)), requestContext);
      requestContext.set(CHAT_TURN_CONTEXT_KEY, systemPrompt);
      const stream = await compareChatAgent.stream(
        messages,
        {
          requestContext,
          memory: { thread: threadId, resource: CHAT_RESOURCE_ID },
          providerOptions: {
            openai: { reasoningEffort: openAiReasoningEffort(chatProvider, settings.chatReasoningLevel) },
            google: buildGoogleReasoningProviderOptions(chatModelLabel, settings.chatThinkingBudget) as never,
          },
        },
      );

      return streamAgentTurnResponse({
        agentStream: stream,
        originalMessages: messages,
        memory: getChatMemory(),
        threadId,
        turnStartedAt,
        subscriptionUsage,
        diagnostic: {
          provider: chatProvider,
          model: chatModelLabel,
          operation: "compare-chat.stream",
          threadId,
          request: { systemPrompt, messages },
        },
      });
    } catch (err: any) {
      console.error("[CompareChat] Stream failed:", err.message);
      if (chatProvider === "chatgpt-subscription") return c.json({ error: toClientAiError(err).message }, 409);
      return c.json({ error: "Chat request failed. Check provider settings and retry." }, 500);
    }
  })

  .delete("/api/laps/:id1/compare/:id2/chat", zValidator("param", CompareParamsSchema), async (c) => {
    const { id1, id2 } = c.req.valid("param");
    try {
      const memory = getChatMemory();
      const base = compareChatThreadId(id1, id2);
      const gens = await listThreadGenerations(base);
      const ids = new Set(gens.map((g) => g.threadId));
      ids.add(base);
      for (const threadId of ids) {
        await memory.deleteThread(threadId);
      }
    } catch (err: any) {
      console.error("[CompareChat] Failed to clear thread:", err.message);
    }
    return c.json({ ok: true });
  });
