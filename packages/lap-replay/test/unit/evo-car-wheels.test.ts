import { expect, test } from "bun:test";
import type { EvoSceneArchive } from "../../server/evo-scene-install";
import { evoCarWheels } from "../../server/evo-scene/car-wheels";

function block(field: number, value: Buffer | string) {
  const bytes = typeof value === "string" ? Buffer.from(value) : value;
  const length = bytes.length < 128 ? [bytes.length] : [(bytes.length & 127) | 128, bytes.length >> 7];
  return Buffer.concat([Buffer.from([field * 8 + 2, ...length]), bytes]);
}

function floats(fields: Record<number, number>) {
  return Buffer.concat(Object.entries(fields).map(([field, value]) => {
    const bytes = Buffer.alloc(5);
    bytes[0] = Number(field) * 8 + 5;
    bytes.writeFloatLE(value, 1);
    return bytes;
  }));
}

function bone(name: string, parent: string, matrix: Record<number, number>) {
  return block(12, Buffer.concat([block(1, name), block(2, parent), block(3, floats(matrix))]));
}

const car = Buffer.concat([block(10, "front.tyre"), block(11, "rear.tyre")]);
const mesh = block(5, Buffer.concat([
  bone("CAR_BODY", "", { 1: 1, 6: 1, 11: 1, 13: 0.1, 14: 0.2, 15: 0.25 }),
  ...["LF", "RF", "LR", "RR"].flatMap((corner, i) => [
    // The hub's 90° rotation maps the child's local +Z offset to world +X.
    bone(`HUB_${corner}`, "CAR_BODY", { 3: -1, 6: 1, 9: 1, 13: i % 2 ? -0.8 : 0.8, 14: i < 2 ? 0.3 : 0.4, 15: i < 2 ? 1.5 : -1.5 }),
    bone(`${i === 3 ? "WHEEL" : "TYRE"}_${corner}`, `HUB_${corner}`, { 1: 1, 6: 1, 11: 1, 15: 0.05 }),
  ]),
]));

function archive(rearRadius = 0.38): EvoSceneArchive {
  const tires: Record<string, Buffer> = {
    "front.tyre": block(3, floats({ 1: 0.22, 2: 0.3 })),
    "rear.tyre": block(3, floats({ 1: 0.31, 2: rearRadius })),
  };
  return { entries: [], exists: path => path in tires, read: path => tires[path]!, close() {} };
}

test("installed wheel centers compose parent transforms and share the chassis translation", () => {
  const wheels = evoCarWheels(archive(), car, mesh, 3);
  expect(wheels.translation?.[0]).toBeCloseTo(-0.25);
  expect(wheels.translation?.[1]).toBeCloseTo(-0.53);
  expect(wheels.sizes.frontTireWidth).toBeCloseTo(0.22);
  expect(wheels.sizes.rearTireWidth).toBeCloseTo(0.31);
  for (const [i, expected] of [[1.5, -0.03, -0.95], [1.5, -0.03, 0.65], [-1.5, 0.07, -0.95], [-1.5, 0.07, 0.65]].entries()) {
    for (const [axis, value] of expected.entries()) expect(wheels.wheelCenters?.[i]?.[axis]).toBeCloseTo(value);
  }
});

test("invalid bind data or tire data retains only the validated tire dimensions", () => {
  const invalidBind = evoCarWheels(archive(), car, mesh, 2);
  expect(invalidBind.wheelCenters).toBeUndefined();
  expect(invalidBind.translation).toBeUndefined();
  expect(invalidBind.sizes.rearTireRadius).toBeCloseTo(0.38);
  const invalidTire = evoCarWheels(archive(NaN), car, mesh, 3);
  expect(invalidTire.wheelCenters).toBeUndefined();
  expect(invalidTire.sizes.rearTireRadius).toBeUndefined();
  expect(invalidTire.sizes.frontTireRadius).toBeCloseTo(0.3);
});
