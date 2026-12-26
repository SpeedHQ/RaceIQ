import { describe, expect, test } from "bun:test";
import type { AlignedLapSet, AlignedLapTrace } from "../../../src/racing/laps/alignment/types";
import { computeLapLoss } from "../../../src/racing/laps/corner-loss";

const N = 1001;

function trace(lapId: number, speedAt: (i: number) => number, offsetZ = 0): AlignedLapTrace {
  const speedMps = Float32Array.from({ length: N }, (_, i) => speedAt(i));
  const elapsedTimeS = new Float32Array(N);
  for (let i = 1; i < N; i++) elapsedTimeS[i] = elapsedTimeS[i - 1] + 1 / speedMps[i];
  return {
    lapId, speedMps, elapsedTimeS, lapTime: elapsedTimeS[N - 1],
    brake: Float32Array.from({ length: N }, (_, i) => (i >= 420 && i < 480 ? 1 : 0)),
    throttle: Float32Array.from({ length: N }, (_, i) => (i < 420 || i >= 500 ? 1 : 0)),
    gear: new Float32Array(N).fill(3),
    positionX: Float32Array.from({ length: N }, (_, i) => i),
    positionZ: new Float32Array(N).fill(offsetZ),
  } as unknown as AlignedLapTrace;
}

const slowMiddle = (i: number) => 50 - 20 * Math.exp(-(((i - 500) / 60) ** 2));
const set = {
  distanceMeters: Float32Array.from({ length: N }, (_, i) => i),
  stepMeters: 1,
  laps: [trace(1, (i) => slowMiddle(i) - (i > 450 && i < 550 ? 5 : 0), 2), trace(2, slowMiddle)],
} as unknown as AlignedLapSet;
const zones = [
  { index: 0, label: "T1", distanceStart: 0.1, distanceEnd: 0.2 },
  { index: 1, label: "T2", distanceStart: 0.4, distanceEnd: 0.6 },
  { index: 2, label: "T3", distanceStart: 0.8, distanceEnd: 0.9 },
];

describe("computeLapLoss", () => {
  test("corner losses add up to the lap gap and land on the slow corner", () => {
    const loss = computeLapLoss(set, 1, 2, zones)!;
    expect(loss.gapS).toBeGreaterThan(0.1);
    expect(loss.corners.reduce((sum, corner) => sum + corner.lossS, 0)).toBeCloseTo(loss.gapS, 4);
    expect(loss.corners[0].lossS).toBeCloseTo(0, 4);
    expect(loss.corners[1].lossS).toBeCloseTo(loss.gapS, 4);
    expect(loss.levels[500]).toBe("major");
    expect(loss.levels[100]).toBe("even");
  });

  test("measures braking distance to the slowest point", () => {
    const { lap } = computeLapLoss(set, 1, 2, zones)!.corners[1];
    expect(lap.brakeBeforeApexM).toBeCloseTo(80, 0);
    expect(computeLapLoss(set, 1, 2, zones)!.corners[0].lap.brakeBeforeApexM).toBeNull();
  });

  test("keeps one braking zone through a brief release, but not through a return to power", () => {
    const withBrake = (brakeAt: (i: number) => boolean) => {
      const lap = trace(1, slowMiddle);
      lap.brake = Float32Array.from({ length: N }, (_, i) => (brakeAt(i) ? 1 : 0));
      return computeLapLoss({ ...set, laps: [lap, set.laps[1]] }, 1, 2, zones)!.corners[1].lap.brakeBeforeApexM;
    };
    expect(withBrake((i) => (i >= 430 && i < 480) || (i >= 490 && i < 495))).toBe(70);
    expect(withBrake((i) => (i >= 300 && i < 350) || (i >= 430 && i < 480))).toBe(70);
  });

  test("reports the same distance, opposite side, when laps swap", () => {
    const a = computeLapLoss(set, 1, 2, zones)!.offsetM[500];
    expect(Math.abs(a)).toBeCloseTo(2, 3);
    expect(computeLapLoss(set, 2, 1, zones)!.offsetM[500]).toBeCloseTo(-a, 3);
  });

  test("reports lap time that the recording does not cover", () => {
    expect(computeLapLoss(set, 1, 2, zones)!.unrecordedS).toBeCloseTo(0, 3);
    const cut = { ...set.laps[0], lapTime: set.laps[0].lapTime + 15 };
    expect(computeLapLoss({ ...set, laps: [cut, set.laps[1]] }, 1, 2, zones)!.unrecordedS).toBeCloseTo(15, 3);
  });

  test("returns null when the reference lap is missing", () => {
    expect(computeLapLoss(set, 1, 99, zones)).toBeNull();
  });
});
