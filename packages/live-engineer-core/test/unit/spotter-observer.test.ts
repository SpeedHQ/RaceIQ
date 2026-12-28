import { describe, expect, test } from "bun:test";
import type { SpotterFrameV1 } from "@raceiq/live-engineer-core/contracts/spotter-contracts";
import type { RaceEventBatchV1, RaceEventV1, SpotterObservationV1 } from "@raceiq/live-engineer-core/race-events/contracts";
import { raceEventSource } from "@raceiq/live-engineer-core/race-events/contracts";
import { SPOTTER_RESET, SpotterObserver } from "@raceiq/live-engineer-core/race-events/spotter-observer";
import { RaceEnginePolicy } from "@raceiq/live-engineer-core/race-engineer/policy";

const frame = (time: number, opponents: SpotterFrameV1["opponents"], extra: Partial<SpotterFrameV1> = {}): SpotterFrameV1 => ({ sessionId: "s", timelineEpoch: 1, sourceSequence: time, sessionTimeMs: time, player: { x: 0, z: 0, rotationRad: 0, speedMps: 20, widthM: 1.8, lengthM: 4.8 }, opponents, ...extra });
const a = { id: "a", x: 2.2, z: -1 };
const b = { id: "b", x: 4.5, z: 1 };

describe("spotter observer", () => {
  test("reports occupied sides without timing", () => {
    const observer = new SpotterObserver();
    expect(observer.observe(frame(0, [a, b]))).toEqual({ kind: "sides", left: ["a", "b"], right: [], reset: false });
    expect(observer.observe(frame(1, [{ id: "a", x: -2.2, z: -1 }]))).toEqual({ kind: "sides", left: [], right: ["a"], reset: false });
  });
  test("ignores distant cars and cars at a much different speed", () => {
    const observer = new SpotterObserver();
    expect(observer.observe(frame(0, [{ id: "a", x: 25, z: 0 }]))).toMatchObject({ left: [], right: [] });
    expect(observer.observe(frame(0, [{ ...a, speedMps: 30 }]))).toMatchObject({ left: [], right: [] });
  });
  test("suppresses formation, caution, pit and slow frames", () => {
    const observer = new SpotterObserver();
    for (const extra of [{ formationLap: true }, { cautionContext: true }, { pitContext: true }]) expect(observer.observe(frame(0, [a], extra)).kind).toBe("suppressed");
    expect(observer.observeNative({ sessionId: "s", timelineEpoch: 1, sourceSequence: 0, sessionTimeMs: 0, carLeftRight: 2, playerSpeedMps: 1 }).kind).toBe("suppressed");
  });
  test("maps native CarLeftRight codes", () => {
    const observer = new SpotterObserver();
    const native = (carLeftRight: number) => observer.observeNative({ sessionId: "s", timelineEpoch: 1, sourceSequence: 0, sessionTimeMs: 0, carLeftRight });
    expect([native(1).left.length + native(1).right.length, native(2).left.length, native(3).right.length]).toEqual([0, 1, 1]);
    expect(native(4)).toMatchObject({ left: ["native-left"], right: ["native-right"] });
    expect(native(5).left).toHaveLength(2);
    expect(native(6).right).toHaveLength(2);
    expect(native(0)).toEqual(SPOTTER_RESET);
  });
});

describe("spotter policy timing", () => {
  const policy = () => new RaceEnginePolicy("acc");
  const tick = (p: RaceEnginePolicy, time: number, observation: SpotterObservationV1) => {
    const event: RaceEventV1 = { eventKey: "spotter-overlap", family: "Spotter", eventId: `s/1/${time}/Spotter/spotter-overlap/0`, sessionId: "s", timelineEpoch: 1, sourceSequence: time, sessionTimeMs: time, source: raceEventSource("Spotter"), payload: { ...observation }, evidenceSemanticIds: [] };
    const batch = { streamId: "s", sessionId: "s", timelineEpoch: 1, sourceSequence: time, sessionTimeMs: time, context: { simulator: "acc", sessionActive: true, formation: false, caution: false, pit: false, spectating: false, spotter: observation }, semanticFrame: {} as never, events: [event] } as RaceEventBatchV1;
    return p.evaluate(batch, () => 0).spotter.map((callout) => callout.event.state);
  };
  const sides = (left: string[], right: string[] = []): SpotterObservationV1 => ({ kind: "sides", left, right, reset: false });

  test("holds 800 ms, calls car-left, repeats still-there at 3 s, clears after 500 ms", () => {
    const p = policy();
    expect(tick(p, 0, sides(["a"]))).toEqual([]);
    expect(tick(p, 799, sides(["a"]))).toEqual([]);
    expect(tick(p, 800, sides(["a"]))).toEqual(["car-left"]);
    expect(tick(p, 3_799, sides(["a"]))).toEqual([]);
    expect(tick(p, 3_800, sides(["a"]))).toEqual(["still-there"]);
    expect(tick(p, 4_000, sides([]))).toEqual([]);
    expect(tick(p, 4_500, sides([]))).toEqual(["clear-left"]);
  });
  test("a second car joining calls three-wide at once", () => {
    const p = policy();
    tick(p, 0, sides(["a"]));
    expect(tick(p, 800, sides(["a"]))).toEqual(["car-left"]);
    expect(tick(p, 1_000, sides(["a", "b"]))).toEqual(["three-wide-left"]);
  });
  test("a car driven straight past is never called and never cleared", () => {
    const p = policy();
    expect(tick(p, 0, sides(["a"]))).toEqual([]);
    expect(tick(p, 400, sides(["a"]))).toEqual([]);
    expect(tick(p, 700, sides([]))).toEqual([]);
    expect(tick(p, 2_000, sides([]))).toEqual([]);
  });
  test("suppressed frames stay silent and a reset forgets the overlap", () => {
    const p = policy();
    tick(p, 0, sides(["a"]));
    expect(tick(p, 800, sides(["a"]))).toEqual(["car-left"]);
    expect(tick(p, 900, { kind: "suppressed", left: [], right: [], reset: false })).toEqual([]);
    expect(tick(p, 1_000, SPOTTER_RESET)).toEqual([]);
    expect(tick(p, 5_000, sides([]))).toEqual([]);
  });
});
