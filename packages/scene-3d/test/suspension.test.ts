import { expect, test } from "bun:test";
import { normalizeSuspensionTravel, normalizeTravelToStops, sceneSuspensionHeaveProfile, sceneSuspensionRange, suspensionHeave } from "../src/suspension";
import type { SemanticAnalysisFrame } from "../src/semantic-frame";

const frame = (values: unknown[]): SemanticAnalysisFrame => ({
  values: { "suspension.suspension-travel-m": values }, states: {}, freshness: {},
});

test("unspecified game ranges span the lap and preserve differences between wheels", () => {
  const frames = [frame([-.02, -.01, 0, .01]), frame([0, .01, .02, .03])];
  for (const game of ["lmu", "ac-evo", "fm-2023", "f1-2025"]) {
    const range = sceneSuspensionRange(frames, game);
    expect(range).toEqual({ min: -20, max: 30 });
    expect(normalizeSuspensionTravel(frames[0]!.values["suspension.suspension-travel-m"] as number[], range)).toEqual([0, .2, .4, .6]);
    expect(normalizeSuspensionTravel(frames[1]!.values["suspension.suspension-travel-m"] as number[], range)).toEqual([.4, .6, .8, 1]);
  }
});

test("AMS2 extension-positive travel normalizes so 1 means compressed", () => {
  const frames = [frame([-.02, -.01, 0, .01]), frame([0, .01, .02, .03])];
  const range = sceneSuspensionRange(frames, "ams2");
  expect(normalizeSuspensionTravel([-.02, -.01, 0, .03], range)).toEqual([1, .8, .6, 0]);
});

test("specified ranges do not change with observed extrema", () => {
  const frames = [frame([-.1, 0, .1, .2])];
  expect(sceneSuspensionRange(frames, "acc")).toEqual({ min: 0, max: 50 });
  expect(sceneSuspensionRange(frames, "iracing")).toEqual({ min: 0, max: 100 });
});

test("constant travel stays centered; invalid and absent readings do not define extrema", () => {
  const frames = [frame([NaN, null, Infinity]), frame([.004, .004, .004, .004])];
  const range = sceneSuspensionRange(frames, "ams2");
  expect(normalizeSuspensionTravel([.004, .004, .004, .004], range)).toEqual([.5, .5, .5, .5]);
  expect(normalizeSuspensionTravel(undefined, sceneSuspensionRange([], "ams2"))).toEqual([0, 0, 0, 0]);
});

test("range remains stable while seeking and resets for replacement or appended telemetry", () => {
  const frames = [frame([.001, .002, .003, .004])];
  const first = sceneSuspensionRange(frames, "lmu");
  expect(sceneSuspensionRange(frames, "lmu")).toBe(first);
  frames.push(frame([.005, .006, .007, .008]));
  expect(sceneSuspensionRange(frames, "lmu")).toEqual({ min: 1, max: 8 });
  expect(sceneSuspensionRange([frame([.010, .020, .030, .040])], "lmu")).toEqual({ min: 10, max: 40 });
});

test("one kerb strike does not widen the display range", () => {
  const frames = Array.from({ length: 100 }, (_, i) => frame([.01 + i * .0001, .01, .01, .01]));
  frames.push(frame([.5, .5, .5, .5]));
  const range = sceneSuspensionRange(frames, "lmu");
  expect(range.max).toBeLessThan(25);
  expect(normalizeSuspensionTravel([.5, .5, .5, .5], range)).toEqual([1, 1, 1, 1]);
});

test("heave is metric compression past each wheel's lap median", () => {
  const frames = [frame([.01, .02, .03, .04]), frame([.02, .03, .04, .05]), frame([.03, .04, .05, NaN]), frame([.05, .06, .07, .08])];
  const out = [0, 0, 0, 0];
  const profile = sceneSuspensionHeaveProfile(frames, "lmu");
  // The incomplete reading is skipped, leaving three per wheel.
  expect(profile?.medians.map(value => Number(value.toFixed(4)))).toEqual([.02, .03, .04, .05]);
  expect(suspensionHeave([.05, .03, .04, .05], profile, out)).toBe(true);
  expect(out.map(value => Number(value.toFixed(4)))).toEqual([.03, 0, 0, 0]);
  expect(suspensionHeave([.05, NaN, .04, .05], profile, out)).toBe(false);
  expect(sceneSuspensionHeaveProfile([frame([NaN, .1, .1, .1])], "lmu")).toBeNull();
  // AMS2 travel shrinks as the wheel compresses; two readings average to a -0.15 m median.
  const ams2 = sceneSuspensionHeaveProfile([frame([.1, .1, .1, .1]), frame([.2, .2, .2, .2])], "ams2");
  expect(suspensionHeave([.1, .1, .1, .1], ams2, out)).toBe(true);
  expect(out[0]).toBeCloseTo(.05);
});

test("setup bumpstops scale travel from each wheel's lap extension to contact", () => {
  // 50 readings per wheel rising 1 mm each: the 2nd percentile is the 2nd reading.
  const frames = Array.from({ length: 50 }, (_, index) => frame([index / 1000, index / 1000, index / 1000, index / 1000]));
  const profile = sceneSuspensionHeaveProfile(frames, "ac-evo");
  const stops = [.021, .041, .011, .5];
  expect(normalizeTravelToStops([.011, .021, .016, .001], profile, stops)?.map(value => Number(value.toFixed(3))))
    .toEqual([.5, .5, 1, 0]);
  // Past the bumpstop or above full extension clamps; a stop at the lap's extension leaves no range.
  expect(normalizeTravelToStops([.03, 0, .001, .001], profile, stops)?.slice(0, 2)).toEqual([1, 0]);
  expect(normalizeTravelToStops([.01, .01, .01, .01], profile, [.001, .02, .02, .02])).toBeNull();
  expect(normalizeTravelToStops([.01, NaN, .01, .01], profile, stops)).toBeNull();
});
