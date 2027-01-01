import { RequestContext } from "@mastra/core/request-context";
import { Effect, Semaphore } from "effect";
import type { Context } from "hono";
import { z } from "zod";
import { streamAgentTurnResponse } from "@raceiq/assistant/ai/agent-stream";
import { resolveAi } from "@raceiq/assistant/ai/ai-runtime";
import {
  CHAT_RESOURCE_ID, chatMemoryMessagesToUiMessages, ensureSystemPrompt, getChatMemory, listThreadGenerations, resolveActiveThread,
} from "@raceiq/assistant/ai/chat-agent";
import { CHAT_TURN_CONTEXT_KEY, CHAT_TURN_MESSAGES_KEY } from "@raceiq/assistant/ai/chat-message-context";
import { buildChatStreamOptions } from "@raceiq/assistant/ai/chat-stream-options";
import { createModelContext } from "@raceiq/assistant/ai/model-provider";
import { configureAiProviderEnvironment } from "@raceiq/assistant/ai/openai-compatible-provider";
import { defaultModelFor } from "@raceiq/assistant/ai/provider-capabilities";
import { unsupportedOperationMessage } from "@raceiq/assistant/ai/provider-error";
import type { loadSettings } from "@raceiq/runtime-config/settings";
import { chatGptRecoveryMessage, type ChatGptRequestUsage } from "@raceiq/shared/integrations/ai/chatgpt-subscription";
import type { PaintDesign } from "../contracts";
import type { PaintShopAgent } from "./agent/paint-shop-agent";
import { PAINT_SHOP_TURN_KEY, type PaintShopTurn } from "./agent/tools";
import type { PaintShop } from "./paint-shop";

export const PaintChatBody = z.object({ messages: z.array(z.any()), voice: z.boolean().optional() });

interface ChatServices {
  agent: PaintShopAgent;
  loadSettings: typeof loadSettings;
  shop: PaintShop;
}

interface AgentStreamBoundary {
  stream(messages: unknown[], options: { requestContext: RequestContext; memory: { thread: string; resource: string }; providerOptions: Record<string, unknown> }): Promise<unknown>;
}

const threadBase = (designId: string) => `paint-design-${designId}`;

const attempt = <T>(action: string, run: () => Promise<T>) => Effect.tryPromise({
  try: run,
  catch: cause => {
    console.error(`[PaintShop] Failed to ${action}:`, cause instanceof Error ? cause.message : "Unknown error");
    return cause;
  },
});

export const deletePaintChat = (designId: string) => attempt("clear the chat", async () => {
  const base = threadBase(designId);
  const threads = new Set([base, ...(await listThreadGenerations(base)).map(({ threadId }) => threadId)]);
  for (const threadId of threads) await getChatMemory().deleteThread(threadId);
});

export const readPaintChat = (designId: string) => attempt("load the chat", async () => {
  const memory = getChatMemory();
  const threadId = await resolveActiveThread(threadBase(designId));
  if (!await memory.getThreadById({ threadId })) return [];
  return chatMemoryMessagesToUiMessages((await memory.recall({ threadId, perPage: false })).messages ?? []);
}).pipe(Effect.catch(() => Effect.succeed([])));

export function sendPaintChat(c: Context, design: PaintDesign, body: z.infer<typeof PaintChatBody>, { agent, loadSettings, shop }: ChatServices) {
  const settings = loadSettings();
  const provider = settings.chatProvider;
  if (!provider) return Effect.succeed(c.json({ error: "No AI provider selected. Choose one in Settings → AI Chat." }, 400));
  const model = settings.chatModel || defaultModelFor(provider);
  return attempt("answer", async () => {
    await configureAiProviderEnvironment(provider, settings.localEndpoint || "http://localhost:1234/v1");
    const threadId = await resolveActiveThread(threadBase(design.id));
    const systemPrompt = `Car: ${design.carId}. Design "${design.name}", revision ${design.revision}:\n${JSON.stringify(design.document)}`;
    await ensureSystemPrompt(threadId, systemPrompt, "ac-evo");
    const requestContext = new RequestContext();
    const turn: PaintShopTurn = { designId: design.id, shop, inOrder: Semaphore.makeUnsafe(1) };
    requestContext.set(PAINT_SHOP_TURN_KEY, turn);
    requestContext.set(CHAT_TURN_CONTEXT_KEY, systemPrompt);
    requestContext.set(CHAT_TURN_MESSAGES_KEY, body.messages);
    const subscriptionUsage: (ChatGptRequestUsage | null)[] | undefined = provider === "chatgpt-subscription" ? [] : undefined;
    if (subscriptionUsage) createModelContext(await resolveAi("chat", settings, undefined, usage => subscriptionUsage.push(usage)), requestContext);
    const agentStream = await (agent as unknown as AgentStreamBoundary).stream(body.messages, {
      requestContext,
      memory: { thread: threadId, resource: CHAT_RESOURCE_ID },
      ...buildChatStreamOptions(provider, model, settings, body.voice),
    });
    return streamAgentTurnResponse({
      agentStream: agentStream as never,
      originalMessages: body.messages,
      memory: getChatMemory(),
      threadId,
      turnStartedAt: Date.now(),
      subscriptionUsage,
      diagnostic: { provider, model, operation: "paint-shop.stream", threadId, request: { systemPrompt, messages: body.messages } },
    });
  }).pipe(Effect.match({
    onSuccess: response => response,
    onFailure: cause => {
      const recovery = provider === "chatgpt-subscription" ? chatGptRecoveryMessage(cause) : unsupportedOperationMessage(cause);
      return c.json({ error: recovery ?? "Chat request failed. Check provider settings and retry." }, recovery ? 409 : 500);
    },
  }));
}
