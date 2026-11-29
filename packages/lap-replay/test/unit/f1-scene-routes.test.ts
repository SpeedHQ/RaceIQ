import { expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { f1SceneRoutes } from "../../server/f1-scene-routes";
import { sceneRoutes } from "../../server/scene-host";

const venue = (query: string) => f1SceneRoutes.request(`/api/replay/f1-scene/venue?${query}`);

test("a missing installation, missing installed layout, and invalid track selection are distinct", async () => {
  const root = mkdtempSync(join(tmpdir(), "raceiq-f1-"));
  const previous = process.env.F1_25_DIR;
  try {
    process.env.F1_25_DIR = root;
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
  } finally {
    if (previous === undefined) delete process.env.F1_25_DIR;
    else process.env.F1_25_DIR = previous;
    rmSync(root, { recursive: true, force: true });
  }
});

test("concurrent F1 and EVO stream requests retain their game's status and payload", async () => {
  const token = "12345678-1234-4123-8123-123456789abc";
  const paths = [`f1-scene/resources/${token}/mesh/0`, `evo-scene/resources/${token}/mesh/0`, "evo-scene/resources/invalid/cell/base"];
  const replies = await Promise.all(paths.map(path => sceneRoutes.request(`/api/replay/${path}`)));
  expect(replies.map(r => r.status)).toEqual([404, 404, 400]);
  expect(await Promise.all(replies.map(r => r.json()))).toEqual([
    { error: "F1 scene expired" }, { error: "EVO scene generation not found" }, { error: "Invalid EVO scene token" },
  ]);
});
