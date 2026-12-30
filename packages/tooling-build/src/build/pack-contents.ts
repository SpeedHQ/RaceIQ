import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { AC_EVO_FREE_ROAM_MAPS } from "@raceiq/game-ac-evo-metadata/racing/tracks/catalogs/ac-evo";
import type { GameId } from "@raceiq/shared/games/ids";
import type { CatalogFiles } from "@raceiq/shared/racing/catalog/check";
import { GEOMETRY_FALLBACKS } from "@raceiq/shared/racing/tracks/storage/geometry-fallbacks";
import { CATALOG_LISTS, trackMapName, type CatalogEntry } from "./game-catalog-lists";

/** Files and folders of a game folder in raceiq-game-packs that go below `data/` in its zip and never into an installer. */
export const PACKED_DATA: Partial<Record<GameId, readonly string[]>> = {
  "fm-2023": ["tracks"],
  "f1-2025": ["tracks"],
  acc: ["tracks"],
  "ac-evo": ["tracks", ...AC_EVO_FREE_ROAM_MAPS.map((map) => map.mapSvg)],
  iracing: ["iracing-track-maps", "track-maps"],
  lmu: ["tracks", "images"],
  ams2: ["tracks", "cars"],
};

/** The assistant finds these layouts by their LMU name; no track list names them. */
const GUIDES_BY_NAME: Partial<Record<GameId, readonly string[]>> = {
  lmu: ["le-mans-mulsanne", "paul-ricard-1a", "paul-ricard-1a-v2"],
};

export const SEGMENTS_SUFFIX = "-segments.json";
export const RACELINE_SUFFIX = "-raceline.csv";

/** Paths of the files below `dir`, relative to it, with `/` separators and in a fixed order. */
export function listFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name).slice(dir.length + 1).replaceAll("\\", "/"))
    .sort();
}

/** Every car and track entry of a game; throws when a list cannot be read. */
export function readCatalogEntries(source: string, gameId: GameId): (CatalogEntry & { file: string })[] {
  return CATALOG_LISTS[gameId].flatMap((list) => {
    const file = `${gameId}/catalog/${list.file}`;
    return list.parse(readFileSync(join(source, file), "utf8")).map((entry) => ({ ...entry, file }));
  });
}

/** Names of the layouts whose corner names and guides a game uses. */
export function trackSlugs(source: string, gameId: GameId): Set<string> {
  return new Set([
    ...readCatalogEntries(source, gameId).flatMap(({ slug }) => slug ? [slug] : []),
    ...(GUIDES_BY_NAME[gameId] ?? []),
  ]);
}

/** The game whose corner positions `gameId` uses for a layout; mirrors `loadTrackGeometry`. */
function geometrySource(source: string, gameId: GameId, slug: string): string | null {
  return [gameId, ...(GEOMETRY_FALLBACKS[gameId] ?? [])]
    .find((candidate) => existsSync(join(source, candidate, "catalog/tracks", `${slug}${SEGMENTS_SUFFIX}`))) ?? null;
}

/** The game's track map of a layout, or null. */
export function trackMapFile(source: string, gameId: GameId, slug: string): string | null {
  const names = gameId === "fm-2023"
    ? readCatalogEntries(source, gameId).filter((entry) => entry.slug === slug).map((entry) => trackMapName(gameId, entry))
    : [slug];
  return names.map((name) => `${gameId}/tracks/${name}.track.svg`).find((path) => existsSync(join(source, path))) ?? null;
}

/**
 * Track and car data of a game's pack: path inside the zip to path in raceiq-game-packs. Includes the shared corner names
 * and guides of its layouts, and the corner positions it uses from other games.
 */
export function packCatalog(source: string, gameId: GameId): Map<string, string> {
  const files = new Map(listFiles(join(source, gameId, "catalog")).map((path) => [`catalog/${path}`, `${gameId}/catalog/${path}`]));
  const slugs = trackSlugs(source, gameId);
  for (const path of listFiles(join(source, gameId, "catalog/tracks"))) {
    if (path.endsWith(SEGMENTS_SUFFIX)) slugs.add(path.slice(0, -SEGMENTS_SUFFIX.length));
  }
  for (const slug of slugs) {
    const owner = geometrySource(source, gameId, slug);
    if (owner && owner !== gameId) files.set(`catalog/borrowed/${owner}/tracks/${slug}${SEGMENTS_SUFFIX}`, `${owner}/catalog/tracks/${slug}${SEGMENTS_SUFFIX}`);
    const raceline = `acc/catalog/tracks/${slug}${RACELINE_SUFFIX}`;
    if (gameId === "ac-evo" && !files.has(`catalog/tracks/${slug}${RACELINE_SUFFIX}`) && existsSync(join(source, raceline))) {
      files.set(`catalog/borrowed/acc/tracks/${slug}${RACELINE_SUFFIX}`, raceline);
    }
  }
  for (const path of listFiles(join(source, "shared/tracks"))) {
    const slug = /^(?:meta|guides)\/(?:.*\/)?([^/]+)\.json$/.exec(path)?.[1];
    if (slug && slugs.has(slug)) files.set(`catalog/shared/tracks/${path}`, `shared/tracks/${path}`);
  }
  return files;
}

/** Track maps a game takes from another game, so its own pack is enough: path inside the zip to path in raceiq-game-packs. */
export function borrowedTrackMaps(source: string, gameId: GameId): Map<string, string> {
  const files = new Map<string, string>();
  if (!GEOMETRY_FALLBACKS[gameId]) return files;
  for (const slug of trackSlugs(source, gameId)) {
    // AC Evo falls back to ACC per file, not through the corner positions.
    const owner = gameId === "ac-evo" ? (trackMapFile(source, gameId, slug) ? null : "acc") : geometrySource(source, gameId, slug);
    const map = owner && owner !== gameId ? trackMapFile(source, owner as GameId, slug) : null;
    if (map) files.set(`borrowed/${owner}/tracks/${slug}.track.svg`, map);
  }
  return files;
}

/** The catalogue inside a game's zip, as the app will read it. */
export function catalogView(source: string, files: ReadonlyMap<string, string>): CatalogFiles {
  return {
    read: (path) => {
      const file = files.get(`catalog/${path}`);
      return file && existsSync(join(source, file)) ? readFileSync(join(source, file), "utf8") : null;
    },
    list: (folder) => {
      const prefix = `catalog/${folder ? `${folder}/` : ""}`;
      return [...files.keys()].filter((path) => path.startsWith(prefix) && !path.slice(prefix.length).includes("/")).map((path) => path.slice(prefix.length));
    },
  };
}
