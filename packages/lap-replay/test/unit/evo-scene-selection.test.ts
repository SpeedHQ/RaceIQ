import { afterAll, beforeAll, expect, test } from "bun:test";
import { archiveDecoder, createEvoSceneResources, kerbSurface } from "../../server/evo-scene-resources";
import { resolveTrackScene } from "../../server/evo-scene/layouts";
import { identity } from "../../server/evo-scene/scene-transform";
import { authoredVenueLines, generatedIdealLine } from "../../server/evo-scene/venue-lines";
import { indexVenue } from "../../server/evo-scene/world";
import { runWorkerJobsInline } from "@raceiq/worker-pool/client";
import { sceneWorkerJobs } from "../../server/scene-worker-jobs";
import { root, mesh, layout, garage, grandstand, terrain, road, gpRoad, indyRoad, refueller, people, grass, tree, treeAtlas, treeSingleLod, treeGpOnly, treeDense, field, point, spline, sceneObject, boundsMesh, makeArchive } from "../support/evo-install";

beforeAll(() => runWorkerJobsInline(sceneWorkerJobs));
afterAll(() => runWorkerJobsInline(null));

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

test("a complete world keeps far and unnamed scenery of the requested area, without helper shapes", () => {
  const ground = mesh("far_ext001"), unnamed = mesh("lmesh573"), caster = mesh("invisible_caster"), collider = mesh("physics/wall_1");
  const { entries, read } = makeArchive(0, {
    [primaryWorld]: Buffer.concat([
      sceneObject(100, road), sceneObject(121, layout("layout_indy")),
      sceneObject(100, ground, 900), sceneObject(100, unnamed, 1900), sceneObject(100, unnamed, Infinity),
      sceneObject(100, caster), sceneObject(100, collider),
    ]),
    ...Object.fromEntries([ground, unnamed, caster, collider].map(path => [path, boundsMesh("top2.material")])),
  });
  const id = JSON.stringify(["Brands Hatch", "Indy"]);
  const complete = resolveTrackScene(entries, read, id, true);
  expect(indexVenue(read, complete).paths.sort()).toEqual([ground, unnamed, road, indyRoad].sort());
  const area = { minX: 800, minZ: -100, maxX: 1000, maxZ: 100 };
  expect(indexVenue(read, complete, undefined, area).paths.sort()).toEqual([ground, road, indyRoad].sort());
  expect(indexVenue(read, resolveTrackScene(entries, read, id)).paths.sort()).toEqual([road, indyRoad].sort());
});

test("serves the authored tree LOD, tagged as a tree, and its matching cutout material", async () => {
  const { entries, read } = makeArchive();
  const scene = resolveTrackScene(entries, read, JSON.stringify(["Brands Hatch", "GP"]));
  expect(scene).toBeDefined();
  const indexed = indexVenue(read, scene);
  const resources = createEvoSceneResources(indexed, archiveDecoder({ read, exists: () => false }));
  const header = async (response: Response) => {
    expect(response.status).toBe(200);
    const packet = await response.arrayBuffer();
    const length = new DataView(packet).getUint32(0, true);
    return JSON.parse(new TextDecoder().decode(new Uint8Array(packet, 4, length)));
  };

  const mesh = await header(await resources.resource("mesh", String(indexed.paths.indexOf(tree))));
  expect(mesh.groups).toEqual([{ start: 0, count: 3, material: 0, materialPath: treeAtlas, tree: true }]);
  const material = await header(await resources.resource("material", "0"));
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

test("Indy places named braking boards with the base surfaces and local boundaries in detail cells", () => {
  const board = mesh("collidables/dist_1");
  const boundary = mesh("wall-box001");
  const named = (name: string) => field(2, Buffer.concat([field(1, name), field(50, field(100, field(1, board)))]));
  const { entries, read } = makeArchive(0, {
    [primaryWorld]: Buffer.concat([
      sceneObject(121, layout("layout_indy")), named("dist_1 7"), named("dist_1 2"), sceneObject(100, boundary, 18),
    ]),
    [board]: boundsMesh("board.material"), [boundary]: boundsMesh("wall.material"),
  });
  const index = indexVenue(read, resolveTrackScene(entries, read, JSON.stringify(["Brands Hatch", "Indy"])));
  expect(index.paths).toEqual([indyRoad, board, boundary]);
  expect(index.placements).toBe(3);
  expect([...index.cells.keys()]).toEqual(["base", "0,0"]);
  expect([index.roadBounds[0], index.roadBounds[3]]).toEqual([2, 5]);
});

const indyLayout = sceneObject(121, layout("layout_indy"));
test.each([
  ["Brands Hatch world is missing its Indy layout", { [primaryWorld]: sceneObject(100, road) }],
  ["Duplicate Brands Hatch Indy layout", { [primaryWorld]: Buffer.concat([indyLayout, indyLayout]) }],
  [`Recursive EVO scene container: ${layout("box_race_3")}`, {
    [primaryWorld]: sceneObject(121, layout("box_race_3")),
    [layout("box_race_3")]: sceneObject(121, layout("box_race_3")),
  }],
  [`Invalid EVO placement bounds: ${road}`, { [primaryWorld]: sceneObject(100, road, Infinity) }],
  [`Invalid EVO placement bounds: ${garage}`, { [primaryWorld]: sceneObject(100, garage, Infinity) }],
])("reports %s", (message, scenes) => {
  const { entries, read } = makeArchive();
  const scene = resolveTrackScene(entries, read, JSON.stringify(["Brands Hatch", "Indy"]));
  expect(scene?.curatedIndy).toBe(true);
  expect(() => indexVenue(makeArchive(0, scenes).read, scene)).toThrow(message);
});
