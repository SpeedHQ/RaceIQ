import { beforeEach, expect, test } from "bun:test";
import { useLiveEngineerStore } from "@raceiq/live-engineer/ui";
import { isCalloutActive } from "../src/features/callout-active";
import { applyLiveEngineerMessage } from "../src/hooks/useWebSocket";

const calloutActive = () => isCalloutActive(useLiveEngineerStore.getState());
const signal = (active: unknown) => applyLiveEngineerMessage({ type: "live-engineer-callout-active", active });

beforeEach(() => useLiveEngineerStore.getState().resetVoice());

test("a callout played in another window is active until the server says it ended", () => {
  expect(calloutActive()).toBe(false);
  expect(signal(true)).toBe(true);
  expect(calloutActive()).toBe(true);
  expect(signal(false)).toBe(true);
  expect(calloutActive()).toBe(false);
});

test("a malformed signal changes nothing", () => {
  signal(true);
  expect(signal("no")).toBe(false);
  expect(calloutActive()).toBe(true);
});

test("a lost connection ends the callout", () => {
  signal(true);
  useLiveEngineerStore.getState().resetVoice();
  expect(calloutActive()).toBe(false);
});
