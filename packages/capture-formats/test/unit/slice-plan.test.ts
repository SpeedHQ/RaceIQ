import { expect, test } from "bun:test";
import { planSliceCuts } from "@raceiq/capture-formats/session/slice-plan";

const anyFrame = () => true;

test("starts a slice after each new twentieth of the lap", () => {
  const positions = Array.from({ length: 101 }, (_, frame) => (frame + 0.5) / 100);
  const cuts = planSliceCuts(positions, anyFrame);
  expect(cuts).toHaveLength(19);
  expect(cuts.slice(0, 3)).toEqual([6, 11, 16]);
});

test("cuts a long lap about every 250 metres, and a short or unmeasured one into twentieths", () => {
  const positions = Array.from({ length: 50_001 }, (_, frame) => frame / 50_000);
  const slices = (metres: number | null) => planSliceCuts(positions, anyFrame, 1, metres).length + 1;
  expect([null, 900, 5_000, 20_800, 1_000_000].map(slices)).toEqual([20, 20, 20, 83, 120]);
});

test("a car that never settles on a long lap cannot create unlimited slices", () => {
  const positions = Array.from({ length: 2000 }, (_, frame) => [0, 0.2, 0.9][frame % 3]!);
  expect(planSliceCuts(positions, anyFrame, 1, 1_000_000).length).toBeLessThanOrEqual(240);
});

test("waits for a frame that can start a slice, without cutting twice for ground passed meanwhile", () => {
  const positions = [0, 0.06, 0.12, 0.13, 0.14, 0.16, 0.17];
  expect(planSliceCuts(positions, (frame) => frame === 4 || frame === 5 || frame === 6)).toEqual([4, 6]);
});

test("standing on a boundary or rolling back over it starts no slice", () => {
  const positions = [0.01, 0.051, 0.049, 0.051, 0.048, 0.02, 0.051, 0.052, 0.052];
  expect(planSliceCuts(positions, anyFrame)).toEqual([2]);
});

test("skips frames without a position", () => {
  expect(planSliceCuts([null, 0.01, null, 0.06, null, null, 0.07], anyFrame)).toEqual([4]);
  expect(planSliceCuts([null, null, null], anyFrame)).toEqual([]);
});

test("starts over when the first frames still have the previous lap's position", () => {
  expect(planSliceCuts([0.998, 0.999, 0.001, 0.03, 0.06, 0.07, 0.11, 0.12], anyFrame)).toEqual([5, 7]);
});

test("a car that never settles cannot create unlimited slices", () => {
  const positions = Array.from({ length: 1000 }, (_, frame) => [0, 0.2, 0.9][frame % 3]!);
  expect(planSliceCuts(positions, anyFrame).length).toBeLessThanOrEqual(40);
});

test("keeps slices of a sparsely sampled lap long enough", () => {
  const positions = Array.from({ length: 100 }, (_, frame) => frame / 100);
  expect(planSliceCuts(positions, anyFrame, 30)).toEqual([30, 60, 90]);
});
