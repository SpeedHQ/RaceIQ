import { act, answerRequests, renderHook } from "@raceiq/test-dom";
import { afterEach, beforeEach, expect, jest, mock, test } from "bun:test";
import { queryClient } from "@raceiq/client-platform/query/queryClient";
import { useWebSocket } from "../../src/hooks/useWebSocket";

class ServerSocket {
  static readonly OPEN = 1;
  static latest: ServerSocket;
  readyState = 1;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: ((event: { code: number }) => void) | null = null;
  constructor() { ServerSocket.latest = this; }
  send() {}
  close() {}
}

// Vite defines this constant in the app build.
Object.assign(globalThis, { __RACEIQ_DEV_WS_TARGET__: undefined });

const nativeSocket = globalThis.WebSocket;
const listing = ["lmu-setup-files"];
const outdated = () => queryClient.getQueryState(listing)!.isInvalidated;

beforeEach(() => {
  jest.useFakeTimers();
  globalThis.WebSocket = ServerSocket as unknown as typeof WebSocket;
  answerRequests({});
});

afterEach(() => {
  jest.useRealTimers();
  mock.restore();
  queryClient.clear();
  globalThis.WebSocket = nativeSocket;
});

test("the LMU setup list is read again when another tab saves a setup, and after a lost connection", () => {
  renderHook(() => useWebSocket());
  act(() => ServerSocket.latest.onopen!());
  queryClient.setQueryData(listing, []);
  expect(outdated()).toBe(false);
  act(() => ServerSocket.latest.onmessage!({ data: JSON.stringify({ type: "lmu-setups-updated" }) }));
  expect(outdated()).toBe(true);

  queryClient.setQueryData(listing, []);
  act(() => ServerSocket.latest.onclose!({ code: 1012 }));
  expect(outdated()).toBe(false);
  jest.advanceTimersByTime(1000);
  act(() => ServerSocket.latest.onopen!());
  expect(outdated()).toBe(true);
});
