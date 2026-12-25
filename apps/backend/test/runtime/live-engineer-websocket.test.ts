import { expect, test } from "bun:test";
import {
  isLiveEngineerCalloutMessageV3,
  isLiveEngineerDeliveryStatusV3,
  isLiveEngineerVoiceLineMessageV3,
} from "@raceiq/live-engineer-core/contracts/engineer-contracts";
import { raceEventSource } from "@raceiq/live-engineer-core/race-events/contracts";
import { WebSocketManager } from "@raceiq/backend-core/runtime/websocket-manager";

const v3Voice = {
  type: "live-engineer-voice-line",
  protocolVersion: 3,
  deliveryId: "delivery-1",
  decisionId: "decision-1",
  family: "spotter",
  mode: "automatic",
  priority: "high",
  sourceSequence: 1,
  segmentIds: ["spotter.car-left"],
  text: "Car left.",
  sessionId: "session-1",
  timelineEpoch: 7,
  createdSessionTimeMs: 100,
  expiresSessionTimeMs: 900,
} as const;
const raceEngineerCallout = {
  type: "live-engineer-callout",
  protocolVersion: 3,
  decisionId: "fuel-low/race-engineer-v3",
  candidateId: "fuel-low",
  family: "race-engineer",
  sessionId: "session-1",
  timelineEpoch: 7,
  sourceSequence: 1,
  priority: "normal",
  createdSessionTimeMs: 100,
  expiresSessionTimeMs: 12_100,
  render: {
    renderingVersion: "race-engineer-v1",
    text: "Fuel is low.",
    textKey: "fuel-low",
    parameters: {
      triggerFamily: "Fuel",
      eventKey: "fuel-low",
      payload: { remainingLaps: 1.9 },
      source: raceEventSource("Fuel"),
    },
  },
} as const;

test("accepts V3 voice metadata and rejects missing expiry", () => {
  expect(isLiveEngineerVoiceLineMessageV3(v3Voice)).toBe(true);
  expect(isLiveEngineerVoiceLineMessageV3({ ...v3Voice, expiresSessionTimeMs: undefined })).toBe(false);
});

test("accepts RaceIQ Race Engineer callouts and rejects invalid sources", () => {
  expect(isLiveEngineerCalloutMessageV3(raceEngineerCallout)).toBe(true);
  expect(isLiveEngineerCalloutMessageV3({
    ...raceEngineerCallout,
    render: {
      ...raceEngineerCallout.render,
      parameters: {
        ...raceEngineerCallout.render.parameters,
        source: { ...raceEngineerCallout.render.parameters.source, path: "" },
      },
    },
  })).toBe(false);
});

test("text broadcasts all clients while automatic voice routes to one stable client", () => {
  const manager = new WebSocketManager();
  const sent: string[][] = [[], []];
  const clients = sent.map((messages) => ({ data: { createdAt: 0, devTelemetrySubscribed: false, radioSink: true }, send: (value: string) => { messages.push(value); }, close: () => {} }));
  clients.forEach((client) => manager.addClient(client as never));
  manager.broadcastNotification(raceEngineerCallout);
  manager.broadcastNotification(v3Voice);
  expect(sent[0]).toHaveLength(3);
  expect(sent[1]).toHaveLength(2);
});

test("accepts delivery statuses only in protocol v3", () => {
  expect(isLiveEngineerDeliveryStatusV3({ type: "live-engineer-delivery-status", protocolVersion: 3, deliveryId: "d", status: "completed" })).toBe(true);
  expect(isLiveEngineerDeliveryStatusV3({ type: "live-engineer-delivery-status", protocolVersion: 2, deliveryId: "d", status: "completed" })).toBe(false);
});
