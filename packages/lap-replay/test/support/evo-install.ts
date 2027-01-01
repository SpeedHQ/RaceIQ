import { closeSync, ftruncateSync, openSync, writeSync } from "node:fs";
import { kspkgPathHash } from "../../server/kspkg";

export const root = "content/tracks/brands_hatch/";
const shared = "content/tracks/common_assets/meshes/";
export const mesh = (name: string) => `${root}static_meshes/${name}.mesh`;
export const layout = (name: string) => `${root}containers/${name}.scene`;
export const garage = mesh("box1_loda_3");
export const grandstand = mesh("smesh_53");
export const terrain = mesh("mesh_69");
export const road = mesh("asph_mid_2");
export const gpRoad = mesh("asph_only_gp");
export const indyRoad = mesh("layout_indy/asph_mid_015");
export const refueller = `${shared}props/refuellers/refueller_b_lod0.mesh`;
export const people = `${shared}props/people/engineer.mesh`;
export const grass = `${shared}vegetation/low/grass/grass_shoot.mesh`;
const treeRoot = `${shared}vegetation/big/trees/`;
export const tree = `${treeRoot}beech_7/lod0.mesh`;
export const treeAtlas = `${treeRoot}beech_7/beech_7_billboard_mat.material`;
export const treeSingleLod = `${treeRoot}billboards/plane_london_cf/cf1.mesh`;
export const treeGpOnly = `${treeRoot}billboards/plane_london_cf/cf2/cf2.mesh`;
export const treeDense = `${treeRoot}plane_london_custom_3/lod0.mesh`;

export function uint(value: number): number[] {
  const bytes: number[] = [];
  while (value > 127) { bytes.push((value & 127) | 128); value >>>= 7; }
  bytes.push(value);
  return bytes;
}

export function field(id: number, bytes: Buffer | string): Buffer {
  const data = typeof bytes === "string" ? Buffer.from(bytes) : bytes;
  return Buffer.concat([Buffer.from([...uint(id * 8 + 2), ...uint(data.length)]), data]);
}

function floats(...values: number[]): Buffer {
  const data = Buffer.alloc(values.length * 4);
  values.forEach((value, i) => data.writeFloatLE(value, i * 4));
  return data;
}

const xPoint = (x: number) => Buffer.concat([Buffer.from([13]), floats(x)]);

type XYZ = [number, number, number];
export const point = ([x, y, z]: XYZ) => Buffer.concat([
  xPoint(x), Buffer.from([21]), floats(y), Buffer.from([29]), floats(z),
]);

export function spline(name: string, points: XYZ[], closed = false): Buffer {
  const nodes = points.map(p => field(3, field(1, field(1, point(p)))));
  if (closed) nodes.push(Buffer.from([80, 1]));
  return field(2, Buffer.concat([
    field(1, name),
    field(4, field(1, point([0, 2, 0]))),
    field(50, field(108, field(1, Buffer.concat(nodes)))),
  ]));
}

export function sceneObject(kind: number, ref: string, x = 0, extra: Buffer = Buffer.alloc(0)): Buffer {
  return field(2, Buffer.concat([
    field(4, field(1, xPoint(x))),
    field(50, field(kind, Buffer.concat([field(1, ref), extra]))),
  ]));
}

export function boundsMesh(material: string): Buffer {
  return Buffer.concat([
    field(5, Buffer.concat([field(4, field(4, material)), field(17, xPoint(0)), field(18, xPoint(3))])),
    field(6, xPoint(0)), field(7, xPoint(3)),
  ]);
}

function treeMesh(...lods: [material: string, triangles: number][]): Buffer {
  const max = point([3, 1, 0]);
  return Buffer.concat([
    ...lods.map(([material, triangles]) => field(5, Buffer.concat([
      field(4, Buffer.concat([Buffer.from([24, ...uint(triangles * 3)]), field(4, material)])),
      field(5, floats(0, 0, 0, 3, 0, 0, 0, 1, 0)),
      field(7, floats(0, 0, 1, 0, 0, 1)),
      field(11, Buffer.alloc(triangles * 3).fill(Buffer.from([0, 1, 2]))),
      field(17, point([0, 0, 0])), field(18, max),
    ]))),
    field(6, point([0, 0, 0])), field(7, max),
  ]);
}

/** The archive files of a car with the smallest body the game's car format allows. */
export function installedCar(model: string, name: string): Record<string, Buffer> {
  const carRoot = `content\\cars\\ks_${model}\\`;
  const suspension = `${carRoot}data\\axle.suspension`;
  const number = (id: number, value: number) => Buffer.concat([Buffer.from(uint(id * 8 + 5)), floats(value)]);
  const min = point([-1, 0, -2]), max = point([1, 1, 2]);
  return {
    [`${carRoot}data\\${model}.car`]: Buffer.concat([
      field(1, field(2, name)),
      field(2, Buffer.concat([number(2, 2.6), field(22, suspension), field(23, suspension)])),
    ]),
    [suspension]: field(1, number(2, 1.6)),
    [`${carRoot}ks_${model}.actor`]: field(103, field(510, Buffer.concat(["EXT_SKIN", "EXT_RIM", "EXT_SKIN_2"].map(name => field(1, name))))),
    [`${carRoot}presets\\plain.visualcarpreset`]: Buffer.concat([field(1, "Plain"), Buffer.from([...uint(19 * 8), 1])]),
    [`${carRoot}presets\\race.visualcarpreset`]: field(1, "Race"),
    [`${carRoot}meshes\\${model}_exterior.mesh`]: Buffer.concat([
      field(5, Buffer.concat([
        field(4, Buffer.concat([Buffer.from([24, 3]), field(4, "body.material")])),
        field(5, floats(-1, 0, -2, 1, 0, -2, 0, 1, 2)),
        field(6, floats(0, 1, 0, 0, 1, 0, 0, 1, 0)),
        field(7, floats(0, 0, 1, 0, 0, 1)),
        field(11, Buffer.from([0, 1, 2])),
        field(17, min), field(18, max),
      ])),
      field(6, min), field(7, max),
    ]),
  };
}

export function makeArchive(layoutOffset = 0, topLevelScenes: Readonly<Record<string, Buffer>> = {}) {
  const raceProps = layout("box_race_3");
  const scenery = Buffer.concat([
    field(2, floats(-180, 0, 0, 2000, 0, 0)),
    field(3, floats(0, 0, 0, 0, 0, 0)),
    field(4, floats(1, 1, 1, 1, 1, 1)),
  ]);
  const packedProps = field(7, scenery);
  const cheapLod: [string, number] = [treeAtlas, 1];
  const denseLod: [string, number] = ["branches.material", 101];
  const line = field(1, Buffer.concat([field(1, field(1, xPoint(0))), field(1, field(1, xPoint(10)))]));
  const files = new Map<string, Buffer>([
    [`${root}brands_hatch.track`, field(1, "track")],
    [`${root}brands_hatch.scene`, Buffer.concat([
      sceneObject(100, road), sceneObject(100, garage, 18), sceneObject(100, grandstand, 80),
      sceneObject(100, terrain, 20), sceneObject(100, garage, 1500),
      sceneObject(121, layout("layout_gp"), layoutOffset), sceneObject(121, layout("layout_indy"), layoutOffset),
      sceneObject(121, raceProps, 200),
      ...[tree, treeSingleLod, treeDense].map(path => sceneObject(105, path, 200, packedProps)),
    ])],
    [`${root}layouts/layout_gp.ideal_line.aisplinedata`, line],
    [`${root}layouts/layout_indy.ideal_line.aisplinedata`, line],
    [layout("layout_gp"), Buffer.concat([
      sceneObject(100, gpRoad, 2),
      sceneObject(105, treeGpOnly, 200, packedProps),
      spline("gp_track_limits_left", [[1, 3, 5], [3, 4, 7]], true),
      spline("gp_track_limits_right", [[2, 1, 4], [4, 2, 6]], true),
      spline("gp_track_center_spline", [[2, 2, 5], [4, 3, 7]]),
      spline("ideal_line_gp", [[2, 2.5, 5], [4, 3.5, 7]]),
    ])],
    [layout("layout_indy"), Buffer.concat([
      sceneObject(100, indyRoad, 2),
      spline("indy_track_limits_left", [[1, 8, 5], [3, 9, 7]], true),
    ])],
    [raceProps, Buffer.concat([refueller, people, grass].map(path => sceneObject(105, path, 0, packedProps)))],
    [road, boundsMesh("asph_mid.material")],
    [gpRoad, boundsMesh("asph_mid.material")],
    [indyRoad, boundsMesh("asph_mid.material")],
    [garage, boundsMesh("boxes.material")],
    [grandstand, boundsMesh("gstand_base.material")],
    [terrain, boundsMesh("grass_ext_flat.material")],
    ...[refueller, people, grass].map(path => [path, boundsMesh("prop.material")] as const),
    [tree, treeMesh(denseLod, cheapLod)],
    [treeSingleLod, treeMesh(cheapLod)],
    [treeGpOnly, treeMesh(cheapLod)],
    [treeDense, treeMesh(denseLod, denseLod, denseLod, denseLod, cheapLod)],
    [treeAtlas, Buffer.concat([
      field(1, "CrossImpostor"),
      field(4, Buffer.concat([field(1, "Basecolor"), field(2, field(4, Buffer.alloc(0)))])),
      field(4, Buffer.concat([field(1, "Base_Basecolor"), field(2, field(4, point([0.25, 0.5, 0.75])))])),
    ])],
    ...Object.entries(topLevelScenes),
  ]);
  return {
    entries: [...files.keys()].map(path => ({ path, isDirectory: false })),
    read(path: string) {
      const data = files.get(path);
      if (!data) throw new Error(`Unexpected fixture read: ${path}`);
      return data;
    },
  };
}

export function writeKspkg(file: string, entries: readonly { path: string }[], read: (path: string) => Buffer) {
  const key = [0xc1, 0x35, 0x11, 0x7d, 0xa9, 0x21, 0x97, 0x9f];
  const table = Buffer.alloc(entries.length * 0x100);
  const contents: Buffer[] = [];
  let size = 0;
  entries.forEach(({ path }, i) => {
    const data = read(path);
    const entry = i * 0x100;
    table.write(path, entry, "ascii");
    table.writeInt16LE(path.length, entry + 0xe6);
    table.writeBigUInt64LE(kspkgPathHash(path), entry + 0xe8);
    table.writeBigInt64LE(BigInt(data.length), entry + 0xf0);
    table.writeBigInt64LE(BigInt(size), entry + 0xf8);
    contents.push(data);
    size += data.length;
  });
  for (let i = 0; i < table.length; i++) table[i]! ^= key[i % key.length]!;
  const fd = openSync(file, "w");
  try {
    ftruncateSync(fd, size + 0x2_000_000);
    writeSync(fd, Buffer.concat(contents), 0, size, 0);
    writeSync(fd, table, 0, table.length, size);
  } finally {
    closeSync(fd);
  }
}
