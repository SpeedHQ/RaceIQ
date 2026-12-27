import { expect, test } from "bun:test";
import { estimateCatch, type CatchInput } from "@raceiq/backend-core/live-strategy/catch-estimate";

const estimate = (over: Partial<CatchInput> = {}) => estimateCatch({
  gapS: 2, changes: [0.3, 0.2, 0.4], targetInPit: false, lapped: false, currentLap: 12, totalLaps: 40, plan: null, ...over,
});

test("rounds the laps up and names the lap of the catch", () => {
  const result = estimate();
  expect(result.state).toBe("estimate");
  expect(result.gainSPerLap).toBeCloseTo(0.3, 9);
  expect(result).toMatchObject({ laps: 7, atLap: 19, beforeFinish: true, stopDueFirst: null });
  expect(estimate({ gapS: 0.9 }).laps).toBe(3);
});

test("compares the catch with the finish and the next stop", () => {
  expect(estimate({ totalLaps: 19 }).beforeFinish).toBe(true);
  expect(estimate({ totalLaps: 18 }).beforeFinish).toBe(false);
  expect(estimate({ totalLaps: null }).beforeFinish).toBeNull();
  expect(estimate({ plan: { nextStopLap: 19 } }).stopDueFirst).toBe(true);
  expect(estimate({ plan: { nextStopLap: 20 } }).stopDueFirst).toBe(false);
  expect(estimate({ plan: { nextStopLap: null } }).stopDueFirst).toBe(false);
  expect(estimate({ currentLap: null })).toMatchObject({ laps: 7, atLap: null, beforeFinish: null });
});

test("needs three changes and a gap", () => {
  expect(estimate({ changes: [0.3, 0.3] }).state).toBe("too-early");
  expect(estimate({ changes: [0.3, 0.3, 0.3] }).state).toBe("estimate");
  expect(estimate({ gapS: null }).state).toBe("too-early");
});

test("uses only the last five changes", () => {
  expect(estimate({ changes: [9, 9, 0.2, 0.2, 0.2, 0.2, 0.2] })).toMatchObject({ state: "estimate", laps: 10 });
});

test("a gain of exactly 0.05 s counts; anything smaller is too close to call", () => {
  expect(estimate({ gapS: 1, changes: [0.05, 0.05, 0.05] })).toMatchObject({ state: "estimate", laps: 20 });
  expect(estimate({ gapS: 1, changes: [5.1 - 5.05, 5.05 - 5, 5 - 4.95] }).state).toBe("estimate");
  expect(estimate({ changes: [0.049, 0.049, 0.049] }).state).toBe("too-close-to-call");
  expect(estimate({ changes: [-0.049, -0.049, -0.049] }).state).toBe("too-close-to-call");
});

test("a gain of exactly the standard error counts; anything smaller is too close to call", () => {
  // Changes of m - 0.3, m and m + 0.3 have a standard deviation of 0.3.
  const spreadAround = (mean: number) => [mean - 0.3, mean, mean + 0.3];
  const standardError = 0.3 / Math.sqrt(3);
  expect(estimate({ changes: spreadAround(standardError) }).state).toBe("estimate");
  expect(estimate({ changes: spreadAround(standardError * 0.999) }).state).toBe("too-close-to-call");
});

test("a growing gap is not closing", () => {
  const result = estimate({ changes: [-0.3, -0.2, -0.4] });
  expect(result).toMatchObject({ state: "not-closing", laps: null, atLap: null });
  expect(result.gainSPerLap).toBeCloseTo(-0.3, 9);
});

test("the pits come before lapped, and lapped before too few laps", () => {
  expect(estimate({ targetInPit: true, lapped: true, changes: [] }).state).toBe("in-pit");
  expect(estimate({ lapped: true, changes: [] }).state).toBe("lapped");
});
