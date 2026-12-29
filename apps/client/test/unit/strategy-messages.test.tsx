import { act, answerRequests, renderHook } from "@raceiq/test-dom";
import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { queryClient } from "@raceiq/client-platform/query/queryClient";
import { telemetryStore } from "@raceiq/client-platform/stores/telemetry";
import { isStrategyHistoryCurrent, strategyKeys } from "@raceiq/race-strategy/ui";
import { useWebSocket } from "../../src/hooks/useWebSocket";

class ServerSocket {
  static readonly OPEN = 1;
  static last: ServerSocket;
  readyState = 1;
  onmessage: ((event: { data: string }) => void) | null = null;
  constructor() { ServerSocket.last = this; }
  send() {}
  close() {}
}
const nativeSocket = globalThis.WebSocket;
const nativeFetch = globalThis.fetch;
const push = (message: object) => act(() => ServerSocket.last.onmessage!({ data: JSON.stringify(message) }));
let unmount: () => void;

beforeAll(() => {
  // Vite defines this constant in the app build.
  Object.assign(globalThis, { __RACEIQ_DEV_WS_TARGET__: undefined });
  globalThis.WebSocket = ServerSocket as unknown as typeof WebSocket;
  answerRequests({});
  ({ unmount } = renderHook(() => useWebSocket()));
});
beforeEach(() => queryClient.clear());
afterAll(() => {
  unmount();
  queryClient.clear();
  telemetryStore.actions.clearTelemetry();
  globalThis.WebSocket = nativeSocket;
  globalThis.fetch = nativeFetch;
});

const stale = (key: readonly unknown[]) => queryClient.getQueryState(key)!.isInvalidated || queryClient.getQueryData(key) === undefined;

test("a saved stint refreshes the queries of its own session and driver", () => {
  const own = [strategyKeys.stints("fm-2023", 7), strategyKeys.lapMetrics("fm-2023", 7), strategyKeys.estimates("fm-2023", 7, "me", null), strategyKeys.estimates("fm-2023", 7, null, null), strategyKeys.baseline("fm-2023", 7, "s1", "me")];
  const others = [strategyKeys.stints("fm-2023", 8), strategyKeys.estimates("fm-2023", 7, "other", null), strategyKeys.baseline("fm-2023", 7, "s1", "other")];
  for (const key of [...own, ...others]) queryClient.setQueryData(key, {});
  push({ type: "strategy-updated", sessionId: 7, driverKey: "me", stintId: "s1", revision: 2 });
  expect(own.map(stale)).toEqual(own.map(() => true));
  expect(others.map(stale)).toEqual(others.map(() => false));
});

test("a clear drops that driver's estimates and tells open history views", () => {
  const cleared: unknown[] = [];
  const listen = (event: Event) => cleared.push((event as CustomEvent).detail);
  window.addEventListener("raceiq-strategy-estimates-cleared", listen);
  const own = strategyKeys.estimates("fm-2023", 7, "me", "older");
  const other = strategyKeys.estimates("fm-2023", 7, "other", null);
  for (const key of [own, other]) queryClient.setQueryData(key, {});
  const message = { type: "strategy-estimates-cleared", gameId: "fm-2023", sessionId: 7, driverKey: "me" };
  push(message);
  push({ ...message, gameId: "not-a-game" });
  window.removeEventListener("raceiq-strategy-estimates-cleared", listen);
  expect(cleared).toEqual([message]);
  expect([stale(own), stale(other)]).toEqual([true, false]);
});

test("new history invalidates older baselines of that game and driver", () => {
  const own = strategyKeys.baseline("fm-2023", 7, "s1", "historian");
  const otherGame = strategyKeys.baseline("acc", 7, "s1", "historian");
  for (const key of [own, otherGame]) queryClient.setQueryData(key, {});
  push({ type: "strategy-history-updated", gameId: "fm-2023", driverKey: "historian", historyRevision: 4 });
  push({ type: "strategy-history-updated", gameId: "fm-2023", driverKey: "historian", historyRevision: 3 });
  expect([isStrategyHistoryCurrent("fm-2023", "historian", 3), isStrategyHistoryCurrent("fm-2023", "historian", 4)]).toEqual([false, true]);
  expect([stale(own), stale(otherGame)]).toEqual([true, false]);
});

test("race plan changes refresh the plan list, and new history refreshes only that game's plan evidence", () => {
  const plans = ["race-plans", "summaries", "fm-2023"];
  const evidence = (gameId: string) => ["race-plan-generation-evidence", gameId, "639", "5", "any"];
  for (const key of [plans, evidence("fm-2023"), evidence("acc")]) queryClient.setQueryData(key, {});
  push({ type: "race-plans-updated", gameId: "fm-2023" });
  expect([stale(plans), stale(evidence("fm-2023"))]).toEqual([true, false]);
  push({ type: "strategy-history-updated", gameId: "fm-2023", driverKey: "local-player", historyRevision: 9 });
  expect([stale(evidence("fm-2023")), stale(evidence("acc"))]).toEqual([true, false]);
});
