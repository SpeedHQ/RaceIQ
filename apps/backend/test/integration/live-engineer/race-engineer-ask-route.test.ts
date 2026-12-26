import { afterEach, expect, test } from "bun:test";
import { wsManager, type WSData } from "@raceiq/backend-core/runtime/websocket-manager";
import { raceEngineerAskRoutes } from "../../../src/routes/race-engineer-ask-routes";

const connected: { data: WSData }[] = [];

function connect(conversationAccess = true) {
  const sent: Record<string, unknown>[] = [];
  const client = { data: { createdAt: 0, devTelemetrySubscribed: false, conversationAccess } satisfies WSData, send: (json: string) => { sent.push(JSON.parse(json)); }, close: () => {} };
  connected.push(client);
  wsManager.addClient(client as never);
  return { conversations: () => sent.filter((message) => message.type === "race-engineer-conversation") };
}

function ask(body: unknown, gameId: string | null = "f1-2025") {
  return raceEngineerAskRoutes.request("/api/race-engineer/ask", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(gameId === null ? {} : { "X-Game-Id": gameId }) },
    body: JSON.stringify(body),
  });
}

afterEach(async () => {
  for (const client of connected.splice(0)) wsManager.removeClient(client as never);
  await raceEngineerAskRoutes.request("/api/race-engineer/ask", { method: "DELETE" });
});

test("rejects invalid questions and games", async () => {
  expect((await ask({})).status).toBe(400);
  expect((await ask({ text: "   " })).status).toBe(400);
  expect((await ask({ text: "a".repeat(301) })).status).toBe(400);
  expect((await ask({ text: "Gap ahead?" }, null)).status).toBe(400);
  expect((await ask({ text: "Gap ahead?" }, "unknown-game")).status).toBe(400);
});

test("accepts a trimmed question and tells every client there is no live session", async () => {
  const client = connect();
  const response = await ask({ text: `  ${"a".repeat(300)}  ` });
  expect(response.status).toBe(202);
  const { questionId } = await response.json() as { questionId: string };
  const failed = { questionId, phase: "failed", question: "a".repeat(300), error: "no-live-session" };
  expect(client.conversations().at(-1)).toMatchObject(failed);
  expect(connect().conversations()).toEqual([expect.objectContaining(failed)]);
});

test("clients that are not signed in never receive the conversation", async () => {
  const overlay = connect(false);
  await ask({ text: "Gap ahead?" });
  expect(overlay.conversations()).toEqual([]);
  expect(connect(false).conversations()).toEqual([]);
});

test("cancelling clears the conversation", async () => {
  const client = connect();
  await ask({ text: "Gap ahead?" });
  expect((await raceEngineerAskRoutes.request("/api/race-engineer/ask", { method: "DELETE" })).status).toBe(204);
  expect(client.conversations().at(-1)).toMatchObject({ questionId: null, phase: "idle", question: null, error: null });
});

test("unknown or expired speech is not found", async () => {
  expect((await raceEngineerAskRoutes.request("/api/race-engineer/speech/unknown")).status).toBe(404);
});
