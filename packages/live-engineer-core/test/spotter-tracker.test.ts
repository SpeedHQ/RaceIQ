import { describe, expect, test } from "bun:test";
import { SpotterTracker, type NativeSpotterFrame } from "@raceiq/live-engineer-core/spotter-tracker";
import type { SpotterFrameV1 } from "@raceiq/live-engineer-core/contracts/spotter-contracts";

const frame = (time: number, opponents: SpotterFrameV1["opponents"], extra: Partial<SpotterFrameV1> = {}): SpotterFrameV1 => ({ sessionId: "s", timelineEpoch: 1, sourceSequence: time, sessionTimeMs: time, player: { x: 0, z: 0, rotationRad: 0, speedMps: 20, widthM: 1.8, lengthM: 4.8 }, opponents, ...extra });

describe("Race Engineer-style spotter tracker", () => {
  test("announces entry, repeats still there, then clears after hysteresis", () => {
    const tracker = new SpotterTracker({ alongsideHoldMs: 0 });
    expect(tracker.update(frame(0, [{ id: "a", x: 2.2, z: -1 }])).map((x) => x.state)).toEqual(["car-left"]);
    expect(tracker.update(frame(2_999, [{ id: "a", x: 2.2, z: -1 }]))).toHaveLength(0);
    expect(tracker.update(frame(3_000, [{ id: "a", x: 2.2, z: -1 }])).map((x) => x.state)).toEqual(["still-there"]);
    expect(tracker.update(frame(3_200, [])).map((x) => x.state)).toEqual([]);
    expect(tracker.update(frame(3_700, [])).map((x) => x.state)).toEqual(["clear-left"]);
  });

  test("detects three-wide only when two cars are separated on one side", () => {
    const tracker = new SpotterTracker({ alongsideHoldMs: 0 });
    expect(tracker.update(frame(0, [{ id: "a", x: 2.2, z: -1 }, { id: "b", x: 4.5, z: 1 }])).map((x) => x.state)).toEqual(["three-wide-left"]);
    expect(tracker.update(frame(3_000, [{ id: "a", x: 2.2, z: -1 }, { id: "b", x: 4.5, z: 1 }])).map((x) => x.state)).toEqual(["three-wide-left"]);
  });

  test("second car joining announces three wide at once, repeats, then steps down to still there", () => {
    const tracker = new SpotterTracker({ alongsideHoldMs: 0 });
    const a = { id: "a", x: 2.2, z: -1 }; const b = { id: "b", x: 4.5, z: 1 };
    const states = (time: number, opponents: SpotterFrameV1["opponents"]) => tracker.update(frame(time, opponents)).map((x) => x.state);
    expect(states(0, [a])).toEqual(["car-left"]);
    expect(states(1_000, [a, b])).toEqual(["three-wide-left"]);
    expect(states(3_999, [a, b])).toEqual([]);
    expect(states(4_000, [a, b])).toEqual(["three-wide-left"]);
    expect(states(4_500, [a])).toEqual([]);
    expect(states(6_999, [a])).toEqual([]);
    expect(states(7_000, [a])).toEqual(["still-there"]);
    expect(states(7_100, [])).toEqual([]);
    expect(states(7_500, [])).toEqual(["clear-left"]);
  });

  test("suppresses formation, caution, pit, and low-speed frames", () => {
    const tracker = new SpotterTracker({ alongsideHoldMs: 0 });
    expect(tracker.update(frame(0, [{ id: "a", x: 2.2, z: -1 }], { formationLap: true }))).toEqual([]);
    expect(tracker.update(frame(1, [{ id: "a", x: 2.2, z: -1 }], { cautionContext: true }))).toEqual([]);
    expect(tracker.update(frame(2, [{ id: "a", x: 2.2, z: -1 }], { pitContext: true }))).toEqual([]);
  });
  test("off resets silently instead of fabricating clearance", () => {
    const tracker = new SpotterTracker({ alongsideHoldMs: 0 });
    const native = (time: number, carLeftRight: number) => tracker.updateNative({ ...frame(time, []), carLeftRight }).map(event => event.state);
    expect(native(0, 2)).toEqual(["car-left"]);
    expect(native(600, 0)).toEqual([]);
    expect(native(1200, 1)).toEqual([]);
    expect(native(1210, 2)).toEqual(["car-left"]);
  });
  test("ignores distant cars but detects door-to-door overlap", () => {
    const tracker = new SpotterTracker({ alongsideHoldMs: 0 });
    expect(tracker.update(frame(0, [{ id: "a", x: 19, z: 0 }]))).toEqual([]);
    expect(tracker.update(frame(1, [{ id: "a", x: 1.7, z: 0 }])).map(event => event.state)).toEqual(["car-left"]);
  });
  test("maps native CarLeftRight transitions without synthetic poses", () => {
    const tracker = new SpotterTracker({ alongsideHoldMs: 0 });
    const native = (time: number, carLeftRight: number) => tracker.updateNative({ sessionId: "s", timelineEpoch: 1, sourceSequence: time, sessionTimeMs: time, carLeftRight });
    expect(native(0, 2).map((event) => event.state)).toEqual(["car-left"]);
    expect(native(1, 1)).toEqual([]);
    expect(native(499, 1)).toEqual([]);
    expect(native(500, 1).map((event) => event.state)).toEqual(["clear-left"]);
  });

  test("suppresses native frames while slow or in context, then re-announces without a fabricated clear", () => {
    const tracker = new SpotterTracker({ alongsideHoldMs: 0 });
    const native = (time: number, carLeftRight: number, extra: Partial<NativeSpotterFrame> = {}) =>
      tracker.updateNative({ sessionId: "s", timelineEpoch: 1, sourceSequence: time, sessionTimeMs: time, carLeftRight, playerSpeedMps: 20, ...extra }).map((event) => event.state);
    expect(native(0, 2)).toEqual(["car-left"]);
    expect(native(100, 2, { playerSpeedMps: 1 })).toEqual([]);
    expect(native(200, 2, { pitContext: true })).toEqual([]);
    expect(native(300, 2, { formationLap: true })).toEqual([]);
    expect(native(400, 2, { cautionContext: true })).toEqual([]);
    expect(native(1_000, 1)).toEqual([]);
    expect(native(1_100, 2)).toEqual(["car-left"]);
  });

  test("forgets an unannounced overlap so the next entry is called", () => {
    const tracker = new SpotterTracker({ overlapDelayMs: 1_000, alongsideHoldMs: 0 });
    const left = (time: number) => tracker.update(frame(time, [{ id: "a", x: 2.2, z: -1 }])).map((event) => event.state);
    const empty = (time: number) => tracker.update(frame(time, [])).map((event) => event.state);
    expect(left(0)).toEqual(["car-left"]);
    expect(empty(600)).toEqual(["clear-left"]);
    expect(left(700)).toEqual([]);
    expect(empty(800)).toEqual([]);
    expect(left(2_000)).toEqual(["car-left"]);
  });

  test("stays silent for a car driven straight past, with no clear afterwards", () => {
    const tracker = new SpotterTracker();
    const states = (time: number, opponents: SpotterFrameV1["opponents"]) => tracker.update(frame(time, opponents)).map((event) => event.state);
    expect(states(0, [{ id: "a", x: 2.2, z: 4, speedMps: 24 }])).toEqual([]);
    expect(states(400, [{ id: "a", x: 2.2, z: 0, speedMps: 24 }])).toEqual([]);
    expect(states(700, [{ id: "a", x: 2.2, z: -4, speedMps: 24 }])).toEqual([]);
    expect(states(900, [])).toEqual([]);
    expect(states(2_000, [])).toEqual([]);
  });

  test("calls a car racing alongside once the overlap holds, then clears it", () => {
    const tracker = new SpotterTracker();
    const alongside = [{ id: "a", x: 2.2, z: -1, speedMps: 21 }];
    const states = (time: number, opponents: SpotterFrameV1["opponents"]) => tracker.update(frame(time, opponents)).map((event) => event.state);
    expect(states(0, alongside)).toEqual([]);
    expect(states(799, alongside)).toEqual([]);
    expect(states(800, alongside)).toEqual(["car-left"]);
    expect(states(3_799, alongside)).toEqual([]);
    expect(states(3_800, alongside)).toEqual(["still-there"]);
    expect(states(4_000, [])).toEqual([]);
    expect(states(4_500, [])).toEqual(["clear-left"]);
  });

  test("ignores an overlapping car at a much different speed", () => {
    const tracker = new SpotterTracker();
    expect(tracker.update(frame(0, [{ id: "a", x: 2.2, z: -1, speedMps: 30 }]))).toEqual([]);
    expect(tracker.update(frame(2_000, [{ id: "a", x: 2.2, z: -1, speedMps: 30 }]))).toEqual([]);
  });

  test("native side flag only calls once the overlap holds", () => {
    const tracker = new SpotterTracker();
    const native = (time: number, carLeftRight: number) => tracker.updateNative({ sessionId: "s", timelineEpoch: 1, sourceSequence: time, sessionTimeMs: time, carLeftRight }).map((event) => event.state);
    expect(native(0, 3)).toEqual([]);
    expect(native(500, 3)).toEqual([]);
    expect(native(600, 1)).toEqual([]);
    expect(native(1_200, 1)).toEqual([]);
    expect(native(2_000, 3)).toEqual([]);
    expect(native(2_800, 3)).toEqual(["car-right"]);
  });

  test("maps native both and three-wide occupancy states", () => {
    const tracker = new SpotterTracker({ alongsideHoldMs: 0 });
    const native = (time: number, carLeftRight: number) => tracker.updateNative({ sessionId: "s", timelineEpoch: 1, sourceSequence: time, sessionTimeMs: time, carLeftRight });
    expect(native(0, 4).map((event) => event.state)).toEqual(["car-left", "car-right"]);
    expect(native(1, 5).map((event) => event.state)).toEqual(["three-wide-left"]);
    expect(native(3_001, 5).map((event) => event.state)).toEqual(["three-wide-left", "clear-right"]);
    expect(native(3_002, 6).map((event) => event.state)).toEqual(["three-wide-right"]);
    expect(native(3_003, 0)).toEqual([]);
  });
});
