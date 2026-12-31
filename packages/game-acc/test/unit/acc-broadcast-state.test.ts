import { expect, test } from "bun:test";
import { AccBroadcastState, attachAccBroadcastSnapshot } from "@raceiq/capture-formats/acc/broadcast-state";
import type { AccBroadcastCaptureEvent } from "@raceiq/capture-formats/acc/broadcast-capture";
import type { AccBroadcastMessage } from "@raceiq/shared/telemetry/acc-broadcast";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";

const session = (sessionIndex = 2, focusedCarIndex = 7): AccBroadcastMessage => ({
  type: "realtime-update", eventIndex: 3, sessionIndex, sessionType: 10, phase: 5,
  sessionTimeMs: 1000, sessionEndTimeMs: 0, focusedCarIndex,
  activeCameraSet: "", activeCamera: "", currentHudPage: "", replayPlaying: false,
  bestSessionLap: { timeMs: null, carIndex: 0, driverIndex: 0, splitsMs: [], isInvalid: true, isValidForBest: false, isOutlap: false, isInlap: false },
});
const entry = (carIndex = 7, currentDriverIndex = 0): AccBroadcastMessage => ({
  type: "entry-list-car", carIndex, carModelType: 1, teamName: "Team", raceNumber: 12,
  cupCategory: 3, currentDriverIndex, nationality: 1,
  drivers: [{ firstName: "A", lastName: "Driver", shortName: "ADR", category: 3, nationality: 1 }],
});
const car = (carIndex = 7, driverIndex = 0): Extract<AccBroadcastMessage, { type: "realtime-car-update" }> => ({
  type: "realtime-car-update", carIndex, driverIndex, driverCount: 1, gear: 3,
  worldPosX: 10, worldPosY: 0, yaw: 0.5, location: 1, kmh: 180, position: 1,
  cupPosition: 1, splinePosition: 0.5, laps: 4, deltaMs: 0, bestLapTimeMs: 90_000,
  lastLapTimeMs: 91_000, lastLapValid: true, currentLapTimeMs: 12_000,
});
function register(state: AccBroadcastState): void {
  state.setSocketConnected(true);
  state.apply({ type: "registration-result", connectionId: 1, success: true, readOnly: true, error: "" });
}
function populate(state: AccBroadcastState): void {
  state.apply(session());
  state.apply({ type: "entry-list", connectionId: 1, carIndexes: [7] });
  state.apply(entry());
  state.apply(car());
}

test("joins identity and realtime in either arrival order and exposes only nested aligned snapshot", () => {
  for (const realtimeFirst of [false, true]) {
    const state = new AccBroadcastState();
    register(state);
    state.apply(session());
    state.apply({ type: "entry-list", connectionId: 1, carIndexes: [7] });
    state.apply(realtimeFirst ? car() : entry());
    expect(state.snapshot().extension).toBeUndefined();
    state.apply(realtimeFirst ? entry() : car());
    expect(state.snapshot()).toMatchObject({ source: { state: "available", reasonCode: "ready" }, extension: {
      playerCarIndex: 7, playerCarClassId: "GT3", phase: 5, sessionType: "race", carIndex: [7], carClassId: ["GT3"], connected: [true],
    } });
  }
});

type SessionMessage = Extract<AccBroadcastMessage, { type: "realtime-update" }>;
const running = (changes: Partial<SessionMessage> = {}): AccBroadcastMessage => ({ ...(session() as SessionMessage), ...changes });

for (const [name, next] of [
  ["another session index", running({ sessionIndex: 3 })],
  ["another event index", running({ eventIndex: 4 })],
  ["a restart that sets the phase back", running({ phase: 1 })],
  ["a restart that sets the clock back", running({ sessionTimeMs: 10 })],
] as const) {
  test(`car updates from before ${name} never appear after it`, () => {
    const state = new AccBroadcastState();
    register(state);
    populate(state);
    expect(state.snapshot().source.state).toBe("available");

    state.apply(next);
    state.apply({ ...car(), laps: 99 });
    state.apply({ type: "entry-list", connectionId: 1, carIndexes: [7] });
    state.apply(entry());
    expect(state.snapshot().source).toEqual({ state: "unavailable", reasonCode: "incomplete-grid" });

    state.apply({ ...car(), laps: 1 });
    expect(state.snapshot().extension?.lapsComplete).toEqual([1]);
  });
}

test("a running session keeps its cars while its clock advances, stands still or is not known", () => {
  const state = new AccBroadcastState();
  register(state);
  populate(state);
  for (const next of [running(), running({ sessionTimeMs: 2_000 }), running({ sessionTimeMs: -1 }), running({ phase: 6, sessionTimeMs: 2_500 })]) {
    state.apply(next);
    expect(state.snapshot().source.state).toBe("available");
  }
  state.apply(running({ phase: 6, sessionTimeMs: 100 }));
  expect(state.needsEntryList()).toBe(true);
});

test("a car index given to another car loses the old timing, and a driver swap keeps it", () => {
  type EntryMessage = Extract<AccBroadcastMessage, { type: "entry-list-car" }>;
  const known = entry() as EntryMessage;
  const crew = [...known.drivers, { ...known.drivers[0]!, lastName: "Second" }];
  for (const change of [{ carModelType: 2 }, { raceNumber: 99 }, { teamName: "Other" }]) {
    const state = new AccBroadcastState();
    register(state);
    populate(state);
    state.apply({ ...known, ...change });
    expect(state.snapshot().source).toEqual({ state: "unavailable", reasonCode: "incomplete-grid" });
    state.apply({ ...car(), laps: 1 });
    expect(state.snapshot().extension?.lapsComplete).toEqual([1]);
  }
  const state = new AccBroadcastState();
  register(state);
  populate(state);
  state.apply({ ...known, drivers: crew, currentDriverIndex: 1 });
  expect(state.snapshot().extension?.lapsComplete).toEqual([4]);
});

test("compacted context rebuilds cars that were accepted under an entry list sent again later", () => {
  const messages: AccBroadcastMessage[] = [
    session(),
    { type: "entry-list", connectionId: 1, carIndexes: [7, 9] },
    entry(), entry(9), car(), car(9),
    { type: "entry-list", connectionId: 1, carIndexes: [7] },
  ];
  const sent = new Map<number, AccBroadcastMessage>();
  const state = new AccBroadcastState({ now: () => 0 });
  register(state);
  messages.forEach((message, sequence) => {
    const event: AccBroadcastCaptureEvent = { sequence, receivedAtMs: 0, kind: "datagram", payload: Buffer.alloc(0) };
    sent.set(sequence, message);
    state.apply(message, 0, event);
  });
  const context = state.captureContext();
  expect(context.map(({ sequence }) => sequence)).toEqual([0, 1, 2, 4, 6]);

  const rebuilt = new AccBroadcastState({ now: () => 0 });
  register(rebuilt);
  for (const { sequence } of context) rebuilt.apply(sent.get(sequence)!, 0);
  expect(rebuilt.snapshot()).toEqual(state.snapshot());
  expect(rebuilt.snapshot().source.state).toBe("available");
});

test("a clock that goes back is noticed after a context rebuild whose latest session time is not known", () => {
  const messages: AccBroadcastMessage[] = [
    running({ sessionTimeMs: 5_000 }),
    { type: "entry-list", connectionId: 1, carIndexes: [7] },
    entry(), car(),
    running({ sessionTimeMs: -1 }),
  ];
  const live = new AccBroadcastState({ now: () => 0 });
  register(live);
  messages.forEach((message, sequence) => live.apply(message, 0, { sequence, receivedAtMs: 0, kind: "datagram", payload: Buffer.alloc(0) }));
  const rebuilt = new AccBroadcastState({ now: () => 0 });
  register(rebuilt);
  for (const { sequence } of live.captureContext()) rebuilt.apply(messages[sequence]!, 0);

  for (const state of [live, rebuilt]) {
    expect(state.snapshot().source.state).toBe("available");
    state.apply(running({ sessionTimeMs: 10 }), 0);
    expect(state.snapshot().source).toEqual({ state: "unavailable", reasonCode: "incomplete-grid" });
  }
});

test("vehicle classes are independent of driver cup", () => {
  const state = new AccBroadcastState();
  register(state);
  state.apply(session());
  state.apply({ type: "entry-list", connectionId: 1, carIndexes: [7, 8, 9] });
  for (const [index, model, cup] of [[7, 1, 3], [8, 2, 1], [9, 50, 3]] as const) {
    const info = entry(index);
    if (info.type !== "entry-list-car") throw new Error("invalid entry fixture");
    state.apply({ ...info, carModelType: model, cupCategory: cup });
    state.apply(car(index));
  }
  expect(state.snapshot().extension?.carClassId).toEqual(["GT3", "GT3", "GT4"]);
});

test("realtime cannot invent socket or registration evidence", () => {
  const state = new AccBroadcastState();
  populate(state);
  expect(state.snapshot().source.reasonCode).toBe("not-connected");
  state.setSocketConnected(true);
  populate(state);
  expect(state.snapshot().source.reasonCode).toBe("not-registered");
  state.apply({ type: "registration-result", connectionId: 1, success: false, readOnly: true, error: "denied" });
  state.apply(session());
  expect(state.snapshot().source.reasonCode).toBe("not-registered");
});

test("requires every listed member and prunes identities and realtime on removal", () => {
  const state = new AccBroadcastState();
  register(state);
  populate(state);
  state.apply({ type: "entry-list", connectionId: 1, carIndexes: [9, 7] });
  expect(state.snapshot().extension).toBeUndefined();
  state.apply(entry(9));
  expect(state.snapshot().extension).toBeUndefined();
  state.apply(car(9));
  expect(state.snapshot().extension?.carIndex).toEqual([7, 9]);
  state.apply({ type: "entry-list", connectionId: 1, carIndexes: [7] });
  state.apply(car(9)); // Late datagram from removed competitor cannot revive it.
  expect(state.hasEntry(9)).toBe(false);
  expect(state.snapshot().extension?.carIndex).toEqual([7]);
  state.apply({ type: "entry-list", connectionId: 1, carIndexes: [7, 9] });
  state.apply(entry(9));
  expect(state.snapshot().extension).toBeUndefined();
  state.apply(car(9));
  expect(state.snapshot().extension?.carIndex).toEqual([7, 9]);
  state.apply({ type: "entry-list", connectionId: 1, carIndexes: [] });
  expect(state.snapshot().source).toEqual({ state: "unavailable", reasonCode: "incomplete-grid" });
});

test("session reset with reused car index and negative focus cannot reuse identity", () => {
  const state = new AccBroadcastState();
  register(state);
  populate(state);
  state.apply(session(3, -1));
  state.apply({ type: "entry-list", connectionId: 1, carIndexes: [7] });
  state.apply(car());
  expect(state.hasEntry(7)).toBe(false);
  expect(state.snapshot().extension).toBeUndefined();
  state.apply(entry());
  expect(state.snapshot().extension).toBeUndefined();
  state.setPlayerCarIndex(7);
  expect(state.snapshot().extension?.carIndex).toEqual([7]);
  state.setPlayerCarIndex(-1);
  expect(state.snapshot().extension).toBeUndefined();
});

test("socket loss and explicit reset require new registration and complete evidence", () => {
  const state = new AccBroadcastState();
  register(state);
  populate(state);
  state.setSocketConnected(false);
  expect(state.snapshot()).toEqual({ source: { state: "unavailable", reasonCode: "not-connected" } });
  state.setSocketConnected(true);
  state.apply(session());
  expect(state.snapshot().source.reasonCode).toBe("not-registered");
  register(state);
  expect(state.hasEntry(7)).toBe(false);
  populate(state);
  expect(state.snapshot().extension?.carIndex).toEqual([7]);
  state.reset();
  populate(state);
  expect(state.snapshot().source.reasonCode).toBe("not-connected");
});

test("malformed source recovers only with fresh complete session, membership, identity and realtime", () => {
  let now = 0;
  const state = new AccBroadcastState({ now: () => now });
  register(state);
  populate(state);
  state.markMalformed();
  state.apply(car());
  state.apply(entry());
  expect(state.snapshot().source.state).toBe("malformed");
  state.apply({ type: "entry-list", connectionId: 1, carIndexes: [7] });
  state.setPlayerCarIndex(7);
  expect(state.snapshot().source.state).toBe("malformed");
  now = 1_001;
  state.apply(session());
  expect(state.snapshot().source.state).toBe("malformed");
  state.apply(car());
  expect(state.snapshot().source.state).toBe("available");
});

test("whole source staleness removes arrays while per-car timeout marks disconnected", () => {
  let now = 1_000;
  const state = new AccBroadcastState({ now: () => now });
  register(state);
  populate(state);
  now = 2_001;
  expect(state.snapshot()).toEqual({ source: { state: "stale", reasonCode: "source-timeout" } });
  state.apply(session());
  expect(state.snapshot().extension?.connected).toEqual([false]);
  state.apply(car());
  expect(state.snapshot().extension?.connected).toEqual([true]);
});

test("rejects duplicate and oversized entry lists", () => {
  const state = new AccBroadcastState();
  state.apply({ type: "entry-list", connectionId: 1, carIndexes: [1, 1] });
  expect(state.snapshot().source).toEqual({ state: "malformed", reasonCode: "duplicate-car-index" });
  state.reset();
  state.apply({ type: "entry-list", connectionId: 1, carIndexes: Array.from({ length: 65 }, (_, index) => index) });
  expect(state.snapshot().source).toEqual({ state: "malformed", reasonCode: "too-many-competitors" });
});

test("invalid driver indexes fail closed regardless identity arrival order", () => {
  for (const messages of [[entry(7, -1)], [car(7, 1)], [entry(7, 1)], [car(), entry(7, 1)]]) {
    const state = new AccBroadcastState();
    register(state);
    populate(state);
    for (const message of messages) state.apply(message);
    expect(state.snapshot()).toEqual({ source: { state: "malformed", reasonCode: "invalid-driver-index" } });
  }
});

test("valid realtime driver count cannot bypass joined entry driver bounds", () => {
  const realtime = { ...car(7, 1), driverCount: 2 };
  for (const messages of [[realtime, entry()], [entry(), realtime]]) {
    const state = new AccBroadcastState();
    register(state);
    state.apply(session());
    state.apply({ type: "entry-list", connectionId: 1, carIndexes: [7] });
    for (const message of messages) state.apply(message);
    expect(state.snapshot()).toEqual({ source: { state: "malformed", reasonCode: "invalid-driver-index" } });
  }
});

test("attachment replaces source status and clears old arrays without touching player telemetry", () => {
  const state = new AccBroadcastState();
  register(state);
  populate(state);
  const packet = { acc: {}, TimestampMS: 123, Speed: 45 } as unknown as TelemetryPacket;
  attachAccBroadcastSnapshot(packet, 7, state.snapshot());
  expect(packet.acc?.broadcastCarIndex).toEqual([7]);
  state.markMalformed("capture-overflow");
  attachAccBroadcastSnapshot(packet, 7, state.snapshot());
  expect(packet.acc?.broadcastSource).toEqual({ source: "acc-broadcast", state: "malformed", reasonCode: "capture-overflow" });
  expect(packet.acc?.broadcastCarIndex).toBeUndefined();
  expect(packet.acc?.broadcastPlayerCarIndex).toBeUndefined();
  expect(packet.TimestampMS).toBe(123);
  expect(packet.Speed).toBe(45);
});

function attachedLapTimes(packet: TelemetryPacket, carIndex: number) {
  const acc = packet.acc!;
  const position = acc.broadcastCarIndex!.indexOf(carIndex);
  return { last: acc.broadcastLastLapTime?.[position], best: acc.broadcastBestLapTime?.[position] };
}

test("per-car last and best laps are attached in seconds, with null laps as the 0 sentinel", () => {
  const state = new AccBroadcastState();
  register(state);
  state.apply(session());
  state.apply({ type: "entry-list", connectionId: 1, carIndexes: [7, 8] });
  state.apply(entry());
  state.apply({ ...entry(), carIndex: 8 } as never);
  state.apply(car(7, 0));
  state.apply({ ...car(8, 0), bestLapTimeMs: null, lastLapTimeMs: null });
  const packet = { acc: {}, TimestampMS: 1, Speed: 1 } as unknown as TelemetryPacket;
  attachAccBroadcastSnapshot(packet, 7, state.snapshot());
  const player = attachedLapTimes(packet, 7);
  expect(player.last).toBe(91);
  expect(player.best).toBe(90);
  if (packet.acc?.broadcastCarIndex?.includes(8)) {
    const opponent = attachedLapTimes(packet, 8);
    expect(opponent.best).toBe(0);
    expect(opponent.last).toBe(0);
  }
});
