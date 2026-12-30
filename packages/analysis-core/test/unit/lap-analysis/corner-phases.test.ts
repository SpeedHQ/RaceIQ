import { expect, test } from "bun:test";
import { cornerPhaseRanges } from "@raceiq/analysis-core/racing/analysis/corner-phases";

/** One letter per frame: b brakes, c coasts, t is on the throttle. */
const PEDALS: Record<string, { Brake: number; Accel: number }> = { b: { Brake: 200, Accel: 0 }, c: { Brake: 0, Accel: 0 }, t: { Brake: 0, Accel: 200 } };
const phases = (frames: string) => cornerPhaseRanges([...frames].map((frame) => PEDALS[frame]!));

test.each([
  ["braking, coasting, throttle", "bbbcctt", { entry: [0, 3], middle: [3, 5], exit: [5, 7] }],
  ["throttle before braking still belongs to the entry", "ttbbct", { entry: [0, 4], middle: [4, 5], exit: [5, 6] }],
  ["a lift without braking has no entry", "cct", { entry: [0, 0], middle: [0, 2], exit: [2, 3] }],
  ["braking after a lift and throttle belongs to the next turn", "ccttbb", { entry: [0, 0], middle: [0, 2], exit: [2, 6] }],
  ["flat out is all exit", "ttt", { entry: [0, 0], middle: [0, 0], exit: [0, 3] }],
  ["braking to the last frame never reaches the throttle", "cbb", { entry: [0, 3], middle: [3, 3], exit: [3, 3] }],
])("%s", (_name, frames, expected) => {
  expect(phases(frames)).toEqual(expected as never);
});
