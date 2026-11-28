import { expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { f1SceneRoutes } from "../../server/f1-scene-routes";

const venue = (query: string) => f1SceneRoutes.request(`/api/replay/f1-scene/venue?${query}`);

test("a missing installation, missing installed layout, and invalid track selection are distinct", async () => {
  const root = mkdtempSync(join(tmpdir(), "raceiq-f1-"));
  const previous = process.env.F1_25_DIR;
  try {
    process.env.F1_25_DIR = root;
    expect((await venue("trackId=7")).status).toBe(503);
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
