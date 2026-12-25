import { beforeEach, expect, test } from "bun:test";
import { useLiveEngineerStore } from "@raceiq/live-engineer/ui";
import { applyLiveEngineerMessage } from "../src/hooks/useWebSocket";

const store = () => useLiveEngineerStore.getState();
const conversation = { type: "race-engineer-conversation", questionId: "q", phase: "checking", question: "How far ahead?", answer: "", error: null, modelSlow: false };

beforeEach(() => store().resetVoice());

test("the conversation follows the server and is unknown again after a lost connection", () => {
  expect(applyLiveEngineerMessage(conversation)).toBe(true);
  expect(store().conversation?.phase).toBe("checking");
  expect(applyLiveEngineerMessage({ ...conversation, phase: "failed", error: "surprise" })).toBe(false);
  expect(store().conversation?.phase).toBe("checking");
  store().resetVoice();
  expect(store().conversation).toBeNull();
});

test("answer speech never enters the callout queue", () => {
  expect(applyLiveEngineerMessage({ type: "race-engineer-speech", action: "play", speechId: "a", url: "/speech/a" })).toBe(true);
  expect(store().engineerSpeech).toMatchObject({ action: "play", speechId: "a" });
  expect(store().voiceCurrent).toBeNull();
  expect(store().voiceQueue).toEqual([]);
  expect(applyLiveEngineerMessage({ type: "race-engineer-speech", action: "play", speechId: "b" })).toBe(false);
  expect(store().engineerSpeech).toMatchObject({ speechId: "a" });
});
