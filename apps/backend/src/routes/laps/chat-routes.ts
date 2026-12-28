import { allowReferenceLap, bindLapScope } from "@raceiq/assistant/mastra/tools/lap-scope";
import { bindCornerCoaching } from "../../ai/corner-coaching";
import { bindSegmentGaps, recalledLapOverview, lapOverviewContextKey } from "@raceiq/assistant/mastra/tools/segment-gaps";
import { defaultModelFor } from "@raceiq/assistant/ai/provider-capabilities";
import { RequestContext } from "@mastra/core/request-context";
import { zValidator } from "@hono/zod-validator";
import { Hono } from "hono";

import { z } from "zod";
import { IdParamSchema } from "@raceiq/shared/platform/http/route-schemas";
import { gateChatImages } from "@raceiq/shared/integrations/ai/chat-vision";
import { chatGptRecoveryMessage } from "@raceiq/shared/integrations/ai/chatgpt-subscription";
import type { ChatGptRequestUsage } from "@raceiq/shared/integrations/ai/chatgpt-subscription";
import type { Tune } from "@raceiq/shared/racing/tuning/types";
import { getLapById, getSessionLaps } from "@raceiq/backend-core/db/lap-read-queries";
import { getTuneById as getDbTune } from "@raceiq/db/tune-queries";
import { getAnalysis } from "@raceiq/db/analysis-queries";
import { sanitizeAnalystOutput } from "@raceiq/game-sdk/ai/schemas";
import { setupContextForLap } from "@raceiq/assistant/ai/lap-setup-context";
import { isCurrentLapReport } from "@raceiq/assistant/ai/lap-evidence";
import { resolveLapCorners, resolveLapSegments } from "../../tracks/corner-resolution";
import { loadSettings } from "@raceiq/runtime-config/settings";
import { buildChatSystemPrompt } from "@raceiq/assistant/ai/chat-prompt";
import { buildChatStreamOptions } from "@raceiq/assistant/ai/chat-stream-options";
import { streamAgentTurnResponse } from "@raceiq/assistant/ai/agent-stream";
import { lapChatRuntimeAgent } from "../../ai/agents";
import {
  CHAT_RESOURCE_ID,
  chatMemoryMessagesToUiMessages,
  chatThreadId,
  generationThreadId,
  getChatMemory,
  ensureSystemPrompt,
  listThreadGenerations,
  resolveActiveThread,
} from "@raceiq/assistant/ai/chat-agent";
import { configureAiProviderEnvironment } from "@raceiq/assistant/ai/openai-compatible-provider";
import { CHAT_TURN_CONTEXT_KEY, CHAT_TURN_MESSAGES_KEY } from "@raceiq/assistant/ai/chat-message-context";
import { ChatBodySchema } from "./support";
import { parseTuneRow } from "@raceiq/setups/server";
import { resolveAi } from "@raceiq/assistant/ai/ai-runtime";
import { createModelContext } from "@raceiq/assistant/ai/model-provider";

const ChatMessageParamsSchema = IdParamSchema.extend({
  messageId: z.string().min(1).max(256).regex(/^\S+$/),
});
type LapChatAgentStreamBoundary = {
  stream: (
    messages: unknown[],
    options: {
      requestContext: RequestContext;
      memory: { thread: string; resource: string };
      providerOptions: Record<string, unknown>;
    },
  ) => Promise<unknown>;
};

type ChatRouteOverrides = Partial<{
  getLapById: typeof getLapById;
  getAnalysis: typeof getAnalysis;
  loadSettings: typeof loadSettings;
  resolveLapCorners: typeof resolveLapCorners;
  buildChatSystemPrompt: typeof buildChatSystemPrompt;
  streamAgentTurnResponse: typeof streamAgentTurnResponse;
  lapChatAgent: LapChatAgentStreamBoundary;
  resolveActiveThread: typeof resolveActiveThread;
  ensureSystemPrompt: typeof ensureSystemPrompt;
  getChatMemory: typeof getChatMemory;
  configureAiProviderEnvironment: typeof configureAiProviderEnvironment;
}>;

export function createChatRoutes(overrides: ChatRouteOverrides = {}) {
  const loadLap = overrides.getLapById ?? getLapById;
  const loadAnalysis = overrides.getAnalysis ?? getAnalysis;
  const settingsLoader = overrides.loadSettings ?? loadSettings;
  const resolveCorners = overrides.resolveLapCorners ?? resolveLapCorners;
  const promptBuilder = overrides.buildChatSystemPrompt ?? buildChatSystemPrompt;
  const streamResponse = overrides.streamAgentTurnResponse ?? streamAgentTurnResponse;
  const agent: LapChatAgentStreamBoundary = overrides.lapChatAgent ?? (lapChatRuntimeAgent as unknown as LapChatAgentStreamBoundary);
  const activeThread = overrides.resolveActiveThread ?? resolveActiveThread;
  const saveSystemPrompt = overrides.ensureSystemPrompt ?? ensureSystemPrompt;
  const memoryProvider = overrides.getChatMemory ?? getChatMemory;
  const configureProvider = overrides.configureAiProviderEnvironment ?? configureAiProviderEnvironment;
  return new Hono()
    .get("/api/laps/:id/chat", zValidator("param", IdParamSchema), async (c) => {
    const { id } = c.req.valid("param");
      try {
      const memory = memoryProvider();
      const base = chatThreadId(id);
      const genParam = Number(c.req.query("gen"));
      const threadId = Number.isInteger(genParam) && genParam >= 1
        ? generationThreadId(base, genParam)
        : await activeThread(base);
      const thread = await memory.getThreadById({ threadId });
      if (!thread) return c.json({ messages: [] });
      const result = await memory.recall({ threadId });
      const raw = result.messages ?? [];

      return c.json({ messages: chatMemoryMessagesToUiMessages(raw) });
    } catch (err: any) {
      console.error("[Chat] Failed to load messages:", err.message);
      return c.json({ messages: [] });
    }
  })

  .post("/api/laps/:id/chat", zValidator("param", IdParamSchema), zValidator("json", ChatBodySchema), async (c) => {
    const { id } = c.req.valid("param");
    const { messages, voice } = c.req.valid("json");

    const lap = await loadLap(id);
    if (!lap) return c.json({ error: "Lap not found" }, 404);
    if (lap.telemetry.length === 0) return c.json({ error: "No telemetry data" }, 400);

    const settings = settingsLoader();
    const trackIdentity = lap.trackId;
    // Official track segments first, then stored corners and telemetry detection,
    // so AI card jumps use the same turn labels as Analyse.
    const corners = await resolveCorners(trackIdentity, lap.gameId, lap.telemetry);

    // Load tune if linked
    let parsedTune: Tune | undefined;
    let linkedTune: { id: number; gameId: string; carId: string; trackId: string | null; settings: unknown } | undefined;
    if (lap.tuneId) {
      const dbTune = await getDbTune(lap.tuneId);
      if (dbTune && dbTune.gameId === lap.gameId && dbTune.carId === lap.carId &&
        (dbTune.trackId == null || dbTune.trackId === lap.trackId)) {
        try {
          const candidate = parseTuneRow(dbTune);
          if (candidate.settings && typeof candidate.settings === "object" && !Array.isArray(candidate.settings)) {
            parsedTune = candidate as unknown as Tune;
            linkedTune = {
              id: dbTune.id,
              gameId: dbTune.gameId,
              carId: dbTune.carId,
              trackId: dbTune.trackId,
              settings: candidate.settings,
            };
          }
        } catch (error) {
          // An unreadable stored setup is unavailable, not a reason to fail text chat.
          if (!(error instanceof SyntaxError)) throw error;
        }
      }
    }

    const setupContext = setupContextForLap({
      id: Number(id),
      gameId: lap.gameId,
      carId: lap.carId,
      trackId: lap.trackId,
      carSetup: lap.carSetup,
      telemetry: lap.telemetry,
    }, undefined, linkedTune);
    const cached = await loadAnalysis(id);
    let analysisJson = cached?.staleReason ? undefined : cached?.analysis;
    if (analysisJson) {
      const sanitized = sanitizeAnalystOutput(analysisJson, setupContext, { requireMatchingProvenance: true });
      analysisJson = sanitized.success && isCurrentLapReport(sanitized.data) ? JSON.stringify(sanitized.data) : undefined;
    }
    // Build chat prompt
    const systemPrompt = promptBuilder(lap, lap.telemetry, corners, settings.unit, settings.temperatureUnit, parsedTune, analysisJson, settings.language);
    // Provider/key/model plumbing — inlined from the old startChatStream
    // helper (removed, was the NDJSON transport's shared provider setup)
    // since this route now speaks the AI SDK v5 UI-message-stream
    // protocol instead).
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
      const error = imageGate.capability === "unsupported"
        ? "This chat model does not support images. Remove the image or choose a verified image-capable chat model."
        : "Image support for this chat model is unknown. Remove the image or choose a verified image-capable chat model.";
      return c.json({ error }, 400);
    }
    await configureProvider(chatProvider, settings.localEndpoint || "http://localhost:1234/v1");
    const threadId = await activeThread(chatThreadId(id));
    await saveSystemPrompt(threadId, systemPrompt);
    const turnStartedAt = Date.now();
    try {
      const requestContext = bindLapScope(undefined, [id], lap.gameId, lap.trackId);
      requestContext.set("gameId", lap.gameId);
      const sessionLaps = lap.gameId ? await getSessionLaps(lap.gameId, lap.sessionId) : [];
      for (const sessionLap of sessionLaps) {
        if (sessionLap.id !== id) allowReferenceLap(requestContext, sessionLap.id);
      }
      bindSegmentGaps(requestContext, lap, resolveLapSegments);
      bindCornerCoaching(requestContext, { lap, sessionLaps });
      const subscriptionUsage: (ChatGptRequestUsage | null)[] | undefined = chatProvider === "chatgpt-subscription" ? [] : undefined;
      if (subscriptionUsage) createModelContext(await resolveAi("chat", settings, undefined, (usage) => subscriptionUsage.push(usage)), requestContext);
      const history = await memoryProvider().recall({ threadId });
      const overview = await recalledLapOverview(lap, chatMemoryMessagesToUiMessages(history.messages ?? []));
      requestContext.set(lapOverviewContextKey, overview);
      const recalledReference = (overview.get_segment_gaps as { referenceLapId?: number } | undefined)?.referenceLapId;
      if (recalledReference) allowReferenceLap(requestContext, recalledReference);
      requestContext.set(CHAT_TURN_CONTEXT_KEY, Object.keys(overview).length
        ? `${systemPrompt}\n\nPreviously measured overview for this lap and current reference (reuse without calling these tools):\n${JSON.stringify(overview)}`
        : systemPrompt);
      requestContext.set(CHAT_TURN_MESSAGES_KEY, messages);
      const stream = await agent.stream(
        messages,
        {
          requestContext,
          memory: { thread: threadId, resource: CHAT_RESOURCE_ID },
          ...buildChatStreamOptions(chatProvider, chatModelLabel, settings, voice),
        },
      );

      return streamResponse({
        agentStream: stream as never,
        originalMessages: messages,
        memory: memoryProvider(),
        threadId,
        turnStartedAt,
        subscriptionUsage,
        diagnostic: {
          provider: chatProvider,
          model: chatModelLabel,
          operation: "chat.stream",
          threadId,
          request: { systemPrompt, messages },
        },
      });
    } catch (err: unknown) {
      console.error("[Chat] Stream failed:", err instanceof Error ? err.message : "Unknown provider error");
      const recovery = chatProvider === "chatgpt-subscription" ? chatGptRecoveryMessage(err) : null;
      return c.json({ error: recovery ?? "Chat request failed. Check provider settings and retry." }, recovery ? 409 : 500);
    }
  })

  .delete("/api/laps/:id/chat/messages/:messageId", zValidator("param", ChatMessageParamsSchema), async (c) => {
    const { id, messageId } = c.req.valid("param");
    try {
      if (!await loadLap(id)) return c.json({ error: "Lap not found" }, 404);
      const memory = memoryProvider();
      const base = chatThreadId(id);
      const generations = await listThreadGenerations(base);
      const threadIds = new Set(generations.map(({ threadId }) => threadId));
      threadIds.add(base);
      for (const threadId of threadIds) {
        const { messages } = await memory.recall({ threadId });
        const userTurn = (messages ?? []).find((item: unknown) =>
          item && typeof item === "object" && "id" in item && item.id === messageId && "role" in item && item.role === "user",
        );
        if (userTurn) {
          await memory.deleteMessages([messageId]);
          break;
        }
      }
      // Non-persisted failed turns are valid delete targets: local UI removal
      // must not depend on the first provider request having reached memory.
      return c.json({ ok: true });
    } catch (error) {
      console.error("[Chat] Failed to remove submitted turn:", error instanceof Error ? error.message : "Unknown memory error");
      return c.json({ error: "Could not remove this message. Retry, or clear chat history." }, 500);
    }
  })

  .delete("/api/laps/:id/chat", zValidator("param", IdParamSchema), async (c) => {
    const { id } = c.req.valid("param");
    try {
      const memory = memoryProvider();
      const base = chatThreadId(id);
      const gens = await listThreadGenerations(base);
      const ids = new Set(gens.map((g) => g.threadId));
      ids.add(base);
      for (const threadId of ids) {
        await memory.deleteThread(threadId);
      }
    } catch (error: unknown) {
      console.error("[Chat] Failed to clear thread:", error instanceof Error ? error.message : "Unknown memory error");
      return c.json({ error: "Could not clear chat history. Retry." }, 500);
    }
    return c.json({ ok: true });
  });
}

export const chatRoutes = createChatRoutes();
