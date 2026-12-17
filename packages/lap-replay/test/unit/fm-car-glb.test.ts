import { expect, test } from "bun:test";
import {
  buildCarChassis,
  canonicalCarPoint,
  canonicalizeCarGeometry,
  type MeasuredWheel,
} from "../../server/fm-scene/car-glb";

function expectVec(actual: readonly number[], expected: readonly number[]): void {
  expect(actual.length).toBe(expected.length);
  for (let i = 0; i < expected.length; i++) expect(actual[i]!).toBeCloseTo(expected[i]!, 9);
}

test("car geometry converts to canonical car-local axes, reverses winding and builds outward normals", () => {
  const origin = { sourceCenterX: 0, sourceCenterZ: 0, groundY: 0 };
  expectVec(canonicalCarPoint([1, 2, 3], { sourceCenterX: 0.5, sourceCenterZ: -1, groundY: 0.25 }), [4, 1.75, 0.5]);
  const positions = new Float32Array([
    0, 0, 0,
    0, 0, 1,
    1, 0, 0,
  ]);
  const indices = new Uint32Array([0, 1, 2]);
  const converted = canonicalizeCarGeometry(positions, indices, origin);
  expect(Array.from(converted.positions)).toEqual([0, 0, 0, 1, 0, 0, 0, 0, 1]);
  expect(Array.from(converted.indices)).toEqual([0, 2, 1]);
  expectVec(converted.normals.subarray(0, 3), [0, 1, 0]);
  expectVec(converted.normals.subarray(3, 6), [0, 1, 0]);
  expectVec(converted.normals.subarray(6, 9), [0, 1, 0]);
});

test("chassis places the origin at the axle midpoint and ground plane", () => {
  const wheels: MeasuredWheel[] = [
    { key: "FL", center: [-0.9, 0.2, 1.3], radius: 0.31, width: 0.22 },
    { key: "FR", center: [0.9, 0.2, 1.3], radius: 0.31, width: 0.22 },
    { key: "RL", center: [-0.9, 0.25, -1.1], radius: 0.34, width: 0.25 },
    { key: "RR", center: [0.9, 0.25, -1.1], radius: 0.34, width: 0.25 },
  ];
  const { chassis, origin } = buildCarChassis(wheels, 4.4, -0.1);
  expect(origin.sourceCenterX).toBeCloseTo(0, 9);
  expect(origin.sourceCenterZ).toBeCloseTo(0.1, 9);
  expect(chassis.halfWheelbase).toBeCloseTo(1.2, 9);
  expect(chassis.halfFrontTrack).toBeCloseTo(0.9, 9);
  expect(chassis.halfRearTrack).toBeCloseTo(0.9, 9);
  expect(chassis.bodyLength).toBeCloseTo(4.4, 9);
  expect(chassis.frontTireRadius).toBeCloseTo(0.31, 9);
  expect(chassis.rearTireRadius).toBeCloseTo(0.34, 9);
  expect(chassis.frontTireWidth).toBeCloseTo(0.22, 9);
  expect(chassis.rearTireWidth).toBeCloseTo(0.25, 9);
  expectVec(chassis.wheelCenters[0]!, [1.2, 0.3, -0.9]);
  expectVec(chassis.wheelCenters[1]!, [1.2, 0.3, 0.9]);
  expectVec(chassis.wheelCenters[2]!, [-1.2, 0.35, -0.9]);
  expectVec(chassis.wheelCenters[3]!, [-1.2, 0.35, 0.9]);
});
