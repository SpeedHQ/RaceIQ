import { afterAll, expect, test } from "bun:test";
import { getChatMemory, saveChatMessages } from "@raceiq/assistant/ai/chat-agent";
import { insertLap } from "@raceiq/backend-core/db/lap-mutation-queries";
import { deleteSession, insertSession } from "@raceiq/backend-core/db/session-queries";
import { db } from "@raceiq/db";
import { createExperiment } from "@raceiq/db/experiment-queries";
import { experiments } from "@raceiq/db/schema";
import { eq } from "drizzle-orm";
import { createChatsRoutes } from "../../../src/routes/chats-routes";

const GAME = "fm-2023";
const routes = createChatsRoutes();
const sessionId = await insertSession("1", "2", GAME);
const lapId = await insertLap(sessionId, 1, 90, true, null, 0, null, null, null, null, null);
const experimentId = await createExperiment({ gameId: GAME, name: "Chat deletion", carId: "1", trackId: "2" });

afterAll(async () => {
  await db.delete(experiments).where(eq(experiments.id, experimentId)).run();
  await deleteSession(sessionId);
});

async function listed(): Promise<{ threadId: string; type: string }[]> {
  const response = await routes.request(`/api/chats?gameId=${GAME}`);
  expect(response.status).toBe(200);
  return (await response.json() as { chats: { threadId: string; type: string }[] }).chats;
}

for (const [type, threadId] of [["analyse", `lap-${lapId}`], ["tune", `tune-session-${experimentId}`]] as const) {
  test(`deleting ${type === "analyse" ? "an" : "a"} ${type} chat removes every generation of it and no other chat`, async () => {
    const kept = `compare-${lapId}-${lapId}`;
    const memory = getChatMemory();
    try {
      for (const id of [threadId, `${threadId}~g2`, kept]) await saveChatMessages(id, [{ role: "user", markdown: "Question" }, { role: "assistant", markdown: "Answer" }]);
      expect(await listed()).toContainEqual(expect.objectContaining({ threadId, type }));

      const response = await routes.request(`/api/chats/${encodeURIComponent(threadId)}`, { method: "DELETE" });
      expect(response.status).toBe(200);
      const remaining = (await listed()).map((chat) => chat.threadId);
      expect(remaining).toContain(kept);
      expect(remaining).not.toContain(threadId);
      for (const id of [threadId, `${threadId}~g2`]) expect(await memory.getThreadById({ threadId: id }), id).toBeNull();
      expect((await memory.recall({ threadId: kept, perPage: false })).messages).toHaveLength(2);
    } finally {
      for (const id of [threadId, `${threadId}~g2`, kept]) await memory.deleteThread(id);
    }
  });
}
