import { afterEach, beforeEach, expect, test } from "bun:test";
import { wsManager, type WSData } from "@raceiq/backend-core/runtime/websocket-manager";
import { loadSettings, saveSettings } from "@raceiq/runtime-config/settings";
import type { VoiceChatServerMessage } from "@raceiq/shared/platform/voice-chat/protocol";
import { createListenSocketHandlers, createRecognizer, type ListenSocket, type SpeechModelService } from "@raceiq/voice-chat/server";
import { raceEngineerConversation } from "../../../src/runtime/race-engineer";
import { raceEngineerListening } from "../../../src/runtime/voice-chat";

type Recognition = ReturnType<NonNullable<NonNullable<Parameters<typeof createRecognizer>[0]>["spawn"]>>;

const saved = loadSettings({ syncLaunchOnLogin: false });
const cleanups: (() => void)[] = [];

beforeEach(() => raceEngineerConversation.cancel());
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  raceEngineerConversation.cancel();
  saveSettings(saved);
});

/** A driver at the microphone: the socket, the settings and the conversation are the app's own, recognition is scripted. */
function driver() {
  const asked: unknown[] = [];
  const client = { data: { createdAt: 0, devTelemetrySubscribed: false, conversationAccess: true } satisfies WSData, close: () => {}, send: (json: string) => {
    const message = JSON.parse(json) as { type: string; question?: string | null };
    if (message.type === "race-engineer-conversation" && message.question && asked.at(-1) !== message.question) asked.push(message.question);
  } };
  wsManager.addClient(client as never);
  let session = 0;
  let utterance = 0;
  const worker: Recognition = { postMessage: (command) => { if (command.type === "start") session = command.id; }, terminate() {}, onmessage: null, onerror: null };
  const recognizer = createRecognizer({ spawn: () => worker });
  const models = { installed: () => ({ directory: "m", vad: "v", runtime: "r" }) } as SpeechModelService;
  const handlers = createListenSocketHandlers(recognizer, models, undefined, raceEngineerListening);
  const socket: ListenSocket = { send() {}, close() {} };
  const deliver = (message: VoiceChatServerMessage) => worker.onmessage?.({ data: { type: "message", id: session, message } } as never);
  handlers.open(socket);
  handlers.message(socket, JSON.stringify({ type: "start", mode: "auto", keyTerms: [], purpose: "race-engineer" }));
  deliver({ type: "ready" });
  cleanups.push(() => {
    handlers.close(socket);
    recognizer.dispose();
    wsManager.removeClient(client as never);
  });
  return {
    asked,
    say(text: string) {
      utterance += 1;
      deliver({ type: "speech-start", utterance });
      deliver({ type: "final", utterance, text });
    },
  };
}

test("hands-free speech at the microphone becomes a question to the Race Engineer, a stray word does not", () => {
  const { asked, say } = driver();
  say("Yeah.");
  expect(asked).toEqual([]);
  say("Where am I losing time in the braking zones?");
  expect(asked).toEqual(["Where am I losing time in the braking zones?"]);
});

test("with the wake word saved in the settings only speech that opens with it is asked, without the word", () => {
  saveSettings({ ...saved, raceEngineerWakeWord: true });
  const { asked, say } = driver();
  say("Which gear should I use in the slow corner?");
  expect(asked).toEqual([]);
  say("Engineer, how is my pace?");
  expect(asked).toEqual(["how is my pace?"]);
});

test("the talk key stands in for the wake word once", () => {
  saveSettings({ ...saved, raceEngineerWakeWord: true });
  const { asked, say } = driver();
  raceEngineerListening.wake();
  say("Which gear should I use in the slow corner?");
  say("How is my pace today?");
  expect(asked).toEqual(["Which gear should I use in the slow corner?"]);
});
