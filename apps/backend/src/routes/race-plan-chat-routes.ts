import { RequestContext } from "@mastra/core/request-context";
import { zValidator } from "@hono/zod-validator";
import { Hono, type Context } from "hono";
import { z } from "zod";
import { defaultModelFor } from "@raceiq/assistant/ai/provider-capabilities";
import { endpointRequiresModel } from "@raceiq/shared/integrations/ai/providers";
import { buildChatStreamOptions } from "@raceiq/assistant/ai/chat-stream-options";
import { streamAgentTurnResponse } from "@raceiq/assistant/ai/agent-stream";
import {
  CHAT_RESOURCE_ID,
  chatMemoryMessagesToUiMessages,
  getChatMemory,
  ensureSystemPrompt,
  listThreadGenerations,
  resolveActiveThread,
} from "@raceiq/assistant/ai/chat-agent";
import { configureAiProviderEnvironment } from "@raceiq/assistant/ai/openai-compatible-provider";
import { CHAT_TURN_CONTEXT_KEY, CHAT_TURN_MESSAGES_KEY } from "@raceiq/assistant/ai/chat-message-context";
import { resolveAi } from "@raceiq/assistant/ai/ai-runtime";
import { createModelContext } from "@raceiq/assistant/ai/model-provider";
import { unsupportedOperationMessage } from "@raceiq/assistant/ai/provider-error";
import { chatGptRecoveryMessage, type ChatGptRequestUsage } from "@raceiq/shared/integrations/ai/chatgpt-subscription";
import { RacePlanDraftSchema, type RacePlanBaseline, type RacePlanInput } from "@raceiq/shared/racing/strategy/race-plan";
import { getRacePlan, loadPlanEvidence, planningRates, RacePlanNotFoundError, type PlanEvidenceLoader } from "@raceiq/race-strategy-core/server";
import { loadSettings } from "@raceiq/runtime-config/settings";
import { raceStrategistRuntimeAgent } from "../ai/agents";
import { RACE_STRATEGIST_TURN_KEY, type RaceStrategistTurn } from "../mastra/tools/race-strategist";

const PlanIdParam = z.object({ id: z.string().min(1).max(200) }).strict();
const DraftIdParam = z.object({ draftId: z.uuid() }).strict();
const StrategistChatBody = z.object({
  messages: z.array(z.any()),
  voice: z.boolean().optional(),
  draft: RacePlanDraftSchema,
  draftRevision: z.number().int().nonnegative(),
});
const AdoptBody = z.object({ draftId: z.uuid() }).strict();

const racePlanChatThreadId = (planId: string) => `race-plan-${planId}`;
const racePlanDraftChatThreadId = (draftId: string) => `race-plan-draft-${draftId}`;

type StrategistStreamBoundary = {
  stream: (messages: unknown[], options: { requestContext: RequestContext; memory: { thread: string; resource: string }; providerOptions: Record<string, unknown> }) => Promise<unknown>;
};

type RacePlanChatOverrides = Partial<{
  loadSettings: typeof loadSettings;
  loadEvidence: PlanEvidenceLoader;
  agent: StrategistStreamBoundary;
}>;

function strategistContext(draft: RacePlanInput, revision: number, baseline: RacePlanBaseline | null) {
  const evidence = baseline
    ? { stintsMeasured: baseline.sources.length, planningRates: planningRates(baseline, draft.generation?.safetyMarginFraction) }
    : "No completed stints with measured fuel, tire wear and pace for this car, track and weather. simulate_plan will fail; edit stints directly instead.";
  return [
    `Planner draft (revision ${revision}, unsaved edits included). Fuel unit: ${draft.fuelUnit === "L" ? "litres" : "fraction of a full tank"}.`,
    JSON.stringify({ ...draft, notes: draft.notes.slice(0, 500) }),
    `Measured evidence: ${JSON.stringify(evidence)}`,
  ].join("\n");
}

async function deleteThreads(base: string) {
  const memory = getChatMemory();
  const ids = new Set((await listThreadGenerations(base)).map(({ threadId }) => threadId));
  ids.add(base);
  for (const threadId of ids) await memory.deleteThread(threadId);
}

async function history(c: Context, base: string) {
  try {
    const memory = getChatMemory();
    const threadId = await resolveActiveThread(base);
    if (!await memory.getThreadById({ threadId })) return c.json({ messages: [] });
    const result = await memory.recall({ threadId, perPage: false });
    return c.json({ messages: chatMemoryMessagesToUiMessages(result.messages ?? []) });
  } catch (error) {
    console.error("[Strategist] Failed to load messages:", error instanceof Error ? error.message : "Unknown memory error");
    return c.json({ messages: [] });
  }
}

async function clear(c: Context, base: string) {
  try {
    await deleteThreads(base);
  } catch (error) {
    console.error("[Strategist] Failed to clear thread:", error instanceof Error ? error.message : "Unknown memory error");
    return c.json({ error: "Could not clear chat history. Retry." }, 500);
  }
  return c.json({ ok: true });
}

async function planExists(id: string) {
  try {
    await getRacePlan(id);
    return true;
  } catch (error) {
    if (error instanceof RacePlanNotFoundError) return false;
    throw error;
  }
}

export function createRacePlanChatRoutes(overrides: RacePlanChatOverrides = {}) {
  const settingsLoader = overrides.loadSettings ?? loadSettings;
  const loadEvidence = overrides.loadEvidence ?? loadPlanEvidence;
  const agent = overrides.agent ?? (raceStrategistRuntimeAgent as unknown as StrategistStreamBoundary);

  async function turn(c: Context, base: string, body: z.infer<typeof StrategistChatBody>) {
    const settings = settingsLoader();
    const chatProvider = settings.chatProvider;
    if (!chatProvider) return c.json({ error: "No AI provider selected. Choose one in Settings → AI Chat." }, 400);
    if (!settings.chatModel && endpointRequiresModel(chatProvider, settings.localEndpoint)) return c.json({ error: "No AI model selected. Choose one in Settings → AI Chat." }, 400);
    const chatModelLabel = settings.chatModel || defaultModelFor(chatProvider);
    const draft = body.draft as RacePlanInput;
    try {
      await configureAiProviderEnvironment(chatProvider, settings.localEndpoint || "http://localhost:1234/v1");
      const threadId = await resolveActiveThread(base);
      const baseline = await loadEvidence(draft);
      const systemPrompt = strategistContext(draft, body.draftRevision, baseline);
      await ensureSystemPrompt(threadId, systemPrompt);
      const requestContext = new RequestContext();
      const strategistTurn: RaceStrategistTurn = { draft, revision: body.draftRevision, simulations: new Map(), loadEvidence };
      requestContext.set(RACE_STRATEGIST_TURN_KEY, strategistTurn);
      requestContext.set(CHAT_TURN_CONTEXT_KEY, systemPrompt);
      requestContext.set(CHAT_TURN_MESSAGES_KEY, body.messages);
      const subscriptionUsage: (ChatGptRequestUsage | null)[] | undefined = chatProvider === "chatgpt-subscription" ? [] : undefined;
      if (subscriptionUsage) createModelContext(await resolveAi("chat", settings, undefined, (usage) => subscriptionUsage.push(usage)), requestContext);
      const stream = await agent.stream(body.messages, {
        requestContext,
        memory: { thread: threadId, resource: CHAT_RESOURCE_ID },
        ...buildChatStreamOptions(chatProvider, chatModelLabel, settings, body.voice),
      });
      return streamAgentTurnResponse({
        agentStream: stream as never,
        originalMessages: body.messages,
        memory: getChatMemory(),
        threadId,
        turnStartedAt: Date.now(),
        subscriptionUsage,
        diagnostic: { provider: chatProvider, model: chatModelLabel, operation: "race-strategist.stream", threadId, request: { systemPrompt, messages: body.messages } },
      });
    } catch (error) {
      console.error("[Strategist] Stream failed:", error instanceof Error ? error.message : "Unknown provider error");
      const recovery = chatProvider === "chatgpt-subscription" ? chatGptRecoveryMessage(error) : unsupportedOperationMessage(error);
      return c.json({ error: recovery ?? "Chat request failed. Check provider settings and retry." }, recovery ? 409 : 500);
    }
  }

  return new Hono()
    // A deleted plan takes its strategist conversation with it.
    .use("/api/race-plans/:id", async (c, next) => {
      await next();
      if (c.req.method !== "DELETE" || !c.res.ok) return;
      try {
        await deleteThreads(racePlanChatThreadId(c.req.param("id")));
      } catch (error) {
        console.error("[Strategist] Failed to delete plan chat:", error instanceof Error ? error.message : "Unknown memory error");
      }
    })
    .get("/api/race-plans/drafts/:draftId/chat", zValidator("param", DraftIdParam), (c) => history(c, racePlanDraftChatThreadId(c.req.valid("param").draftId)))
    .post("/api/race-plans/drafts/:draftId/chat", zValidator("param", DraftIdParam), zValidator("json", StrategistChatBody), (c) =>
      turn(c, racePlanDraftChatThreadId(c.req.valid("param").draftId), c.req.valid("json")))
    .delete("/api/race-plans/drafts/:draftId/chat", zValidator("param", DraftIdParam), (c) => clear(c, racePlanDraftChatThreadId(c.req.valid("param").draftId)))
    .get("/api/race-plans/:id/chat", zValidator("param", PlanIdParam), (c) => history(c, racePlanChatThreadId(c.req.valid("param").id)))
    .post("/api/race-plans/:id/chat", zValidator("param", PlanIdParam), zValidator("json", StrategistChatBody), async (c) => {
      const { id } = c.req.valid("param");
      if (!await planExists(id)) return c.json({ error: "Race plan not found", code: "RACE_PLAN_NOT_FOUND" }, 404);
      return turn(c, racePlanChatThreadId(id), c.req.valid("json"));
    })
    .delete("/api/race-plans/:id/chat", zValidator("param", PlanIdParam), (c) => clear(c, racePlanChatThreadId(c.req.valid("param").id)))
    .post("/api/race-plans/:id/chat/adopt", zValidator("param", PlanIdParam), zValidator("json", AdoptBody), async (c) => {
      const { id } = c.req.valid("param");
      if (!await planExists(id)) return c.json({ error: "Race plan not found", code: "RACE_PLAN_NOT_FOUND" }, 404);
      const memory = getChatMemory();
      const target = racePlanChatThreadId(id);
      const draftBase = racePlanDraftChatThreadId(c.req.valid("json").draftId);
      let targetCreated = false;
      try {
        if (await memory.getThreadById({ threadId: target })) return c.json({ error: "Race plan already has a chat", code: "CHAT_THREAD_EXISTS" }, 409);
        const generations = await listThreadGenerations(draftBase);
        const active = await resolveActiveThread(draftBase);
        const thread = await memory.getThreadById({ threadId: active });
        if (!thread) return c.json({ adopted: false });
        await memory.createThread({ threadId: target, resourceId: CHAT_RESOURCE_ID, metadata: thread.metadata });
        targetCreated = true;
        for (const { threadId: source } of generations) {
          const { messages } = await memory.recall({ threadId: source, perPage: false });
          if (messages.length === 0) continue;
          await memory.saveMessages({ messages: messages.map((message) => ({ ...message, id: crypto.randomUUID(), threadId: target })) });
        }
        await deleteThreads(draftBase);
        return c.json({ adopted: true });
      } catch (error) {
        console.error("[Strategist] Failed to adopt draft chat:", error instanceof Error ? error.message : "Unknown memory error");
        if (targetCreated) await memory.deleteThread(target).catch(() => undefined);
        return c.json({ error: "Could not move the draft chat to the plan. Retry." }, 500);
      }
    });
}

export const racePlanChatRoutes = createRacePlanChatRoutes();
