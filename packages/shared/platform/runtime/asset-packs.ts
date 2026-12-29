import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { z } from "zod";
import { GameIdSchema } from "../../games/ids";
import { APP_VERSION } from "./app-version";
import { ASSET_PACKS_DIR, gameAssetsDir, IS_COMPILED, SHARED_DIR } from "./data-paths";

/** Name of the manifest inside the base install's data folder; its presence makes a build packed. */
export const ASSET_PACK_MANIFEST_FILE = "asset-packs.json";

const PositiveInt = z.number().int().positive();
const AssetPackSchema = z.object({
  gameId: GameIdSchema,
  file: z.string(),
  bytes: PositiveInt,
  unpackedBytes: PositiveInt,
  entries: PositiveInt,
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
}).refine((pack) => pack.file === assetPackFileName(pack.gameId), { message: "file must be <gameId>-pack.zip" });

const AssetPackManifestSchema = z.object({
  schemaVersion: z.literal(1),
  version: z.string().regex(/^\d+\.\d+\.\d+$/),
  packs: z.array(AssetPackSchema).refine((packs) => new Set(packs.map((pack) => pack.gameId)).size === packs.length, { message: "one pack per game" }),
});

export type AssetPack = z.infer<typeof AssetPackSchema>;
export type AssetPackManifest = z.infer<typeof AssetPackManifestSchema>;

export function assetPackFileName(gameId: string): string {
  return `${gameId}-pack.zip`;
}

export function parseAssetPackManifest(content: string, appVersion: string = APP_VERSION): AssetPackManifest {
  const manifest = AssetPackManifestSchema.parse(JSON.parse(content));
  if (manifest.version !== appVersion) throw new Error(`Asset pack manifest is for version ${manifest.version}, not ${appVersion}`);
  return manifest;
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

function compareVersions(a: string, b: string): number {
  const other = b.split(".").map(Number);
  return a.split(".").map((part, index) => Number(part) - other[index]).find((difference) => difference !== 0) ?? 0;
}

/** Versions of one game's pack that are older than `version`, newest first. */
export function olderPackVersions(folders: readonly string[], version: string): string[] {
  return folders
    .filter((name) => /^\d+\.\d+\.\d+$/.test(name) && compareVersions(name, version) < 0)
    .sort((a, b) => compareVersions(b, a));
}

/** Results derived from one game's pack. */
export interface PackCache<Key, Value> {
  /** Returns the kept result for `key`, or loads it. */
  resolve(key: Key, load: () => Value | null): Value | null;
}

interface AssetPackResolver {
  gamePackRoot(gameId: string): string | null;
  gamePackFile(gameId: string, relative: string, bundledDir?: string): string | null;
  gameTrackSvgFile(gameId: string, slug: string): string | null;
  isGamePackReady(gameId: string): boolean;
  createPackCache<Key, Value>(gameId: string): PackCache<Key, Value>;
}

/** `manifest` null means a bundled build, whose assets all sit beside the app. */
export function createAssetPackResolver(manifest: () => AssetPackManifest | null, packsDir: string, disk: PackDisk = realDisk): AssetPackResolver {
  const currentRoots = new Map<string, string>();

  /** An installed current version never goes away while the process runs, so only that answer is kept. */
  function currentRoot(gameId: string): string | null {
    const known = currentRoots.get(gameId);
    if (known) return known;
    const packs = manifest();
    if (!packs?.packs.some((pack) => pack.gameId === gameId)) return null;
    const root = join(packsDir, gameId, packs.version);
    if (!disk.exists(root)) return null;
    currentRoots.set(gameId, root);
    return root;
  }

  function olderRoot(gameId: string): string | null {
    const packs = manifest();
    if (!packs?.packs.some((pack) => pack.gameId === gameId)) return null;
    const [newest] = olderPackVersions(disk.folders(join(packsDir, gameId)), packs.version);
    return newest ? join(packsDir, gameId, newest) : null;
  }

  function existing(path: string): string | null {
    return disk.exists(path) ? path : null;
  }

  function borrowedFile(gameId: string, relative: string, root: (owner: string) => string | null): string | null {
    for (const { gameId: owner } of manifest()?.packs ?? []) {
      const ownerRoot = owner === gameId ? null : root(owner);
      const file = ownerRoot && existing(join(ownerRoot, "borrowed", gameId, relative));
      if (file) return file;
    }
    return null;
  }

  function gamePackRoot(gameId: string): string | null {
    return currentRoot(gameId) ?? olderRoot(gameId);
  }

  function isGamePackReady(gameId: string): boolean {
    return !manifest()?.packs.some((pack) => pack.gameId === gameId) || currentRoot(gameId) !== null;
  }

  return {
    gamePackRoot,
    isGamePackReady,
    gamePackFile(gameId, relative, bundledDir = gameAssetsDir(gameId)) {
      if (!manifest()) return existing(resolve(bundledDir, relative));
      const root = gamePackRoot(gameId);
      return root && existing(join(root, "data", relative));
    },
    gameTrackSvgFile(gameId, slug) {
      const relative = join("tracks", `${slug}.track.svg`);
      if (!manifest()) return existing(resolve(gameAssetsDir(gameId), relative));
      const current = currentRoot(gameId);
      const older = current ? null : olderRoot(gameId);
      return (current && existing(join(current, "data", relative)))
        ?? borrowedFile(gameId, relative, currentRoot)
        ?? (older && existing(join(older, "data", relative)))
        ?? borrowedFile(gameId, relative, olderRoot);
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

let loadedManifest: AssetPackManifest | null | undefined;

/** The packs of this build, or null for a bundled build. Throws when the manifest exists but is unusable, because the install is broken. */
export function assetPackManifest(): AssetPackManifest | null {
  if (loadedManifest === undefined) {
    const override = process.env.RACEIQ_ASSET_PACK_MANIFEST;
    const file = override || (IS_COMPILED ? join(SHARED_DIR, ASSET_PACK_MANIFEST_FILE) : null);
    loadedManifest = file && (override || existsSync(file)) ? parseAssetPackManifest(readFileSync(file, "utf8")) : null;
  }
  return loadedManifest;
}

/** Heavy game files, wherever this build keeps them. Paths are null when the file is not installed. */
export const { gamePackRoot, gamePackFile, gameTrackSvgFile, isGamePackReady, createPackCache } =
  createAssetPackResolver(assetPackManifest, ASSET_PACKS_DIR);
