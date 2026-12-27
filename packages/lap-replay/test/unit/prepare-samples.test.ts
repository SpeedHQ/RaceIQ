import { describe, expect, test } from "bun:test";
import {
  collectReplaySamples, flagReplayMotion, measureReplayClock, recordedTelemetryGapSeconds, spreadHeldDistance, startsDistanceStep, type ReplayFrameSource,
} from "../../shared/prepare-samples";

interface Row { clock?: number | null; at?: number; last?: number; distance?: number | null; x?: number; speed?: number; sequence?: number }

function source(simulator: string, rows: readonly Row[], firstFrame = 0): ReplayFrameSource {
  const channels: Record<string, (row: Row) => number | null | undefined> = {
    "timing.current-lap": ({ clock }) => clock, "timing.last-lap": ({ last }) => last, "timing.distance-traveled": ({ distance }) => distance,
    "motion.speed": ({ speed }) => speed, "motion.position-x": ({ x }) => x, "motion.position-y": () => 0, "motion.position-z": () => 0, "motion.yaw": () => 0,
  };
  return {
    frameCount: rows.length, simulator,
    observedAt: (frame) => rows[frame]!.at ?? Number.NaN,
    sequence: (frame) => rows[frame]!.sequence ?? firstFrame + frame,
    number: (semanticId, frame) => channels[semanticId]!(rows[frame]!) ?? null,
  };
}

function collect(simulator: string, rows: readonly Row[], maximumGapSeconds?: number) {
  const frames = source(simulator, rows);
  return collectReplaySamples(frames, { clock: measureReplayClock(frames), maximumGapSeconds });
}

describe("replay samples", () => {
  test("frames of one moment become one sample that ends at the last of them", () => {
    const { frame, time } = collect("f1-2025", [{ clock: 0 }, { clock: 0 }, { clock: 0.02 }, { clock: 0.04 }, { clock: 0.04 }]);
    expect({ frame, time }).toEqual({ frame: [1, 2, 4], time: [0, 0.02, 0.04] });
  });

  test("a clock that goes back ends the lap", () => {
    const driven = Array.from({ length: 12 }, (_, index) => ({ clock: index * 0.05 }));
    const { frame, stopped } = collect("acc", [...driven, { clock: 0.01 }, { clock: 0.6 }]);
    expect({ last: frame.at(-1), stopped }).toEqual({ last: 11, stopped: true });
  });

  test("only AC EVO may read a slightly older clock", () => {
    const rows = [{ clock: 1 }, { clock: 1.1 }, { clock: 1 }, { clock: 1.15 }];
    expect(collect("ac-evo", rows)).toMatchObject({ frame: [0, 2, 3], stopped: false });
    expect(collect("acc", rows)).toMatchObject({ frame: [0, 1], stopped: true });
  });

  test("silence, missing times and lost LMU frames start a new run", () => {
    const { run } = collect("acc", [{ clock: 0 }, { clock: 0.05 }, { clock: 0.3 }, { clock: null }, { clock: 0.35 }]);
    expect([run[0] === run[1], run[1] === run[2], run[2] === run[3]]).toEqual([true, false, false]);
    expect(new Set(collect("acc", [{ clock: 0 }, { clock: 0.05 }, { clock: 0.3 }], 0.25).run).size).toBe(1);
    const lmu = collect("lmu", [{ clock: 0, sequence: 0 }, { clock: 0.01, sequence: 1 }, { clock: 0.02, sequence: 3 }]).run;
    expect([lmu[0] === lmu[1], lmu[1] === lmu[2]]).toEqual([true, false]);
  });

  test("a clock that stands still is replaced by the observed time", () => {
    expect(collect("acc", [{ clock: 9, at: 1000 }, { clock: 9, at: 1050 }, { clock: 9, at: 1100 }]).time).toEqual([0, 0.05, 0.1]);
  });

  test("an unknown distance stays unknown and the first known one is the origin", () => {
    expect(collect("acc", [{ clock: 0, distance: null }, { clock: 0.05, distance: 700 }, { clock: 0.1, distance: 705 }]).distance).toEqual([Number.NaN, 0, 5]);
  });

  test("the middle of a lap gives the same samples as the whole lap", () => {
    const rows = Array.from({ length: 200 }, (_, index) => ({ clock: 0.4 + Math.floor(index / 2) * 0.02, distance: 300 + Math.floor(index / 20) * 8, x: index * 0.8 + (index % 7) * 0.1 }));
    const whole = source("lmu", rows);
    const clock = measureReplayClock(whole);
    const expected = collectReplaySamples(whole, { clock });
    const edge = expected.time.findIndex((_, sample) => sample > 40 && startsDistanceStep(expected, sample));
    const firstFrame = expected.frame[edge - 1]!;
    const middle = source("lmu", rows.slice(firstFrame), firstFrame);
    const samples = collectReplaySamples(middle, { clock, distanceOrigin: expected.distanceOrigin!, firstFrame });
    spreadHeldDistance(whole, expected);
    spreadHeldDistance(middle, samples);
    expect(samples.time.slice(1)).toEqual(expected.time.slice(edge));
    expect(samples.distance.slice(1)).toEqual(expected.distance.slice(edge));
    expect(samples.frame.slice(1).map((frame) => frame + firstFrame)).toEqual(expected.frame.slice(edge));
  });

  test("held distance follows the driven path, or time when the car has no position", () => {
    const moving = [{ clock: 0, distance: 0, x: 0 }, { clock: 0.05, distance: 0, x: 3 }, { clock: 0.1, distance: 4, x: 4 }];
    const still = moving.map(({ clock, distance }) => ({ clock, distance }));
    const spread = [moving, still].map((rows) => {
      const frames = source("lmu", rows);
      const samples = collectReplaySamples(frames, { clock: measureReplayClock(frames) });
      spreadHeldDistance(frames, samples);
      return samples.distance;
    });
    expect(spread).toEqual([[0, 3, 4], [0, 2, 4]]);
  });

  test("a held F1 pose is no motion while the car drives", () => {
    const flags = (simulator: string, speed: number) => {
      const frames = source(simulator, [{ clock: 0, x: 1, speed }, { clock: 0.02, x: 1, speed }, { clock: 0.04, x: 2, speed }, { clock: 0.06, x: 2, speed }]);
      return [...flagReplayMotion(frames, collectReplaySamples(frames, { clock: measureReplayClock(frames) }))];
    };
    expect(flags("f1-2025", 60)).toEqual([1, 0, 1, 1]);
    expect(flags("f1-2025", 0)).toEqual([1, 1, 1, 1]);
    expect(flags("acc", 60)).toEqual([1, 1, 1, 1]);
  });

  test("the bridged silence follows the recording rate within limits", () => {
    const times = (interval: number) => Array.from({ length: 10 }, (_, index) => index * interval);
    expect(recordedTelemetryGapSeconds(times(10))).toBe(0.1);
    expect(recordedTelemetryGapSeconds(times(110))).toBeCloseTo(0.165);
    expect(recordedTelemetryGapSeconds(times(900))).toBe(0.25);
    expect(recordedTelemetryGapSeconds([0, 500])).toBe(0.1);
  });
});
