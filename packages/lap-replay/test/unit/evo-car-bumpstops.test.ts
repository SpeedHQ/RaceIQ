import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT_DIR } from "@raceiq/backend-core/runtime/config/paths";
import type { EvoSceneArchive } from "../../server/evo-scene-install";
import { evoCarBumpstops } from "../../server/evo-scene/car-glb";

function block(field: number, value: Buffer | string) {
  const bytes = typeof value === "string" ? Buffer.from(value) : value;
  const length = bytes.length < 128 ? [bytes.length] : [(bytes.length & 127) | 128, bytes.length >> 7];
  const tag = field * 8 + 2;
  const tagBytes = tag < 128 ? [tag] : [(tag & 127) | 128, tag >> 7];
  return Buffer.concat([Buffer.from([...tagBytes, ...length]), bytes]);
}

function float(field: number, value: number) {
  const bytes = Buffer.alloc(5);
  bytes[0] = field * 8 + 5;
  bytes.writeFloatLE(value, 1);
  return bytes;
}

function archive(files: Record<string, Buffer>): EvoSceneArchive {
  const entries = Object.entries(files).map(([path, data]) => ({ path, flags: 0, isDirectory: false, size: data.length, offset: 0, pathHash: 0n }));
  return { entries, exists: path => path in files, read: path => files[path]!, close() {} };
}

const carPath = "content\\cars\\ks_test_car\\data\\test_car.car";
const inlineCoilovers = block(2, Buffer.concat([
  block(8, block(4, float(1, 0.02))),
  block(9, block(4, Buffer.alloc(0))),
]));

describe("evoCarBumpstops", () => {
  test("uses the setup preset the car record names", () => {
    const presetPath = "content\\cars\\ks_test_car\\setups\\default.carsetup";
    const preset = readFileSync(join(ROOT_DIR, "packages/test-fixtures/artifacts/carsetup/Tourist.carsetup"));
    const stops = evoCarBumpstops(archive({ [carPath]: block(19, presetPath), [presetPath]: preset }), "test_car");
    // Tourist.carsetup: no front bumpstop range, 10 mm rear.
    expect(stops?.map(value => Math.round(value * 1000))).toEqual([0, 0, 10, 10]);
  });

  test("falls back to the inline coilovers when the preset is not installed", () => {
    const car = Buffer.concat([block(19, "content\\cars\\ks_test_car\\setups\\missing.carsetup"), inlineCoilovers]);
    const stops = evoCarBumpstops(archive({ [carPath]: car }), "test_car");
    expect(stops?.map(value => Math.round(value * 1000))).toEqual([20, 20, 0, 0]);
  });

  test("ignores other cars and needs exactly one car record", () => {
    expect(evoCarBumpstops(archive({ [carPath]: inlineCoilovers }), "other_car")).toBeUndefined();
    const second = "content\\cars\\ks_test_car\\data\\alt.car";
    expect(evoCarBumpstops(archive({ [carPath]: inlineCoilovers, [second]: inlineCoilovers }), "test_car")).toBeUndefined();
  });
});
