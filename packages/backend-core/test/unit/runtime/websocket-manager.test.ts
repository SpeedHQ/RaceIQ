import { Schema } from "effect";
import { describe, expect, spyOn, test } from "bun:test";
import type { ServerWebSocket } from "bun";
import { isLiveEngineerRadioStateMessageV1 } from "@raceiq/live-engineer-core/contracts/radio-audio-contracts";
import { WebSocketManager, type WSData } from "@raceiq/backend-core/runtime/websocket-manager";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import type { LiveProjection } from "@raceiq/telemetry-core/telemetry/live-projector";
import type { LiveSectorData } from "@raceiq/shared/racing/live/types";
import { isBackgroundProcessingNotification } from "@raceiq/shared/platform/runtime/background-processing";

/** Every client gets this on connect; `sent` leaves it out so tests see only their own messages. */
const RADIO_STATE = '"live-engineer-radio-state"';

function socket(send: (value: string) => void = () => {}) {
  const sent: string[] = [];
  return { data: { createdAt: Date.now(), devTelemetrySubscribed: false } satisfies WSData, sent, send: (value: string) => { if (!value.includes(RADIO_STATE)) sent.push(value); send(value); }, close() {} } as unknown as ServerWebSocket<WSData> & { sent: string[] };
}

const schema = { type: "telemetry-schema", protocolVersion: 1, schemaId: "schema-1", simulator: "iracing", catalogVersion: "catalog", catalogHash: "hash", catalogSchemaVersion: "1", parserVersion: "parser", resolverVersion: "resolver", derivationVersion: "derivation", definitions: [] } as const satisfies NonNullable<LiveProjection["schema"]>;
const frame = { type: "telemetry-frame", protocolVersion: 1, schemaId: schema.schemaId, streamId: "stream-1", sessionId: 1, sequence: 1, observedAt: { domain: "session", milliseconds: 1 }, receivedAtMs: 1, values: [], context: {} } as const satisfies NonNullable<LiveProjection["frame"]>;

describe("WebSocketManager controls", () => {
  test("sends LMU context only to subscribers, cached at once, then throttled updates", () => {
    const manager = new WebSocketManager();
    const ordinary = socket();
    const subscriber = socket();
    const clock = spyOn(Date, "now").mockReturnValue(10_000);
    const stringify = spyOn(JSON, "stringify");
    const encodings = () => stringify.mock.calls.filter(([value]) => value?.type === "lmu-context").length;
    const context = {
      schemaVersion: 1 as const,
      key: { sessionKey: "session", captureSequence: "1", frameTime: { domain: "wall-clock" as const, milliseconds: 10_000 } },
      playerVehicleId: 42,
      status: "active" as const,
      supplemental: [],
    };
    const at = (captureSequence: string) => ({ ...context, key: { ...context.key, captureSequence } });
    const sequences = () => subscriber.sent.map((value) => JSON.parse(value)).filter(({ type }) => type === "lmu-context").map(({ lmu }) => lmu.key.captureSequence);
    try {
      manager.addClient(ordinary);
      manager.addClient(subscriber);
      manager.publishLmuContext(at("1"));
      expect(encodings()).toBe(0);

      manager.handleMessage(subscriber, JSON.stringify({ type: "subscribe", channel: "lmu-context" }));
      expect(JSON.parse(subscriber.sent[0]!)).toEqual({ type: "subscription", channel: "lmu-context", subscribed: true });
      expect(sequences()).toEqual(["1"]);

      clock.mockReturnValue(10_499);
      manager.publishLmuContext(at("2"));
      expect(sequences()).toEqual(["1"]);
      clock.mockReturnValue(10_500);
      manager.publishLmuContext(at("3"));
      expect(sequences()).toEqual(["1", "3"]);
      manager.invalidateLmuTelemetry({ ...at("4"), status: "unavailable", playerVehicleId: null });
      expect(sequences()).toEqual(["1", "3", "4"]);
      expect(ordinary.sent).toEqual([]);

      manager.handleMessage(subscriber, JSON.stringify({ type: "unsubscribe", channel: "lmu-context" }));
      const encoded = encodings();
      clock.mockReturnValue(20_000);
      manager.publishLmuContext(at("5"));
      expect(encodings()).toBe(encoded);
      manager.handleMessage(subscriber, JSON.stringify({ type: "subscribe", channel: "lmu-context" }));
      expect(sequences()).toEqual(["1", "3", "4", "5"]);
      manager.removeClient(subscriber);
      expect(manager.wantsLmuContext).toBe(false);
    } finally {
      stringify.mockRestore();
      clock.mockRestore();
      manager.removeClient(ordinary);
      manager.removeClient(subscriber);
    }
  });

  test("does not replay a worker's LMU context from before demand ended", () => {
    const manager = new WebSocketManager();
    const client = socket();
    const context = {
      schemaVersion: 1 as const,
      key: { sessionKey: "session", captureSequence: "1", frameTime: { domain: "wall-clock" as const, milliseconds: 10_000 } },
      playerVehicleId: 42,
      status: "active" as const,
      supplemental: [],
    };
    const contexts = () => client.sent.filter((value) => JSON.parse(value).type === "lmu-context").length;
    try {
      manager.addClient(client);
      manager.handleMessage(client, JSON.stringify({ type: "subscribe", channel: "lmu-context" }));
      manager.publishRemoteLmuContext(context);
      expect(contexts()).toBe(1);
      manager.handleMessage(client, JSON.stringify({ type: "unsubscribe", channel: "lmu-context" }));
      manager.publishRemoteLmuContext(context);
      manager.handleMessage(client, JSON.stringify({ type: "subscribe", channel: "lmu-context" }));
      expect(contexts()).toBe(1);
    } finally {
      manager.removeClient(client);
    }
  });

  test("does not serialize frames while every client reads them from the live socket", () => {
    const manager = new WebSocketManager();
    const client = socket();
    const stringify = spyOn(JSON, "stringify");
    const frames = () => stringify.mock.calls.filter(([value]) => value?.type === "telemetry-frame").length;
    try {
      manager.addClient(client);
      manager.handleMessage(client, '{"type":"live-socket","attached":true}');
      manager.publishRemoteTelemetry({ schema, frame });
      manager.flushLatest();
      expect(frames()).toBe(0);
      expect(client.sent).toEqual([]);
      manager.handleMessage(client, '{"type":"live-socket","attached":false}');
      expect(frames()).toBe(1);
      expect(client.sent.map((value) => JSON.parse(value))).toEqual([schema, frame]);
    } finally {
      stringify.mockRestore();
      manager.removeClient(client);
    }
  });

  test("one window plays the sector sounds, the desktop app first, and another takes over when it closes", () => {
    const manager = new WebSocketManager();
    const clients = { blocked: socket(), browser: socket(), desktop: socket(), overlay: socket() };
    const owners = () => Object.entries(clients).filter(([, { sent }]) => JSON.parse(sent.at(-1) ?? "{}").owner === true).map(([name]) => name);
    const report = (name: keyof typeof clients, output: string | null) => manager.handleMessage(clients[name], JSON.stringify({ type: "sector-sound-output", output }));
    for (const client of Object.values(clients)) manager.addClient(client);
    try {
      report("blocked", "blocked");
      expect(owners()).toEqual(["blocked"]);
      report("browser", "browser");
      expect(owners()).toEqual(["browser"]);
      report("desktop", "desktop");
      expect(owners()).toEqual(["desktop"]);
      report("desktop", null);
      expect(owners()).toEqual(["browser"]);
      report("desktop", "desktop");
      manager.removeClient(clients.desktop);
      clients.desktop.sent.length = 0;
      expect(owners()).toEqual(["browser"]);
      expect(clients.overlay.sent).toEqual([]);
    } finally {
      for (const client of Object.values(clients)) manager.removeClient(client);
    }
  });

  test("background processing stays active until every source ends, and new clients get only the active state", () => {
    const manager = new WebSocketManager();
    const first = socket();
    manager.addClient(first);
    manager.setBackgroundProcessing("first", true);
    manager.setBackgroundProcessing("second", true);
    manager.setBackgroundProcessing("first", false);
    const during = socket();
    manager.addClient(during);
    manager.setBackgroundProcessing("second", false);
    const after = socket();
    manager.addClient(after);
    try {
      const states = (client: { sent: string[] }) => client.sent.map((value) => JSON.parse(value)).filter(isBackgroundProcessingNotification).map(({ active }) => active);
      expect(states(first)).toEqual([true, false]);
      expect(states(during)).toEqual([true, false]);
      expect(states(after)).toEqual([]);
    } finally {
      for (const client of [first, during, after]) manager.removeClient(client);
    }
  });

  test("reconnect retains opaque capture epochs and terminal failure without stale rollback", () => {
    const manager = new WebSocketManager();
    const first = "8f1d24ca-6723-46fc-9346-7348693dbf27", current = "03f6c80c-a1d4-4381-bab3-5bdb6bb05ceb";
    manager.broadcastNotification({ type: "recording-started", sessionId: 42, gameId: "fm-2023", captureEpoch: first });
    manager.broadcastNotification({ type: "recording-sealed", sessionId: 42, captureEpoch: first });
    manager.broadcastNotification({ type: "recording-finalizing", sessionId: 42, captureEpoch: first });
    manager.broadcastNotification({ type: "recording-started", sessionId: 42, gameId: "fm-2023", captureEpoch: current });
    manager.broadcastNotification({ type: "recording-failed", sessionId: 42, captureEpoch: first, error: "stale failure" });
    manager.broadcastNotification({ type: "recording-finalizing", sessionId: 42, captureEpoch: current });
    manager.broadcastNotification({ type: "recording-failed", sessionId: 42, captureEpoch: current, error: "source write failed" });
    manager.broadcastNotification({ type: "recording-sealed", sessionId: 42, captureEpoch: current });
    const client = socket();
    manager.addClient(client);
    const Snapshot = Schema.Struct({ type: Schema.String, sessionId: Schema.Number, gameId: Schema.String,
      captureEpoch: Schema.String, error: Schema.optional(Schema.String) });
    const snapshots = client.sent.map((value) => Schema.decodeUnknownSync(Snapshot)(JSON.parse(value)));
    expect(snapshots).toEqual([{ type: "recording-failed", sessionId: 42, gameId: "fm-2023", captureEpoch: current, error: "source write failed" }]);
    manager.removeClient(client);
  });

  test("malformed control is rejected without subscription", () => {
    const manager = new WebSocketManager(); const ws = socket();
    manager.handleMessage(ws, "not-json");
    expect(ws.data.devTelemetrySubscribed).toBe(false);
    expect(ws.sent).toHaveLength(1);
    expect(JSON.parse(ws.sent[0]).error).toBe("invalid-message");
  });

  test("broadcasts source rate and sends schemas only when they change", () => {
    const manager = new WebSocketManager(); const ws = socket();
    manager.publishTelemetry({ schema, frame });
    manager.addClient(ws);
    expect(ws.sent.map((value) => JSON.parse(value).type)).toEqual(["telemetry-schema", "telemetry-frame"]);

    ws.sent.length = 0;
    manager.flushLatest();
    expect(ws.sent.map((value) => JSON.parse(value).type)).toEqual(["telemetry-frame"]);

    ws.sent.length = 0;
    manager.broadcastStatus({ udpPps: 0, telemetryPps: 60, isRaceOn: true, droppedPackets: 0, udpPort: 5301, detectedGame: { id: "iracing", name: "iRacing" }, currentSession: null });
    expect(JSON.parse(ws.sent.at(-1)!)).toMatchObject({ type: "status", telemetryPps: 60 });
    manager.removeClient(ws);
  });

  test("removes clients whose transport fails during status broadcast", () => {
    const manager = new WebSocketManager();
    const ws = socket(() => { throw new Error("socket closed"); });

    manager.addClient(ws);
    manager.broadcastStatus({ udpPps: 0, telemetryPps: 0, isRaceOn: false, droppedPackets: 0, udpPort: 5301, detectedGame: null, currentSession: null });

    expect(manager.connectedClients).toBe(0);
  });

  test("every client learns whether the radio speaks, on connect and on each change", () => {
    const manager = new WebSocketManager();
    const received: string[][] = [[], []];
    const [early, late] = received.map((messages) => socket((value) => { messages.push(value); }));
    manager.addClient(early);
    manager.setRadioSpeaking(true);
    manager.setRadioSpeaking(true);
    manager.addClient(late);
    manager.setRadioSpeaking(false);
    const states = received.map((messages) => messages.map((value) => JSON.parse(value)).filter(isLiveEngineerRadioStateMessageV1).map(({ speaking }) => speaking));
    expect(states).toEqual([[false, true, false], [true, false]]);
    manager.removeClient(early);
    manager.removeClient(late);
  });

  test("a simulated server restart closes every client with its reason", () => {
    const manager = new WebSocketManager();
    const closed: unknown[][] = [];
    for (let client = 0; client < 2; client++) {
      const ws = socket();
      ws.close = (...reason: unknown[]) => { closed.push(reason); };
      manager.addClient(ws);
    }
    manager.disconnectClients();
    expect(closed).toEqual([[1012, "Server restart simulation"], [1012, "Server restart simulation"]]);
  });

  test("ignores duplicate disconnect callbacks", () => {
    const manager = new WebSocketManager();
    const ws = socket();

    manager.addClient(ws);
    manager.removeClient(ws);
    manager.removeClient(ws);

    expect(manager.connectedClients).toBe(0);
  });

  test("samples dev state only for explicit subscribers and releases demand on disconnect", () => {
    const manager = new WebSocketManager();
    const ordinary = socket();
    const debug = socket();
    const clock = spyOn(performance, "now").mockReturnValue(1000);
    try {
      expect(manager.wantsDevState).toBe(false);
      manager.addClient(ordinary);
      manager.addClient(debug);
      expect(manager.wantsDevState).toBe(false);
      manager.broadcastDevState({ packet: 0 });
      expect(ordinary.sent).toEqual([]);
      expect(debug.sent).toEqual([]);

      manager.handleMessage(debug, JSON.stringify({ type: "subscribe", channel: "dev-state" }));
      expect(JSON.parse(debug.sent.pop()!)).toEqual({ type: "subscription", channel: "dev-state", subscribed: true });
      expect(manager.wantsDevState).toBe(true);
      manager.broadcastDevState({ packet: 1 });
      expect(manager.wantsDevState).toBe(false);
      clock.mockReturnValue(1249);
      manager.broadcastDevState({ packet: 2 });
      expect(manager.wantsDevState).toBe(false);
      clock.mockReturnValue(1250);
      expect(manager.wantsDevState).toBe(true);
      manager.broadcastDevState({ packet: 3 });
      expect(ordinary.sent).toEqual([]);
      expect(debug.sent.map((value) => JSON.parse(value))).toEqual([{ type: "dev-state", packet: 1 }, { type: "dev-state", packet: 3 }]);

      manager.handleMessage(debug, JSON.stringify({ type: "unsubscribe", channel: "dev-state" }));
      clock.mockReturnValue(1500);
      expect(manager.wantsDevState).toBe(false);
      manager.handleMessage(debug, JSON.stringify({ type: "subscribe", channel: "dev-state" }));
      expect(manager.wantsDevState).toBe(true);
      manager.removeClient(debug);
      expect(manager.wantsDevState).toBe(false);
    } finally {
      manager.removeClient(ordinary);
      manager.removeClient(debug);
      clock.mockRestore();
    }
  });

  test("sends dev pipeline events only to dev-events subscribers, filtered and bigint-safe", () => {
    const manager = new WebSocketManager();
    const ordinary = socket();
    const debug = socket();
    manager.addClient(ordinary);
    manager.addClient(debug);
    const event = (over: Record<string, unknown>) => ({ id: "1", source: "race-engineer" as const, type: "t", durable: false, sessionId: 1, lap: 2, createdAt: "now", payload: {}, ...over });
    manager.broadcastDevEvent(event({}));
    expect(debug.sent).toEqual([]);
    manager.handleMessage(debug, JSON.stringify({ type: "subscribe", channel: "dev-events" }));
    expect(JSON.parse(debug.sent.pop()!)).toEqual({ type: "subscription", channel: "dev-events", subscribed: true });
    manager.broadcastDevEvent(event({ payload: { events: [] } }));
    expect(debug.sent).toEqual([]);
    manager.broadcastDevEvent(event({ id: "2", payload: { events: [1], semanticFrame: { a: 1 }, big: 5n } }));
    manager.broadcastDevEvent(event({ id: "3", durable: true, payload: { events: [] } }));
    expect(debug.sent.map((value) => JSON.parse(value))).toEqual([
      { type: "dev-pipeline-event", event: event({ id: "2", payload: { events: [1], big: 5 } }) },
      { type: "dev-pipeline-event", event: event({ id: "3", durable: true, payload: { events: [] } }) },
    ]);
    expect(ordinary.sent).toEqual([]);
    manager.handleMessage(debug, JSON.stringify({ type: "unsubscribe", channel: "dev-events" }));
    debug.sent.length = 0;
    manager.broadcastDevEvent(event({}));
    expect(debug.sent).toEqual([]);
  });

  test("drops failed dev subscribers without leaving snapshot demand", () => {
    const manager = new WebSocketManager();
    const ws = socket((value) => { if (JSON.parse(value).type === "dev-state") throw new Error("socket closed"); });
    const clock = spyOn(performance, "now").mockReturnValue(1000);
    try {
      manager.addClient(ws);
      manager.handleMessage(ws, JSON.stringify({ type: "subscribe", channel: "dev-state" }));
      manager.broadcastDevState({ packet: 1 });
      clock.mockReturnValue(2000);
      expect(manager.connectedClients).toBe(0);
      expect(manager.wantsDevState).toBe(false);
    } finally {
      manager.removeClient(ws);
      clock.mockRestore();
    }
  });

  test("coalesces unsent frames and serializes each latest frame once across clients", () => {
    const manager = new WebSocketManager();
    const first = socket();
    const second = socket();
    const stringify = spyOn(JSON, "stringify");
    try {
      manager.publishTelemetry({ schema, frame });
      manager.publishTelemetry({ frame: { ...frame, sequence: 2 } });
      manager.flushLatest();
      expect(stringify.mock.calls.filter(([value]) => value?.type === "telemetry-frame")).toHaveLength(0);
      manager.addClient(first);
      expect(first.sent.map((value) => JSON.parse(value))).toEqual([schema, { ...frame, sequence: 2 }]);
      manager.addClient(second);
      manager.flushLatest();
      expect(stringify.mock.calls.filter(([value]) => value?.type === "telemetry-frame")).toHaveLength(1);

      first.sent.length = 0;
      second.sent.length = 0;
      manager.publishTelemetry({ frame: { ...frame, sequence: 3 } });
      manager.publishTelemetry({ frame: { ...frame, sequence: 4 } });
      manager.flushLatest();
      expect(first.sent.map((value) => JSON.parse(value))).toEqual([{ ...frame, sequence: 4 }]);
      expect(second.sent).toEqual(first.sent);
      expect(stringify.mock.calls.filter(([value]) => value?.type === "telemetry-frame")).toHaveLength(2);
    } finally {
      manager.removeClient(first);
      manager.removeClient(second);
      stringify.mockRestore();
    }
  });

  test("sends the latest schema before its frame to existing and connecting clients", () => {
    const manager = new WebSocketManager();
    const existing = socket();
    const connecting = socket();
    try {
      manager.publishTelemetry({ schema, frame });
      manager.addClient(existing);
      existing.sent.length = 0;
      const nextSchema = { ...schema, schemaId: "schema-2", simulator: "acc" as const };
      const nextFrame = { ...frame, schemaId: nextSchema.schemaId, streamId: "stream-2", sequence: 0 };
      manager.publishTelemetry({ schema: nextSchema, frame: nextFrame });
      manager.addClient(connecting);
      manager.flushLatest();
      expect(existing.sent.map((value) => JSON.parse(value))).toEqual([nextSchema, nextFrame]);
      expect(connecting.sent.slice(0, 2).map((value) => JSON.parse(value))).toEqual([nextSchema, nextFrame]);
    } finally {
      manager.removeClient(existing);
      manager.removeClient(connecting);
    }
  });

  test("detaches mutable race context before deferred publication", () => {
    const manager = new WebSocketManager();
    const ws = socket();
    const sectors: LiveSectorData = { sectorCount: 3, currentSector: 1, currentSectorTime: 10, currentTimes: [10], lastTimes: [20], bestTimes: [19], lastLapTime: 60, bestLapTime: 59, estimatedLap: 61, deltaToBest: 2, deltaToLast: 1 };
    try {
      manager.publishTelemetry({ schema, frame: { ...frame, context: { sectors } } });
      sectors.currentSector = 2;
      sectors.currentTimes[0] = 99;
      manager.addClient(ws);
      const received = JSON.parse(ws.sent[1]);
      expect(received.context.sectors.currentSector).toBe(1);
      expect(received.context.sectors.currentTimes).toEqual([10]);
    } finally {
      manager.removeClient(ws);
    }
  });

  test("does not replay a disconnected stream's pending schema after reconnect", () => {
    const manager = new WebSocketManager();
    const previous = socket();
    const reconnected = socket();
    try {
      manager.addClient(previous);
      manager.publishTelemetry({ schema, frame });
      manager.removeClient(previous);
      const nextSchema = { ...schema, schemaId: "schema-2", simulator: "acc" as const };
      const nextFrame = { ...frame, schemaId: nextSchema.schemaId, streamId: "stream-2", sequence: 0 };
      manager.publishTelemetry({ schema: nextSchema, frame: nextFrame });
      manager.addClient(reconnected);
      manager.flushLatest();
      expect(reconnected.sent.map((value) => JSON.parse(value))).toEqual([nextSchema, nextFrame, nextFrame]);
    } finally {
      manager.removeClient(previous);
      manager.removeClient(reconnected);
    }
  });
});


test("Raw telemetry is opt-in and releases demand after closing the page", () => {
  const manager = new WebSocketManager();
  const ordinary = socket(); const raw = socket();
  try {
    manager.addClient(ordinary); manager.addClient(raw);
    expect(manager.wantsDevTelemetry).toBe(false);
    manager.handleMessage(raw, JSON.stringify({ type: "subscribe", channel: "dev-telemetry" }));
    expect(manager.wantsDevTelemetry).toBe(true);
    manager.stageDevTelemetry({ gameId: "ams2", ams2: { carName: "Ginetta" } } as TelemetryPacket);
    manager.flushLatest();
    expect(raw.sent.map(value => JSON.parse(value)).find(value => value.type === "dev-telemetry").packet.gameId).toBe("ams2");
    expect(ordinary.sent.some(value => JSON.parse(value).type === "dev-telemetry")).toBe(false);
    manager.handleMessage(raw, JSON.stringify({ type: "unsubscribe", channel: "dev-telemetry" }));
    expect(manager.wantsDevTelemetry).toBe(false);
  } finally {
    manager.removeClient(ordinary); manager.removeClient(raw);
  }
});


test("idle frames expire for existing and reconnecting clients and resume with the same schema", () => {
  const clock = spyOn(Date, "now");
  const manager = new WebSocketManager();
  const existing = socket(); const reconnecting = socket();
  try {
    clock.mockReturnValue(10000);
    manager.setSessionLapsProvider(() => [{ id: 42 }] as unknown as import("@raceiq/shared/racing/sessions/types").LapMeta[]);
    manager.publishTelemetry({ schema, frame });
    manager.addClient(existing);
    existing.sent.length = 0;
    clock.mockReturnValue(14999);
    manager.flushLatest();
    expect(JSON.parse(existing.sent.at(-1)!).type).toBe("telemetry-frame");
    existing.sent.length = 0;
    clock.mockReturnValue(15000);
    manager.flushLatest();
    expect(existing.sent.map(value => JSON.parse(value).type)).toEqual(["telemetry-idle"]);
    manager.addClient(reconnecting);
    expect(reconnecting.sent.map(value => JSON.parse(value).type)).toEqual(["telemetry-schema", "session-laps"]);
    manager.publishTelemetry({ frame: { ...frame, sequence: 2 } });
    manager.flushLatest();
    expect(JSON.parse(existing.sent.at(-1)!).sequence).toBe(2);
    expect(JSON.parse(reconnecting.sent.at(-1)!).sequence).toBe(2);
  } finally {
    clock.mockRestore(); manager.removeClient(existing); manager.removeClient(reconnecting);
  }
});
