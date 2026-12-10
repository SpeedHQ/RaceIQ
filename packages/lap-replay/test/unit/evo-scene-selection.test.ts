import { expect, test } from "bun:test";
import { createEvoSceneResources, kerbSurface } from "../../server/evo-scene-resources";
import { resolveTrackScene } from "../../server/evo-scene/layouts";
import { identity } from "../../server/evo-scene/scene-transform";
import { authoredVenueLines, generatedIdealLine } from "../../server/evo-scene/venue-lines";
import { indexVenue } from "../../server/evo-scene/world";

const root = "content/tracks/brands_hatch/";
const shared = "content/tracks/common_assets/meshes/";
const mesh = (name: string) => `${root}static_meshes/${name}.mesh`;
const layout = (name: string) => `${root}containers/${name}.scene`;
const garage = mesh("box1_loda_3");
const grandstand = mesh("smesh_53");
const terrain = mesh("mesh_69");
const road = mesh("asph_mid_2");
const gpRoad = mesh("asph_only_gp");
const indyRoad = mesh("layout_indy/asph_mid_015");
const refueller = `${shared}props/refuellers/refueller_b_lod0.mesh`;
const people = `${shared}props/people/engineer.mesh`;
const grass = `${shared}vegetation/low/grass/grass_shoot.mesh`;
const treeRoot = `${shared}vegetation/big/trees/`;
const tree = `${treeRoot}beech_7/lod0.mesh`;
const treeAtlas = `${treeRoot}beech_7/beech_7_billboard_mat.material`;
const treeSingleLod = `${treeRoot}billboards/plane_london_cf/cf1.mesh`;
const treeGpOnly = `${treeRoot}billboards/plane_london_cf/cf2/cf2.mesh`;
const treeDense = `${treeRoot}plane_london_custom_3/lod0.mesh`;

function uint(value: number): number[] {
  const bytes: number[] = [];
  while (value > 127) { bytes.push((value & 127) | 128); value >>>= 7; }
  bytes.push(value);
  return bytes;
}

function field(id: number, bytes: Buffer | string): Buffer {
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
const point = ([x, y, z]: XYZ) => Buffer.concat([
  xPoint(x), Buffer.from([21]), floats(y), Buffer.from([29]), floats(z),
]);

function spline(name: string, points: XYZ[], closed = false): Buffer {
  const nodes = points.map(p => field(3, field(1, field(1, point(p)))));
  if (closed) nodes.push(Buffer.from([80, 1]));
  return field(2, Buffer.concat([
    field(1, name),
    field(4, field(1, point([0, 2, 0]))),
    field(50, field(108, field(1, Buffer.concat(nodes)))),
  ]));
}

function sceneObject(kind: number, ref: string, x = 0, extra: Buffer = Buffer.alloc(0)): Buffer {
  return field(2, Buffer.concat([
    field(4, field(1, xPoint(x))),
    field(50, field(kind, Buffer.concat([field(1, ref), extra]))),
  ]));
}

function boundsMesh(material: string): Buffer {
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

function makeArchive(layoutOffset = 0, topLevelScenes: Readonly<Record<string, Buffer>> = {}) {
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

const primaryWorld = `${root}brands_hatch.scene`;
const wrapper = `${root}wrapper.scene`;
const outer = `${root}outer.scene`;

test("selects the outer primary world despite an ambiguous unrelated scene", () => {
  const unrelated = `${root}background.scene`;
  const { entries, read } = makeArchive(0, {
    [`${root}background_a.scene`]: sceneObject(121, unrelated),
    [`${root}background_b.scene`]: sceneObject(121, unrelated),
    [unrelated]: Buffer.alloc(0),
    [wrapper]: sceneObject(121, primaryWorld),
    [outer]: sceneObject(121, wrapper),
  });
  expect(resolveTrackScene(entries, read, JSON.stringify(["Brands Hatch", "GP"]))?.worldScene).toBe(outer);
});

test.each([
  ["multiple parents", {
    [wrapper]: sceneObject(121, primaryWorld),
    [outer]: sceneObject(121, wrapper),
    [`${root}other.scene`]: sceneObject(121, wrapper),
  }],
  ["a cycle", {
    [wrapper]: Buffer.concat([sceneObject(121, primaryWorld), sceneObject(121, outer)]),
    [outer]: sceneObject(121, wrapper),
  }],
] as const)("rejects %s on the primary world's wrapper chain", (_, scenes) => {
  const { entries, read } = makeArchive(0, scenes);
  expect(resolveTrackScene(entries, read, JSON.stringify(["Brands Hatch", "GP"]))).toBeUndefined();
});

test.each([["GP", gpRoad, indyRoad], ["Indy", indyRoad, gpRoad]])(
  "%s puts structures, authored props, and bounded tree instances in detail cells only",
  (config, ownRoad, otherRoad) => {
    const { entries, read } = makeArchive();
    const scene = resolveTrackScene(entries, read, JSON.stringify(["Brands Hatch", config]));
    expect(scene).toBeDefined();
    const index = indexVenue(read, scene);
    const placements = new Map<string, [cell: string, x: number][]>();
    for (const [cell, bytes] of index.cells) {
      const packet = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      for (let at = 0; at < bytes.byteLength;) {
        const path = index.paths[packet.getUint32(at, true)]!;
        const count = packet.getUint32(at + 4, true);
        at += 8;
        const rows = placements.get(path) ?? [];
        for (let n = 0; n < count; n++, at += 64) rows.push([cell, packet.getFloat32(at + 48, true)]);
        placements.set(path, rows);
      }
    }
    expect(placements.get(road)).toEqual([["base", 0]]);
    expect(placements.get(ownRoad)).toEqual([["base", 2]]);
    expect(placements.get(garage)).toEqual([["0,0", 18]]);
    expect(placements.get(grandstand)).toEqual([["1,0", 80]]);
    expect(placements.get(terrain)).toEqual([["0,0", 20]]);
    expect(placements.get(refueller)).toEqual([["0,0", 20]]);
    expect(placements.get(tree)).toEqual([["0,0", 20]]);
    expect(placements.get(treeSingleLod)).toEqual([["0,0", 20]]);
    expect(placements.has(treeGpOnly)).toBe(config === "GP");
    expect(placements.has(treeDense)).toBe(false);
    expect(placements.has(otherRoad)).toBe(false);
    expect(placements.has(people)).toBe(false);
    expect(placements.has(grass)).toBe(false);
  },
);

test("Indy excludes distant curated surfaces and barriers before assigning resource IDs", () => {
  const nearby = mesh("barriers_base_1");
  const distant = mesh("top_far1");
  const boundary = mesh("wall-box001");
  const { entries, read } = makeArchive(0, {
    [primaryWorld]: Buffer.concat([
      sceneObject(100, road), sceneObject(121, layout("layout_indy")),
      sceneObject(100, nearby, 60), sceneObject(100, nearby, 900),
      sceneObject(100, distant, 900), sceneObject(100, boundary, 900),
    ]),
    [nearby]: boundsMesh("rail.material"), [distant]: boundsMesh("grass.material"),
    [boundary]: boundsMesh("wall.material"),
  });
  const scene = resolveTrackScene(entries, read, JSON.stringify(["Brands Hatch", "Indy"]));
  expect(scene?.curatedIndy).toBe(true);
  const index = indexVenue(read, scene);
  expect(index.paths.sort()).toEqual([nearby, road, indyRoad].sort());
  expect(index.placements).toBe(3);
});

test("serves the authored tree LOD, tagged as a tree, and its matching cutout material", async () => {
  const { entries, read } = makeArchive();
  const scene = resolveTrackScene(entries, read, JSON.stringify(["Brands Hatch", "GP"]));
  expect(scene).toBeDefined();
  const indexed = indexVenue(read, scene);
  const resources = createEvoSceneResources(indexed, { read, exists: () => false });
  const header = async (response: Response) => {
    expect(response.status).toBe(200);
    const packet = await response.arrayBuffer();
    const length = new DataView(packet).getUint32(0, true);
    return JSON.parse(new TextDecoder().decode(new Uint8Array(packet, 4, length)));
  };

  const mesh = await header(resources.resource("mesh", String(indexed.paths.indexOf(tree))));
  expect(mesh.groups).toEqual([{ start: 0, count: 3, material: 0, materialPath: treeAtlas, tree: true }]);
  const material = await header(resources.resource("material", "0"));
  expect(material).toMatchObject({ alphaTest: 0.5, doubleSide: true, tint: [0.25, 0.5, 0.75, 1] });
});

test("tags kerb and rumble-strip file names without matching directories or longer words", () => {
  for (const path of ["content/tracks/x/curbs001.mesh", "content/x/kerb_hi_2.mesh", "x/curb-detail001.mesh",
    "x/mex_rumbles.material", "x/RED_KERB.material", "curb.mesh"]) {
    expect(kerbSurface.test(path)).toBe(true);
  }
  for (const path of ["content/curbs/asph_mid_1.mesh", "x/curbstone.mesh", "x/concrete_box001.mesh", "x/decurb.mesh"]) {
    expect(kerbSurface.test(path)).toBe(false);
  }
});

test("reads selected layout's authored XYZ, preserving side elevations and closure", () => {
  const { entries, read } = makeArchive(10);
  const gp = resolveTrackScene(entries, read, JSON.stringify(["Brands Hatch", "GP"]));
  expect(gp).toBeDefined();
  let visited = 0;
  indexVenue(read, gp, (bytes, parent) => {
    visited++;
    expect(authoredVenueLines(bytes, parent, "gp")).toEqual({
      leftEdge: [{ x: 11, y: 5, z: 5 }, { x: 13, y: 6, z: 7 }, { x: 11, y: 5, z: 5 }],
      rightEdge: [{ x: 12, y: 3, z: 4 }, { x: 14, y: 4, z: 6 }, { x: 12, y: 3, z: 4 }],
      centerLine: [{ x: 12, y: 4, z: 5 }, { x: 14, y: 5, z: 7 }],
      raceLine: [{ x: 12, y: 4.5, z: 5 }, { x: 14, y: 5.5, z: 7 }],
    });
  });
  expect(visited).toBe(1);

  const indy = resolveTrackScene(entries, read, JSON.stringify(["Brands Hatch", "Indy"]));
  expect(indy).toBeDefined();
  indexVenue(read, indy, (bytes, parent) => {
    expect(authoredVenueLines(bytes, parent, "indy")).toEqual({
      leftEdge: [{ x: 11, y: 10, z: 5 }, { x: 13, y: 11, z: 7 }, { x: 11, y: 10, z: 5 }],
    });
    visited++;
  });
  expect(visited).toBe(2);
});

test("omits ambiguous or invalid optional lines and can read the archive's AI ideal line", () => {
  const layoutBytes = Buffer.concat([
    spline("track_limits_left", [[0, 0, 0], [1, 1, 1]]),
    spline("alternate_track_limits_left", [[8, 8, 8], [9, 9, 9]]),
    spline("track_limits_right", [[0, 0, 0], [1, NaN, 1]]),
    spline("track_center_spline", [[0, 0, 0]]),
    spline("pitlane_spline", [[0, 0, 0], [1, 1, 1]]),
  ]);
  expect(authoredVenueLines(layoutBytes, identity, "gp")).toEqual({});
  const ai = field(1, Buffer.concat([
    field(1, field(1, point([2, 5, 8]))),
    field(1, field(1, point([3, 6, 9]))),
  ]));
  expect(generatedIdealLine(() => ai, "layout.ideal_line.aisplinedata")).toEqual([
    { x: 2, y: 5, z: 8 }, { x: 3, y: 6, z: 9 },
  ]);
});
