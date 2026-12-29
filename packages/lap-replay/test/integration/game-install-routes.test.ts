import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { USER_DATA_DIR } from "@raceiq/runtime-config/paths";
import { gameInstallRoutes } from "../../server/game-install-routes";

let root: string;
const request = (game: string, init?: RequestInit) => gameInstallRoutes.request(`/api/replay/game-installs/${game}`, init);
const status = async (game: string) => (await request(game)).json();
const choose = (game: string, directory: unknown) => request(game, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ directory }) });
const savedFolders = () => JSON.parse(readFileSync(join(USER_DATA_DIR, "game-installs.json"), "utf8")) as Record<string, string>;

beforeEach(() => { root = mkdtempSync(join(tmpdir(), "raceiq-installs-")); });
afterEach(async () => {
  for (const game of ["f1-2025", "acc"]) await choose(game, null);
  rmSync(root, { recursive: true, force: true });
});

test("a folder is checked for the game, kept as its real path and dropped on automatic detection", async () => {
  const folder = join(root, "F1 25");
  const tracks = join(folder, "2025_asset_groups", "environment_package", "tracks");
  mkdirSync(tracks, { recursive: true });

  for (const refused of ["relative folder", root, join(root, "missing"), 7]) {
    const response = await choose("f1-2025", refused);
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: "INVALID_DIRECTORY" });
  }
  expect((await status("f1-2025")).source).not.toBe("manual");

  const chosen = { directory: realpathSync(folder), source: "manual", detected: true };
  expect(await (await choose("f1-2025", folder)).json()).toEqual(chosen);
  expect(await status("f1-2025")).toEqual(chosen);
  expect(Object.values(savedFolders())).toEqual([chosen.directory]);

  rmSync(tracks, { recursive: true });
  expect(await status("f1-2025")).toEqual({ ...chosen, detected: false });

  expect((await (await choose("f1-2025", null)).json()).source).not.toBe("manual");
  expect(savedFolders()).toEqual({});
});

test("each game keeps its own folder and its own marker files", async () => {
  const acc = join(root, "ACC");
  mkdirSync(acc);
  expect((await choose("acc", acc)).status).toBe(400);
  writeFileSync(join(acc, "acc.exe"), "");
  expect((await choose("f1-2025", acc)).status).toBe(400);
  expect(await (await choose("acc", acc)).json()).toEqual({ directory: realpathSync(acc), source: "manual", detected: true });
  expect((await status("f1-2025")).source).not.toBe("manual");
});

test("a game without an install and an unknown game have no folder", async () => {
  for (const game of ["gt7", "no-such-game"]) {
    expect((await request(game)).status).toBe(404);
    expect((await choose(game, root)).status).toBe(404);
  }
});
