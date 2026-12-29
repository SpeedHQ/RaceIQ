import { afterAll, beforeAll, expect, test } from "bun:test";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { readZip } from "@raceiq/backend-core/archive/bounded-unzip";
import { carImageOwner } from "@raceiq/shared/games/car-image-owner";
import { APP_VERSION } from "@raceiq/shared/platform/runtime/app-version";
import { ASSET_PACK_MANIFEST_FILE, type AssetPackManifest } from "@raceiq/shared/platform/runtime/asset-packs";
import { gameAssetsDir, gameCatalogDir } from "@raceiq/shared/platform/runtime/data-paths";
import { buildAssetPacks, trimPackedAssets } from "../../src/build/asset-packs";
import { STAMP_FILE } from "../../src/build/build-stamp";

const GAMES = ["ac-evo", "acc", "ams2", "f1-2025", "fm-2023", "iracing", "lmu"];

let root: string;
let manifest: AssetPackManifest;
const releaseFile = (name: string) => join(root, "release", name);
const packContent = async (gameId: string) => readZip(readFileSync(releaseFile(`${gameId}-pack.zip`)));

function filesBelow(folder: string): string[] {
  return readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name).slice(folder.length).replaceAll("\\", "/"));
}

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "raceiq-asset-packs-"));
  manifest = await buildAssetPacks(APP_VERSION, join(root, "release"));
}, 300_000);

afterAll(() => rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }));

test("a release has one pack for each game with heavy assets and none for Gran Turismo 7", () => {
  expect(manifest.packs.map((pack) => pack.gameId).sort() as string[]).toEqual(GAMES);
  expect(readdirSync(join(root, "release")).sort()).toEqual([ASSET_PACK_MANIFEST_FILE, ...GAMES.map((gameId) => `${gameId}-pack.zip`)].sort());
});

test("the Automobilista 2 pack contains every car image", async () => {
  const packed = Object.keys(await packContent("ams2")).filter((path) => path.startsWith("data/cars/"));
  const images = filesBelow(join(gameAssetsDir("ams2"), "cars")).map((file) => `data/cars${file}`);
  expect(images.length).toBeGreaterThan(0);
  expect(packed.sort()).toEqual(images.sort());
});

test("trimming removes every packed file, keeps the rest and can run twice", async () => {
  const dist = join(root, "dist");
  for (const gameId of GAMES) {
    for (const source of new Set([gameAssetsDir(gameId), gameCatalogDir(gameId)])) {
      if (existsSync(source)) cpSync(source, join(dist, "data", "games", gameId), { recursive: true });
    }
    const images = join(gameAssetsDir(gameId), "public");
    if (existsSync(images)) cpSync(images, join(dist, "public"), { recursive: true });
  }
  const routes = join(dist, "data", "games", "ac-evo", "free-roam", "eifel.time-attacks.json");
  const page = join(dist, "public", "index.html");
  writeFileSync(page, "<html></html>");
  writeFileSync(join(dist, STAMP_FILE), "stamp");
  expect(existsSync(routes)).toBe(true);

  trimPackedAssets(releaseFile(ASSET_PACK_MANIFEST_FILE), dist, APP_VERSION);
  trimPackedAssets(releaseFile(ASSET_PACK_MANIFEST_FILE), dist, APP_VERSION);

  for (const gameId of GAMES) {
    const left = Object.keys(await packContent(gameId)).filter((path) => path.startsWith("data/") && existsSync(join(dist, "data", "games", gameId, path.slice("data/".length))));
    expect(left, gameId).toEqual([]);
  }
  expect(filesBelow(join(dist, "public")).filter((path) => carImageOwner(path) !== null)).toEqual([]);
  expect(existsSync(routes)).toBe(true);
  expect(existsSync(page)).toBe(true);
  expect(JSON.parse(readFileSync(join(dist, "data", ASSET_PACK_MANIFEST_FILE), "utf8"))).toEqual(manifest);
  expect(existsSync(join(dist, STAMP_FILE))).toBe(false);
}, 300_000);

/** Runs in its own process: one process reads either bundled files or packs. */
async function trackGeometry(gameId: string, dataDir: string, env: Record<string, string>): Promise<string[]> {
  mkdirSync(dataDir, { recursive: true });
  const child = Bun.spawn(["bun", join(import.meta.dir, "../support/print-track-geometry.ts"), gameId], {
    env: { ...process.env, RACEIQ_ASSET_PACK_MANIFEST: "", ...env, DATA_DIR: dataDir },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [output, errors, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  if (code !== 0) throw new Error(`Track geometry of ${gameId} failed: ${errors}`);
  return output.split("\n").filter((line) => line.startsWith("{"));
}

for (const gameId of GAMES) {
  test(`${gameId} has the same track geometry from only its own pack as from bundled files`, async () => {
    const dataDir = join(root, "installed", gameId);
    for (const [path, content] of Object.entries(await packContent(gameId))) {
      if (path.startsWith("public/")) continue;
      const file = join(dataDir, "asset-packs", gameId, APP_VERSION, path);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, content);
    }

    const [bundled, packed] = await Promise.all([
      trackGeometry(gameId, join(root, "bundled", gameId), {}),
      trackGeometry(gameId, dataDir, { RACEIQ_ASSET_PACK_MANIFEST: releaseFile(ASSET_PACK_MANIFEST_FILE) }),
    ]);

    expect(bundled.length).toBeGreaterThan(0);
    expect(bundled.some((line) => !line.includes('"boundaries":null') || !line.includes('"outline":null'))).toBe(true);
    expect(packed).toEqual(bundled);
  }, 120_000);
}
