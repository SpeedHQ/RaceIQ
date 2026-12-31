import { beforeEach, expect, test } from "bun:test";
import { useLiveEngineerStore } from "@raceiq/live-engineer/ui";
import { applyLiveEngineerMessage } from "../../src/hooks/useWebSocket";

const store = () => useLiveEngineerStore.getState();
const conversation = { type: "race-engineer-conversation", questionId: "q", phase: "checking", question: "How far ahead?", answer: "", error: null, modelSlow: false };

beforeEach(() => useLiveEngineerStore.setState({ speaking: false, conversation: null }));

test("the conversation follows the server, and a malformed one changes nothing", () => {
  expect(applyLiveEngineerMessage(conversation)).toBe(true);
  expect(store().conversation?.phase).toBe("checking");
  expect(applyLiveEngineerMessage({ ...conversation, phase: "failed", error: "surprise" })).toBe(false);
  expect(store().conversation?.phase).toBe("checking");
});

test("the radio state does not touch the conversation", () => {
  applyLiveEngineerMessage(conversation);
  expect(applyLiveEngineerMessage({ type: "live-engineer-radio-state", speaking: true })).toBe(true);
  expect(store()).toMatchObject({ speaking: true, conversation });
});
