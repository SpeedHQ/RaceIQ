import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { archiveDecoder, createEvoSceneResources, kerbSurface } from "../../server/evo-scene-resources";
import { evoSceneRoutes } from "../../server/evo-scene-routes";
import { getAcEvoFreeRoamRoutes } from "@raceiq/game-ac-evo-metadata/racing/free-roam/time-attacks";
import { AC_EVO_FREE_ROAM_MAPS } from "@raceiq/game-ac-evo-metadata/racing/tracks/catalogs/ac-evo";
import { resolveTrackScene } from "../../server/evo-scene/layouts";
import { identity } from "../../server/evo-scene/scene-transform";
import { authoredVenueLines, generatedIdealLine } from "../../server/evo-scene/venue-lines";
import { indexVenue } from "../../server/evo-scene/world";
import { retireWorkerArchives, runWorkerJobsInline } from "@raceiq/worker-pool/client";
import { sceneWorkerJobs } from "../../server/scene-worker-jobs";
import { root, mesh, layout, garage, grandstand, terrain, road, gpRoad, indyRoad, refueller, people, grass, tree, treeAtlas, treeSingleLod, treeGpOnly, treeDense, uint, field, point, spline, sceneObject, boundsMesh, makeArchive, writeKspkg } from "../support/evo-install";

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

test("routes serve an installed venue's manifest and every asset, and reject other generations", async () => {
  const { entries, read } = makeArchive();
  const dir = mkdtempSync(join(tmpdir(), "evo-scene-routes-"));
  const file = join(dir, "content.kspkg");
  writeKspkg(file, entries, read);
  const previous = process.env.AC_EVO_KSPKG;
  const get = (path: string) => evoSceneRoutes.request(`/api/replay/evo-scene/${path}`);
  const venue = () => get(`venue?trackId=${encodeURIComponent(JSON.stringify(["Brands Hatch", "GP"]))}`);
  try {
    process.env.AC_EVO_KSPKG = file;
    const response = await venue();
    expect(response.status).toBe(200);
    const manifest = await response.json();
    expect(manifest.cells).toContain("base");
    expect(manifest.resourceBase).toMatch(/^\/api\/replay\/evo-scene\/resources\/[0-9a-f-]{36}$/);
    expect((await (await venue()).json()).resourceBase).toBe(manifest.resourceBase);

    const asset = (path: string) => evoSceneRoutes.request(`${manifest.resourceBase}/${path}`);
    for (const cell of manifest.cells) expect((await (await asset(`cell/${cell}`)).arrayBuffer()).byteLength).toBeGreaterThan(0);
    const materials = new Set<number>();
    for (let mesh = 0; mesh < manifest.meshCount; mesh++) {
      const response = await asset(`mesh/${mesh}`);
      // Fixture meshes that carry bounds but no geometry cannot be decoded.
      if (response.status !== 200) { expect(response.status).toBe(422); continue; }
      const packet = await response.arrayBuffer();
      const header = JSON.parse(new TextDecoder().decode(new Uint8Array(packet, 4, new DataView(packet).getUint32(0, true))));
      for (const group of header.groups) materials.add(group.material);
    }
    expect(materials.size).toBeGreaterThan(0);
    for (const material of materials) expect((await asset(`material/${material}`)).status).toBe(200);

    expect((await asset(`mesh/${manifest.meshCount}`)).status).toBe(404);
    expect((await get("resources/12345678-1234-4123-8123-123456789abc/cell/base")).status).toBe(404);
    expect((await get("resources/invalid/cell/base")).status).toBe(400);
    expect((await get("venue?trackId=")).status).toBe(400);

    // A changed installation retires the generation, which also closes the archive.
    process.env.AC_EVO_KSPKG = join(dir, "absent.kspkg");
    expect((await venue()).status).toBe(503);
    expect((await asset("cell/base")).status).toBe(404);
  } finally {
    if (previous === undefined) delete process.env.AC_EVO_KSPKG;
    else process.env.AC_EVO_KSPKG = previous;
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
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

test("a free-roam venue serves sprint routes, not only Time Attack routes", async () => {
  const [map] = AC_EVO_FREE_ROAM_MAPS;
  const sprints = getAcEvoFreeRoamRoutes(map!, "sprint-race");
  expect(sprints.length).toBeGreaterThan(0);
  // One generated road surface on the first sprint route's path: only that route's corridor can reach it.
  const start = sprints[0]!.path[0] ?? sprints[0]!.gates[0]!;
  const worldRoot = `content/tracks/${map!.key}/`;
  const roadMesh = `${worldRoot}generated/roadmeshes/road_mesh_1.mesh`;
  const placedRoad = field(2, Buffer.concat([
    field(4, field(1, point([start.x, 0, start.z]))),
    field(50, field(100, field(1, roadMesh))),
  ]));
  // Flat terrain under the start: a 4352 px heightmap tiled 128 px, with zeroed tiles for mips 2-5 (coarse enough for a sprint-sized grid).
  const heightmap = `${worldRoot}generated/terrain/splatmap_${Math.floor(start.x / 2048)}_${Math.floor(start.z / 2048)}.texture`;
  const varint = (id: number, value: number) => Buffer.from([...uint(id * 8), ...uint(value)]);
  const mipTiles = [2, 3, 4, 5].map(mip => Math.ceil((4352 >> mip) / 128) ** 2);
  const mipStarts = [0, 0, ...mipTiles.map((_, i) => mipTiles.slice(0, i).reduce((sum, n) => sum + n, 0))];
  const heightmapHeader = Buffer.concat([
    varint(1, 4352), varint(2, 4352),
    field(12, Buffer.concat([varint(1, 128), varint(2, 128), field(4, Buffer.from(mipStarts.flatMap(uint)))])),
  ]);
  const { entries, read } = makeArchive(0, {
    [`${worldRoot}${map!.key}.scene`]: placedRoad,
    [roadMesh]: boundsMesh("asphalt.material"),
    [heightmap]: heightmapHeader,
    [`${heightmap}mips`]: Buffer.alloc(mipTiles.reduce((sum, n) => sum + n, 0) * 128 * 128 * 4),
  });
  const dir = mkdtempSync(join(tmpdir(), "evo-scene-sprint-"));
  const file = join(dir, "content.kspkg");
  writeKspkg(file, entries, read);
  const previous = process.env.AC_EVO_KSPKG;
  const venue = (routeIds: string) => evoSceneRoutes.request(`/api/replay/evo-scene/venue?trackId=${encodeURIComponent(map!.id)}&routeIds=${routeIds}`);
  try {
    process.env.AC_EVO_KSPKG = file;
    // Sprint routes alone index scenery and reach the manifest with the path and gates the scenery follows.
    const response = await venue(sprints.map(route => route.id).join(","));
    expect(response.status).toBe(200);
    const manifest = await response.json();
    expect(manifest.routes).toEqual(sprints.map(({ gates, path }) => ({ gates, path })));
    expect(manifest.meshCount).toBeGreaterThan(0);
    expect((await venue("no_such_route")).status).toBe(404);
  } finally {
    if (previous === undefined) delete process.env.AC_EVO_KSPKG;
    else process.env.AC_EVO_KSPKG = previous;
    retireWorkerArchives();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});
