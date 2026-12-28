import { act, renderHook } from "@raceiq/test-dom";
import { afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { queryClient } from "@raceiq/client-platform/query/queryClient";
import { useWebSocket } from "../../src/hooks/useWebSocket";

const sockets: ServerSocket[] = [];
class ServerSocket {
  static readonly OPEN = 1;
  readyState = 1;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  constructor() { sockets.push(this); }
  send() {}
  close() {}
}

// Vite defines this constant in the app build.
Object.assign(globalThis, { __RACEIQ_DEV_WS_TARGET__: undefined });

const nativeSocket = globalThis.WebSocket;
const LISTS = [["track-laps", "fm-2023", "1"], ["laps", "fm-2023"], ["sessions", "fm-2023"], ["opponent-lap-catalog", 7]];
const stale = () => LISTS.filter((key) => queryClient.getQueryState(key)?.isInvalidated).map(([name]) => name);

beforeEach(() => {
  sockets.length = 0;
  spyOn(globalThis, "fetch").mockImplementation((async () => Response.json({})) as unknown as typeof fetch);
  globalThis.WebSocket = ServerSocket as unknown as typeof WebSocket;
});
afterEach(() => {
  globalThis.WebSocket = nativeSocket;
  mock.restore();
  queryClient.clear();
});

test("a lap whose recording becomes ready refreshes the open lap lists", () => {
  const { unmount } = renderHook(() => useWebSocket());
  for (const key of LISTS) queryClient.setQueryData(key, []);
  const push = (message: object) => act(() => sockets[0]!.onmessage!({ data: JSON.stringify(message) }));

  push({ type: "status" });
  expect(stale()).toEqual([]);
  push({ type: "lap-capture-ready", sessionId: 3, lapId: 5 });
  expect(stale()).toEqual(["track-laps", "laps", "sessions", "opponent-lap-catalog"]);
  unmount();
});

test("an updated opponent catalogue refreshes opponent laps only", () => {
  const { unmount } = renderHook(() => useWebSocket());
  for (const key of LISTS) queryClient.setQueryData(key, []);
  act(() => sockets[0]!.onmessage!({ data: JSON.stringify({ type: "lmu-opponent-catalog-updated" }) }));
  expect(stale()).toEqual(["opponent-lap-catalog"]);
  unmount();
});
