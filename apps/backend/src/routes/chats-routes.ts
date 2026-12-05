import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import { GameIdSchema } from "@raceiq/shared/games/ids";
import { z } from "zod";
import { getLapMetaById, getLapProcessingByIds } from "@raceiq/backend-core/db/lap-read-queries";
import { getExperiment } from "@raceiq/backend-core/db/experiment-queries";
import { resolveCarName } from "@raceiq/game-catalogs/racing/cars/resolve-name";
import { resolveTrackName } from "@raceiq/game-catalogs/racing/tracks/resolve-name";
import {
  getChatMemory,
  CHAT_RESOURCE_ID,
  parseThreadGeneration,
  listThreadGenerations,
  truncateChatAfterUserMessage,
  deleteChatLineage,
} from "@raceiq/assistant/ai/chat-agent";
import { forkThreadWithSummary, NothingToCompactError } from "@raceiq/assistant/ai/compact-thread";
import type { ProcessingMetadata } from "@raceiq/shared/racing/sessions/types";
import { loadSettings } from "@raceiq/backend-core/runtime/config/settings";
import { resolveAi } from "@raceiq/assistant/ai/ai-runtime";
import { chatGptRecoveryMessage } from "@raceiq/shared/integrations/ai/chatgpt-subscription";

const ChatsQuerySchema = z.object({
  gameId: GameIdSchema,
});

interface LapSummary {
  id: number;
  sessionId: number;
  lapNumber: number;
  lapTime: number;
  isValid: boolean;
  carName: string;
  trackName: string;
  carId: string;
  trackId: string;
  gameId: string;
  processing: ProcessingMetadata;
}

/** Setup-engineer (experiment) chat, keyed by session rather than laps. */
interface TuneSummary {
  id: number;
  seq: number;
  name: string;
  carName: string;
  gameId: string;
}

interface ChatRow {
  threadId: string;
  type: "analyse" | "compare" | "tune";
  laps: LapSummary[];
  /** Present for type === "tune". */
  tune?: TuneSummary;
  trackName: string;
  createdAt: string;
  updatedAt: string;
}

async function loadLapSummary(
  id: number,
  processingByLapId: ReadonlyMap<number, ProcessingMetadata>,
): Promise<LapSummary | null> {
  const processing = processingByLapId.get(id);
  if (!processing) return null;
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
        const linkedLapIds = new Set<number>();
        for (const thread of result.threads) {
          const id = parseThreadGeneration(thread.id).base;
          if (id.startsWith("lap-")) {
            const lapId = Number(id.slice(4));
            if (Number.isFinite(lapId)) linkedLapIds.add(lapId);
          } else if (id.startsWith("compare-")) {
            const parts = id.slice(8).split("-");
            if (parts.length !== 2) continue;
            const a = Number(parts[0]);
            const b = Number(parts[1]);
            if (Number.isFinite(a) && Number.isFinite(b)) {
              linkedLapIds.add(a);
              linkedLapIds.add(b);
            }
          }
        }
        const processingByLapId = new Map<number, ProcessingMetadata>(
          (await getLapProcessingByIds([...linkedLapIds])).map(({ id, processing }) => [id, processing] as const),
        );
        const rows: ChatRow[] = [];
        for (const t of result.threads) {
          const id = parseThreadGeneration(t.id).base;
          if (id.startsWith("lap-")) {
            const lapId = Number(id.slice(4));
            if (!Number.isFinite(lapId)) continue;
            const lap = await loadLapSummary(lapId, processingByLapId);
            if (!lap || lap.gameId !== gameId) continue;
            rows.push({
              threadId: id,
              type: "analyse",
              laps: [lap],
              trackName: lap.trackName,
              createdAt: t.createdAt instanceof Date ? t.createdAt.toISOString() : String(t.createdAt),
              updatedAt: t.updatedAt instanceof Date ? t.updatedAt.toISOString() : String(t.updatedAt),
            });
          } else if (id.startsWith("compare-")) {
            const parts = id.slice(8).split("-");
            if (parts.length !== 2) continue;
            const a = Number(parts[0]);
            const b = Number(parts[1]);
            if (!Number.isFinite(a) || !Number.isFinite(b)) continue;
            const [lapA, lapB] = await Promise.all([
              loadLapSummary(a, processingByLapId),
              loadLapSummary(b, processingByLapId),
            ]);
            if (!lapA || !lapB) continue;
            if (lapA.gameId !== gameId || lapB.gameId !== gameId) continue;
            rows.push({
              threadId: id,
              type: "compare",
              laps: [lapA, lapB],
              trackName: lapA.trackName,
              createdAt: t.createdAt instanceof Date ? t.createdAt.toISOString() : String(t.createdAt),
              updatedAt: t.updatedAt instanceof Date ? t.updatedAt.toISOString() : String(t.updatedAt),
            });
          } else if (id.startsWith("tune-session-")) {
            const sessionId = Number(id.slice("tune-session-".length));
            if (!Number.isFinite(sessionId)) continue;
            const session = await getExperiment(sessionId);
            if (!session || session.gameId !== gameId) continue;
            const carName = session.carName ?? resolveCarName(session.carId ?? "", session.gameId);
            const trackName = session.trackName ?? resolveTrackName(session.trackId ?? "", session.gameId);
            rows.push({
              threadId: id,
              type: "tune",
              laps: [],
              tune: { id: session.id, seq: session.seq, name: session.name, carName, gameId: session.gameId },
              trackName,
              createdAt: t.createdAt instanceof Date ? t.createdAt.toISOString() : String(t.createdAt),
              updatedAt: t.updatedAt instanceof Date ? t.updatedAt.toISOString() : String(t.updatedAt),
            });
          }
        }
        // Multiple generations of the same lineage share a base thread id
        // after stripping `~gN` above; collapse them to a single row, keeping
        // whichever generation was updated most recently.
        const byBase = new Map<string, ChatRow>();
        for (const row of rows) {
          const existing = byBase.get(row.threadId);
          if (!existing || row.updatedAt > existing.updatedAt) {
            byBase.set(row.threadId, row);
          }
        }
        const deduped = [...byBase.values()];
        deduped.sort((x, y) => y.updatedAt.localeCompare(x.updatedAt));
        return c.json({ chats: deduped });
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
