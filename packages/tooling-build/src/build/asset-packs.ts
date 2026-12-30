/**
 * Per-game asset packs. `build` writes one zip per game plus their manifest; `trim` turns a finished `dist` into a
 * packed build by deleting everything the packs contain.
 *
 * Usage: bun packages/tooling-build/src/build/asset-packs.ts build <version> <outDir>
 *        bun packages/tooling-build/src/build/asset-packs.ts trim <manifest> [distDir]
 */
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { createZip, unzipBounded } from "@raceiq/backend-core/archive/bounded-unzip";
import { AC_EVO_FREE_ROAM_MAPS, getAcEvoTracks } from "@raceiq/game-ac-evo-metadata/racing/tracks/catalogs/ac-evo";
import { getAllIRacingTracks } from "@raceiq/game-iracing-metadata/racing/tracks/catalogs/iracing";
import { lmuTrackCatalog } from "@raceiq/game-lmu-metadata/catalog";
import { carImageOwner } from "@raceiq/shared/games/car-image-owner";
import { KNOWN_GAME_IDS, type GameId } from "@raceiq/shared/games/ids";
import { ASSET_PACK_MANIFEST_FILE, assetPackFileName, parseAssetPackManifest, type AssetPack, type AssetPackManifest } from "@raceiq/shared/platform/runtime/asset-packs";
import { gameAssetsDir, gameCatalogDir } from "@raceiq/shared/platform/runtime/data-paths";
import { numberedTrackSlug } from "@raceiq/shared/racing/tracks/geometry/native-svg";
import { trackGeometrySource } from "@raceiq/shared/racing/tracks/storage/meta";
import { ROOT_DIR } from "../root";
import { STAMP_FILE } from "./build-stamp";
import { optimizeClientImages } from "./optimize-client-images";

/** Files and folders below `dist/data/games/<gameId>` that only the game's pack contains. */
const PACKED_DATA: Partial<Record<GameId, readonly string[]>> = {
  "fm-2023": ["tracks"],
  "f1-2025": ["tracks"],
  acc: ["tracks"],
  "ac-evo": ["tracks", ...AC_EVO_FREE_ROAM_MAPS.map((map) => map.mapSvg)],
  iracing: ["iracing-track-maps", "track-maps"],
  lmu: ["tracks", "images"],
  ams2: ["tracks", "cars"],
};

/** Geometry a game takes from another game's track files, so its own pack is enough. */
function borrowedTracks(gameId: GameId): { source: string; slug: string }[] {
  const slugs = gameId === "lmu" ? lmuTrackCatalog.map((track) => track.commonTrackName)
    : gameId === "iracing" ? getAllIRacingTracks().map((track) => track.commonTrackName)
    : gameId === "ac-evo" ? [...getAcEvoTracks().values()].map((track) => track.commonTrackName)
    : [];
  return [...new Set(slugs)].flatMap((slug) => {
    if (!slug) return [];
    // AC Evo falls back to ACC per file, not through the segment geometry.
    const source = gameId === "ac-evo" ? (existsSync(trackSvg("ac-evo", slug)) ? null : "acc") : trackGeometrySource(slug, gameId);
    return source && source !== gameId && existsSync(trackSvg(source, slug)) ? [{ source, slug }] : [];
  });
}

function trackSvg(gameId: string, slug: string): string {
  const name = gameId === "fm-2023" ? numberedTrackSlug(gameId, slug) ?? slug : slug;
  return join(gameAssetsDir(gameId), "tracks", `${name}.track.svg`);
}

/** Copies one game's pack content into `stage`. */
function stagePack(gameId: GameId, stage: string): void {
  for (const path of PACKED_DATA[gameId] ?? []) {
    const source = [gameAssetsDir(gameId), gameCatalogDir(gameId)].map((dir) => join(dir, path)).find((candidate) => existsSync(candidate));
    if (!source) throw new Error(`${gameId} has no ${path} to pack`);
    cpSync(source, join(stage, "data", path), { recursive: true });
  }
  const publicDir = join(gameAssetsDir(gameId), "public");
  if (existsSync(publicDir)) cpSync(publicDir, join(stage, "public"), { recursive: true });
  for (const { source, slug } of borrowedTracks(gameId)) {
    const target = join(stage, "borrowed", source, "tracks", `${slug}.track.svg`);
    mkdirSync(dirname(target), { recursive: true });
    cpSync(trackSvg(source, slug), target);
  }
}

function readTree(root: string): Record<string, Uint8Array> {
  const files = readdirSync(root, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name)).sort();
  return Object.fromEntries(files.map((file) => [file.slice(root.length + 1).replaceAll("\\", "/"), readFileSync(file)]));
}

async function buildPack(gameId: GameId, outDir: string): Promise<AssetPack> {
  const stage = mkdtempSync(join(tmpdir(), `raceiq-pack-${gameId}-`));
  try {
    stagePack(gameId, stage);
    if (existsSync(join(stage, "public"))) await optimizeClientImages({ publicDir: join(stage, "public") });
    const entries = readTree(stage);
    const zip = await createZip(entries);
    const pack: AssetPack = {
      gameId,
      file: assetPackFileName(gameId),
      bytes: zip.byteLength,
      unpackedBytes: Object.values(entries).reduce((total, entry) => total + entry.byteLength, 0),
      entries: Object.keys(entries).length,
      sha256: createHash("sha256").update(zip).digest("hex"),
    };
    // The app rejects a zip that breaks these limits, so find out now.
    await unzipBounded(zip, { maxArchiveBytes: pack.bytes, maxEntries: pack.entries, maxEntryBytes: pack.unpackedBytes, maxTotalBytes: pack.unpackedBytes });
    writeFileSync(join(outDir, pack.file), zip);
    return pack;
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

/** Writes `<gameId>-pack.zip` for every game with heavy assets, and the manifest, into `outDir`. */
export async function buildAssetPacks(version: string, outDir: string): Promise<AssetPackManifest> {
  mkdirSync(outDir, { recursive: true });
  const packs: AssetPack[] = [];
  for (const gameId of KNOWN_GAME_IDS) if (PACKED_DATA[gameId]) packs.push(await buildPack(gameId, outDir));
  const content = `${JSON.stringify({ schemaVersion: 1, version, packs } satisfies AssetPackManifest, null, 2)}\n`;
  const manifest = parseAssetPackManifest(content, version);
  writeFileSync(join(outDir, ASSET_PACK_MANIFEST_FILE), content);
  return manifest;
}

/** Deletes every packed file from `distDir` and adds the manifest. Safe to run twice. */
export function trimPackedAssets(manifestFile: string, distDir: string, version: string): void {
  const content = readFileSync(manifestFile, "utf8");
  const { packs } = parseAssetPackManifest(content, version);
  const packed = new Set<string>(packs.map((pack) => pack.gameId));
  for (const { gameId } of packs) {
    for (const path of PACKED_DATA[gameId] ?? []) rmSync(join(distDir, "data", "games", gameId, path), { recursive: true, force: true });
  }
  const publicDir = join(distDir, "public");
  for (const entry of existsSync(publicDir) ? readdirSync(publicDir, { recursive: true, withFileTypes: true }) : []) {
    if (!entry.isFile()) continue;
    const file = join(entry.parentPath, entry.name);
    const owner = carImageOwner(file.slice(publicDir.length).replaceAll("\\", "/"));
    if (owner && packed.has(owner)) rmSync(file);
  }
  mkdirSync(join(distDir, "data"), { recursive: true });
  writeFileSync(join(distDir, "data", ASSET_PACK_MANIFEST_FILE), content);
  // Otherwise the next `bun run build` would keep the trimmed tree.
  rmSync(join(distDir, STAMP_FILE), { force: true });
}

if (import.meta.main) {
  const [command, first, second] = process.argv.slice(2);
  if (command === "build" && first && second) {
    const { packs } = await buildAssetPacks(first, resolve(second));
    for (const { file, bytes, entries } of packs) console.log(`${file}: ${bytes} bytes, ${entries} files`);
  } else if (command === "trim" && first) {
    const { version } = JSON.parse(readFileSync(join(ROOT_DIR, "package.json"), "utf8")) as { version: string };
    trimPackedAssets(resolve(first), resolve(second ?? "dist"), version);
    console.log(`Trimmed packed assets from ${second ?? "dist"}`);
  } else {
    throw new Error(`Usage: ${basename(import.meta.path)} build <version> <outDir> | trim <manifest> [distDir]`);
  }
}
