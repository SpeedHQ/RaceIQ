import { expect, test } from "bun:test";
import {
  ACC_BROADCAST_CAPTURE_MAGIC,
  ACC_BROADCAST_CAPTURE_MAX_PENDING_BYTES,
  decodeAccBroadcastCaptureRecord,
  encodeAccBroadcastCaptureRecord,
} from "@raceiq/capture-formats/acc/broadcast-capture";
import { AccBroadcastState, applyAccBroadcastEvent } from "@raceiq/capture-formats/acc/broadcast-state";
import { AccBroadcastCaptureBuffer } from "@raceiq/game-acc/broadcast-capture";

const decode = (record: Buffer) => decodeAccBroadcastCaptureRecord(record.subarray(8));

test("encodes canonical ACCB envelope and ordered raw and lifecycle evidence", () => {
  const batch = {
    frameReceivedAtMs: 1002,
    events: [
      { sequence: 0, receivedAtMs: 1000, kind: "socket-open" as const, payload: Buffer.alloc(0) },
      { sequence: 1, receivedAtMs: 1001, kind: "datagram" as const, payload: Buffer.from([255, 7]) },
    ],
  };
  const record = encodeAccBroadcastCaptureRecord(batch);
  expect(record.readUInt32LE(0)).toBe(0xffffffff);
  expect(record.readUInt32LE(4)).toBe(record.length - 8);
  expect(record.readUInt32LE(8)).toBe(ACC_BROADCAST_CAPTURE_MAGIC);
  expect(record.readUInt32LE(12)).toBe(3);
  expect(record.readDoubleLE(16)).toBe(1002);
  expect(record.readUInt32LE(24)).toBe(2);
  expect(decode(record)).toEqual({ ...batch, detectsRestarts: true });
});

test("prepare defers encoding, preserves cursor boundary and acknowledges only recorded events", () => {
  const capture = new AccBroadcastCaptureBuffer();
  const raw = Buffer.from([1, 2]);
  capture.recordDatagram(raw, 10);
  const first = capture.prepare(11);
  raw[0] = 9;
  capture.recordLifecycle("socket-close", 12);
  const encoded = capture.encode(first);
  expect(decode(encoded).events).toEqual([{ sequence: 0, receivedAtMs: 10, kind: "datagram", payload: Buffer.from([1, 2]) }]);
  expect(capture.encode(first)).toEqual(encoded); // Session rotation can persist the same cursor twice.
  capture.acknowledge(first);
  const next = capture.prepare(13);
  expect(decode(capture.encode(next)).events).toEqual([{ sequence: 1, receivedAtMs: 12, kind: "socket-close", payload: Buffer.alloc(0) }]);
  capture.acknowledge(next);
  expect(decode(capture.encode(capture.prepare(14)))).toEqual({ frameReceivedAtMs: 14, events: [], detectsRestarts: true });
});

test("a datagram that arrives while a frame waits to be processed is saved with the next frame", () => {
  const capture = new AccBroadcastCaptureBuffer();
  capture.recordLifecycle("socket-open", 10);
  capture.recordDatagram(Buffer.from([1]), 15);
  const waited = capture.prepare(12);
  expect(decode(capture.encode(waited)).events.map(({ receivedAtMs }) => receivedAtMs)).toEqual([10]);
  capture.acknowledge(waited);
  expect(decode(capture.encode(capture.prepare(20))).events.map(({ receivedAtMs }) => receivedAtMs)).toEqual([15]);
});

const PLAYER_CAR = 7;
const registration = Buffer.from([1, 42, 0, 0, 0, 1, 0, 0, 0]);
const entryList = Buffer.from([4, 42, 0, 0, 0, 1, 0, PLAYER_CAR, 0]);

function sessionUpdate(focusedCar = PLAYER_CAR): Buffer {
  const bytes = Buffer.alloc(48);
  bytes[0] = 2;
  bytes[5] = 10;
  bytes[6] = 5;
  bytes.writeInt32LE(focusedCar, 15);
  return bytes;
}

function carIdentity(): Buffer {
  const bytes = Buffer.alloc(30);
  bytes[0] = 6;
  bytes.writeUInt16LE(PLAYER_CAR, 1);
  bytes[3] = 1;
  bytes[14] = 1;
  bytes.writeUInt16LE(6, 17);
  bytes.write("Driver", 19);
  return bytes;
}

function carUpdate(laps: number): Buffer {
  const bytes = Buffer.alloc(77);
  bytes[0] = 3;
  bytes.writeUInt16LE(PLAYER_CAR, 1);
  bytes[5] = 1;
  bytes.writeUInt16LE(laps, 32);
  return bytes;
}

function captureWithGrid(receivedAtMs: number): AccBroadcastCaptureBuffer {
  const capture = new AccBroadcastCaptureBuffer();
  capture.recordLifecycle("socket-open", receivedAtMs);
  for (const datagram of [registration, sessionUpdate(), entryList, carIdentity(), carUpdate(1)]) capture.recordDatagram(datagram, receivedAtMs);
  return capture;
}

test("an event that arrives after its frame changes the next frame, live and in replay", () => {
  const capture = captureWithGrid(10);
  capture.recordDatagram(carUpdate(2), 15);
  let clock = 0;
  const replayed = new AccBroadcastState({ now: () => clock });
  const laps = [12, 20, 1_500].map((frameTimeMs) => {
    const cursor = capture.prepare(frameTimeMs);
    const live = capture.snapshotForFrame(cursor, PLAYER_CAR);
    for (const event of decode(capture.encode(cursor)).events) applyAccBroadcastEvent(replayed, event);
    capture.acknowledge(cursor, PLAYER_CAR);
    clock = frameTimeMs;
    replayed.setPlayerCarIndex(PLAYER_CAR);
    expect(replayed.snapshot()).toEqual(live);
    return live.extension?.lapsComplete ?? live.source.state;
  });
  expect(laps).toEqual([[1], [2], "stale"]);
});

test("frames that are not recorded still show each event once", () => {
  const capture = captureWithGrid(10);
  expect(capture.snapshotForFrame(capture.prepare(12), PLAYER_CAR).extension?.lapsComplete).toEqual([1]);
  capture.recordDatagram(carUpdate(2), 15);
  expect(capture.snapshotForFrame(capture.prepare(20), PLAYER_CAR).extension?.lapsComplete).toEqual([2]);
  expect(decode(capture.encode(capture.prepare(20))).events).toHaveLength(7);
});

test("opponents join the player's own car, not the car the camera follows", () => {
  const capture = captureWithGrid(10);
  capture.recordDatagram(sessionUpdate(3), 11);
  expect(capture.snapshotForFrame(capture.prepare(12), PLAYER_CAR).extension?.playerCarIndex).toBe(PLAYER_CAR);
  expect(capture.snapshotForFrame(capture.prepare(13), -1).source).toEqual({ state: "unavailable", reasonCode: "incomplete-grid" });
});

test("overflow hides opponents until a complete new grid arrives", () => {
  const capture = captureWithGrid(10);
  const first = capture.prepare(12);
  expect(capture.snapshotForFrame(first, PLAYER_CAR).source.state).toBe("available");
  capture.acknowledge(first, PLAYER_CAR);
  expect(capture.recordDatagram(Buffer.alloc(ACC_BROADCAST_CAPTURE_MAX_PENDING_BYTES), 13).overflowed).toBe(true);
  const malformed = { state: "malformed" as const, reasonCode: "capture-overflow" as const };
  const sourceAt = (frameTimeMs: number) => capture.snapshotForFrame(capture.prepare(frameTimeMs), PLAYER_CAR).source;
  expect(sourceAt(14)).toEqual(malformed);
  capture.recordLifecycle("socket-close", 15);
  capture.recordLifecycle("socket-open", 16);
  for (const datagram of [registration, sessionUpdate(), entryList, carIdentity()]) {
    capture.recordDatagram(datagram, 17);
    expect(sourceAt(17)).toEqual(malformed);
  }
  capture.recordDatagram(carUpdate(5), 18);
  expect(sourceAt(18).state).toBe("available");
});

test("a clock set back does not stop later datagrams from being saved", () => {
  const capture = new AccBroadcastCaptureBuffer();
  capture.recordLifecycle("socket-open", 5_000);
  capture.recordDatagram(Buffer.from([1]), 1_000);
  const cursor = capture.prepare(1_001);
  expect(decode(capture.encode(cursor)).events.map(({ sequence, receivedAtMs }) => [sequence, receivedAtMs])).toEqual([[0, 1_001], [1, 1_000]]);
});

test("pending byte cap includes retained event headers after acknowledging an older cursor", () => {
  const capture = new AccBroadcastCaptureBuffer();
  capture.recordLifecycle("socket-open", 0);
  const old = capture.prepare(0);
  capture.recordLifecycle("socket-close", 1);
  capture.acknowledge(old);
  expect(capture.recordDatagram(Buffer.alloc(ACC_BROADCAST_CAPTURE_MAX_PENDING_BYTES - 34), 2).overflowed).toBe(false);
  expect(capture.recordLifecycle("socket-error", 3).overflowed).toBe(true);
  const marker = capture.prepare(3);
  expect(decode(capture.encode(marker)).events).toEqual([
    { sequence: 3, receivedAtMs: 3, kind: "socket-error", payload: Buffer.alloc(0) },
    { sequence: 4, receivedAtMs: 3, kind: "queue-overflow", payload: Buffer.alloc(0) },
  ]);
  expect(capture.recordDatagram(Buffer.from([1]), 4).overflowed).toBe(false);
  capture.acknowledge(marker);
  expect(decode(capture.encode(capture.prepare(5))).events).toEqual([{ sequence: 5, receivedAtMs: 4, kind: "datagram", payload: Buffer.from([1]) }]);
});

test("rejects malformed capture timestamps, lifecycle payloads and truncated layouts", () => {
  const base = encodeAccBroadcastCaptureRecord({ frameReceivedAtMs: 10, events: [
    { sequence: 1, receivedAtMs: 9, kind: "socket-open", payload: Buffer.alloc(0) },
  ] }).subarray(8);
  for (const invalid of [NaN, Infinity, -1]) {
    const frame = Buffer.from(base);
    frame.writeDoubleLE(invalid, 8);
    expect(() => decodeAccBroadcastCaptureRecord(frame)).toThrow();
    const event = Buffer.from(base);
    event.writeDoubleLE(invalid, 24);
    expect(() => decodeAccBroadcastCaptureRecord(event)).toThrow();
  }
  const futureEvent = Buffer.from(base);
  futureEvent.writeDoubleLE(11, 24);
  expect(() => decodeAccBroadcastCaptureRecord(futureEvent)).toThrow();
  const badLifecycle = encodeAccBroadcastCaptureRecord({ frameReceivedAtMs: 10, events: [
    { sequence: 1, receivedAtMs: 9, kind: "socket-close", payload: Buffer.from([1]) },
  ] });
  expect(() => decode(badLifecycle)).toThrow();
  const unknownKind = Buffer.from(base);
  unknownKind[32] = 99;
  expect(() => decodeAccBroadcastCaptureRecord(unknownKind)).toThrow();
  expect(() => decodeAccBroadcastCaptureRecord(base.subarray(0, base.length - 1))).toThrow();
  expect(() => decodeAccBroadcastCaptureRecord(Buffer.concat([base, Buffer.from([0])]))).toThrow();
});
