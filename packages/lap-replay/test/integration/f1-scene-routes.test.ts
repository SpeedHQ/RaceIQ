import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { f1SceneRoutes } from "../../server/f1-scene-routes";
import { gameInstallRoutes } from "../../server/game-install-routes";
import { sceneRoutes } from "../../server/scene-host";
import { runWorkerJobsInline } from "@raceiq/worker-pool/client";
import { sceneWorkerJobs } from "../../server/scene-worker-jobs";

beforeAll(() => runWorkerJobsInline(sceneWorkerJobs));
afterAll(() => runWorkerJobsInline(null));

const venue = (query: string) => f1SceneRoutes.request(`/api/replay/f1-scene/venue?${query}`);
const mesh = (resourceBase: string, id = 0) => f1SceneRoutes.request(`${resourceBase}/mesh/${id}`);

async function withF1Install(check: (root: string) => Promise<void>) {
  const root = mkdtempSync(join(tmpdir(), "raceiq-f1-"));
  const previous = process.env.F1_25_DIR;
  try {
    process.env.F1_25_DIR = root;
    await check(root);
  } finally {
    if (previous === undefined) delete process.env.F1_25_DIR;
    else process.env.F1_25_DIR = previous;
    rmSync(root, { recursive: true, force: true });
  }
}

test("a missing installation, missing installed layout, and invalid track selection are distinct", () => (
  withF1Install(async root => {
    expect((await venue("trackId=7")).status).toBe(503);
    const car = () => f1SceneRoutes.request("/api/replay/f1-scene/car.glb");
    expect((await car()).status).toBe(404);
    const carDir = join(root, "2025_asset_groups", "f1_2025_vehicle_package", "teams", "mclaren", "wep");
    mkdirSync(carDir, { recursive: true });
    writeFileSync(join(carDir, "mclaren.erp"), "invalid ERP");
    expect((await car()).status).toBe(422);
    mkdirSync(join(root, "2025_asset_groups", "environment_package", "tracks"), { recursive: true });
    expect((await venue("trackId=7")).status).toBe(404);
    expect((await venue("trackId=22")).status).toBe(404); // Short is not GP.
    expect((await venue("trackId=7&trackId=39")).status).toBe(400);
    expect((await venue("trackId=../wep")).status).toBe(400);
  })
));

function words(...values: number[]) {
  const buffer = Buffer.alloc(values.length * 4);
  values.forEach((value, i) => buffer.writeUInt32LE(value, i * 4));
  return buffer;
}

function installTracks(root: string) {
  const ib = "eaid://fixture/road.ib", vb = "eaid://fixture/road.vb", material = "eaid://fixture/track_a.material";
  const terrain = Buffer.concat([
    words(1, 1, 1, 1), Buffer.alloc(48), // Table counts and tile bounds.
    words(1, 0, 0, 0), words(0, 3, 0, 0), words(0), // Tile, draw, and material slot.
    Buffer.alloc(32), words(12), Buffer.alloc(8), // Stream bindings, stride, and reserved tile data.
    words(0, ib.length + 1, ib.length + vb.length + 2), Buffer.from(`${ib}\0${vb}\0${material}\0`),
  ]);
  const positions = Buffer.alloc(36);
  positions.writeFloatLE(10, 12);
  positions.writeFloatLE(10, 32);
  const resources = [
    ["eaid://fixture/road.idf", "TerrainRes", terrain],
    [ib, "GfxBufferRes", Buffer.from([0, 0, 1, 0, 2, 0])],
    [vb, "GfxBufferRes", positions],
  ] as const;
  const entries = [words(resources.length, resources.length)];
  let offset = 0;
  for (const [name, type, payload] of resources) {
    // ERP v3 resource entry with one raw fragment.
    const typeAt = 6 + name.length;
    const fragment = typeAt + 21;
    const entry = Buffer.alloc(fragment + 33 + 16);
    entry.writeUInt32LE(entry.length - 4);
    entry.writeInt16LE(name.length, 4);
    entry.write(name, 6);
    entry.write(type, typeAt);
    entry[typeAt + 20] = 1;
    entry.writeBigUInt64LE(BigInt(offset), fragment + 4);
    entry.writeBigUInt64LE(BigInt(payload.length), fragment + 12);
    entry.writeBigUInt64LE(BigInt(payload.length), fragment + 25);
    entries.push(entry);
    offset += payload.length;
  }
  const index = Buffer.concat(entries);
  const header = Buffer.alloc(48);
  header.write("ERPK");
  header.writeUInt32LE(3, 4);
  header.writeBigUInt64LE(48n, 16);
  header.writeBigUInt64LE(BigInt(index.length), 24);
  header.writeBigUInt64LE(BigInt(header.length + index.length), 32);
  const archive = Buffer.concat([header, index, ...resources.map(([, , payload]) => payload)]);
  for (const name of ["silverstone", "hungaroring", "monaco"]) {
    const dir = join(root, "2025_asset_groups", "environment_package", "tracks", name, "wep");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${name}_common.erp`), archive);
  }
}

async function resourceBase(reply: Response | Promise<Response>) {
  const response = await reply;
  expect(response.status).toBe(200);
  const directory = await response.json() as { meshCount: number; resourceBase: string };
  expect(directory.meshCount).toBe(1);
  expect(directory.resourceBase).toMatch(/^\/api\/replay\/f1-scene\/resources\//);
  return directory.resourceBase;
}

test("a game folder chosen in Settings is the one the 3D scene reads", () => (
  withF1Install(async () => {
    const chosen = mkdtempSync(join(tmpdir(), "raceiq-f1-chosen-"));
    const choose = (directory: string | null) => gameInstallRoutes.request("/api/replay/game-installs/f1-2025", {
      method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ directory }),
    });
    try {
      installTracks(chosen);
      expect((await venue("trackId=7")).status).toBe(503);
      expect((await choose(chosen)).status).toBe(200);
      await resourceBase(venue("trackId=7"));
    } finally {
      await choose(null);
      rmSync(chosen, { recursive: true, force: true });
    }
  })
));

test.each(["venue", "resource"] as const)("evicts by successful %s access rather than insertion order", access => (
  withF1Install(async root => {
    installTracks(root);
    const retained = await resourceBase(venue("trackId=7"));
    const expired = await resourceBase(venue("trackId=9"));
    if (access === "venue") expect(await resourceBase(venue("trackId=7"))).toBe(retained);
    else expect((await mesh(retained)).status).toBe(200);

    const missing = await mesh(expired, 99);
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ error: "F1 scene resource not found" });
    await resourceBase(venue("trackId=5"));

    expect((await mesh(retained)).status).toBe(200);
    const evicted = await mesh(expired);
    expect(evicted.status).toBe(404);
    expect(await evicted.json()).toEqual({ error: "F1 scene generation not found" });
  })
));

test("loading sources occupy reader slots and cannot be evicted", () => (
  withF1Install(async root => {
    installTracks(root);
    // Dispatch before any archive I/O completes.
    const silverstone = venue("trackId=7");
    const hungaroring = venue("trackId=9");
    const monaco = venue("trackId=5");
    const [, ready, busy] = await Promise.all([resourceBase(silverstone), resourceBase(hungaroring), monaco]);
    expect(busy.status).toBe(503);
    expect(await busy.json()).toEqual({ error: "F1 scene readers are busy" });

    expect(await resourceBase(venue("trackId=9"))).toBe(ready);
    const loading = venue("trackId=5");
    // Touch the ready source so it is newer than the still-loading source.
    expect((await mesh(ready)).status).toBe(200);
    const [kept, replacement] = await Promise.all([resourceBase(loading), resourceBase(venue("trackId=7"))]);
    expect((await mesh(kept)).status).toBe(200);
    expect((await mesh(replacement)).status).toBe(200);
    expect((await mesh(ready)).status).toBe(404);
  })
));

test("concurrent F1 and EVO stream requests retain their game's status and payload", async () => {
  const token = "12345678-1234-4123-8123-123456789abc";
  const paths = [`f1-scene/resources/${token}/mesh/0`, `evo-scene/resources/${token}/mesh/0`, "evo-scene/resources/invalid/cell/base"];
  const replies = await Promise.all(paths.map(path => sceneRoutes.request(`/api/replay/${path}`)));
  expect(replies.map(r => r.status)).toEqual([404, 404, 400]);
  expect(await Promise.all(replies.map(r => r.json()))).toEqual([
    { error: "F1 scene generation not found" }, { error: "EVO scene generation not found" }, { error: "Invalid EVO scene token" },
  ]);
});
