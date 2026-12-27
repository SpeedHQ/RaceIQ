import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runWorkerJobsInline } from "@raceiq/worker-pool/client";
import { lmuSceneRoutes } from "../../server/lmu-scene-routes";
import { sceneWorkerJobs } from "../../server/scene-worker-jobs";
import { collisionFixture, masFixture, quad, writeLmuLayout, type FixtureSurface } from "../support/lmu-install";

const track = "spa_2023/spawec";
const venueUrl = (id: string) => `/api/replay/lmu-scene/venue?trackId=${encodeURIComponent(id)}`;
const flat = (material: string, x: number, y = 5): FixtureSurface =>
  ({ material, triangles: quad([x, y, 10], [x, y, 20], [x + 10, y, 20], [x + 10, y, 10]) });
const surfaces: FixtureSurface[] = [
  flat("ROADA_WET", 0),
  flat("RMBLFLAT_WET", 10),
  flat("GRASSA", 20),
  { material: "ARMCOA", triangles: quad([25, 4, 10], [25, 4, 20], [25, 50, 20], [25, 50, 10]) },
];
const previousDirectory = process.env.LMU_DIR;
let root: string;

beforeAll(() => runWorkerJobsInline(sceneWorkerJobs));
afterAll(() => {
  runWorkerJobsInline(null);
  if (previousDirectory === undefined) delete process.env.LMU_DIR;
  else process.env.LMU_DIR = previousDirectory;
});
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "raceiq-lmu-"));
  process.env.LMU_DIR = root;
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function readPacket(bytes: ArrayBuffer) {
  const length = new DataView(bytes).getUint32(0, true);
  const header = JSON.parse(new TextDecoder().decode(new Uint8Array(bytes, 4, length)));
  return { header, data: bytes.slice(4 + Math.ceil(length / 4) * 4) };
}

async function openVenue(id = track) {
  const response = await lmuSceneRoutes.request(venueUrl(id));
  expect(response.status).toBe(200);
  const manifest = await response.json() as { cells: string[]; meshCount: number; roadBounds: number[]; resourceBase: string };
  const meshes = await Promise.all(Array.from({ length: manifest.meshCount }, async (_, i) => {
    const { header, data } = readPacket(await (await lmuSceneRoutes.request(`${manifest.resourceBase}/mesh/${i}`)).arrayBuffer());
    const positions = new Float32Array(data, header.positions[0], header.positions[1]);
    const Indices = header.indexBytes === 2 ? Uint16Array : Uint32Array;
    return { positions, indices: new Indices(data, header.indices[0], header.indices[1]), groups: header.groups as { material: number }[] };
  }));
  return { manifest, meshes };
}

test("a layout streams in the telemetry frame with the road facing up and barriers cut to height", async () => {
  writeLmuLayout(root, track, surfaces);
  const { manifest, meshes } = await openVenue();
  expect(manifest.cells).toContain("base");
  expect(manifest.cells.length).toBeGreaterThan(1);
  expect(manifest.roadBounds).toEqual([0, 5, -20, 20, 5, -10]);

  const base = meshes.find(({ positions }) => positions.every((value, i) => i % 3 !== 0 || value <= 20))!;
  const [a, b, c] = [...base.indices.slice(0, 3)].map(index => base.positions.subarray(index * 3, index * 3 + 3)) as [Float32Array, Float32Array, Float32Array];
  expect((b[2]! - a[2]!) * (c[0]! - a[0]!) - (b[0]! - a[0]!) * (c[2]! - a[2]!)).toBeGreaterThan(0);

  const heights = meshes.flatMap(({ positions }) => [...positions].filter((_, i) => i % 3 === 1));
  expect(Math.max(...heights)).toBeCloseTo(6.1, 1);
  const materials = new Set(meshes.flatMap(({ groups }) => groups.map(({ material }) => material)));
  const tints = await Promise.all([...materials].map(async id =>
    String(readPacket(await (await lmuSceneRoutes.request(`${manifest.resourceBase}/material/${id}`)).arrayBuffer()).header.tint)));
  expect(new Set(tints).size).toBe(4);
});

test("the newest installed version of a layout wins, compared as numbers", async () => {
  writeLmuLayout(root, track, [flat("ROADA", 0, 1)], "1.9");
  writeLmuLayout(root, track, [flat("ROADA", 0, 7)], "1.10");
  expect((await openVenue()).manifest.roadBounds[1]).toBe(7);
});

test("the older collision format decodes too", async () => {
  writeLmuLayout(root, track, masFixture({ "spawec.cbash": collisionFixture(surfaces, 1235) }));
  expect((await openVenue()).manifest.roadBounds).toEqual([0, 5, -20, 20, 5, -10]);
});

test("damaged, protected and missing layouts fail without a scene", async () => {
  const collision = collisionFixture(surfaces);
  const badIndex = Buffer.from(collision);
  badIndex.writeUInt32LE(0xffff, collision.length - 24 * 54 - 4 - 24);
  writeLmuLayout(root, "spa_2023/spawec", masFixture({ "spawec.cbash": collision.subarray(0, collision.length - 60) }));
  writeLmuLayout(root, "spa_2023/spawec_endce", masFixture({ "spawec_endce.cbash": badIndex }));
  writeLmuLayout(root, "monza_2023/monzawec", Buffer.alloc(4096, 0xce));
  writeLmuLayout(root, "fujiwec_2023/fujiwec", masFixture({ "fujiwec.cbash": collision }).subarray(0, 300));
  const statuses = async (...ids: string[]) => Promise.all(ids.map(async id => (await lmuSceneRoutes.request(venueUrl(id))).status));
  expect(await statuses("spa_2023/spawec", "spa_2023/spawec_endce")).toEqual([422, 422]);
  expect(await statuses("monza_2023/monzawec", "fujiwec_2023/fujiwec", "sebringwec_2022/sebringwec", "../../secret")).toEqual([404, 404, 404, 404]);
});

test("malformed requests are rejected and cars use the bundled model", async () => {
  writeLmuLayout(root, track, surfaces);
  const status = async (path: string) => (await lmuSceneRoutes.request(`/api/replay/lmu-scene/${path}`)).status;
  expect(await status("venue")).toBe(400);
  expect(await status("venue?trackId=a&trackId=b")).toBe(400);
  expect(await status(`venue?trackId=${"a".repeat(201)}`)).toBe(400);
  expect(await status("car.glb")).toBe(400);
  expect(await status("car.glb?carId=porsche")).toBe(204);
});

test("without an installation the venue is unavailable", async () => {
  expect((await lmuSceneRoutes.request(venueUrl(track))).status).toBe(503);
});

test("changing the installation folder retires the open scene", async () => {
  writeLmuLayout(root, track, surfaces);
  const { manifest } = await openVenue();
  const second = join(root, "second");
  mkdirSync(second);
  writeLmuLayout(second, track, [flat("ROADA", 0, 30)]);
  process.env.LMU_DIR = second;
  const reopened = await openVenue();
  expect(reopened.manifest.roadBounds[1]).toBe(30);
  expect((await lmuSceneRoutes.request(`${manifest.resourceBase}/cell/base`)).status).toBe(404);
});
