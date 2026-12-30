/**
 * Game packs. `build` writes one zip and one `.json` per game from a checkout of raceiq-game-packs; `trim` turns a
 * finished `dist` into a packed build, which downloads those files instead of containing them.
 *
 * Usage: bun packages/tooling-build/src/build/asset-packs.ts build --source <pack repository> --version <x.y.z> --out <dir> [--previous <dir with the last release>]
 *        bun packages/tooling-build/src/build/asset-packs.ts trim [distDir]
 */
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { readZip, unzipBounded } from "@raceiq/backend-core/archive/bounded-unzip";
import { gameImageOwner } from "@raceiq/shared/games/game-image-owner";
import { KNOWN_GAME_IDS, type GameId } from "@raceiq/shared/games/ids";
import { ASSET_PACK_MANIFEST_FILE, GamePackDescriptorSchema, gamePackArchiveName, GamePackInfoSchema, GAMES_WITH_PACKS, type GamePackInfo } from "@raceiq/shared/platform/runtime/asset-packs";
import { comparePackageVersions } from "@raceiq/shared/platform/runtime/package-release";
import { checkGameCatalog } from "@raceiq/shared/racing/catalog/check";
import { ROOT_DIR } from "../root";
import { STAMP_FILE } from "./build-stamp";
import { optimizeClientImages } from "./optimize-client-images";
import { borrowedTrackMaps, catalogView, listFiles, packCatalog, PACKED_DATA } from "./pack-contents";
import { createStableZip } from "./stable-zip";

const DESCRIPTOR_FILE = join(ROOT_DIR, "packages/shared/data/game-packs.json");

/** Copies one game's pack content into `stage`. */
function stagePack(gameId: GameId, sourceDir: string, stage: string): void {
  const copy = (from: string, to: string) => {
    mkdirSync(dirname(join(stage, to)), { recursive: true });
    cpSync(join(sourceDir, from), join(stage, to), { recursive: true });
  };
  for (const path of PACKED_DATA[gameId] ?? []) {
    if (!existsSync(join(sourceDir, gameId, path))) throw new Error(`${gameId} has no ${path} to pack`);
    copy(`${gameId}/${path}`, `data/${path}`);
  }
  if (existsSync(join(sourceDir, gameId, "public"))) copy(`${gameId}/public`, "public");
  const catalog = packCatalog(sourceDir, gameId);
  const problems = checkGameCatalog(gameId, catalogView(sourceDir, catalog));
  if (problems.length > 0) throw new Error(`The app would refuse the data of ${gameId}:\n${problems.map(({ file, reason }) => `${file}: ${reason}`).join("\n")}`);
  for (const [to, from] of [...catalog, ...borrowedTrackMaps(sourceDir, gameId)]) copy(from, to);
}

const readTree = (root: string): Record<string, Uint8Array> =>
  Object.fromEntries(listFiles(root).map((path) => [path, readFileSync(join(root, path))]));

const infoFile = (archive: string) => archive.replace(/\.zip$/, ".json");

interface PreviousPack {
  info: GamePackInfo;
  zip: Uint8Array;
}

/** The game's pack in a folder with a downloaded release; null when that release has none. */
function readPreviousPack(gameId: GameId, previousDir: string): PreviousPack | null {
  const infos = readdirSync(previousDir)
    .filter((name) => name.startsWith(`raceiq-game-${gameId}-`) && name.endsWith(".json"))
    .map((name) => GamePackInfoSchema.parse(JSON.parse(readFileSync(join(previousDir, name), "utf8"))));
  if (infos.length === 0) return null;
  if (infos.length > 1) throw new Error(`${previousDir} has more than one release of ${gameId}`);
  const info = infos[0]!;
  const zip = readFileSync(join(previousDir, gamePackArchiveName(gameId, info.packageVersion)));
  if (sha256(zip) !== info.sha256) throw new Error(`The previous pack of ${gameId} does not match its checksum`);
  return { info, zip };
}

const sha256 = (content: Uint8Array) => createHash("sha256").update(content).digest("hex");

async function hasSameContent(zip: Uint8Array, entries: Record<string, Uint8Array>): Promise<boolean> {
  const previous = await readZip(zip);
  const names = Object.keys(entries);
  return names.length === Object.keys(previous).length && names.every((name) => previous[name] && Buffer.compare(previous[name], entries[name]!) === 0);
}

/** The last release's pack when it still has the same content; null when a new zip is needed. */
async function findUnchangedPack(gameId: GameId, version: string, previousDir: string, entries: Record<string, Uint8Array>): Promise<PreviousPack | null> {
  const last = readPreviousPack(gameId, previousDir);
  if (!last) return null;
  if ((comparePackageVersions(version, last.info.packageVersion) ?? 0) <= 0) {
    throw new Error(`Version ${version} is not newer than ${last.info.packageVersion}, the last release`);
  }
  return await hasSameContent(last.zip, entries) ? last : null;
}

interface BuildOptions {
  /** Checkout of raceiq-game-packs. */
  source: string;
  version: string;
  out: string;
  /** Folder with the files of the last release. Its unchanged packs are published again as they are. */
  previous?: string;
}

async function buildPack(gameId: GameId, { source, version, out, previous }: BuildOptions): Promise<GamePackInfo> {
  const stage = mkdtempSync(join(tmpdir(), `raceiq-pack-${gameId}-`));
  try {
    stagePack(gameId, source, stage);
    if (existsSync(join(stage, "public"))) await optimizeClientImages({ publicDir: join(stage, "public") });
    const entries = readTree(stage);
    const unchanged = previous ? await findUnchangedPack(gameId, version, previous, entries) : null;
    const zip = unchanged?.zip ?? await createStableZip(entries);
    const info = GamePackInfoSchema.parse({
      gameId,
      packageVersion: version,
      contentVersion: unchanged?.info.contentVersion ?? version,
      bytes: zip.byteLength,
      unpackedBytes: Object.values(entries).reduce((total, entry) => total + entry.byteLength, 0),
      entries: Object.keys(entries).length,
      sha256: sha256(zip),
    } satisfies GamePackInfo);
    // The app rejects a zip that breaks these limits, so find out now.
    await unzipBounded(zip, { maxArchiveBytes: info.bytes, maxEntries: info.entries, maxEntryBytes: info.unpackedBytes, maxTotalBytes: info.unpackedBytes });
    const archive = join(out, gamePackArchiveName(gameId, version));
    writeFileSync(archive, zip);
    writeFileSync(infoFile(archive), `${JSON.stringify(info, null, 2)}\n`);
    return info;
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

/** Writes the zip and `.json` of every game with heavy files into `out`. */
export async function buildAssetPacks(options: BuildOptions): Promise<GamePackInfo[]> {
  mkdirSync(options.out, { recursive: true });
  const packs: GamePackInfo[] = [];
  for (const gameId of GAMES_WITH_PACKS) packs.push(await buildPack(gameId, options));
  return packs;
}

const PICTURE_OR_MAP = /\.(?:svg|png|jpe?g|webp|avif)$/i;

/** Track maps, car images and birds-eye pictures inside `distDir`. A packed build has none, but keeps the track and car data. */
export function findGameFiles(distDir: string): string[] {
  return [
    ...listFiles(join(distDir, "data", "games")).filter((path) => PICTURE_OR_MAP.test(path)).map((path) => `data/games/${path}`),
    ...listFiles(join(distDir, "public")).filter((path) => gameImageOwner(`/${path}`) !== null).map((path) => `public/${path}`),
  ];
}

/** Deletes every packed file from `distDir` and adds the descriptor, which makes the app download packs. Safe to run twice. */
export function trimPackedAssets(distDir: string): void {
  const descriptor = readFileSync(DESCRIPTOR_FILE, "utf8");
  GamePackDescriptorSchema.parse(JSON.parse(descriptor));
  for (const gameId of KNOWN_GAME_IDS) {
    for (const path of PACKED_DATA[gameId] ?? []) rmSync(join(distDir, "data", "games", gameId, path), { recursive: true, force: true });
  }
  const publicDir = join(distDir, "public");
  for (const path of listFiles(publicDir)) if (gameImageOwner(`/${path}`) !== null) rmSync(join(publicDir, path));
  const left = findGameFiles(distDir);
  if (left.length > 0) throw new Error(`These files belong in a game pack but would be in the installer:\n${left.join("\n")}`);
  mkdirSync(join(distDir, "data"), { recursive: true });
  writeFileSync(join(distDir, "data", ASSET_PACK_MANIFEST_FILE), descriptor);
  // Otherwise the next `bun run build` would keep the trimmed tree.
  rmSync(join(distDir, STAMP_FILE), { force: true });
}

const USAGE = `Usage: ${basename(import.meta.path)} build --source <pack repository> --version <x.y.z> --out <dir> [--previous <dir>] | trim [distDir]`;

if (import.meta.main) {
  const [command, ...rest] = process.argv.slice(2);
  if (command === "build") {
    const { values: { source, version, out, previous } } = parseArgs({
      args: rest,
      options: { source: { type: "string" }, version: { type: "string" }, out: { type: "string" }, previous: { type: "string" } },
    });
    if (!source || !version || !out) throw new Error(USAGE);
    for (const pack of await buildAssetPacks({ source: resolve(source), version, out: resolve(out), previous: previous && resolve(previous) })) {
      console.log(`${pack.gameId}: ${pack.bytes} bytes, ${pack.entries} files, content ${pack.contentVersion}`);
    }
  } else if (command === "trim") {
    trimPackedAssets(resolve(rest[0] ?? "dist"));
    console.log(`Trimmed game files from ${rest[0] ?? "dist"}`);
  } else {
    throw new Error(USAGE);
  }
}
