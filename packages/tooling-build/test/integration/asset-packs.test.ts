import { afterAll, beforeAll, expect, test } from "bun:test";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { readZip } from "@raceiq/backend-core/archive/bounded-unzip";
import { KNOWN_GAME_IDS, type GameId } from "@raceiq/shared/games/ids";
import { ASSET_PACK_MANIFEST_FILE, gamePackArchiveName, GAMES_WITH_PACKS, GamePackInfoSchema, type GamePackInfo } from "@raceiq/shared/platform/runtime/asset-packs";
import descriptor from "@raceiq/shared/data/game-packs.json" with { type: "json" };
import { gameAssetsDir, gameCatalogDir, SHARED_DIR } from "@raceiq/shared/platform/runtime/data-paths";
import { buildAssetPacks, findGameFiles, trimPackedAssets } from "../../src/build/asset-packs";
import { STAMP_FILE } from "../../src/build/build-stamp";

const VERSION = descriptor.packageVersion;

let root: string;
let sourceImages: string[];
const listSourceImages = () => GAMES_WITH_PACKS.flatMap((gameId) => filesBelow(join(gameAssetsDir(gameId), "images")).map((path) => `${gameId}${path}`)).sort();
const readPack = (release: string, gameId: GameId, version: string) => readFileSync(join(root, release, gamePackArchiveName(gameId, version)));
const readInfo = (release: string, gameId: GameId, version: string): GamePackInfo =>
  GamePackInfoSchema.parse(JSON.parse(readFileSync(join(root, release, gamePackArchiveName(gameId, version).replace(".zip", ".json")), "utf8")));
const packContent = async (gameId: GameId) => readZip(readPack("release", gameId, VERSION));

function filesBelow(folder: string): string[] {
  return readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name).slice(folder.length).replaceAll("\\", "/"));
}

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "raceiq-asset-packs-"));
  const source = join(root, "source");
  mkdirSync(source);
  for (const gameId of KNOWN_GAME_IDS) {
    cpSync(gameCatalogDir(gameId), join(source, gameId), { recursive: true });
    if (!existsSync(gameAssetsDir(gameId))) continue;
    for (const name of readdirSync(gameAssetsDir(gameId))) {
      const [from, to] = [join(gameAssetsDir(gameId), name), join(source, gameId, name)];
      if (name === "tracks") cpSync(from, to, { recursive: true });
      else symlinkSync(from, to);
    }
  }
  symlinkSync(SHARED_DIR, join(source, "shared"), "junction");
  sourceImages = listSourceImages();
  await buildAssetPacks({ source, version: VERSION, out: join(root, "release") });
}, 300_000);

afterAll(() => rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }));

test("building packs leaves the source pictures alone", () => {
  expect(sourceImages.some((path) => /\.(png|jpg)$/.test(path))).toBe(true);
  expect(listSourceImages()).toEqual(sourceImages);
});

test("a release has a zip and a matching description for each game with heavy files", () => {
  const archives = GAMES_WITH_PACKS.map((gameId) => gamePackArchiveName(gameId, VERSION));
  expect(readdirSync(join(root, "release")).sort()).toEqual(archives.flatMap((name) => [name, name.replace(".zip", ".json")]).sort());
  for (const gameId of GAMES_WITH_PACKS) {
    const zip = readPack("release", gameId, VERSION);
    expect(readInfo("release", gameId, VERSION)).toMatchObject({
      gameId, packageVersion: VERSION, contentVersion: VERSION, bytes: zip.byteLength, sha256: new Bun.CryptoHasher("sha256").update(zip).digest("hex"),
    });
  }
});

/** A pack repository with small files in place of the pictures and maps, which tests can change and build again. */
async function createSmallSource() {
  const source = join(root, "small-source");
  const put = (path: string, content: string) => {
    mkdirSync(dirname(join(source, path)), { recursive: true });
    rmSync(join(source, path), { force: true });
    writeFileSync(join(source, path), content);
  };
  for (const gameId of GAMES_WITH_PACKS) {
    for (const path of Object.keys(await packContent(gameId))) {
      if (path.startsWith("tracks/")) put(join(gameId, path), `${gameId} ${path}`);
    }
    put(join(gameId, "images/cars/file.txt"), `${gameId} image`);
  }
  for (const gameId of KNOWN_GAME_IDS) cpSync(gameCatalogDir(gameId), join(source, gameId), { recursive: true });
  cpSync(join(SHARED_DIR, "tracks"), join(source, "shared/tracks"), { recursive: true });
  const build = (version: string, previous?: string) =>
    buildAssetPacks({ source, version, out: join(root, version), previous: previous && join(root, previous) });
  return { source, put, build };
}

test("a new release repeats the packs of unchanged games byte for byte and rebuilds changed ones", async () => {
  const { source, put, build } = await createSmallSource();

  await build("1.0.0");
  put("lmu/tracks/new.track.svg", "<svg/>");
  await build("1.1.0", "1.0.0");
  await build("1.2.0", "1.1.0");

  for (const gameId of GAMES_WITH_PACKS) {
    const changed = gameId === "lmu";
    expect(readInfo("1.1.0", gameId, "1.1.0")).toMatchObject({ packageVersion: "1.1.0", contentVersion: changed ? "1.1.0" : "1.0.0" });
    expect(readPack("1.1.0", gameId, "1.1.0").equals(readPack("1.0.0", gameId, "1.0.0")), gameId).toBe(!changed);
    expect(readInfo("1.2.0", gameId, "1.2.0").contentVersion).toBe(changed ? "1.1.0" : "1.0.0");
    expect(readPack("1.2.0", gameId, "1.2.0").equals(readPack("1.1.0", gameId, "1.1.0")), gameId).toBe(true);
  }
  expect(Object.keys(await readZip(readPack("1.1.0", "lmu", "1.1.0")))).toContain("tracks/new.track.svg");
  await expect(build("1.2.0", "1.2.0")).rejects.toThrow("not newer");

  const facts = "shared/tracks/meta/monaco.json";
  const usesFacts = async (gameId: GameId) => facts in await readZip(readPack("1.2.0", gameId, "1.2.0"));
  put(facts, readFileSync(join(source, facts), "utf8").replace("}", "} "));
  await build("1.3.0", "1.2.0");
  const updated: GameId[] = [];
  for (const gameId of GAMES_WITH_PACKS) {
    const rebuilt = readInfo("1.3.0", gameId, "1.3.0").contentVersion === "1.3.0";
    expect(rebuilt, gameId).toBe(await usesFacts(gameId));
    if (rebuilt) updated.push(gameId);
  }
  expect(updated).toContain("f1-2025");
  expect(updated).not.toContain("acc");
}, 120_000);

test("the Automobilista 2 pack contains every car image", async () => {
  const packed = Object.keys(await packContent("ams2")).filter((path) => path.startsWith("images/cars/"));
  const images = filesBelow(join(gameAssetsDir("ams2"), "images/cars")).map((file) => `images/cars${file}`);
  expect(images.length).toBeGreaterThan(0);
  expect(packed.sort()).toEqual(images.sort());
});

test("trimming removes every track map and picture, keeps the car and track data and can run twice", async () => {
  const dist = join(root, "dist");
  for (const gameId of GAMES_WITH_PACKS) {
    cpSync(join(gameAssetsDir(gameId), "tracks"), join(dist, "data", "games", gameId, "tracks"), { recursive: true });
    cpSync(gameCatalogDir(gameId), join(dist, "data", "games", gameId), { recursive: true });
    cpSync(join(gameAssetsDir(gameId), "images"), join(dist, "public", "game-images", gameId), { recursive: true });
  }
  const routes = join(dist, "data", "games", "ac-evo", "tracks", "eifel.time-attacks.json");
  const page = join(dist, "public", "index.html");
  writeFileSync(page, "<html></html>");
  writeFileSync(join(dist, STAMP_FILE), "stamp");
  expect(existsSync(routes)).toBe(true);

  expect(findGameFiles(dist).length).toBeGreaterThan(1000);

  trimPackedAssets(dist);
  trimPackedAssets(dist);

  for (const gameId of GAMES_WITH_PACKS) {
    expect(filesBelow(join(dist, "data", "games", gameId)), gameId).toEqual(expect.arrayContaining(filesBelow(gameCatalogDir(gameId))));
  }
  expect([...filesBelow(dist)].filter((path) => /\.(?:svg|png|jpe?g|webp)$/.test(path))).toEqual([]);
  expect(existsSync(routes)).toBe(true);
  expect(existsSync(page)).toBe(true);
  expect(JSON.parse(readFileSync(join(dist, "data", ASSET_PACK_MANIFEST_FILE), "utf8"))).toEqual(descriptor);
  expect(existsSync(join(dist, STAMP_FILE))).toBe(false);
}, 300_000);

/** Runs in its own process: one process reads either bundled files or packs. */
async function trackGeometry(gameId: GameId, dataDir: string, env: Record<string, string>): Promise<string[]> {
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

for (const gameId of GAMES_WITH_PACKS) {
  test(`${gameId} has the same track geometry from only its own pack as from bundled files`, async () => {
    const dataDir = join(root, "installed", gameId);
    for (const [path, content] of Object.entries(await packContent(gameId))) {
      if (path.startsWith("public/")) continue;
      const file = join(dataDir, "asset-packs", gameId, VERSION, path);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, content);
    }

    const [bundled, packed] = await Promise.all([
      trackGeometry(gameId, join(root, "bundled", gameId), {}),
      trackGeometry(gameId, dataDir, { RACEIQ_ASSET_PACK_MANIFEST: Bun.resolveSync("@raceiq/shared/data/game-packs.json", import.meta.dir) }),
    ]);

    expect(bundled.length).toBeGreaterThan(0);
    expect(bundled.some((line) => !line.includes('"boundaries":null') || !line.includes('"outline":null'))).toBe(true);
    expect(packed).toEqual(bundled);
  }, 120_000);
}
