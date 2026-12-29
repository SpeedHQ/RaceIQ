import { expect, test } from "bun:test";
import { normalizeSuspensionTravel, normalizeTravelToStops, frontRearHeave, isTravelQuad, leftRightHeave, meanHeave, sceneSuspensionHeaveProfile, suspensionCornerThresholds, suspensionHeave } from "../../src/suspension";
import { suspColor } from "../../src/colors";
import { getGame } from "@raceiq/shared/games/registry";
import { registerGame } from "@raceiq/shared/games/registry";
import { accAdapter } from "@raceiq/game-acc-metadata/index";
import { acEvoAdapter } from "@raceiq/game-ac-evo-metadata/index";
import { forzaAdapter } from "@raceiq/game-fm-2023-metadata/index";
import { f1Adapter } from "@raceiq/game-f1-2025-metadata/index";
import { ams2Adapter } from "@raceiq/game-ams2-metadata/index";
import { iracingAdapter } from "@raceiq/game-iracing-metadata/index";
import { lmuAdapter } from "@raceiq/game-lmu-metadata/index";
import type { SemanticAnalysisFrame } from "../../src/semantic-frame";

const adapters = [accAdapter, acEvoAdapter, forzaAdapter, f1Adapter, iracingAdapter, lmuAdapter, ams2Adapter];
for (const adapter of adapters) registerGame(adapter);

const frame = (values: unknown[]): SemanticAnalysisFrame => ({
  values: { "suspension.suspension-travel-m": values }, states: {}, freshness: {},
});

test("each game scales travel with its adapter range, whatever the lap contains", () => {
  const frames = [frame([-.1, 0, .1, .2])];
  expect(getGame("acc").suspensionTravelRangeMm).toEqual({ min: 0, max: 50 });
  expect(normalizeSuspensionTravel(frames[0]!.values["suspension.suspension-travel-m"] as number[], getGame("fm-2023").suspensionTravelRangeMm)).toEqual([0, 0, 1, 1]);
});

test("heave helpers combine wheels as mean, front-rear and left-right", () => {
  const heave = [1, 2, 3, 6];
  expect(meanHeave(heave)).toBe(3);
  expect(frontRearHeave(heave)).toBe(-3);
  expect(leftRightHeave(heave)).toBe(-2);
  expect(isTravelQuad([1, 2, 3, 4])).toBe(true);
  expect(isTravelQuad([1, 2, 3, NaN])).toBe(false);
  expect(isTravelQuad([1, 2, 3])).toBe(false);
});

test("AMS2 extension-positive travel normalizes so 1 means compressed", () => {
  const range = { min: 0, max: 200, extensionPositive: true } as const;
  expect(normalizeSuspensionTravel([0, .05, .1, .2], range)).toEqual([1, .75, .5, 0]);
  expect(normalizeSuspensionTravel(undefined, range)).toEqual([0, 0, 0, 0]);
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

const STATIC_THRESHOLDS = [25, 65, 85];
const [BLUE, GREEN, YELLOW, RED] = ["var(--operating-cold)", "var(--severity-nominal)", "var(--severity-caution)", "var(--severity-critical)"];

// Parked heights measured in three AC Evo recordings, plus corners at the ends of the scale.
test.each([
  [[0.37, 0.40, 0.53, 0.52]],
  [[0.16, 0.11, 0.31, 0.34]],
  [[0.46, 0.40, 0.51, 0.52]],
  [[0, 0.02, 0.98, 1]],
] as [[number, number, number, number]][])("a car parked at %j is green on every corner and turns red under full compression", (idle) => {
  const thresholds = suspensionCornerThresholds(STATIC_THRESHOLDS, idle);
  idle.forEach((rest, corner) => {
    expect(suspColor(rest, thresholds[corner]!)).toBe(GREEN!);
    if (rest < 0.9) expect(suspColor(1, thresholds[corner]!)).toBe(RED!);
    if (rest > 0.1) expect(suspColor(0, thresholds[corner]!)).toBe(BLUE!);
    expect([...thresholds[corner]!].sort((a, b) => a - b)).toEqual([...thresholds[corner]!]);
  });
});

test("suspension colors follow travel away from the corner's own parked height", () => {
  const [frontLeft] = suspensionCornerThresholds(STATIC_THRESHOLDS, [0.37, 0.4, 0.53, 0.52]);
  expect([0.1, 0.37, 0.6, 0.8].map((travel) => suspColor(travel, frontLeft))).toEqual([BLUE!, GREEN!, YELLOW!, RED!]);
});

test("suspension colors keep the static thresholds without a parked height or with one at mid-scale", () => {
  for (const idle of [null, undefined, [0.5, 0.5, 0.5, 0.5] as [number, number, number, number]]) {
    expect(suspensionCornerThresholds(STATIC_THRESHOLDS, idle)).toEqual([STATIC_THRESHOLDS, STATIC_THRESHOLDS, STATIC_THRESHOLDS, STATIC_THRESHOLDS]);
  }
});
