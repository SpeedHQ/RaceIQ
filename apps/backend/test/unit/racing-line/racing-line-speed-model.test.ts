import { describe, expect, test } from "bun:test";
import { speedProfile, type SpeedProfile, type VehicleLimits } from "@raceiq/shared/racing/tracks/racing-line";

type XZ = { x: number; z: number };

const POWER_LIMITED: VehicleLimits = {
  lateral: () => 12,
  braking: () => 20,
  drive: () => 2,
  topSpeed: 75,
};

const GRIP_LIMITED: VehicleLimits = {
  lateral: () => 10,
  braking: () => 10,
  drive: () => 7,
  topSpeed: 70,
};

const STEADY_CORNER: VehicleLimits = {
  lateral: () => 12,
  braking: () => 15,
  drive: () => 6,
  topSpeed: 55,
};

function appendArc(points: XZ[], cx: number, radius: number, startAngle: number, sweep: number, spacing: number) {
  const count = Math.max(2, Math.round((radius * sweep) / spacing));
  for (let k = 0; k < count; k++) {
    const angle = startAngle - (sweep * k) / count;
    points.push({ x: cx + radius * Math.cos(angle), z: radius * Math.sin(angle) });
  }
}

function appendLine(points: XZ[], from: XZ, to: XZ, spacing: number) {
  const length = Math.hypot(to.x - from.x, to.z - from.z);
  const count = Math.max(1, Math.round(length / spacing));
  for (let k = 0; k < count; k++) {
    const t = k / count;
    points.push({ x: from.x + (to.x - from.x) * t, z: from.z + (to.z - from.z) * t });
  }
}

function circleLine(radius: number, spacing: number): XZ[] {
  const count = Math.max(8, Math.round((2 * Math.PI * radius) / spacing));
  const points: XZ[] = [];
  for (let k = 0; k < count; k++) {
    const angle = (2 * Math.PI * k) / count;
    points.push({ x: radius * Math.cos(angle), z: radius * Math.sin(angle) });
  }
  return points;
}

function twoArcBelt(r1: number, r2: number, centerDistance: number, spacing: number): XZ[] {
  const c1x = -centerDistance / 2;
  const c2x = centerDistance / 2;
  const delta = Math.asin((r2 - r1) / centerDistance);
  const upperAngle = Math.PI / 2 + delta;
  const lowerAngle = -Math.PI / 2 - delta;
  const nx = Math.cos(upperAngle);
  const nz = Math.sin(upperAngle);
  const upper1: XZ = { x: c1x + r1 * nx, z: r1 * nz };
  const upper2: XZ = { x: c2x + r2 * nx, z: r2 * nz };
  const lower1: XZ = { x: c1x + r1 * nx, z: -r1 * nz };
  const lower2: XZ = { x: c2x + r2 * nx, z: -r2 * nz };
  const points: XZ[] = [];
  appendArc(points, c1x, r1, lowerAngle, Math.PI - 2 * delta, spacing);
  appendLine(points, upper1, upper2, spacing);
  appendArc(points, c2x, r2, upperAngle, Math.PI + 2 * delta, spacing);
  appendLine(points, lower2, lower1, spacing);
  return points;
}

function stepAt(profile: SpeedProfile, i: number): number {
  const n = profile.distance.length;
  return i === n - 1 ? profile.length - profile.distance[i]! : profile.distance[i + 1]! - profile.distance[i]!;
}

function remainingGrip(limits: VehicleLimits, speed: number, curvature: number): number {
  const lateralUse = (speed * speed * Math.abs(curvature)) / limits.lateral(speed);
  return Math.sqrt(Math.max(0, 1 - lateralUse ** 2));
}

function referenceProfile(profile: SpeedProfile, limits: VehicleLimits): { speed: Float64Array; lapTime: number } {
  const { curvature, distance, length } = profile;
  const n = curvature.length;
  const step = new Float64Array(n);
  const speed = new Float64Array(n);
  for (let i = 0; i < n; i++) step[i] = i === n - 1 ? length - distance[i]! : distance[i + 1]! - distance[i]!;
  let start = 0;
  for (let i = 0; i < n; i++) {
    const k = Math.max(Math.abs(curvature[i]!), 1e-9);
    let v = limits.topSpeed;
    for (let iteration = 0; iteration < 8; iteration++) v = Math.min(limits.topSpeed, Math.sqrt(limits.lateral(v) / k));
    speed[i] = v;
    if (speed[i]! < speed[start]!) start = i;
  }
  for (let k = 0; k < 2 * n; k++) {
    const i = (start + k) % n;
    const j = (i + 1) % n;
    const v = speed[i]!;
    speed[j] = Math.min(speed[j]!, Math.sqrt(v * v + 2 * step[i]! * limits.drive(v) * remainingGrip(limits, v, curvature[i]!)));
  }
  for (let k = 0; k < 2 * n; k++) {
    const j = (start - k + 2 * n) % n;
    const i = (j - 1 + n) % n;
    const v = speed[j]!;
    speed[i] = Math.min(speed[i]!, Math.sqrt(v * v + 2 * step[i]! * limits.braking(v) * remainingGrip(limits, v, curvature[j]!)));
  }
  let lapTime = 0;
  for (let i = 0; i < n; i++) lapTime += (2 * step[i]!) / (speed[i]! + speed[(i + 1) % n]!);
  return { speed, lapTime };
}

describe("speedProfile power-aware forward pass", () => {
  test("power-limited car accelerates at engine drive through a bend", () => {
    const profile = speedProfile(twoArcBelt(25, 100, 130, 0.5), POWER_LIMITED);
    const n = profile.distance.length;
    let checked = 0;
    for (let i = 0; i < n; i++) {
      const curvature = profile.curvature[i]!;
      if (Math.abs(Math.abs(curvature) - 1 / 100) > 1e-4) continue;
      const j = (i + 1) % n;
      const u = profile.speed[i]!;
      const v = profile.speed[j]!;
      const actualGain = v * v - u * u;
      if (actualGain < 1e-3) continue;
      const remaining = remainingGrip(POWER_LIMITED, u, curvature);
      if (remaining < 0.25 || remaining > 0.9) continue;
      const drive = POWER_LIMITED.drive(u);
      const spareGrip = POWER_LIMITED.braking(u) * remaining;
      expect(drive).toBeLessThan(spareGrip);
      const step = stepAt(profile, i);
      expect(Math.abs(actualGain - 2 * step * drive)).toBeLessThan(1e-6);
      expect(Math.abs(actualGain - 2 * step * drive * remaining)).toBeGreaterThan(1e-4);
      checked++;
    }
    expect(checked).toBeGreaterThan(20);
  });

  test("grip-limited acceleration is capped by spare longitudinal grip", () => {
    const profile = speedProfile(twoArcBelt(20, 100, 92.5, 0.5), GRIP_LIMITED);
    const n = profile.distance.length;
    let checked = 0;
    for (let i = 0; i < n; i++) {
      const curvature = profile.curvature[i]!;
      if (Math.abs(Math.abs(curvature) - 1 / 100) > 1e-4) continue;
      const j = (i + 1) % n;
      const u = profile.speed[i]!;
      const v = profile.speed[j]!;
      const actualGain = v * v - u * u;
      if (actualGain < 1e-3) continue;
      const remaining = remainingGrip(GRIP_LIMITED, u, curvature);
      if (remaining < 0.15 || remaining > 0.6) continue;
      const drive = GRIP_LIMITED.drive(u);
      const spareGrip = GRIP_LIMITED.braking(u) * remaining;
      expect(drive).toBeGreaterThan(spareGrip);
      const step = stepAt(profile, i);
      expect(Math.abs(actualGain - 2 * step * spareGrip)).toBeLessThan(1e-6);
      expect(Math.abs(actualGain - 2 * step * drive * remaining)).toBeGreaterThan(1e-4);
      checked++;
    }
    expect(checked).toBeGreaterThan(10);
  });

  test("lateral limit leaves no longitudinal acceleration", () => {
    const limits: VehicleLimits = { lateral: () => 10, braking: () => 10, drive: () => 5, topSpeed: 75 };
    const speed = Math.sqrt(10 * 30);
    const profile = speedProfile(circleLine(30, 0.5), limits);
    const n = profile.distance.length;
    for (let i = 0; i < n; i++) {
      expect(Math.abs(profile.speed[i]! - speed)).toBeLessThan(1e-4);
      const lateralUse = (profile.speed[i]! ** 2 * Math.abs(profile.curvature[i]!)) / 10;
      expect(lateralUse).toBeGreaterThan(1 - 1e-6);
      expect(remainingGrip(limits, profile.speed[i]!, profile.curvature[i]!)).toBeLessThan(1e-4);
      const j = (i + 1) % n;
      expect(Math.abs(profile.speed[j]! ** 2 - profile.speed[i]! ** 2)).toBeLessThan(1e-6);
    }
  });

  test("lap time is no slower than the drive-scaled ellipse model", () => {
    const profile = speedProfile(twoArcBelt(25, 100, 130, 0.5), POWER_LIMITED);
    const reference = referenceProfile(profile, POWER_LIMITED);
    expect(profile.lapTime).toBeLessThanOrEqual(reference.lapTime + 1e-9);
    expect(profile.lapTime).toBeLessThan(reference.lapTime);
  });

  test("braking zones and corner entry speeds match the drive-scaled model", () => {
    const profile = speedProfile(twoArcBelt(40, 40, 350, 0.5), STEADY_CORNER);
    const reference = referenceProfile(profile, STEADY_CORNER);
    const n = profile.distance.length;
    let brakingStations = 0;
    let cornerEntryStations = 0;
    const cornerSpeed = Math.sqrt(12 * 40);
    for (let i = 0; i < n; i++) {
      const curvature = Math.abs(profile.curvature[i]!);
      const j = (i + 1) % n;
      const u = profile.speed[i]!;
      if (curvature < 1e-6 && profile.speed[j]! < u - 1e-6) {
        expect(Math.abs(u - reference.speed[i]!)).toBeLessThan(1e-6);
        brakingStations++;
      }
      if (Math.abs(curvature - 1 / 40) < 1e-4) {
        expect(Math.abs(u - cornerSpeed)).toBeLessThan(1e-4);
        expect(Math.abs(u - reference.speed[i]!)).toBeLessThan(1e-6);
        cornerEntryStations++;
      }
    }
    expect(brakingStations).toBeGreaterThan(20);
    expect(cornerEntryStations).toBeGreaterThan(100);
  });
});
