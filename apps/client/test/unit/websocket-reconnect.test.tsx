import { act, answerRequests, render, renderHook, screen } from "@raceiq/test-dom";
import { afterEach, beforeEach, expect, jest, mock, test } from "bun:test";
import { devTelemetryStore } from "@raceiq/client-platform/stores/dev-telemetry";
import { queryClient } from "@raceiq/client-platform/query/queryClient";
import { telemetryStore } from "@raceiq/client-platform/stores/telemetry";
import { LapReprocessProgress } from "../../src/components/LapReprocessProgress";
import { useWebSocket } from "../../src/hooks/useWebSocket";

class ServerSocket {
  static readonly OPEN = 1;
  static opened: ServerSocket[] = [];
  readyState = 0;
  sent: Record<string, unknown>[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: ((event: { code: number }) => void) | null = null;
  constructor(readonly url: string) { ServerSocket.opened.push(this); }
  send(message: string) { this.sent.push(JSON.parse(message)); }
  close() { this.readyState = 3; this.onclose?.({ code: 1000 }); }
  accept() { this.readyState = 1; act(() => this.onopen!()); }
  restart() { this.readyState = 3; act(() => this.onclose!({ code: 1012 })); }
  push(message: object) { act(() => this.onmessage!({ data: JSON.stringify(message) })); }
}

// Vite defines this constant in the app build.
Object.assign(globalThis, { __RACEIQ_DEV_WS_TARGET__: undefined });

const nativeSocket = globalThis.WebSocket;

const rawPacket = (CurrentLap: number) => ({ type: "dev-telemetry", protocolVersion: 1, packet: { gameId: "iracing", TimestampMS: 1, CurrentLap } });

beforeEach(() => {
  jest.useFakeTimers();
  ServerSocket.opened = [];
  globalThis.WebSocket = ServerSocket as unknown as typeof WebSocket;
  answerRequests({});
});

afterEach(() => {
  jest.useRealTimers();
  mock.restore();
  globalThis.WebSocket = nativeSocket;
  devTelemetryStore.actions.setSubscriptionWanted(false);
});

test("a server restart clears the live data, then the app reconnects and asks for the same channels", () => {
  devTelemetryStore.actions.setSubscriptionWanted(true);
  const { unmount } = renderHook(() => useWebSocket());
  const [first] = ServerSocket.opened;
  first.accept();
  first.push(rawPacket(12));
  expect(telemetryStore.get().connected).toBe(true);
  expect(devTelemetryStore.get().packet).toMatchObject({ CurrentLap: 12 });

  first.restart();
  expect(telemetryStore.get().connected).toBe(false);
  expect(devTelemetryStore.get().packet).toBeNull();
  jest.advanceTimersByTime(999);
  expect(ServerSocket.opened).toHaveLength(1);
  jest.advanceTimersByTime(1);
  expect(ServerSocket.opened).toHaveLength(2);

  const second = ServerSocket.opened[1];
  second.accept();
  expect(telemetryStore.get().connected).toBe(true);
  expect(second.sent).toEqual([{ type: "subscribe", channel: "dev-telemetry" }]);
  second.push(rawPacket(13));
  expect(devTelemetryStore.get().packet).toMatchObject({ CurrentLap: 13 });

  unmount();
  jest.advanceTimersByTime(5000);
  expect(ServerSocket.opened).toHaveLength(2);
});

test("reprocessed laps and a reconnect both refresh the laps of an open track", () => {
  const trackLaps = ["track-laps", "f1-2025", "0"];
  const stale = () => queryClient.getQueryState(trackLaps)!.isInvalidated;
  renderHook(() => useWebSocket());
  const [first] = ServerSocket.opened;
  first.accept();
  queryClient.setQueryData(trackLaps, []);
  expect(stale()).toBe(false);
  first.push({ type: "lap-reprocessed" });
  expect(stale()).toBe(true);

  queryClient.setQueryData(trackLaps, []);
  first.restart();
  jest.advanceTimersByTime(1000);
  expect(stale()).toBe(false);
  ServerSocket.opened[1].accept();
  expect(stale()).toBe(true);
  queryClient.removeQueries({ queryKey: trackLaps });
});

test("a busy window shows only the newest telemetry frame instead of working through a queue", () => {
  renderHook(() => useWebSocket());
  const [socket] = ServerSocket.opened;
  socket.accept();
  const shown: (number | undefined)[] = [];
  const subscription = telemetryStore.subscribe((state) => {
    if (state.telemetryFrame?.sequence !== shown.at(-1)) shown.push(state.telemetryFrame?.sequence);
  });
  const frame = (sequence: number) => ({
    type: "telemetry-frame", protocolVersion: 1, schemaId: "s", streamId: "burst", sessionId: null, sequence,
    observedAt: { domain: "session", milliseconds: sequence }, receivedAtMs: sequence, values: [], context: {},
  });
  for (let sequence = 1; sequence <= 20; sequence++) socket.push(frame(sequence));
  act(() => { jest.advanceTimersByTime(20); });
  subscription.unsubscribe();
  expect(shown).toEqual([20]);
});

function openReprocessCard() {
  function Shell() {
    useWebSocket();
    return <LapReprocessProgress />;
  }
  render(<Shell />);
  const [socket] = ServerSocket.opened;
  socket.accept();
  return {
    stale: () => socket.push({ type: "stale-lap-detection", sessionCount: 1, currentVersion: "test" }),
    progress: (done: number, failed = 0) => socket.push({ type: "lap-reprocess-progress", done, total: 2, failed }),
    wait: (ms: number) => act(() => { jest.advanceTimersByTime(ms); }),
  };
}

test("reprocessing progress shows on a card that closes itself when every session succeeded", () => {
  const { progress, wait } = openReprocessCard();
  const bar = () => ["aria-valuenow", "aria-valuemax"].map((name) => screen.getByRole("progressbar").getAttribute(name));
  progress(0);
  expect(screen.getByRole("status", { name: "Reprocessing sessions…" }).textContent).toContain("0 of 2 sessions processed.");
  expect(bar()).toEqual(["0", "2"]);
  expect(screen.queryByRole("button")).toBeNull();
  progress(1);
  expect(screen.getByRole("status").textContent).toContain("1 of 2 sessions processed.");
  expect(bar()).toEqual(["1", "2"]);
  progress(2);
  expect(screen.getByRole("status", { name: "Reprocessing complete" }).textContent).toContain("All sessions updated.");
  wait(4999);
  expect(screen.queryByRole("status")).not.toBeNull();
  wait(1);
  expect(screen.queryByRole("status")).toBeNull();
});

test("a session that could not be reprocessed keeps the card until it is closed", () => {
  const { progress, wait } = openReprocessCard();
  progress(0);
  progress(2, 1);
  expect(screen.getByRole("status", { name: "Reprocessing complete" }).textContent).toContain("1 of 2 sessions could not be updated.");
  wait(60_000);
  expect(screen.queryByRole("status")).not.toBeNull();
  act(() => screen.getByRole("button", { name: "Close" }).click());
  expect(screen.queryByRole("status")).toBeNull();
});

test("outdated lap detection alone shows no card", () => {
  openReprocessCard().stale();
  expect(telemetryStore.get().staleLapDetection).toEqual({ sessionCount: 1, currentVersion: "test" });
  expect(screen.queryByRole("status")).toBeNull();
  telemetryStore.actions.setStaleLapDetection(null);
});
