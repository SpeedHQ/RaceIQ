import { expect, test } from "bun:test";
import type { ReplayLineSpread } from "../../contracts/host"
import type { SpectateLap } from "../../contracts/spectate";
import { buildRaceLineSpread, meanLineSpread, windowLineSpread } from "../../ui/spectate-line-spread";

const trace: ReplayLineSpread = { fracs: [0, 0.25, 0.5, 0.75, 1], spreadM: [0, 0, 4, 0, 0], lapCount: 2, overallSpreadM: 0.8, consistencyScore: 84 };

test("local window excludes distant divergence and integrates partial bins", () => {
  expect(windowLineSpread(trace, 0, 0.25)).toBe(0);
  expect(windowLineSpread(trace, 0.375, 0.625)).toBe(3);
  expect(windowLineSpread(trace, 0.75, 1)).toBe(0);
});

test("start and stationary windows use interpolated current spread", () => {
  expect(windowLineSpread(trace, 0, 0)).toBe(0);
  expect(windowLineSpread(trace, 0.375, 0.375)).toBe(2);
  expect(windowLineSpread(trace, 1, 1)).toBe(0);
});

test("missing progress, reversed windows, and unavailable traces stay unavailable", () => {
  expect(windowLineSpread(null, 0, 1)).toBeNull();
  expect(windowLineSpread(trace, NaN, 1)).toBeNull();
  expect(windowLineSpread(trace, 0.5, 0.25)).toBeNull();
  expect(windowLineSpread(trace, -0.1, 0.2)).toBeNull();
  expect(windowLineSpread(trace, 0.9, 1.1)).toBeNull();
  expect(windowLineSpread({ ...trace, lapCount: 1 }, 0, 1)).toBeNull();
  expect(windowLineSpread({ ...trace, spreadM: [] }, 0, 1)).toBeNull();
  expect(windowLineSpread({ ...trace, spreadM: [0, 0, NaN, 0, 0] }, 0.3, 0.6)).toBeNull();
});

test("single replay measures metres against the aligned race line and leaves gaps empty", () => {
  const samples = [
    { time: 0, x: 0, z: 5 }, { time: 0.1, x: -1, z: 6 },
    { time: 2, x: -2, z: 7 }, { time: 2.1, x: -3, z: 8 },
  ].map(({ time, x, z }) => ({
    time, run: 0, distance: NaN,
    values: { "motion.position-x": x, "motion.position-z": z, "motion.position-y": 100 },
  }));
  const lap = { samples, replay: {} } as SpectateLap;
  const line = [{ x: 0, z: 0 }, { x: 0, z: 10 }];
  const spread = buildRaceLineSpread(lap, line, true)!;
  expect(meanLineSpread(spread.times, spread.spreadM, 0, 0.1)).toBe(0.5);
  expect(meanLineSpread(spread.times, spread.spreadM, 0.1, 2)).toBeNull();
  expect(meanLineSpread(spread.times, spread.spreadM, 2, 2.1)).toBeCloseTo(2.5);
  const reflected = buildRaceLineSpread(lap, line.map(p => ({ ...p, x: 2 })), true)!;
  expect(meanLineSpread(reflected.times, reflected.spreadM, 2, 2)).toBe(0);
  expect(buildRaceLineSpread(lap, [line[0]!, line[0]!], false)).toBeNull();
});
