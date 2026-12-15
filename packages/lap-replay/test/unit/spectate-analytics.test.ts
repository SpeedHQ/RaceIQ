import { describe, expect, test } from "bun:test";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import type { SpectateLap, SpectateSample, SpectateSegment } from "@raceiq/lap-replay-contracts";
import { analyticsWindows, buildLapAnalytics, deltaMovement, windowIndexAt } from "../../ui/spectate-analytics";

initGameAdapters();
const G = 9.80665;

function speedAt(i: number) {
  if (i < 30) return 50;
  if (i < 60) return 50 - (i - 30);
  if (i < 70) return 20;
  return 20 + (i - 69) * 0.5;
}

function sample(i: number): SpectateSample {
  const brake = i >= 30 && i < 40 ? 230 : i >= 40 && i < 60 ? 230 * (1 - (i - 40) / 20) : 0;
  const throttle = i < 30 ? 255 : i < 70 ? 0 : i < 90 ? 128 : 255;
  const gear = i < 50 ? 4 : i < 80 ? 3 : i < 120 ? 4 : 5;
  const deployed = i < 90 ? 0 : i < 100 ? (i - 89) * 1000 : (i - 99) * 1000;
  return {
    time: i * 0.1 + (i >= 200 ? 5 : 0),
    distance: i,
    run: i >= 200 ? 1 : 0,
    values: {
      "motion.speed": speedAt(i),
      "inputs.brake": brake,
      "inputs.accel": throttle,
      "inputs.gear": gear,
      "engine.current-engine-rpm": i === 79 ? 6000 : i === 119 ? 7900 : 5000,
      "engine.engine-max-rpm": 8000,
      "motion.acceleration-x": i >= 60 && i < 70 ? -1.5 * G : 0,
      "motion.acceleration-z": i >= 30 && i < 60 ? -G : 0,
      "motion.angular-velocity-y": 0,
      "tires.tire-slip-ratio": i >= 32 && i <= 34 ? [-0.2, 0, 0, 0] : i >= 90 && i <= 91 ? [0, 0, 0.3, 0.3] : [0, 0, 0, 0],
      "brakes.brake-bias": 56,
      "fuel.ers-deployed": deployed,
      "tire.temperature.surface.representative": [90, 90, 80, 80],
      "tire.temperature.surface.inner": [95, 95, 85, 85],
      "tire.temperature.surface.outer": [85, 85, 75, 75],
    },
  };
}

const samples = Array.from({ length: 300 }, (_, i) => sample(i));
const lap = { samples, duration: samples.at(-1)!.time, distance: 300, trackLengthM: 300, hasProgress: true, replay: {} } as unknown as SpectateLap;
const segments: SpectateSegment[] = [
  { name: "T1", type: "corner", startFrac: 0, endFrac: 0.5 },
  { name: "Straight", type: "straight", startFrac: 0.5, endFrac: 1 },
];

describe("replay analytics", () => {
  const { windows, stats } = buildLapAnalytics(lap, analyticsWindows(300, segments), "ams2");
  const corner = stats[0]!;

  test("corner phases, apex and time split around the minimum-speed band", () => {
    expect(corner.apex).toEqual({ speed: 20, at: 60 });
    expect(corner.time).toBeCloseTo(14.9);
    expect(corner.phases!.entry).toBeCloseTo(5.9);
    expect(corner.phases!.mid).toBeCloseTo(1.2);
    expect(corner.phases!.exit).toBeCloseTo(7.8);
  });

  test("braking, throttle pickup and coasting come from recorded pedals", () => {
    expect(corner.braking!.point).toBe(30);
    expect(corner.braking!.peak).toBeCloseTo(230 / 255);
    expect(corner.braking!.release).toBeCloseTo(2.8);
    expect(corner.throttle!.pickup).toBeCloseTo(3);
    expect(corner.throttle!.partial).toBeCloseTo(2 / 14.9);
    expect(corner.coasting!.time).toBeCloseTo(1.1);
    expect(corner.coasting!.distance).toBe(11);
  });

  test("grip usage, balance, shifts and slip events", () => {
    expect(corner.grip!.peakG).toBeCloseTo(1.5);
    expect(corner.grip!.usage).toBeCloseTo(0.75);
    expect(corner.balance).toEqual({ understeer: 1, neutral: 0, oversteer: 0 });
    expect(corner.shifts!.count).toBe(2);
    expect(corner.shifts!.meanFraction).toBeCloseTo((0.75 + 0.9875) / 2);
    expect(corner.shifts!.early).toBe(1);
    expect(corner.shifts!.limiter).toBe(0);
    expect(corner.slip).toEqual({ lockups: 1, wheelspin: 1, brakeBias: 56 });
  });

  test("per-lap ERS counters ignore their reset and tire temperatures split by axle", () => {
    expect(corner.ers!.deployed).toBe(59000);
    expect(corner.ers!.harvested).toBeNull();
    expect(corner.tires).toEqual({ front: 90, rear: 80, frontSpread: 10, rearSpread: 10 });
  });

  test("recording gaps contribute no section time", () => {
    expect(stats[1]!.time).toBeCloseTo(14.8);
  });

  test("missing channels stay unavailable", () => {
    const bare = { ...lap, samples: samples.map((s) => ({ ...s, values: { "motion.speed": s.values["motion.speed"] } })) } as SpectateLap;
    const [only] = buildLapAnalytics(bare, analyticsWindows(300, segments), "ams2").stats;
    expect(only!.apex).not.toBeNull();
    expect([only!.braking, only!.throttle, only!.coasting, only!.shifts, only!.slip, only!.ers, only!.tires, only!.grip, only!.balance]).toEqual([null, null, null, null, null, null, null, null, null]);
  });

  test("cursor maps to sections, and laps without segments or length analyse the whole lap", () => {
    expect(windowIndexAt(windows, 155)).toBe(1);
    expect(windowIndexAt(windows, Number.NaN)).toBe(-1);
    const whole = buildLapAnalytics(lap, analyticsWindows(300, []), "ams2");
    expect(whole.windows).toHaveLength(1);
    expect(windowIndexAt(whole.windows, null)).toBe(0);
    expect(whole.stats[0]!.shifts!.count).toBe(2);
    expect(analyticsWindows(null, segments)).toHaveLength(1);
  });

  test("sections crossing the line wrap, ordered from their start", () => {
    const wrapping = analyticsWindows(300, [{ name: "Final", type: "corner", startFrac: 0.9, endFrac: 0.05 }]);
    expect(windowIndexAt(wrapping, 295)).toBe(0);
    expect(windowIndexAt(wrapping, 10)).toBe(0);
    expect(windowIndexAt(wrapping, 100)).toBe(-1);
    const [final] = buildLapAnalytics(lap, wrapping, "ams2").stats;
    expect(final!.time).toBeCloseTo(4.3);
    expect(final!.apex!.at).toBe(30);
  });

  test("circuit distance comes from the native track position when the lap has a track length", () => {
    const offset = { ...lap, samples: samples.map((s) => ({ ...s, values: { ...s.values, "timing.distance-traveled": s.distance + 100 } })) } as SpectateLap;
    const shifted = buildLapAnalytics(offset, analyticsWindows(300, segments), "ams2");
    expect(shifted.stats[0]!.braking!.point).toBe(130);
  });

  test("delta movement keeps the A − B sign", () => {
    const grid = Array.from({ length: 31 }, (_, i) => i * 10);
    const delta = grid.map((d) => -0.001 * d);
    const movement = deltaMovement(grid, delta, 200, windows[0], 0);
    expect(movement.rate).toBeCloseTo(-0.1);
    expect(movement.window).toBeCloseTo(-0.15);
    expect(deltaMovement(grid, delta, null, windows[0], 0)).toEqual({ rate: null, window: null });
    expect(deltaMovement(grid, delta, 200, windows[0], 100).window).toBeCloseTo(-0.05);
    const wrapping = analyticsWindows(300, [{ name: "Final", type: "corner", startFrac: 0.9, endFrac: 0.1 }]);
    expect(deltaMovement(grid, delta, 10, wrapping[0], 0).window).toBeCloseTo(-0.06);
  });
});
