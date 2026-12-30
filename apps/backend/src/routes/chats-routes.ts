import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import { GameIdSchema, type GameId } from "@raceiq/shared/games/ids";
import { Effect } from "effect";
import { z } from "zod";
import { getLapMetaById, getLapProcessingByIds } from "@raceiq/backend-core/db/lap-read-queries";
import { getExperiment } from "@raceiq/db/experiment-queries";
import { resolveCarName } from "@raceiq/game-catalogs/racing/cars/resolve-name";
import { resolveTrackName } from "@raceiq/game-catalogs/racing/tracks/resolve-name";
import {
  getChatMemory,
  CHAT_RESOURCE_ID,
  parseThreadGeneration,
  listThreadGenerations,
  truncateChatAfterUserMessage,
  deleteChatLineage,
  readFirstQuestion,
  storedChatGameId,
} from "@raceiq/assistant/ai/chat-agent";
import { forkThreadWithSummary, NothingToCompactError } from "@raceiq/assistant/ai/compact-thread";
import type { ChatLapSummary, ChatRow } from "@raceiq/shared/integrations/ai/chat-list";
import type { ProcessingMetadata } from "@raceiq/shared/racing/sessions/types";
import { loadSettings } from "@raceiq/runtime-config/settings";
import { resolveAi } from "@raceiq/assistant/ai/ai-runtime";
import { chatGptRecoveryMessage } from "@raceiq/shared/integrations/ai/chatgpt-subscription";

const ChatsQuerySchema = z.object({
  gameId: GameIdSchema,
});

function isoTimestamp(value: unknown): string {
  return value instanceof Date ? value.toISOString() : String(value);
}

function compareLapIds(id: string): [number, number] | null {
  const parts = id.slice(8).split("-");
  if (parts.length !== 2) return null;
  const a = Number(parts[0]);
  const b = Number(parts[1]);
  return Number.isFinite(a) && Number.isFinite(b) ? [a, b] : null;
}

/** Laps named by the thread id, or null when the chat is not about laps. */
function chatLapIds(threadId: string): number[] | null {
  if (threadId.startsWith("compare-")) return compareLapIds(threadId);
  if (!threadId.startsWith("lap-")) return null;
  const lapId = Number(threadId.slice(4));
  return Number.isFinite(lapId) ? [lapId] : null;
}

const CHAT_READ_CONCURRENCY = 8;

type ChatThread = Awaited<ReturnType<ReturnType<typeof getChatMemory>["listThreads"]>>["threads"][number];
type ExistingLaps = ReadonlyMap<number, Awaited<ReturnType<typeof getLapProcessingByIds>>[number]>;

/** Threads of each chat, oldest generation first. */
function groupByChat(threads: readonly ChatThread[]): Map<string, ChatThread[]> {
  const chats = new Map<string, ChatThread[]>();
  for (const thread of threads) {
    const { base } = parseThreadGeneration(thread.id);
    const generations = chats.get(base);
    if (generations) generations.push(thread);
    else chats.set(base, [thread]);
  }
  for (const generations of chats.values()) {
    generations.sort((a, b) => parseThreadGeneration(a.id).gen - parseThreadGeneration(b.id).gen);
  }
  return chats;
}

async function loadLapSummary(id: number, processing: ProcessingMetadata): Promise<ChatLapSummary | null> {
  const lap = await getLapMetaById(id, processing);
  if (!lap) return null;
  return {
    id,
    sessionId: lap.sessionId,
    lapNumber: lap.lapNumber,
    lapTime: lap.lapTime,
    isValid: lap.isValid,
    carName: resolveCarName(lap.carId, lap.gameId),
    trackName: resolveTrackName(lap.trackId, lap.gameId),
    carId: lap.carId,
    trackId: lap.trackId,
    gameId: lap.gameId ?? "",
    processing: lap.processing,
  };
}

type ChatRowDetails = Omit<ChatRow, "threadId" | "question" | "createdAt" | "updatedAt">;

async function lapChatDetails(
  lapIds: number[],
  generations: readonly ChatThread[],
  gameId: GameId,
  lapsById: ExistingLaps,
): Promise<ChatRowDetails | null> {
  const existing = lapIds.flatMap((id) => lapsById.get(id) ?? []);
  const inGame = existing.length > 0
    ? existing.every((lap) => lap.gameId === gameId)
    : storedChatGameId(generations) === gameId;
  if (!inGame) return null;
  const laps = (await Promise.all(existing.map((lap) => loadLapSummary(lap.id, lap.processing))))
    .filter((lap) => lap !== null);
  return { type: lapIds.length === 1 ? "analyse" : "compare", lapIds, laps, trackName: laps[0]?.trackName ?? "" };
}

async function experimentChatDetails(experimentId: number, gameId: GameId): Promise<ChatRowDetails | null> {
  const session = await getExperiment(experimentId);
  if (!session || session.gameId !== gameId) return null;
  return {
    type: "tune",
    lapIds: [],
    laps: [],
    tune: {
      id: session.id,
      seq: session.seq,
      name: session.name,
      carName: session.carName ?? resolveCarName(session.carId ?? "", session.gameId),
      trackId: session.trackId,
      gameId: session.gameId,
    },
    trackName: session.trackName ?? resolveTrackName(session.trackId ?? "", session.gameId),
  };
}

async function chatDetails(
  threadId: string,
  generations: readonly ChatThread[],
  gameId: GameId,
  lapsById: ExistingLaps,
): Promise<ChatRowDetails | null> {
  const lapIds = chatLapIds(threadId);
  if (lapIds) return lapChatDetails(lapIds, generations, gameId, lapsById);
  if (!threadId.startsWith("tune-session-")) return null;
  const experimentId = Number(threadId.slice("tune-session-".length));
  return Number.isFinite(experimentId) ? experimentChatDetails(experimentId, gameId) : null;
}

function listedChat(threadId: string, generations: readonly ChatThread[], gameId: GameId, lapsById: ExistingLaps) {
  return Effect.gen(function* () {
    const details = yield* Effect.tryPromise({
      try: () => chatDetails(threadId, generations, gameId, lapsById),
      catch: (cause) => cause,
    });
    if (!details) return null;
    const question = yield* Effect.tryPromise({
      try: () => readFirstQuestion(generations.map(({ id }) => id)),
      catch: (cause) => cause,
    }).pipe(Effect.catch((cause) => Effect.sync(() => {
      console.error(`[Chats] Failed to read the first question of ${threadId}:`, cause);
      return null;
    })));
    const latest = generations.reduce((newest, thread) =>
      isoTimestamp(thread.updatedAt) > isoTimestamp(newest.updatedAt) ? thread : newest);
    return {
      threadId,
      ...details,
      question,
      createdAt: isoTimestamp(latest.createdAt),
      updatedAt: isoTimestamp(latest.updatedAt),
    } satisfies ChatRow;
  });
}

export function createChatsRoutes(
  compactThread: typeof forkThreadWithSummary = forkThreadWithSummary,
) {
  return new Hono()
  // ── List chat sessions for a game ─────────────────────────
  .get(
    "/api/chats",
    zValidator("query", ChatsQuerySchema),
    async (c) => {
      const { gameId } = c.req.valid("query");
      try {
        const memory = getChatMemory();
        const result = await memory.listThreads({
          filter: { resourceId: CHAT_RESOURCE_ID },
          perPage: false,
        });
        const chats = [...groupByChat(result.threads)];
        const linkedLapIds = new Set(chats.flatMap(([threadId]) => chatLapIds(threadId) ?? []));
        const lapsById: ExistingLaps = new Map(
          (await getLapProcessingByIds([...linkedLapIds])).map((lap) => [lap.id, lap] as const),
        );
        const rows = await Effect.runPromise(Effect.forEach(
          chats,
          ([threadId, generations]) => listedChat(threadId, generations, gameId, lapsById),
          { concurrency: CHAT_READ_CONCURRENCY },
        ));
        const listed: ChatRow[] = rows.filter((row) => row !== null);
        listed.sort((x, y) => y.updatedAt.localeCompare(x.updatedAt));
        return c.json({ chats: listed });
      } catch (err: any) {
        console.error("[Chats] Failed to list:", err.message);
        return c.json({ chats: [], error: err.message }, 500);
      }
    }
  )

  // Export canonical records, not UI-normalized messages or a compacted summary.
  .get("/api/chats/:threadId/export", async (c) => {
    const { base } = parseThreadGeneration(c.req.param("threadId"));
    try {
      const memory = getChatMemory();
      const generations = await listThreadGenerations(base, memory);
      const threads = [];
      for (const generation of generations) {
        const thread = await memory.getThreadById({ threadId: generation.threadId });
        const { messages = [] } = await memory.recall({ threadId: generation.threadId, perPage: false });
        const systemPrompt = thread?.metadata?.raceiqSystemPrompt;
        threads.push({
          ...generation,
          thread,
          systemPrompt: typeof systemPrompt === "string" ? systemPrompt : null,
          systemPromptUnavailable: typeof systemPrompt !== "string",
          messages,
        });
      }
      c.header("Cache-Control", "no-store");
      return c.json({ formatVersion: 1, exportedAt: new Date().toISOString(), threadId: base, threads });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      console.error("[Chats] Failed to export:", message);
      return c.json({ error: "Could not export chat history" }, 500);
    }
  })

  // ── Delete a chat session (all generations) ────────────────
  .delete(
    "/api/chats/:threadId",
    async (c) => {
      const threadId = c.req.param("threadId");
      try {
        const { base } = parseThreadGeneration(threadId);
        await deleteChatLineage(base);
        return c.json({ ok: true });
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        console.error("[Chats] Failed to delete:", message);
        return c.json({ error: message }, 500);
      }
    }
  )

  // ── List the generations for a chat lineage ────────────────
  .get(
    "/api/chats/:threadId/generations",
    async (c) => {
      const threadId = c.req.param("threadId");
      const { base } = parseThreadGeneration(threadId);
      try {
        const gens = await listThreadGenerations(base);
        if (gens.length === 0) {
          return c.json({
            activeThreadId: base,
            generations: [{ threadId: base, generation: 1, active: true }],
          });
        }
        const maxGen = gens[gens.length - 1].generation;
        return c.json({
          activeThreadId: gens[gens.length - 1].threadId,
          generations: gens.map((g) => ({ ...g, active: g.generation === maxGen })),
        });
      } catch (err: any) {
        console.error("[Chats] Failed to list generations:", err.message);
        return c.json({ error: err.message }, 500);
      }
    },
  )

  // ── Fork a chat thread (summarize + start new generation) ──
  .post(
    "/api/chats/:threadId/compact",
    async (c) => {
      const threadId = c.req.param("threadId");
      const settings = loadSettings();
      try {
        const result = settings.chatProvider === "chatgpt-subscription"
          ? await compactThread(threadId, {
            summarize: async (prompt, system) => (await (await resolveAi("compaction", settings)).generateText({ prompt, system })).analysis,
          })
          : await compactThread(threadId);
        return c.json(result);
      } catch (err: unknown) {
        if (err instanceof NothingToCompactError) {
          return c.json({ error: err.message }, 422);
        }
        const message = err instanceof Error ? err.message : "Could not compact chat";
        console.error("[Chats] Failed to compact:", message);
        const recovery = settings.chatProvider === "chatgpt-subscription" ? chatGptRecoveryMessage(err) : null;
        return c.json({ error: recovery ?? message }, recovery ? 409 : 500);
      }
    },
  )

  // ── Regenerate from a persisted user prompt ─────────────────
  .post(
    "/api/chats/:threadId/regenerate",
    async (c) => {
      const threadId = c.req.param("threadId");
      const body = await c.req.json().catch(() => null) as { messageId?: unknown } | null;
      if (typeof body?.messageId !== "string" || !body.messageId) {
        return c.json({ error: "messageId is required" }, 400);
      }
      try {
        const result = await truncateChatAfterUserMessage(threadId, body.messageId);
        return c.json({ ok: true, prompt: result.prompt, messageId: result.messageId });
      } catch (err: any) {
        if (err?.message === "User message not found") {
          return c.json({ error: err.message }, 404);
        }
        console.error("[Chats] Failed to regenerate:", err?.message);
        return c.json({ error: err?.message ?? "Could not regenerate chat" }, 500);
      }
    },
  );
}

export const chatsRoutes = createChatsRoutes();
