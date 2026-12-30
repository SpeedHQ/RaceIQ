import { createHash } from "node:crypto";
import { expect, test } from "bun:test";
import { decodeBcColorMip, decodeColorTexture, decodeMaterial } from "../../server/evo-scene/texture";
import { field, uint } from "../support/evo-install";

const tileBytes = 65_536;
const path = "content/surface.texture";

function noise(length: number, seed: number): Buffer {
  const data = Buffer.alloc(length);
  for (let i = 0; i < length; i++) {
    seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
    data[i] = seed >>> 16;
  }
  return data;
}

// Expected digests come from an independent decoder run on the same generated blocks.
const digest = (texels: Uint8Array | undefined) => createHash("sha256").update(texels!).digest("hex").slice(0, 16);

const varint = (id: number, value: number) => Buffer.from([...uint(id * 8), ...uint(value)]);

interface Tiled { size: [number, number]; tile: [number, number]; format?: number; starts?: number[]; counts?: number[] }

function header({ size, tile, format = 0, starts = [0], counts = [] }: Tiled): Buffer {
  return Buffer.concat([
    varint(1, size[0]), varint(2, size[1]),
    field(11, varint(1, format)),
    field(12, Buffer.concat([
      varint(1, tile[0]), varint(2, tile[1]),
      ...starts.map(start => varint(4, start)), ...counts.map(count => varint(5, count)),
    ])),
  ]);
}

const tiles = noise(4 * tileBytes, 21);

function reader(files: Record<string, Buffer>) {
  return (name: string) => {
    const data = files[name];
    if (!data) throw new Error(`kspkg entry not found: ${name}`);
    return data;
  };
}

const color = (texture: Tiled, maxSize = 512, mips = tiles) =>
  decodeColorTexture(reader({ [path]: header(texture), [`${path}mips`]: mips }), path, maxSize);

function surfaceMap(kind: "opacity" | "normal", slot: string, texture: Tiled) {
  const material = field(5, Buffer.concat([field(1, slot), field(2, field(2, path))]));
  const read = reader({ "content/a.material": material, [path]: header(texture), [`${path}mips`]: tiles });
  return decodeMaterial(read, "content/a.material", () => true, [kind]).surface?.[kind];
}

test.each([
  [0, "10749de5896942db"],
  [1, "e5ed55022aa1b09c"],
  [2, "15242747441c2a2c"],
  [3, "92f1dc9d53294aa9"],
  [4, "fcbfae32764be68e"],
  [5, "ee6175cd3eed2c4f"],
  [6, "a013ee80d42666ca"],
  [7, "18b7a8a4a136f8bb"]
] as const)("decodes BC7 mode %i blocks", (mode, expected) => {
  const data = noise(64 * 16, mode + 1);
  for (let i = 0; i < data.length; i += 16) data[i] = (data[i]! << (mode + 1)) | (1 << mode);
  expect(digest(decodeBcColorMip(data, 32, 32, "bc7"))).toBe(expected);
});

test("a reserved BC7 block is transparent and leaves the next block intact", () => {
  const block = noise(16, 1);
  block[0] = 1;
  const alone = decodeBcColorMip(block, 4, 4, "bc7");
  const pair = decodeBcColorMip(Buffer.concat([block, Buffer.alloc(16), block]), 4, 12, "bc7");
  expect(pair.subarray(0, 64)).toEqual(alone);
  expect(pair.subarray(64, 128)).toEqual(new Uint8Array(64));
  expect(pair.subarray(128)).toEqual(alone);
});

test.each([
  ["bc1", 8, 11, "ddcfd81d72c1d4d9"],
  ["bc3", 16, 12, "09cf5198b9cdc0f1"],
  ["bc4", 8, 13, "6f11c193ff7738b0"],
] as const)("clips packed %s blocks to an image that is no multiple of four", (format, blockBytes, seed, expected) => {
  const rgba = decodeBcColorMip(noise(16 * blockBytes, seed), 14, 13, format);
  expect(rgba.length).toBe(14 * 13 * 4);
  expect(digest(rgba)).toBe(expected);
});

test("decodes the largest tiled color mip within the size limit", () => {
  const mip = color({ size: [520, 12], tile: [256, 256], format: 1, starts: [0, 1], counts: [3, 2] }, 260);
  expect(mip).toMatchObject({ width: 260, height: 6, colorSpace: "linear" });
  expect(digest(mip?.rgba)).toBe("7c641060ebdd2e6e");
});

test("stacks color tiles and expands single-channel color to gray", () => {
  const stacked = color({ size: [20, 260], tile: [512, 256], format: 8 });
  expect(stacked).toMatchObject({ width: 20, height: 260, colorSpace: undefined });
  expect(digest(stacked?.rgba)).toBe("0c8860dfd24473ef");
  expect(digest(color({ size: [10, 7], tile: [512, 256], format: 2 })?.rgba)).toBe("8819cab864324cb9");
});

test.each([
  ["raw RGBA", { size: [130, 130], tile: [128, 128] }, "633ac9e3f2518b0d"],
  ["BC4", { size: [10, 7], tile: [512, 256], format: 2 }, "29bc33ce4cb9584d"],
  ["BC3", { size: [10, 7], tile: [256, 256], format: 6 }, "f2cd89cedc0a8962"],
] satisfies [string, Tiled, string][])("keeps one byte per texel of a %s mask", (_, texture, expected) => {
  const map = surfaceMap("opacity", "Base_OpacityMap", texture);
  expect(map?.rgba.length).toBe(texture.size[0]! * texture.size[1]!);
  expect(map?.colorSpace).toBeUndefined();
  expect(digest(map?.rgba)).toBe(expected);
});

test.each([
  ["rebuilds Z of a BC5", { size: [10, 7], tile: [256, 256], format: 9 }, "50055315c8d92f05"],
  ["keeps every texel opaque in a BC1", { size: [10, 7], tile: [512, 256], format: 5 }, "2090689557a8da78"],
] satisfies [string, Tiled, string][])("%s normal map", (_, texture, expected) => {
  const map = surfaceMap("normal", "Base_NormalMap", texture);
  expect(map?.colorSpace).toBeUndefined();
  expect(digest(map?.rgba)).toBe(expected);
});

test("uses the smallest shipped color mip when every mip is over the size limit", () => {
  expect(color({ size: [16, 8], tile: [256, 256], format: 1, starts: [0, 1] }, 4)).toMatchObject({ width: 8, height: 4 });
});

test("reads raw RGBA color tiles without reordering channels", () => {
  const map = color({ size: [130, 2], tile: [128, 128] });
  const at = (x: number, y: number) => [...map!.rgba.subarray((y * 130 + x) * 4, (y * 130 + x) * 4 + 4)];
  expect(at(1, 1)).toEqual([...tiles.subarray(129 * 4, 130 * 4)]);
  expect(at(129, 0)).toEqual([...tiles.subarray(tileBytes + 4, tileBytes + 8)]);
});

test("an empty base tint draws the texture untinted, whatever the other shader family's tint says", () => {
  const param = (name: string, value: Buffer) => field(4, Buffer.concat([field(1, name), field(2, value)]));
  const one = Buffer.alloc(4);
  one.writeFloatLE(1);
  const red = param("Basecolor", field(4, Buffer.concat([Buffer.from([0x0d]), one])));
  const tint = (...params: Buffer[]) => decodeMaterial(reader({ "content/a.material": Buffer.concat([field(1, "ubermaterial"), ...params]) }), "content/a.material", () => false).surface?.tint;
  expect(tint(red)).toEqual([1, 0, 0, 1]);
  expect(tint(red, param("Base_Basecolor", field(4, Buffer.alloc(0))))).toEqual([1, 1, 1, 1]);
});

test("rejects textures it cannot place", () => {
  const texture: Tiled = { size: [8, 8], tile: [256, 256], format: 1 };
  expect(color(texture)).not.toBeNull();
  expect(color({ ...texture, format: 4 })).toBeNull();
  expect(color({ ...texture, format: 3 })).toBeNull();
  expect(color({ ...texture, size: [0, 8] })).toBeNull();
  expect(color({ ...texture, tile: [128, 256] })).toBeNull();
  expect(color({ ...texture, counts: [2] })).toBeNull();
  expect(color({ ...texture, starts: [4] })).toBeNull();
  expect(color(texture, 512, tiles.subarray(0, tileBytes - 1))).toBeNull();
  expect(decodeColorTexture(reader({ [path]: header(texture) }), path, 512)).toBeNull();
  expect(decodeColorTexture(reader({}), path, 512)).toBeNull();
});
