/**
 * Shared Mastra memory store + thread/model helpers.
 *
 * Agents themselves are defined in `mastra-instance.ts`; this module owns the
 * persistent memory (LibSQL), the thread-id helpers, and the provider→Mastra
 * model-id mapping that the dynamic model resolvers use.
 */
import { Memory } from "@mastra/memory";
import { LibSQLStore } from "@mastra/libsql";
import { createClient } from "@libsql/client";
import { resolve } from "node:path";
import { cancelChatRun } from "./chat-run-registry";
import { sanitizeChatHistoryMessages, type ChatTurnMessage } from "./chat-message-context";
import { GameIdSchema, type GameId } from "@raceiq/shared/games/ids";

/**
 * Resolve the chat memory db path. Uses DATA_DIR env override when set,
 * otherwise anchors on `process.cwd()` so the same `data/chat-memory.db` is
 * used by both the running server and `mastra dev` (which bundles into
 * `.mastra/output/` and breaks `import.meta.url`-based path resolution).
 */
function chatMemoryDbPath(): string {
  const root = process.env.DATA_DIR ?? resolve(process.cwd(), "data");
  return `file:${root}/chat-memory.db`;
}

// Create the persistent store only when an AI operation first uses it.
let memory: Memory | undefined;

/** Get the shared memory instance for direct thread management. */
export function getChatMemory() {
  return (memory ??= new Memory({
    storage: new LibSQLStore({
      id: "chat-memory",
      client: createClient({ url: chatMemoryDbPath() }),
    }),
    options: { lastMessages: 50 },
  }));
}

export type DiagnosticChatSnapshot = {
  threads: Array<{ thread: unknown; messages: unknown[]; systemPrompt: string | null; systemPromptUnavailable: boolean }>;
  error: string | null;
  messageCount: number;
};

export async function collectDiagnosticChatContext(mem = getChatMemory()): Promise<DiagnosticChatSnapshot> {
  const output: DiagnosticChatSnapshot = { threads: [], error: null, messageCount: 0 };
  try {
    const listed = await (mem as unknown as { listThreads(args: unknown): Promise<{ threads: Array<{ id: string; metadata?: unknown }> }> }).listThreads({
      filter: { resourceId: CHAT_RESOURCE_ID }, perPage: false,
    });
    const threads = [...listed.threads].sort((a, b) => {
      const left = parseThreadGeneration(a.id);
      const right = parseThreadGeneration(b.id);
      if (left.base !== right.base) return left.base.localeCompare(right.base);
      return left.gen - right.gen || a.id.localeCompare(b.id);
    });
    for (const thread of threads) {
      try {
        const recalled = await mem.recall({ threadId: thread.id });
        const messages = recalled.messages ?? [];
        const metadata = thread.metadata && typeof thread.metadata === "object" ? thread.metadata as Record<string, unknown> : {};
        const prompt = typeof metadata.raceiqSystemPrompt === "string" ? metadata.raceiqSystemPrompt : null;
        output.threads.push({ thread, messages, systemPrompt: prompt, systemPromptUnavailable: prompt === null });
        output.messageCount += messages.length;
      } catch (error) {
        output.threads.push({ thread, messages: [{ type: "ai-chat-thread-error", error: String(error) }], systemPrompt: null, systemPromptUnavailable: true });
      }
    }
  } catch (error) {
    output.error = String(error);
  }
  return output;
}


/** Build the threadId for a lap's chat. */
export function chatThreadId(lapId: number): string {
  return `lap-${lapId}`;
}

/** Build the threadId for a experiment's setup chat (plan Phase D). */
export function tuneSessionThreadId(sessionId: number): string {
  return `tune-session-${sessionId}`;
}

/**
 * Build the threadId for a compare chat between two laps.
 * Uses canonical ordering (min,max) so order of selection doesn't matter.
 */
export function compareChatThreadId(idA: number, idB: number): string {
  const lo = Math.min(idA, idB);
  const hi = Math.max(idA, idB);
  return `compare-${lo}-${hi}`;
}

/** The resource ID used for all chat threads. */
export const CHAT_RESOURCE_ID = "raceiq";

/** Mastra stream options required to persist turns in the requested thread. */
export function chatMemoryOptions(threadId: string) {
  return { memory: { thread: threadId, resource: CHAT_RESOURCE_ID } } as const;
}

export type ChatExportMemory = {
  recall(args: { threadId: string }): Promise<{ messages?: unknown[] }>;
  saveMessages(args: { messages: unknown[] }): Promise<unknown>;
  getThreadById?: (args: { threadId: string }) => Promise<unknown>;
  createThread?: (args: { threadId: string; resourceId: string; metadata?: Record<string, unknown> }) => Promise<unknown>;
  updateThread?: (args: { id: string; title: string; metadata: Record<string, unknown> }) => Promise<unknown>;
  deleteThread?: (threadId: string) => Promise<unknown>;
};

type ChatThreadRecord = { id: string; title?: string; metadata?: Record<string, unknown> };

/** Persist initial prompt and the chat's game in thread metadata, once per generation. */
export async function ensureSystemPrompt(
  threadId: string,
  systemPrompt: string,
  gameId?: string,
  mem: ChatExportMemory = getChatMemory() as unknown as ChatExportMemory,
): Promise<void> {
  if (!systemPrompt.trim() || !mem.getThreadById) return;
  const thread = (await mem.getThreadById({ threadId })) as ChatThreadRecord | null;
  const missing = {
    ...(thread?.metadata?.raceiqSystemPrompt === undefined && { raceiqSystemPrompt: systemPrompt }),
    ...(gameId !== undefined && thread?.metadata?.raceiqGameId === undefined && { raceiqGameId: gameId }),
  };
  if (!thread) {
    if (mem.createThread) await mem.createThread({ threadId, resourceId: CHAT_RESOURCE_ID, metadata: missing });
    return;
  }
  if (Object.keys(missing).length === 0 || !mem.updateThread) return;
  await mem.updateThread({
    id: thread.id,
    title: thread.title ?? "",
    metadata: { ...thread.metadata, ...missing },
  });
}

/** The game a chat belongs to, from the metadata of any of its generations. */
export function storedChatGameId(generations: ReadonlyArray<{ metadata?: Record<string, unknown> }>): GameId | null {
  for (const { metadata } of generations) {
    const stored = GameIdSchema.safeParse(metadata?.raceiqGameId);
    if (stored.success) return stored.data;
  }
  // Lap chats from before the game was stored name it in their prompt.
  for (const { metadata } of generations) {
    if (typeof metadata?.raceiqSystemPrompt !== "string") continue;
    const line = /^Game ID: (.+)$/m.exec(metadata.raceiqSystemPrompt);
    const named = GameIdSchema.safeParse(line?.[1]?.trim());
    if (named.success) return named.data;
  }
  return null;
}

const QUESTION_MESSAGES_READ = 20;
const QUESTION_MAX_LENGTH = 160;

function shortenQuestion(text: string): string {
  if (text.length <= QUESTION_MAX_LENGTH) return text;
  const cut = text.slice(0, QUESTION_MAX_LENGTH - 1).replace(/[\uD800-\uDBFF]$/, "").trimEnd();
  return `${cut}…`;
}

/** First message the driver typed, looking through the given threads in order. */
export async function readFirstQuestion(threadIds: readonly string[]): Promise<string | null> {
  for (const threadId of threadIds) {
    const { messages } = await getChatMemory().recall({
      threadId,
      perPage: QUESTION_MESSAGES_READ,
      orderBy: { field: "createdAt", direction: "ASC" },
    });
    for (const message of sanitizeChatHistoryMessages(chatMemoryMessagesToUiMessages(messages))) {
      if (message.role !== "user") continue;
      const { metadata } = message as { metadata?: { deterministic?: unknown } };
      if (metadata?.deterministic === true) continue;
      const text = (message.parts as Array<{ type?: unknown; text?: unknown }>)
        .map((part) => part.type === "text" && typeof part.text === "string" ? part.text : "")
        .join(" ")
        .replace(/\s+/g, " ")
        .trim();
      if (text) return shortenQuestion(text);
    }
  }
  return null;
}

export async function getChatSystemPrompt(threadId: string, mem: ChatExportMemory = getChatMemory() as unknown as ChatExportMemory): Promise<string | undefined> {
  const thread = (await mem.getThreadById?.({ threadId })) as ChatThreadRecord | null | undefined;
  const value = thread?.metadata?.raceiqSystemPrompt;
  return typeof value === "string" ? value : undefined;
}

/** Convert canonical raw records to UI messages without reshaping parts. */
export function chatMemoryMessagesToUiMessages(messages: unknown[]): ChatTurnMessage[] {
  return messages
    .filter((message) => {
      const role = (message as { role?: unknown })?.role;
      return role === "user" || role === "assistant";
    })
    .map((message) => {
      const record = message as { id?: string; role?: string; metadata?: unknown; content?: { parts?: unknown[]; metadata?: unknown } };
      const parts = Array.isArray(record.content?.parts) ? record.content.parts : [];
      return {
        id: record.id,
        role: record.role,
        metadata: record.content?.metadata ?? record.metadata,
        parts: parts.map((part) => {
          const candidate = part as { type?: unknown; text?: unknown; reasoning?: unknown; details?: unknown[] };
          if (candidate.type !== "reasoning" || typeof candidate.text === "string") return part;
          const text = typeof candidate.reasoning === "string"
            ? candidate.reasoning
            : Array.isArray(candidate.details)
              ? candidate.details.filter((detail) => (detail as { type?: unknown })?.type === "text").map((detail) => (detail as { text?: unknown }).text ?? "").join("")
              : "";
          return text ? { ...(part as object), text } : part;
        }),
      };
    });
}
export function buildChatExport(systemPrompt: string | undefined, messages: unknown[]): { messages: unknown[] };
export function buildChatExport(messages: unknown[]): { messages: unknown[] };
export function buildChatExport(systemPromptOrMessages: string | undefined | unknown[], maybeMessages?: unknown[]) {
  const systemPrompt = typeof systemPromptOrMessages === "string" || systemPromptOrMessages === undefined ? systemPromptOrMessages : undefined;
  const messages = Array.isArray(systemPromptOrMessages) ? systemPromptOrMessages : (maybeMessages ?? []);
  const system = systemPrompt === undefined ? [] : [{
    role: "system",
    content: { format: 2, parts: [{ type: "text", text: systemPrompt }], content: systemPrompt },
  }];
  return { messages: [...system, ...messages.filter((message) => {
    const role = (message as { role?: unknown })?.role;
    return role === "user" || role === "assistant";
  })] };
}


// ─── Chat generations ──────────────────────────────────────────────────────
//
// A chat surface (lap / compare / experiment) can accumulate multiple
// "generations" over its lifetime. Generation 1 keeps the plain base id
// (`lap-42`) so existing single-thread chats stay valid with no migration.
// Later generations suffix `~g<N>` (`lap-42~g2`). `~g` is deliberately NOT a
// dash — a dash would break the `-`-split parsing of compare ids elsewhere —
// and is URL-unreserved so it survives `encodeURIComponent` in route params.
//
// The newest generation is the only writable one; older gens are a read-only
// archive. "Active" is derived by probing (`resolveActiveThread`) rather than
// stored — the deterministic id scheme makes probing cheap and keeps lineage
// out of any SQL table (it also rides on Mastra thread metadata at creation).

const GEN_SEP = "~g";

/** Split a (possibly suffixed) thread id into its base id and generation number. */
export function parseThreadGeneration(threadId: string): { base: string; gen: number } {
  const idx = threadId.lastIndexOf(GEN_SEP);
  if (idx === -1) return { base: threadId, gen: 1 };
  const gen = Number(threadId.slice(idx + GEN_SEP.length));
  if (!Number.isInteger(gen) || gen < 2) return { base: threadId, gen: 1 };
  return { base: threadId.slice(0, idx), gen };
}

/** Build the thread id for a given base + generation. Gen 1 is the bare base. */
export function generationThreadId(base: string, gen: number): string {
  return gen <= 1 ? base : `${base}${GEN_SEP}${gen}`;
}

/**
 * Minimal structural view of the memory these thread-probing helpers need.
 * Satisfied by the real Mastra `Memory` and by a plain fake in tests, so tests
 * can inject a store instead of reaching for `mock.module` — which is
 * PROCESS-global in Bun and would hand a stubbed `getChatMemory()` to every
 * later test file in the run.
 */
type ThreadProbeMemory = {
  getThreadById(args: { threadId: string }): Promise<{ id: string } | null>;
};

/**
 * List the existing generations for a base, ordered oldest→newest. Probes
 * upward from gen 1 (= base) until the first missing generation. Empty when the
 * base has never been chatted (no thread exists yet).
 *
 * `mem` defaults to the shared `getChatMemory()` singleton; pass a fake to
 * probe an alternate store (tests).
 */
export async function listThreadGenerations(
  base: string,
  mem: ThreadProbeMemory = getChatMemory(),
): Promise<Array<{ threadId: string; generation: number }>> {
  const out: Array<{ threadId: string; generation: number }> = [];
  for (let gen = 1; ; gen++) {
    const threadId = generationThreadId(base, gen);
    const thread = await mem.getThreadById({ threadId });
    if (!thread) break;
    out.push({ threadId, generation: gen });
  }
  return out;
}

export async function deleteChatLineage(baseThreadId: string, mem: ChatExportMemory = getChatMemory() as unknown as ChatExportMemory): Promise<void> {
  if (!mem.deleteThread || !mem.getThreadById) throw new Error("Chat memory cannot delete threads");
  const generations = await listThreadGenerations(baseThreadId, {
    getThreadById: mem.getThreadById.bind(mem) as ThreadProbeMemory["getThreadById"],
  });
  const ids = generations.map(({ threadId }) => threadId);
  if (!ids.includes(baseThreadId)) ids.unshift(baseThreadId);
  for (const threadId of ids) await cancelChatRun(threadId);
  for (const threadId of ids) await mem.deleteThread(threadId);
}

/**
 * Resolve the active (newest existing) thread id for a base. Returns the base
 * (gen 1) when nothing exists yet, so a first POST auto-creates gen 1 exactly
 * as before.
 */
export async function resolveActiveThread(
  base: string,
  mem: ThreadProbeMemory = getChatMemory(),
): Promise<string> {
  const gens = await listThreadGenerations(base, mem);
  return gens.length ? gens[gens.length - 1].threadId : base;
}

/**
 * Persist plain-markdown messages into a chat thread.
 *
 * Backward-compatible helper for single assistant message calls:
 * preserve existing exports while routing through the typed batch writer.
 */
export async function saveAssistantChatMessage(threadId: string, markdown: string): Promise<string> {
  const [id] = await saveChatMessages(threadId, [{ role: "assistant", markdown }]);
  return id;
}

/**
 * Persist an ordered batch of plain-markdown messages into a chat thread in a
 * single write. Batching keeps the requested order deterministic (each message
 * gets a strictly increasing createdAt) — a separate write per message can land
 * on the same millisecond and reorder on read. Distinct roles also stop the
 * MessageList reader collapsing consecutive same-role messages into one entry,
 * so a user+assistant pair renders as two separate turns.
 */
export async function saveChatMessages(
  threadId: string,
  entries: Array<{ role: "user" | "assistant"; markdown: string }>,
): Promise<string[]> {
  const mem = getChatMemory();
  const existing = await mem.getThreadById({ threadId });
  if (!existing) {
    await mem.createThread({ threadId, resourceId: CHAT_RESOURCE_ID });
  }
  // Derive the exact message shape saveMessages wants without importing the
  // (non-re-exported) MastraDBMessage type by name.
  type SaveMsg = Parameters<typeof mem.saveMessages>[0]["messages"][number];
  const base = Date.now();
  const messages = entries.map((entry, i) => {
    const id = crypto.randomUUID();
    return {
      id,
      role: entry.role,
      createdAt: new Date(base + i),
      threadId,
      resourceId: CHAT_RESOURCE_ID,
      type: "text",
      content: {
        format: 2,
        parts: [{ type: "text", text: entry.markdown }],
        content: entry.markdown,
        // Mark as a deterministic, tool/route-emitted note. These land in the
        // thread *during* an agent turn (e.g. a tool posting a note
        // per fork), so their createdAt can be newer than Mastra's trailing save
        // of the model's own assistant row. The reasoning-persistence poll must
        // not mistake one of these for the model's response and stamp a phantom
        // thinking block onto it — it skips any row carrying this flag.
        metadata: { deterministic: true },
      },
    } as SaveMsg;
  });
  await mem.saveMessages({ messages });
  return messages.map((m) => m.id);
}
type ChatMutationMemory = {
  recall(args: { threadId: string; perPage?: false }): Promise<{ messages?: unknown[] }>;
  deleteMessages(input: string[]): Promise<void>;
};

function messageText(message: any): string {
  if (typeof message?.content === "string") return message.content;
  if (typeof message?.content?.content === "string") return message.content.content;
  return Array.isArray(message?.content?.parts)
    ? message.content.parts.filter((part: any) => part?.type === "text").map((part: any) => part.text ?? "").join("")
    : "";
}

/** Retain history through one user prompt and remove its response and all later messages. */
export async function truncateChatAfterUserMessage(
  threadId: string,
  messageId: string,
  mem: ChatMutationMemory = getChatMemory(),
): Promise<{ messages: unknown[]; prompt: string; messageId: string }> {
  const messages = (await mem.recall({ threadId, perPage: false })).messages ?? [];
  const selectedIndex = messages.findIndex(message => {
    const user = message as { id?: string; role?: string; content?: { metadata?: { submittedMessageId?: string } } };
    return user?.role === "user" && (user.id === messageId || user.content?.metadata?.submittedMessageId === messageId);
  });
  if (selectedIndex < 0) throw new Error("User message not found");

  const removed = messages.slice(selectedIndex + 1);
  if (removed.length) await mem.deleteMessages(removed.map((message: any) => message.id));
  const selected = messages[selectedIndex] as { id: string };
  return { messages: messages.slice(0, selectedIndex + 1), prompt: messageText(selected), messageId: selected.id };
}
