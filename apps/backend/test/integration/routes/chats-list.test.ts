import { afterAll, afterEach, expect, spyOn, test } from "bun:test";
import { CHAT_RESOURCE_ID, ensureSystemPrompt, getChatMemory, saveChatMessages } from "@raceiq/assistant/ai/chat-agent";
import { deleteLap, insertLap } from "@raceiq/backend-core/db/lap-mutation-queries";
import * as lapQueries from "@raceiq/backend-core/db/lap-read-queries";
import { deleteSession, insertSession } from "@raceiq/backend-core/db/session-queries";
import { db } from "@raceiq/db";
import { createExperiment } from "@raceiq/db/experiment-queries";
import { experiments } from "@raceiq/db/schema";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import * as settingsModule from "@raceiq/runtime-config/settings";
import type { ChatRow } from "@raceiq/shared/integrations/ai/chat-list";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { eq } from "drizzle-orm";
import { compareChatRuntimeAgent } from "../../../src/ai/agents";
import { initServerGameAdapters } from "../../../src/games/init";
import { createChatsRoutes } from "../../../src/routes/chats-routes";
import { createChatRoutes } from "../../../src/routes/laps/chat-routes";
import { comparisonRoutes } from "../../../src/routes/laps/comparison-routes";

initGameAdapters();
initServerGameAdapters();

const GAME = "fm-2023";
const OTHER_GAME = "f1-2025";
const START = Date.UTC(2026, 0, 10, 12);
const memory = getChatMemory();
const routes = createChatsRoutes();
const sessionId = await insertSession("1", "19", GAME);
// Deleting the last lap of a session also deletes the session.
await insertLap(sessionId, 99, 199, true, null, 0, null, null, null, null, null);
const experimentId = await createExperiment({ gameId: GAME, name: "Chat list", carId: "1", trackId: "19" });
const threadIds = new Set<string>();

afterEach(async () => {
  for (const threadId of threadIds) await memory.deleteThread(threadId);
  threadIds.clear();
});

afterAll(async () => {
  await db.delete(experiments).where(eq(experiments.id, experimentId)).run();
  await deleteSession(sessionId);
});

type Entry = { role?: "user" | "assistant"; text?: string; image?: boolean };
type SaveMessage = Parameters<typeof memory.saveMessages>[0]["messages"][number];

async function saveChat(
  threadId: string,
  entries: Entry[],
  { metadata, updatedAt = START }: { metadata?: Record<string, unknown>; updatedAt?: number } = {},
): Promise<void> {
  threadIds.add(threadId);
  const thread = {
    id: threadId, resourceId: CHAT_RESOURCE_ID, title: "", metadata,
    createdAt: new Date(updatedAt - 60_000), updatedAt: new Date(updatedAt),
  };
  await memory.saveThread({ thread });
  await memory.saveMessages({ messages: entries.map(({ role = "user", text, image }, index) => ({
    id: crypto.randomUUID(),
    role,
    createdAt: new Date(START + index * 1000),
    threadId,
    resourceId: CHAT_RESOURCE_ID,
    type: "text",
    content: {
      format: 2,
      parts: [
        ...(image ? [{ type: "file", mimeType: "image/png", data: "iVBORw0KGgo=" }] : []),
        ...(text === undefined ? [] : [{ type: "text", text }]),
      ],
    },
  }) as unknown as SaveMessage) });
  // Saving messages moves the thread to the current time.
  await memory.saveThread({ thread });
}

function addLap(lapNumber: number, lapTime: number): Promise<number> {
  return insertLap(sessionId, lapNumber, lapTime, true, null, 0, null, null, null, null, null);
}

async function listed(gameId = GAME): Promise<ChatRow[]> {
  const response = await routes.request(`/api/chats?gameId=${gameId}`);
  expect(response.status).toBe(200);
  return (await response.json() as { chats: ChatRow[] }).chats;
}

async function listedChat(threadId: string, gameId = GAME): Promise<ChatRow | undefined> {
  return (await listed(gameId)).find((chat) => chat.threadId === threadId);
}

test("a chat shows the first question of its first generation on one line", async () => {
  const threadId = `lap-${await addLap(1, 91)}`;
  await saveChat(threadId, [
    { role: "assistant", text: "Hello" },
    { text: "  Where do I\n\nlose   time? " },
    ...Array.from({ length: 60 }, (_, index) => ({ text: `Later question ${index}` })),
  ]);
  await saveChat(`${threadId}~g2`, [{ text: "Question after compacting" }], { updatedAt: START + 1000 });

  expect((await listedChat(threadId))?.question).toBe("Where do I lose time?");
});

test("a long question is cut to 160 characters without splitting an emoji", async () => {
  const lapId = await addLap(2, 92);
  const emojiLapId = await addLap(3, 93);
  const exactLapId = await addLap(4, 94);
  await saveChat(`lap-${lapId}`, [{ text: "a".repeat(161) }]);
  await saveChat(`lap-${emojiLapId}`, [{ text: `${"b".repeat(158)}\u{1F3CE}${"b".repeat(20)}` }]);
  await saveChat(`lap-${exactLapId}`, [{ text: "c".repeat(160) }]);

  expect((await listedChat(`lap-${lapId}`))?.question).toBe(`${"a".repeat(159)}…`);
  expect((await listedChat(`lap-${emojiLapId}`))?.question).toBe(`${"b".repeat(158)}…`);
  expect((await listedChat(`lap-${exactLapId}`))?.question).toBe("c".repeat(160));
});

test("notes written by the app and messages with only an image are not the question", async () => {
  const experimentChat = `tune-session-${experimentId}`;
  threadIds.add(experimentChat);
  await saveChatMessages(experimentChat, [{ role: "user", markdown: "Capture current car setup." }, { role: "assistant", markdown: "Captured." }]);
  expect((await listedChat(experimentChat))?.question).toBeNull();

  const notes = (await memory.recall({ threadId: experimentChat })).messages;
  const lastNote = Math.max(...notes.map(({ createdAt }) => createdAt.getTime()));
  await memory.saveMessages({ messages: [{
    id: crypto.randomUUID(), role: "user", createdAt: new Date(lastNote + 1000), threadId: experimentChat,
    resourceId: CHAT_RESOURCE_ID, type: "text",
    content: { format: 2, parts: [{ type: "text", text: "Why does it understeer?" }] },
  } as SaveMessage] });
  expect((await listedChat(experimentChat))?.question).toBe("Why does it understeer?");

  const imageChat = `lap-${await addLap(5, 95)}`;
  await saveChat(imageChat, [{ image: true }, { role: "assistant", text: "Nice picture" }]);
  expect((await listedChat(imageChat))?.question).toBeNull();
});

test("a chat whose messages cannot be read stays listed without a question", async () => {
  const broken = `lap-${await addLap(6, 96)}`;
  const healthy = `lap-${await addLap(7, 97)}`;
  await saveChat(broken, [{ text: "Unreadable" }]);
  await saveChat(healthy, [{ text: "Readable" }]);
  const recall = memory.recall.bind(memory);
  const recallSpy = spyOn(memory, "recall").mockImplementation((args) =>
    args.threadId === broken ? Promise.reject(new Error("damaged chat")) : recall(args));
  const errorSpy = spyOn(console, "error").mockImplementation(() => {});
  try {
    const chats = await listed();
    expect(chats.find((chat) => chat.threadId === broken)?.question).toBeNull();
    expect(chats.find((chat) => chat.threadId === healthy)?.question).toBe("Readable");
    expect(errorSpy.mock.calls.flat().join(" ")).toContain(broken);
  } finally {
    recallSpy.mockRestore();
    errorSpy.mockRestore();
  }
});

test("a comparison stays listed with the remaining lap after one lap is deleted", async () => {
  const deleted = await addLap(8, 98);
  const kept = await addLap(9, 99);
  const threadId = `compare-${deleted}-${kept}`;
  await saveChat(threadId, [{ text: "Compare them" }]);
  const before = await listedChat(threadId);
  expect(before?.laps.map(({ id }) => id)).toEqual([deleted, kept]);

  await deleteLap(deleted);
  const after = await listedChat(threadId);
  expect(after).toMatchObject({ type: "compare", lapIds: [deleted, kept], question: "Compare them", trackName: before!.trackName });
  expect(after?.laps).toEqual([before!.laps[1]!]);
  expect(await listedChat(threadId, OTHER_GAME)).toBeUndefined();
});

test("a chat of deleted laps is listed only under the game it is known to belong to", async () => {
  const lapIds = [await addLap(10, 100), await addLap(11, 101), await addLap(12, 102), await addLap(13, 103), await addLap(14, 104)] as const;
  const [compacted, older, invalid, compareA, compareB] = lapIds;
  await saveChat(`lap-${compacted}`, [{ text: "Compacted chat" }], { metadata: { raceiqGameId: GAME } });
  await saveChat(`lap-${compacted}~g2`, [], { metadata: { generation: 2 }, updatedAt: START + 1000 });
  await saveChat(`lap-${older}`, [{ text: "Older chat" }], { metadata: { raceiqSystemPrompt: `Game: Forza\nGame ID: ${GAME}\nCar: 1` } });
  await saveChat(`lap-${invalid}`, [{ text: "Unknown game" }], { metadata: { raceiqGameId: "no-such-game" } });
  const olderComparison = `compare-${compareA}-${compareB}`;
  await saveChat(olderComparison, [{ text: "Older comparison" }], { metadata: { raceiqSystemPrompt: "Compare two laps" } });
  for (const lapId of lapIds) await deleteLap(lapId);

  const chats = await listed();
  expect(chats.find((chat) => chat.threadId === `lap-${compacted}`)).toMatchObject({
    type: "analyse", lapIds: [compacted], laps: [], trackName: "", question: "Compacted chat",
  });
  expect(chats.find((chat) => chat.threadId === `lap-${older}`)).toMatchObject({ lapIds: [older], laps: [], question: "Older chat" });
  const shown = chats.map((chat) => chat.threadId);
  expect(shown).not.toContain(`lap-${invalid}`);
  expect(shown).not.toContain(olderComparison);
  const shownInOtherGame = (await listed(OTHER_GAME)).map((chat) => chat.threadId);
  for (const lapId of lapIds) expect(shownInOtherGame).not.toContain(`lap-${lapId}`);
  expect(shownInOtherGame).not.toContain(olderComparison);
});

const packet = {
  gameId: GAME, carId: "1", trackId: "19", CarClass: 0, CarPerformanceIndex: 0, DrivetrainType: 0,
  TireTempFL: 32, TireTempFR: 32, TireTempRL: 32, TireTempRR: 32,
  TireWearFL: 0, TireWearFR: 0, TireWearRL: 0, TireWearRR: 0, Gear: 1,
  SuspensionTravelMFL: 0, SuspensionTravelMFR: 0, SuspensionTravelMRL: 0, SuspensionTravelMRR: 0,
} as TelemetryPacket;
const recordedLap = (id: number, lapNumber: number): lapQueries.LapWithTelemetry => ({
  processing: { state: "ready", stage: null, error: null }, classification: null, createdAt: "2026-01-10T12:00:00.000Z",
  id, sessionId, lapNumber, lapTime: 91, isValid: true, telemetry: [packet], gameId: GAME, carId: "1", trackId: "19",
});
const sentQuestion = {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ messages: [{ id: "sent", role: "user", parts: [{ type: "text", text: "Where am I slow?" }] }] }),
};

test("a chat started now stays listed after its laps are deleted", async () => {
  const lapId = await addLap(15, 105);
  const otherLapId = await addLap(16, 106);
  const lapChat = `lap-${lapId}`;
  const comparison = `compare-${lapId}-${otherLapId}`;
  threadIds.add(lapChat).add(comparison);
  const settings = {
    ...settingsModule.loadSettings(), chatProvider: "openai-compatible" as const, chatModel: "fake", localEndpoint: "http://127.0.0.1:1234/v1",
  };
  const lapRoutes = createChatRoutes({
    getLapById: async () => recordedLap(lapId, 15),
    loadSettings: () => settings,
    resolveLapCorners: async () => [],
    configureAiProviderEnvironment: async () => undefined,
    lapChatAgent: { stream: async () => ({}) },
    streamAgentTurnResponse: () => new Response("ok"),
  });
  const spies = [
    spyOn(settingsModule, "loadSettings").mockReturnValue(settings),
    spyOn(lapQueries, "getLapsByIds").mockImplementation(async () => [recordedLap(lapId, 15), recordedLap(otherLapId, 16)]),
    spyOn(compareChatRuntimeAgent, "stream").mockImplementation(async () => { throw new Error("model offline"); }),
    spyOn(console, "error").mockImplementation(() => {}),
  ];
  try {
    expect((await lapRoutes.request(`/api/laps/${lapId}/chat`, sentQuestion)).status).toBe(200);
    await comparisonRoutes.request(`/api/laps/${lapId}/compare/${otherLapId}/chat`, sentQuestion);
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
  await deleteLap(lapId);
  await deleteLap(otherLapId);

  expect(await listedChat(lapChat)).toMatchObject({ lapIds: [lapId], laps: [] });
  expect(await listedChat(comparison)).toMatchObject({ lapIds: [lapId, otherLapId], laps: [] });
});

test("a chat of a deleted lap can be deleted with every generation", async () => {
  const lapId = await addLap(17, 107);
  const threadId = `lap-${lapId}`;
  threadIds.add(threadId).add(`${threadId}~g2`);
  await ensureSystemPrompt(threadId, "Prompt", GAME);
  await saveChatMessages(`${threadId}~g2`, [{ role: "assistant", markdown: "Summary" }]);
  await deleteLap(lapId);
  expect(await listedChat(threadId)).toBeDefined();

  const response = await routes.request(`/api/chats/${threadId}`, { method: "DELETE" });
  expect(response.status).toBe(200);
  expect(await listedChat(threadId)).toBeUndefined();
  for (const id of [threadId, `${threadId}~g2`]) expect(await memory.getThreadById({ threadId: id }), id).toBeNull();
});

test("each chat has one row with its details, newest message first", async () => {
  const lapA = await addLap(18, 108);
  const lapB = await addLap(19, 109);
  const lapChat = `lap-${lapA}`;
  const comparison = `compare-${lapA}-${lapB}`;
  const experimentChat = `tune-session-${experimentId}`;
  await saveChat(lapChat, [{ text: "Lap" }], { updatedAt: START });
  await saveChat(comparison, [{ text: "Comparison" }], { updatedAt: START + 120_000 });
  await saveChat(experimentChat, [{ text: "Experiment" }], { updatedAt: START + 60_000 });
  await saveChat(`${lapChat}~g2`, [{ text: "Continued" }], { updatedAt: START + 180_000 });

  const chats = (await listed()).filter((chat) => threadIds.has(chat.threadId));
  expect(chats.map((chat) => chat.threadId)).toEqual([lapChat, comparison, experimentChat]);
  const [lapRow, compareRow, experimentRow] = chats as [ChatRow, ChatRow, ChatRow];
  expect(lapRow).toMatchObject({
    type: "analyse", lapIds: [lapA],
    createdAt: new Date(START + 120_000).toISOString(), updatedAt: new Date(START + 180_000).toISOString(),
    laps: [{ id: lapA, sessionId, lapNumber: 18, lapTime: 108, isValid: true, carId: "1", trackId: "19", gameId: GAME }],
  });
  expect(lapRow.trackName).toBe(lapRow.laps[0]!.trackName);
  expect(compareRow).toMatchObject({ type: "compare", lapIds: [lapA, lapB], laps: [{ id: lapA, lapTime: 108 }, { id: lapB, lapTime: 109 }] });
  expect(experimentRow).toMatchObject({
    type: "tune", lapIds: [], laps: [], question: "Experiment",
    tune: { id: experimentId, name: "Chat list", trackId: "19", gameId: GAME },
  });
});
