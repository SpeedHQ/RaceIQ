import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { z } from "zod";
import { GameIdSchema, type GameId } from "../../games/ids";
import { ASSET_PACKS_DIR, gameAssetsDir, IS_COMPILED, SHARED_DIR } from "./data-paths";
import { comparePackageVersions } from "./package-release";

/** Name of the descriptor inside the base install's data folder; its presence makes a build packed. */
export const ASSET_PACK_MANIFEST_FILE = "asset-packs.json";

/** The other games have no track maps or images to download. */
export const GAMES_WITH_PACKS: readonly GameId[] = ["fm-2023", "f1-2025", "acc", "ac-evo", "iracing", "lmu", "ams2"];

const PositiveInt = z.number().int().positive();
const Version = z.string().refine((version) => comparePackageVersions(version, version) !== undefined, { message: "must be major.minor.patch" });

export const GamePackDescriptorSchema = z.object({
  /** The oldest pack release this app accepts. */
  packageVersion: Version,
  /** The commit of the pack repository that development builds use. */
  sourceCommit: z.string().regex(/^[a-f0-9]{40}$/),
});

/** The `.json` beside each zip of a pack release. */
export const GamePackInfoSchema = z.object({
  gameId: GameIdSchema,
  packageVersion: Version,
  /** The last release that changed this game's content; installs are named after it. */
  contentVersion: Version,
  bytes: PositiveInt,
  unpackedBytes: PositiveInt,
  entries: PositiveInt,
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
}).refine((pack) => (comparePackageVersions(pack.contentVersion, pack.packageVersion) ?? 0) <= 0, { message: "contentVersion must not be newer than packageVersion" });

export type GamePackDescriptor = z.infer<typeof GamePackDescriptorSchema>;
export type GamePackInfo = z.infer<typeof GamePackInfoSchema>;

export const GAME_PACK_TAG_PREFIX = "game-packs-v";

export function gamePackTag(version: string): string {
  return `${GAME_PACK_TAG_PREFIX}${version}`;
}

/** The `.json` beside the zip has the same name with that extension. */
export function gamePackArchiveName(gameId: GameId, version: string): string {
  return `raceiq-game-${gameId}-${version}.zip`;
}

/** The disk reads the resolver needs. */
interface PackDisk {
  exists(path: string): boolean;
  /** Folder names directly below `path`; empty when it is missing. */
  folders(path: string): string[];
}

const realDisk: PackDisk = {
  exists: existsSync,
  folders(path) {
    try {
      return readdirSync(path, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
    } catch {
      return [];
    }
  },
};

const majorVersion = (version: string) => Number(version.split(".")[0]);

/** Versions among `folders` that an app with this descriptor can read, newest first. A newer app may have left packs of a later major version. */
export function installedPackVersions(folders: readonly string[], { packageVersion }: GamePackDescriptor): string[] {
  return folders
    .filter((name) => comparePackageVersions(name, name) !== undefined && majorVersion(name) <= majorVersion(packageVersion))
    .sort((a, b) => comparePackageVersions(b, a) ?? 0);
}

/** Results derived from one game's pack. */
export interface PackCache<Key, Value> {
  /** Returns the kept result for `key`, or loads it. */
  resolve(key: Key, load: () => Value | null): Value | null;
}

interface AssetPackResolver {
  /** Every installed version, newest first. An open page can still need a file that only the version before has. */
  gamePackRoots(gameId: string): string[];
  gamePackRoot(gameId: string): string | null;
  /** Folders with the game's `maps/` and `images/`, in the order to look: every installed version, or the one beside the app. */
  gameFileRoots(gameId: string, bundledDir?: string): string[];
  gamePackFile(gameId: string, relative: string, bundledDir?: string): string | null;
  gameTrackSvgFile(gameId: string, slug: string): string | null;
  isGamePackReady(gameId: string): boolean;
  createPackCache<Key, Value>(gameId: string): PackCache<Key, Value>;
}

/** `descriptor` null means a bundled build, whose assets all sit beside the app. */
export function createAssetPackResolver(descriptor: () => GamePackDescriptor | null, packsDir: string, disk: PackDisk = realDisk): AssetPackResolver {
  function gamePackRoots(gameId: string): string[] {
    const packs = descriptor();
    if (!packs) return [];
    const folder = join(packsDir, gameId);
    return installedPackVersions(disk.folders(folder), packs).map((version) => join(folder, version));
  }

  const gamePackRoot = (gameId: string) => gamePackRoots(gameId)[0] ?? null;

  function gameFileRoots(gameId: string, bundledDir = gameAssetsDir(gameId)): string[] {
    return descriptor() ? gamePackRoots(gameId) : [resolve(bundledDir)];
  }

  function firstExisting(roots: readonly string[], relative: string): string | null {
    return roots.map((root) => join(root, relative)).find((path) => disk.exists(path)) ?? null;
  }

  function borrowedFile(gameId: string, relative: string): string | null {
    for (const owner of GAMES_WITH_PACKS) {
      const file = owner === gameId ? null : firstExisting(gamePackRoots(owner), join("borrowed", gameId, relative));
      if (file) return file;
    }
    return null;
  }

  /** Any installed version is ready: whether a newer one exists is unknown offline. */
  function isGamePackReady(gameId: string): boolean {
    return !descriptor() || !GAMES_WITH_PACKS.some((packed) => packed === gameId) || gamePackRoot(gameId) !== null;
  }

  return {
    gamePackRoots,
    gamePackRoot,
    gameFileRoots,
    isGamePackReady,
    gamePackFile: (gameId, relative, bundledDir) => firstExisting(gameFileRoots(gameId, bundledDir), relative),
    gameTrackSvgFile(gameId, slug) {
      const relative = join("maps", `${slug}.track.svg`);
      return firstExisting(gameFileRoots(gameId), relative) ?? (descriptor() ? borrowedFile(gameId, relative) : null);
    },
    createPackCache<Key, Value>(gameId: string): PackCache<Key, Value> {
      const values = new Map<Key, Value | null>();
      let valuesRoot: string | null = null;
      return {
        resolve(key, load) {
          const root = gamePackRoot(gameId);
          if (root !== valuesRoot) {
            values.clear();
            valuesRoot = root;
          }
          const kept = values.get(key);
          if (kept !== undefined) return kept;
          const value = load();
          // Another thread can install the pack during `load`, so a result may belong to neither version.
          if (gamePackRoot(gameId) === root && (value !== null || isGamePackReady(gameId))) values.set(key, value);
          return value;
        },
      };
    },
  };
}

let loadedDescriptor: GamePackDescriptor | null | undefined;

/** The pack releases this build accepts, or null for a bundled build. Throws when the file exists but is unusable, because the install is broken. */
export function assetPackManifest(): GamePackDescriptor | null {
  if (loadedDescriptor === undefined) {
    const override = process.env.RACEIQ_ASSET_PACK_MANIFEST;
    const file = override || (IS_COMPILED ? join(SHARED_DIR, ASSET_PACK_MANIFEST_FILE) : null);
    loadedDescriptor = file && (override || existsSync(file)) ? GamePackDescriptorSchema.parse(JSON.parse(readFileSync(file, "utf8"))) : null;
  }
  return loadedDescriptor;
}

/** Heavy game files, wherever this build keeps them. Paths are null when the file is not installed. */
export const { gamePackRoots, gamePackRoot, gameFileRoots, gamePackFile, gameTrackSvgFile, isGamePackReady, createPackCache } =
  createAssetPackResolver(assetPackManifest, ASSET_PACKS_DIR);
