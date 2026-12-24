import { describe, expect, test } from "bun:test";
import {
  cornerTargets,
  linePhases,
  minimumCurvatureLine,
  type SpeedProfile,
  type VehicleLimits,
} from "@raceiq/shared/racing/tracks/racing-line";

const limits: VehicleLimits = { lateral: () => 15, braking: () => 14, drive: () => 5, topSpeed: 60 };

function profileOf(speed: number[]): SpeedProfile {
  const n = speed.length;
  return {
    speed: Float64Array.from(speed),
    curvature: new Float64Array(n),
    distance: Float64Array.from({ length: n }, (_, i) => i * 10),
    length: n * 10,
    lapTime: 0,
  };
}

const ramp = (from: number, to: number, count: number) =>
  Array.from({ length: count }, (_, i) => from + ((to - from) * i) / count);

describe("cornerTargets", () => {
  test("a chicane with no full throttle between its zones is one complex", () => {
    // Brake to 20, creep to 22 m/s (acceleration far below the drive limit), brake to 15, recover.
    const speed = [60, 60, ...ramp(60, 20, 6), 20, 21, 22, 19, 17, 15, ...ramp(15, 60, 12), 60, 60];
    const targets = cornerTargets(profileOf(speed), limits);
    expect(targets).toHaveLength(1);
    expect(targets[0].brakeIndex).toBe(2);
    expect(targets[0].apexSpeed).toBe(15);
    expect(speed[targets[0].apexIndex]).toBe(15);
  });

  test("zones where the car never regains minimumDrop of speed merge even after full throttle", () => {
    // Apex 20, drive-limited back to 22.5 (below the 3 m/s recovery), second brake zone to 18.
    const speed = [60, 60, ...ramp(60, 20, 6), 20, 21, 22, 22.5, ...ramp(22.5, 18, 3), 18, ...ramp(18, 60, 12), 60, 60];
    const targets = cornerTargets(profileOf(speed), { ...limits, drive: () => 0.5 });
    expect(targets).toHaveLength(1);
    expect(targets[0].apexSpeed).toBe(18);
  });

  test("zones separated by full throttle stay separate corners", () => {
    const speed = [60, ...ramp(60, 20, 5), 20, ...ramp(20, 60, 20), 60, 60, ...ramp(60, 25, 5), 25, ...ramp(25, 60, 20)];
    expect(cornerTargets(profileOf(speed), limits)).toHaveLength(2);
  });
});

describe("linePhases", () => {
  test("labels brake, apex, throttle and full stations", () => {
    const profile = profileOf(new Array(10).fill(50));
    const phases = linePhases(profile, [
      { brakeIndex: 2, apexIndex: 4, fullThrottleIndex: 7, brakeAt: 20, apexAt: 40, fullThrottleAt: 70, entrySpeed: 50, apexSpeed: 20 },
    ]);
    expect(phases).toEqual(["full", "full", "brake", "brake", "corner", "throttle", "throttle", "full", "full", "full"]);
  });

  test("a corner spanning the start/finish wrap fills across index 0", () => {
    const profile = profileOf(new Array(10).fill(50));
    const phases = linePhases(profile, [
      { brakeIndex: 8, apexIndex: 1, fullThrottleIndex: 4, brakeAt: 80, apexAt: 10, fullThrottleAt: 40, entrySpeed: 50, apexSpeed: 20 },
    ]);
    expect(phases).toEqual(["brake", "corner", "throttle", "throttle", "full", "full", "full", "full", "brake", "brake"]);
  });

  test("apex on the last station starts throttle at index 0", () => {
    const profile = profileOf(new Array(6).fill(50));
    const phases = linePhases(profile, [
      { brakeIndex: 3, apexIndex: 5, fullThrottleIndex: 1, brakeAt: 30, apexAt: 50, fullThrottleAt: 10, entrySpeed: 50, apexSpeed: 20 },
    ]);
    expect(phases).toEqual(["throttle", "full", "full", "brake", "brake", "corner"]);
  });

  test("full throttle at the apex paints no throttle stations", () => {
    const profile = profileOf(new Array(10).fill(50));
    const phases = linePhases(profile, [
      { brakeIndex: 2, apexIndex: 4, fullThrottleIndex: 4, brakeAt: 20, apexAt: 40, fullThrottleAt: 40, entrySpeed: 50, apexSpeed: 20 },
    ]);
    expect(phases).toEqual(["full", "full", "brake", "brake", "corner", "full", "full", "full", "full", "full"]);
  });
});

describe("cornerTargets ordering", () => {
  test("a corner braking before station 0 still sorts by brake distance", () => {
    const speed = [...ramp(30, 20, 2), 20, ...ramp(20, 60, 8), 60, 60, ...ramp(60, 25, 5), 25, ...ramp(25, 60, 8), ...ramp(60, 30, 2)];
    const targets = cornerTargets(profileOf(speed), limits);
    expect(targets.length).toBeGreaterThan(1);
    const brakeAt = targets.map((t) => t.brakeAt);
    expect(brakeAt).toEqual([...brakeAt].sort((a, b) => a - b));
  });
});

describe("minimumCurvatureLine", () => {
  test("a zero-width cross-section yields finite points", () => {
    const count = 120;
    const ring = (radius: number) =>
      Array.from({ length: count }, (_, i) => ({ x: radius * Math.cos((2 * Math.PI * i) / count), z: radius * Math.sin((2 * Math.PI * i) / count) }));
    const left = ring(110);
    const right = ring(90);
    right[0] = { ...left[0] };
    const line = minimumCurvatureLine(left, right);
    for (const p of line.points) {
      expect(Number.isFinite(p.x)).toBe(true);
      expect(Number.isFinite(p.z)).toBe(true);
    }
  });
});
