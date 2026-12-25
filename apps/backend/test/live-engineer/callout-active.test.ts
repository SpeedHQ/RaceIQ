import { expect, test } from "bun:test";
import { WebSocketManager, type WSData } from "@raceiq/backend-core/runtime/websocket-manager";
import type { EngineerSpeechStatusV1 } from "@raceiq/shared/racing/live/engineer-questions";

function connect(manager: WebSocketManager, radioSink = false) {
  const sent: Record<string, unknown>[] = [];
  let broken = false;
  const socket = {
    data: { createdAt: 0, devTelemetrySubscribed: false, radioSink } satisfies WSData,
    send(json: string) {
      if (broken) throw new Error("closed");
      sent.push(JSON.parse(json));
    },
    close() {},
  };
  manager.addClient(socket as never);
  return {
    sent,
    active: () => sent.filter((message) => message.type === "live-engineer-callout-active").map((message) => message.active),
    types: () => sent.map((message) => message.type),
    report: (deliveryId: string, status: string) =>
      manager.handleMessage(socket as never, JSON.stringify({ type: "live-engineer-delivery-status", protocolVersion: 3, deliveryId, status })),
    message: (value: unknown) => manager.handleMessage(socket as never, JSON.stringify(value)),
    disconnect: () => manager.removeClient(socket as never),
    breakSocket: () => { broken = true; },
  };
}

const sendLine = (manager: WebSocketManager, deliveryId: string) =>
  manager.broadcastNotification({ type: "live-engineer-voice-line", deliveryId });

test.each(["completed", "failed", "muted", "preempted", "unsupported"])("a callout is active from sending until %s", (status) => {
  const manager = new WebSocketManager();
  const sink = connect(manager, true);
  const dashboard = connect(manager);
  sendLine(manager, "a");
  sink.report("a", "started");
  expect(dashboard.active()).toEqual([true]);
  sink.report("a", status);
  sink.report("a", status);
  expect(dashboard.active()).toEqual([true, false]);
  expect(sink.active()).toEqual([true, false]);
});

test("a late status from a preempted line does not end the newer callout", () => {
  const manager = new WebSocketManager();
  const sink = connect(manager, true);
  const dashboard = connect(manager);
  sendLine(manager, "old");
  sink.report("old", "started");
  sendLine(manager, "new");
  sink.report("new", "started");
  sink.report("old", "preempted");
  expect(dashboard.active()).toEqual([true]);
  sink.report("new", "completed");
  expect(dashboard.active()).toEqual([true, false]);
});

test("only the sink playing the line can end it", () => {
  const manager = new WebSocketManager();
  const sink = connect(manager, true);
  const dashboard = connect(manager);
  sendLine(manager, "a");
  dashboard.report("a", "completed");
  expect(dashboard.active()).toEqual([true]);
  dashboard.disconnect();
  const later = connect(manager);
  expect(later.active()).toEqual([true]);
  sink.disconnect();
  expect(later.active()).toEqual([true, false]);
  expect(connect(manager).active()).toEqual([]);
});

test("a line without a terminal status expires", async () => {
  const manager = new WebSocketManager(5);
  const dashboard = connect(manager);
  connect(manager, true);
  const { promise: ended, resolve } = Promise.withResolvers<void>();
  manager.subscribeCalloutActive((active) => { if (!active) resolve(); });
  sendLine(manager, "a");
  await ended;
  expect(dashboard.active()).toEqual([true, false]);
});

test("no callout is active when no sink can take the line", () => {
  const manager = new WebSocketManager();
  const dashboard = connect(manager);
  sendLine(manager, "a");
  expect(dashboard.active()).toEqual([]);
  connect(manager, true).breakSocket();
  sendLine(manager, "b");
  expect(dashboard.active().at(-1)).toBe(false);
});

test("speech stopped by a listener stops before the voice line on the same socket", () => {
  const manager = new WebSocketManager();
  const sink = connect(manager, true);
  const dashboard = connect(manager);
  manager.subscribeCalloutActive((active) => {
    if (active) manager.sendEngineerSpeech({ type: "race-engineer-speech", action: "stop", speechId: "answer" });
  });
  sendLine(manager, "a");
  expect(sink.types().filter((type) => type !== "live-engineer-callout-active")).toEqual(["race-engineer-speech", "live-engineer-voice-line"]);
  expect(dashboard.types()).not.toContain("race-engineer-speech");
});

test("engineer speech needs a sink and reports only that sink's statuses", () => {
  const manager = new WebSocketManager();
  const dashboard = connect(manager);
  const play = { type: "race-engineer-speech", action: "play", speechId: "answer", url: "/speech" } as const;
  expect(manager.sendEngineerSpeech(play)).toBe(false);
  const sink = connect(manager, true);
  expect(manager.sendEngineerSpeech(play)).toBe(true);
  expect(sink.sent.at(-1)).toEqual(play);

  const statuses: EngineerSpeechStatusV1[] = [];
  const unsubscribe = manager.subscribeEngineerSpeechStatus((status) => { statuses.push(status); });
  const finished = { type: "race-engineer-speech-status", speechId: "answer", status: "finished" } as const;
  dashboard.message(finished);
  sink.message({ ...finished, status: "unknown" });
  sink.message(finished);
  expect(statuses).toEqual([finished]);
  unsubscribe();
  sink.message(finished);
  expect(statuses).toEqual([finished]);
});

test("losing the radio that plays the engineer is reported before its callouts end", () => {
  const manager = new WebSocketManager();
  const events: string[] = [];
  manager.subscribeEngineerSpeechSinkLost(() => events.push("lost"));
  manager.subscribeCalloutActive((active) => events.push(`active ${active}`));
  manager.subscribeVoiceLine((line) => events.push(`line ${line.deliveryId}`));
  const dashboard = connect(manager);
  sendLine(manager, "dropped");
  expect(manager.hasRadioSink).toBe(false);
  const sink = connect(manager, true);
  expect(manager.hasRadioSink).toBe(true);
  manager.sendEngineerSpeech({ type: "race-engineer-speech", action: "stop", speechId: "a" });
  sendLine(manager, "b");
  dashboard.disconnect();
  sink.disconnect();
  expect(events).toEqual(["active true", "line b", "lost", "active false"]);
});
