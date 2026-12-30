import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { evoSceneRoutes } from "../../server/evo-scene-routes";
import { getAcEvoFreeRoamRoutes } from "@raceiq/game-ac-evo-metadata/racing/free-roam/time-attacks";
import { AC_EVO_FREE_ROAM_MAPS } from "@raceiq/game-ac-evo-metadata/racing/tracks/catalogs/ac-evo";
import { retireWorkerArchives, runWorkerJobsInline } from "@raceiq/worker-pool/client";
import { sceneWorkerJobs } from "../../server/scene-worker-jobs";
import { uint, field, point, boundsMesh, makeArchive, writeKspkg } from "../support/evo-install";

beforeAll(() => runWorkerJobsInline(sceneWorkerJobs));
afterAll(() => runWorkerJobsInline(null));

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
    expect((await get("venue?trackId=a&area=0,0,1,1")).status).toBe(400);
    expect((await get("venue?trackId=a&complete=1&area=0,0,1")).status).toBe(400);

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
