import { once } from "node:events";
import { expect, test } from "bun:test";
import { finishRun, reserveChatRun } from "@raceiq/assistant/ai/chat-run-registry";
import { chatRunRoutes } from "../../../src/routes/chat-run-routes";

test("cancelling a run answers only once a new run can be reserved", async () => {
  const threadId = `cancel-${crypto.randomUUID()}`;
  const { run } = reserveChatRun(threadId);
  let answered = false;
  const cancel = async () => {
    const result = await chatRunRoutes.request(`/api/chats/${threadId}/run/cancel`, { method: "POST" });
    answered = true;
    return result;
  };
  const response = cancel();
  if (!run.abortController.signal.aborted) await once(run.abortController.signal, "abort");
  expect(run.abortController.signal.aborted).toBe(true);
  expect(answered).toBe(false);
  finishRun(run);
  expect((await response).status).toBe(200);
  const next = reserveChatRun(threadId);
  expect(next.isNew).toBe(true);
  finishRun(next.run);
});

test("cancelling without a run succeeds", async () => {
  const response = await chatRunRoutes.request("/api/chats/none/run/cancel", { method: "POST" });
  expect(await response.json()).toEqual({ ok: true, status: "finished" });
});
