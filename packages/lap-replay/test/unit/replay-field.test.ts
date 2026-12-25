import { describe, expect, test, vi } from "bun:test";
import { typedArrayToBase64 } from "@raceiq/analysis-core/racing/laps/alignment/codec";
import type { ReplayWindowAxis, ReplayWindowRequest, ReplayWindowResponse, SpectateLap } from "@raceiq/lap-replay-contracts";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import * as THREE from "three";
import { decodeFieldWindow, lapFraction, ReplayFieldView } from "../../ui/replay-field";
import { ReplayFieldCars } from "../../ui/replay-field-cars";
import { selectFieldLaps } from "../../ui/replay-field-laps";
import { createReplayFieldStore, type ReplayFieldCursor } from "../../ui/replay-field-store";

interface Sample { t: number; f?: number; x?: number; z?: number; yaw?: number; speed?: number }

function lapWindow(lapId: number, samples: readonly Sample[], lapTime = 100): ReplayWindowResponse["laps"][number] {
  const channel = (read: (sample: Sample) => number) => typedArrayToBase64(Float32Array.from(samples, read));
  const bytes = typedArrayToBase64(new Uint8Array(samples.length));
  return { lapId, status: "ready", lapTime, count: samples.length, channels: {
    timeS: channel((sample) => sample.t), fraction: channel((sample) => sample.f ?? sample.t / 100),
    x: channel((sample) => sample.x ?? sample.t), y: channel(() => 2), z: channel((sample) => sample.z ?? 0),
    yaw: channel((sample) => sample.yaw ?? 0), speed: channel((sample) => sample.speed ?? 10), throttle: bytes, brake: bytes,
  } };
}

function decode(axis: ReplayWindowAxis, samples: readonly Sample[], { lapTime = 100, held = false, start = 0, end = 5 } = {}) {
  return decodeFieldWindow({ axis, start, end, laps: [lapWindow(1, samples, lapTime)] }, [1], start, end, held);
}

const cursor = (value: number, overrides: Partial<ReplayFieldCursor> = {}): ReplayFieldCursor =>
  ({ axis: "time", value, speed: 1, duration: 100, continuous: false, ...overrides });

function harness(lapIds = [1]) {
  const calls: { request: ReplayWindowRequest; signal: AbortSignal; answer: () => Promise<void>; fail: () => Promise<void> }[] = [];
  const store = createReplayFieldStore({ lapIds, heldPoses: false, load: (request, signal) => {
    const { promise, resolve, reject } = Promise.withResolvers<ReplayWindowResponse>();
    calls.push({
      request, signal,
      answer: async () => {
        const { axis, start, end } = request;
        resolve({ axis, start, end, laps: request.ids.map((id) => lapWindow(id, [{ t: start }, { t: end }])) });
        await promise;
      },
      fail: async () => {
        reject(new Error("offline"));
        await promise.catch(() => undefined);
      },
    });
    return promise;
  } });
  return { store, calls };
}

describe("field sampling", () => {
  test("interpolates position and turns the short way across the heading wrap", () => {
    const view = new ReplayFieldView(1);
    const window = decode("time", [{ t: 1, x: 0, yaw: 3 }, { t: 1.2, x: 10, yaw: -3 }]);
    expect(view.read([window], "time", 1.1)).toBe(1);
    expect(view.poses[0]).toBeCloseTo(5, 4);
    expect(Math.cos(view.poses[3]!)).toBeCloseTo(-1, 4);
  });

  test("hides a car after its finish and shows it again when the cursor goes back", () => {
    const view = new ReplayFieldView(1);
    const window = decode("time", [{ t: 1.8 }, { t: 2 }], { lapTime: 2.05 });
    expect(view.read([window], "time", 2.04)).toBe(1);
    expect(view.read([window], "time", 2.1)).toBe(0);
    expect(view.read([window], "time", 1.9)).toBe(1);
  });

  test("a lap that finished before the window is available but not drawn", () => {
    const window = decode("time", []);
    expect(window.available[0]).toBe(1);
    expect(new ReplayFieldView(1).read([window], "time", 1)).toBe(0);
  });

  test("keeps the last pose while no window covers the cursor", () => {
    const view = new ReplayFieldView(1);
    const window = decode("time", [{ t: 4.9, x: 7 }, { t: 5.1, x: 7 }]);
    view.read([window], "time", 5);
    expect(view.read([window], "time", 8)).toBe(1);
    expect(view.read([window], "position", 0.5)).toBe(1);
    expect(view.poses[0]).toBe(7);
  });

  test("does not bridge a hole in the recording", () => {
    const window = decode("time", [{ t: 1 }, { t: 3 }]);
    expect(new ReplayFieldView(1).read([window], "time", 2)).toBe(0);
  });

  test("uses the first pass when a spin crosses the same position again", () => {
    const window = decode("position", [
      { t: 1, f: 0.1, x: 10 }, { t: 1.1, f: 0.12, x: 12 }, { t: 1.2, f: 0.11, x: 11, z: 5 }, { t: 1.3, f: 0.1, x: 10, z: 5 },
      { t: 1.4, f: 0.13, x: 13 },
    ], { start: 0.1, end: 0.15 });
    const view = new ReplayFieldView(1);
    expect(view.read([window], "position", 0.11)).toBe(1);
    expect(view.poses[0]).toBeCloseTo(11, 4);
    expect(view.poses[2]).toBe(0);
  });

  test("shares a held distance step along the path driven while it was held", () => {
    const window = decode("position", [0, 1, 2, 3, 4].map((step) => ({ t: step / 20, f: step === 4 ? 0.02 : 0.01, x: step * 5 })), { start: 0, end: 0.05 });
    const view = new ReplayFieldView(1);
    view.read([window], "position", 0.015);
    expect(view.poses[0]).toBeCloseTo(10, 3);
  });

  test("drops a late repeated pose only for games that publish pose separately", () => {
    const samples = [{ t: 1, x: 0 }, { t: 1.1, x: 0 }, { t: 1.2, x: 20 }];
    const view = new ReplayFieldView(1);
    view.read([decode("time", samples, { held: true })], "time", 1.1);
    expect(view.poses[0]).toBeCloseTo(10, 3);
    view.read([decode("time", samples)], "time", 1.1);
    expect(view.poses[0]).toBeCloseTo(0, 3);
  });

  test("rejects a response for other laps", () => {
    expect(() => decodeFieldWindow({ axis: "time", start: 0, end: 5, laps: [lapWindow(2, [])] }, [1], 0, 5, false)).toThrow();
  });

  test("lap A's fraction spans its first to last recorded distance", () => {
    const samples = [0, 1, 2].map((time) => ({ time, distance: time, run: 0, values: { "timing.distance-traveled": 100 + time * time * 50, "motion.position-x": time, "motion.position-z": 0 } }));
    const envelopes = samples.map(({ values }) => ({ values: Object.entries(values).map(([semanticId, value]) => ({ semanticId, value })) }));
    const lap = { samples, replay: { envelopes } } as unknown as SpectateLap;
    const fraction = lapFraction(lap)!;
    expect([fraction(0), fraction(1), fraction(1.5), fraction(9)]).toEqual([0, 0.25, 0.625, 1]);
    expect(lapFraction({ samples, replay: { envelopes: [] } } as unknown as SpectateLap)).toBeNull();
  });

  test("updates 98 cars well inside the 2 ms frame budget", () => {
    const ids = Array.from({ length: 98 }, (_, index) => index);
    const samples = Array.from({ length: 102 }, (_, index) => ({ t: index / 20 }));
    const window = decodeFieldWindow({ axis: "time", start: 0, end: 5, laps: ids.map((id) => lapWindow(id, samples)) }, ids, 0, 5, false);
    const cars = new ReplayFieldCars(ids.length, { samples: [], replay: { envelopes: [] } } as unknown as SpectateLap, "#888");
    cars.setWindows([window]);
    const origin = new THREE.Vector3();
    const snapshot = { time: 0, positionLock: false } as Parameters<ReplayFieldCars["update"]>[0];
    const frames = 1000;
    let drawn = 0;
    const started = performance.now();
    for (let frame = 0; frame < frames; frame++) {
      snapshot.time = frame * 5 / frames;
      drawn += cars.update(snapshot, origin, 0.1);
    }
    expect((performance.now() - started) / frames).toBeLessThan(2);
    expect(drawn).toBe(98 * frames);
    cars.dispose();
  });
});

describe("field window loading", () => {
  test("loads the cursor's window, then the next one at half, and never keeps more than two", async () => {
    const { store, calls } = harness();
    store.update(cursor(1));
    expect(calls.map(({ request }) => [request.start, request.end])).toEqual([[0, 5]]);
    await calls[0]!.answer();
    store.update(cursor(1.5, { continuous: true }));
    expect(calls).toHaveLength(1);
    store.update(cursor(2.5, { continuous: true }));
    expect(calls[1]!.request.start).toBe(5);
    await calls[1]!.answer();
    store.update(cursor(5.5, { continuous: true }));
    expect(calls).toHaveLength(2);
    store.update(cursor(8, { continuous: true }));
    await calls[2]!.answer();
    expect(store.getWindows().map(({ start }) => start)).toEqual([5, 10]);
  });

  test("scrubbing aborts outdated requests and loads only the last position", () => {
    vi.useFakeTimers();
    try {
      const { store, calls } = harness();
      for (const value of [1, 21, 41, 61]) store.update(cursor(value));
      expect(calls).toHaveLength(1);
      expect(calls[0]!.signal.aborted).toBe(true);
      vi.advanceTimersByTime(100);
      expect(calls).toHaveLength(2);
      expect(calls[1]!.request.start).toBe(60);
    } finally {
      vi.useRealTimers();
    }
  });

  test("a failed window keeps the loaded one, waits for retry, and clears on success", async () => {
    const { store, calls } = harness();
    store.update(cursor(1));
    await calls[0]!.answer();
    const kept = store.getWindows();
    store.update(cursor(21));
    await calls[1]!.fail();
    store.update(cursor(21));
    expect(calls).toHaveLength(2);
    expect(store.getStatus().failed).toBe(true);
    expect(store.getWindows()).toBe(kept);
    store.retry();
    await calls[2]!.answer();
    expect(store.getStatus()).toEqual({ added: 1, unavailable: 0, failed: false });
  });

  test("a failed prefetch is tried once more when playback reaches it", async () => {
    const { store, calls } = harness();
    store.update(cursor(3));
    await calls[0]!.answer();
    await calls[1]!.fail();
    store.update(cursor(4, { continuous: true }));
    expect(calls).toHaveLength(2);
    store.update(cursor(5.1, { continuous: true }));
    expect(calls[2]!.request.start).toBe(5);
    await calls[2]!.fail();
    store.update(cursor(5.2, { continuous: true }));
    expect(calls).toHaveLength(3);
  });

  test("a mode switch loads the new axis and keeps the old windows until it arrives", async () => {
    const { store, calls } = harness();
    store.update(cursor(1));
    await calls[0]!.answer();
    store.update(cursor(1, { axis: "position" }));
    expect(calls[1]!.request).toMatchObject({ axis: "position", end: 1 });
    expect(calls[1]!.request.start).toBeCloseTo(0.94, 6);
    expect(store.getWindows()[0]!.axis).toBe("time");
    await calls[1]!.answer();
    expect(store.getWindows().map(({ axis }) => axis)).toEqual(["position"]);
  });

  test("loads nothing without laps or after disposal", () => {
    const empty = harness([]);
    empty.store.update(cursor(1));
    expect(empty.calls).toHaveLength(0);
    const { store, calls } = harness();
    store.update(cursor(1));
    store.dispose();
    store.update(cursor(50));
    expect(calls).toHaveLength(1);
    expect(calls[0]!.signal.aborted).toBe(true);
  });
});

describe("field lap choice", () => {
  const lap = (id: number, lapTime: number, overrides: Partial<LapMeta> = {}) => ({
    id, lapTime, isValid: true, gameId: "f1-2025", trackId: "1", carId: "2", processing: { state: "ready" }, ...overrides,
  }) as LapMeta;
  const laps = [
    lap(1, 80), lap(2, 81), lap(3, 85), lap(4, 83), lap(5, 70, { isValid: false }), lap(6, 70, { carId: "9" }),
    lap(7, 70, { trackId: "9" }), lap(8, 0), lap(9, 70, { processing: { state: "queued" } as LapMeta["processing"] }),
  ];
  test("takes the fastest comparable laps without A and B, up to all there are", () => {
    expect(selectFieldLaps(laps, laps[0]!, 2, 98)).toEqual([4, 3]);
    expect(selectFieldLaps(laps, laps[0]!, null, 2)).toEqual([2, 4]);
  });
});
