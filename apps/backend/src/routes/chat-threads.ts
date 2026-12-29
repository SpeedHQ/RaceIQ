import {
  generationThreadId,
  listThreadGenerations,
  resolveActiveThread,
} from "@raceiq/assistant/ai/chat-agent";

export async function requestedThreadId(base: string, gen: string | undefined): Promise<string> {
  const genParam = Number(gen);
  return Number.isInteger(genParam) && genParam >= 1
    ? generationThreadId(base, genParam)
    : await resolveActiveThread(base);
}

export async function deleteThreadGenerations(
  memory: { deleteThread(threadId: string): Promise<unknown> },
  base: string,
): Promise<void> {
  const gens = await listThreadGenerations(base);
  const ids = new Set(gens.map((g) => g.threadId));
  ids.add(base);
  for (const threadId of ids) {
    await memory.deleteThread(threadId);
  }
}
