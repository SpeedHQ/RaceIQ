import { describe, expect, test } from "bun:test";
import type { CornerTarget, LapCornerComparison } from "@raceiq/shared/racing/tracks/racing-line-contract";
import { buildCoachingModel, lapGap } from "../../ui/coaching/coaching-model";
import { nextLapSteps, targetPointText } from "../../ui/coaching/coaching-text";

const LAP = 1000;
const units = { speed: (mps: number) => mps * 3.6, speedLabel: "km/h" };
const kmh = (value: number) => value / 3.6;
const target = (index: number): CornerTarget => ({
  index, segmentKey: null, brakeAt: index * 100, apexAt: index * 100 + 40, fullThrottleAt: index * 100 + 60,
  entrySpeed: 60, apexSpeed: 30, apexLateral: 15, entryBraking: 15,
});
/** How a lap drove a corner: brake and throttle in meters from the target, the lowest speed in km/h from it. */
const drove = (index: number, { brake = 0, speed = 0, throttle = 0, ...extra }: { brake?: number; speed?: number; throttle?: number } & Partial<LapCornerComparison>): LapCornerComparison => {
  const { brakeAt, apexSpeed, fullThrottleAt } = target(index);
  return {
    index, brakeAt: brakeAt + brake, apexSpeed: apexSpeed + kmh(speed), fullThrottleAt: fullThrottleAt + throttle,
    brakeDelta: brake, apexSpeedDelta: kmh(speed), fullThrottleDelta: throttle, timeDelta: 0.1, wheelsOut: 0, ...extra,
  };
};
const model = (...corners: LapCornerComparison[]) => buildCoachingModel(corners.map(({ index }) => target(index)), corners, LAP);
const habitOf = (corner: Parameters<typeof drove>[1]) => model(drove(1, corner)).corners[0]!.habit;

describe("the habit of a corner", () => {
  test.each([
    ["braking before the target", { brake: -5 }, "brake-early"],
    ["braking just before the target", { brake: -4.9 }, null],
    ["braking after the target", { brake: 5 }, "brake-late"],
    ["braking just after the target", { brake: 4.9 }, null],
    ["a lower speed", { speed: -5.1 }, "over-slow"],
    ["a slightly lower speed", { speed: -4.9 }, null],
    ["a higher speed", { speed: 20 }, null],
    ["full throttle after the target", { throttle: 5 }, "throttle-late"],
    ["full throttle just after the target", { throttle: 4.9 }, null],
    ["full throttle before the target", { throttle: -30 }, null],
    ["wheels off the road", { brake: -60, speed: -30, throttle: 60, wheelsOut: 2 }, "off-track"],
    ["braking late and losing the speed", { brake: 8, speed: -10 }, "brake-late"],
    ["mostly too slow", { brake: -5, speed: -40 }, "over-slow"],
    ["mostly late on the throttle", { brake: -6, throttle: 40 }, "throttle-late"],
    ["no points at all", { brakeDelta: null, apexSpeedDelta: null, fullThrottleDelta: null }, null],
  ] as const)("%s", (_, corner, habit) => {
    expect(habitOf(corner)).toBe(habit);
  });
});

test("habits and their corners come most costly first, with the average size of the mistake", () => {
  const { habits } = model(
    drove(1, { throttle: 30, timeDelta: 0.5 }),
    drove(2, { brake: -20, timeDelta: 0.2 }),
    drove(3, { brake: -40, timeDelta: 0.6 }),
    drove(4, { wheelsOut: 1, timeDelta: 0.1 }),
    drove(5, {}),
  );
  expect(habits).toEqual([
    { id: "brake-early", average: 30, corners: [2, 1] },
    { id: "throttle-late", average: 30, corners: [0] },
    { id: "off-track", average: 1, corners: [3] },
  ]);
});

test("a lap on target has no habits", () => {
  expect(model(drove(1, {}), drove(2, { brake: 3, throttle: -3 })).habits).toEqual([]);
});

test("a point the lap does not have is left out with its step", () => {
  const { corners: [corner] } = model(drove(1, { speed: -10, brakeAt: null, brakeDelta: null }));
  expect(corner!.brake).toEqual({ target: null, yours: null });
  expect(corner!.habit).toBe("over-slow");
  expect(nextLapSteps(corner!, LAP, units).map(({ id, right }) => [id, right])).toEqual([["speed", false], ["throttle", true]]);
});

test("without a lap the corners keep their targets", () => {
  const { corners, habits } = buildCoachingModel([target(1)], null, LAP);
  expect(habits).toEqual([]);
  expect(corners[0]).toMatchObject({ label: "T1", habit: null, brake: { target: 100, yours: null }, throttle: { target: 160, yours: null } });
  expect(targetPointText(corners[0]!.brake, LAP)).toBe("100 m");
});

test("a gap over the start line is the short way round", () => {
  expect(lapGap(10, 980, LAP)).toBe(-30);
  expect(lapGap(980, 10, LAP)).toBe(30);
});
