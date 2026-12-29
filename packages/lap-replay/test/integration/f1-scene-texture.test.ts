import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadF1SceneTextures, type F1SceneTexture } from "../../server/f1-scene-texture";

const white = "eaid://textures/white.image?view";
const red = "eaid://textures/red.image?view";
const shaders = "eaid://shader_package/";
const ribbon = `${shaders}track/ts_ribbon.nefx2`;
const local = `${shaders}track_surface/track_local.nefx2`;
const paintedLine = `${shaders}track/ts_painted_line.nefx2`;

type Parameter = [name: string, value: string | number | { flag: number } | [number, number, number]];

function parameterValue(value: Parameter[1]): { kind: number; type: number; bytes: Buffer } {
  if (typeof value === "string") return { kind: 2, type: 2, bytes: Buffer.from(`${value}\0`) };
  if (typeof value === "object" && "flag" in value) {
    const bytes = Buffer.alloc(4);
    bytes.writeUInt32LE(value.flag);
    return { kind: 1, type: 6, bytes };
  }
  const numbers = typeof value === "number" ? [value] : value;
  const bytes = Buffer.alloc(4 * numbers.length);
  numbers.forEach((number, i) => bytes.writeFloatLE(number, 4 * i));
  return { kind: 1, type: numbers.length === 1 ? 3 : 0x30003, bytes };
}

function material(shader: string, parameters: Parameter[]): Buffer {
  const rows = Buffer.alloc(36 * parameters.length);
  const pools: Record<"values" | "names" | "textures", Buffer> = {
    values: Buffer.alloc(0), names: Buffer.alloc(0), textures: Buffer.alloc(0),
  };
  const add = (pool: keyof typeof pools, bytes: Buffer) => {
    const at = pools[pool].length;
    pools[pool] = Buffer.concat([pools[pool], bytes]);
    return at;
  };
  parameters.forEach(([name, value], i) => {
    const { kind, type, bytes } = parameterValue(value);
    rows.writeUInt32LE(add("names", Buffer.from(`${name}\0`)), 36 * i);
    rows.writeUInt32LE(kind, 36 * i + 4);
    rows.writeUInt32LE(type, 36 * i + 8);
    rows.writeUInt32LE(bytes.length, 36 * i + 16);
    rows.writeUInt32LE(add(kind === 2 ? "textures" : "values", bytes), 36 * i + 28);
  });
  const shaderName = Buffer.from(`${shader}\0`);
  const header = Buffer.alloc(32);
  const names = pools.values.length + shaderName.length;
  const textures = names + pools.names.length;
  [parameters.length, 0, pools.values.length, pools.values.length, names, textures, textures + pools.textures.length]
    .forEach((value, i) => header.writeUInt32LE(value, 4 * i));
  return Buffer.concat([header, rows, pools.values, shaderName, pools.names, pools.textures]);
}

/** A 4×4 BC1 surface of one RGB565 color. */
function surface(rgb565: number): Buffer[] {
  const header = Buffer.alloc(36);
  header.writeUInt32LE(54, 8);
  header.writeUInt32LE(4, 12);
  header.writeUInt32LE(4, 16);
  header.writeUInt32LE(1, 24);
  header.writeUInt32LE(1, 28);
  const block = Buffer.alloc(8);
  block.writeUInt16LE(rgb565, 0);
  return [header, block];
}

const view = (reference: string) => [Buffer.concat([Buffer.alloc(24), Buffer.from(`${reference}\0`)])];

type Resource = [name: string, type: string, fragments: Buffer[]];

function erp(resources: Resource[]): Buffer {
  const entries: Buffer[] = [];
  const data: Buffer[] = [];
  let dataSize = 0;
  let fragmentCount = 0;
  for (const [name, type, fragments] of resources) {
    const entry = Buffer.alloc(43 + name.length + 33 * fragments.length);
    entry.writeUInt32LE(entry.length - 4, 0);
    entry.writeInt16LE(name.length, 4);
    entry.write(name, 6, "ascii");
    entry.write(type, 6 + name.length, "ascii");
    entry[26 + name.length] = fragments.length;
    fragments.forEach((bytes, i) => {
      const at = 27 + name.length + 33 * i;
      entry.writeBigUInt64LE(BigInt(dataSize), at + 4);
      entry.writeBigUInt64LE(BigInt(bytes.length), at + 12);
      entry.writeBigUInt64LE(BigInt(bytes.length), at + 25);
      data.push(bytes);
      dataSize += bytes.length;
      fragmentCount++;
    });
    entries.push(entry);
  }
  const counts = Buffer.alloc(8);
  counts.writeUInt32LE(resources.length, 0);
  counts.writeUInt32LE(fragmentCount, 4);
  const index = Buffer.concat([counts, ...entries]);
  const header = Buffer.alloc(48);
  header.write("ERPK", 0, "ascii");
  header.writeUInt32LE(3, 4);
  header.writeBigUInt64LE(48n, 16);
  header.writeBigUInt64LE(BigInt(index.length), 24);
  header.writeBigUInt64LE(BigInt(48 + index.length), 32);
  return Buffer.concat([header, index, ...data]);
}

let folder: string;
beforeAll(() => { folder = mkdtempSync(join(tmpdir(), "raceiq-f1-texture-")); });
afterAll(() => rmSync(folder, { recursive: true, force: true }));

async function load(materials: Record<string, Buffer>): Promise<Map<string, F1SceneTexture>> {
  const file = join(folder, "track_common.erp");
  writeFileSync(file, erp([
    [white, "GfxSRVResource", view("eaid://textures/white.image")],
    [red, "GfxSRVResource", view("eaid://textures/red.image")],
    ["eaid://textures/white.image", "GfxSurfaceRes", surface(0xffff)],
    ["eaid://textures/red.image", "GfxSurfaceRes", surface(0xf800)],
    ...Object.entries(materials).map(([name, bytes]): Resource => [name, "GfxMaterialRes", [bytes]]),
  ]));
  return loadF1SceneTextures(file, undefined, new Set(Object.keys(materials)));
}

async function summary(shader: string, parameters: Parameter[]) {
  const texture = (await load({ surface: material(shader, parameters) })).get("surface");
  if (!texture) return undefined;
  const { width, height, rgba, repeat, worldSpace, transparent } = texture;
  expect([width, height, rgba.length]).toEqual([4, 4, 64]);
  return { color: [...rgba.subarray(0, 4)], repeat, worldSpace, transparent };
}

const half: Parameter[1] = [0.5, 0.5, 0.5];

test("a ribbon tints its albedo and repeats it over world space or its own UVs", async () => {
  const parameters: Parameter[] = [
    ["me_smoothTarmacMap", red], ["me_albedoMap", white], ["me_baseMapTint", half],
    ["me_baseMapUScale", 2], ["me_baseMapVScale", 3],
  ];
  expect(await summary(ribbon, [...parameters, ["me_baseMapWSM", { flag: 1 }]]))
    .toEqual({ color: [188, 188, 188, 255], repeat: [2, 3], worldSpace: true, transparent: undefined });
  expect(await summary(`${shaders}track/ts_off_ribbon.nefx2`, [...parameters, ["me_baseMapWSM", { flag: 0 }]]))
    .toEqual({ color: [188, 188, 188, 255], repeat: [2, 3], worldSpace: undefined, transparent: undefined });
});

test("a ribbon ignores unit scales and needs both scales to be positive", async () => {
  const scaled = (u: number, v: number, flag = 0) => summary(ribbon, [
    ["me_albedoMap", red], ["me_baseMapUScale", u], ["me_baseMapVScale", v], ["me_baseMapWSM", { flag }],
  ]);
  expect(await scaled(1, 1)).toMatchObject({ color: [255, 0, 0, 255], repeat: undefined });
  expect(await scaled(1, 1, 1)).toMatchObject({ repeat: [1, 1], worldSpace: true });
  expect(await scaled(1, 2)).toMatchObject({ repeat: [1, 2] });
  expect(await scaled(0, 2, 1)).toMatchObject({ repeat: undefined, worldSpace: undefined });
  expect(await scaled(2, NaN, 1)).toMatchObject({ repeat: undefined, worldSpace: undefined });
});

test("local tarmac squares its tint and ignores ribbon parameters", async () => {
  expect(await summary(local, [
    ["me_albedoMap", red], ["me_smoothTarmacMap", white], ["me_smoothTintColour", half], ["me_baseMapTint", [0, 0, 0]],
    ["me_baseMapUScale", 2], ["me_baseMapVScale", 3], ["me_baseMapWSM", { flag: 1 }],
  ])).toEqual({ color: [137, 137, 137, 255], repeat: undefined, worldSpace: undefined, transparent: undefined });
  expect(await summary(local, [["me_albedoMap", red]])).toBeUndefined();
});

test("painted lines are transparent, squared and scaled by their own parameters", async () => {
  expect(await summary(paintedLine, [
    ["me_paintLineMap", white], ["me_paintLineColour", [1, 0.5, 0]],
    ["me_paintLineMapUScale", 4], ["me_paintLineMapVScale", 5], ["me_baseMapWSM", { flag: 1 }],
  ])).toEqual({ color: [255, 137, 0, 255], repeat: [4, 5], worldSpace: undefined, transparent: true });
});

test("only a tint in range replaces an earlier one, and white clears it", async () => {
  const tinted = (...tints: [number, number, number][]) => summary(ribbon, [
    ["me_albedoMap", white], ...tints.map((tint): Parameter => ["me_baseMapTint", tint]),
  ]);
  expect((await tinted([0.5, 0.5, 0.5], [5, 0, 0], [NaN, 0, 0], [-1, 0, 0]))?.color).toEqual([188, 188, 188, 255]);
  expect((await tinted([0.5, 0.5, 0.5], [1, 1, 1]))?.color).toEqual([255, 255, 255, 255]);
});

test("other shaders use their best known color slot untinted", async () => {
  const other = `${shaders}props/other.nefx2`;
  const plain = { repeat: undefined, worldSpace: undefined, transparent: undefined };
  expect(await summary(other, [
    ["me_interiorMap", white], ["me_diffuseMap", red], ["me_layer1_albedoMap", white],
    ["me_baseMapTint", half], ["me_baseMapUScale", 2], ["me_baseMapVScale", 3],
  ])).toEqual({ color: [255, 0, 0, 255], ...plain });
  expect(await summary(other, [["me_albedoMap", "textures/red.image?view"], ["me_diffuseMap", red]]))
    .toEqual({ color: [255, 0, 0, 255], ...plain });
  expect(await summary(other, [["me_normalMap", red]])).toBeUndefined();
});

test("a material with inconsistent tables is skipped without losing the others", async () => {
  const intact = material(ribbon, [["me_albedoMap", white]]);
  const overlong = Buffer.from(intact);
  overlong.writeUInt32LE(overlong.length, 24);
  const textures = await load({ short: Buffer.alloc(16), overlong, intact });
  expect([...textures.keys()]).toEqual(["intact"]);
});
