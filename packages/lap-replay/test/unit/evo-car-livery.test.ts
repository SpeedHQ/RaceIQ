import { describe, expect, test } from "bun:test";
import type { EvoSceneArchive } from "../../server/evo-scene-install";
import { installedLivery } from "../../server/evo-scene/car-livery";

function block(field: number, ...parts: (Buffer | string)[]) {
  const bytes = Buffer.concat(parts.map(part => Buffer.from(part as string)));
  const varint = (value: number) => value < 128 ? [value] : [(value & 127) | 128, value >> 7];
  return Buffer.concat([Buffer.from([...varint(field * 8 + 2), ...varint(bytes.length)]), bytes]);
}

function archive(files: Record<string, Buffer>): EvoSceneArchive {
  const entries = Object.entries(files).map(([path, data]) => ({ path, flags: 0, isDirectory: false, size: data.length, offset: 0, pathHash: 0n }));
  return { entries, exists: path => path in files, read: path => files[path]!, close() {} };
}

const root = "content\\cars\\ks_test_car\\";
const shared = "content\\cars\\common_assets\\glass.material";
const files = {
  [`${root}ks_test_car.actor`]: block(103, block(13, block(11, `${root}one.preset`))),
  [`${root}one.preset`]: block(5, `${root}one.cardesign`),
  [`${root}one.cardesign`]: block(1, `${root}one.design`),
  [`${root}one.design`]: Buffer.concat([
    block(3, block(1, "EXT_Glass"), block(3, "content/cars/common_assets/Glass.material")),
    block(3, block(1, "EXT_Skin"), block(3, `${root}skins\\missing.material`)),
  ]),
  [shared]: Buffer.alloc(0),
};

describe("installedLivery", () => {
  test("fits the first preset's materials to their slots and skips uninstalled ones", () => {
    const livery = installedLivery(archive(files), root, "test_car");
    expect([...livery]).toEqual([["ext_glass", { material: shared, color: undefined, tinted: false }]]);
  });

  test("keeps the car usable when its livery records are missing or damaged", () => {
    const { [`${root}one.design`]: _design, ...noDesign } = files;
    expect(installedLivery(archive(noDesign), root, "test_car").size).toBe(0);
    expect(installedLivery(archive({ ...files, [`${root}one.preset`]: Buffer.from([0x2a, 0xff, 0xff]) }), root, "test_car").size).toBe(0);
  });
});
