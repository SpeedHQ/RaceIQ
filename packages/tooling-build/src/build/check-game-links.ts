import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { f1Teams } from "@raceiq/frontend-pure/f1-teams";
import { acEvoCarImageModel } from "@raceiq/game-ac-evo-metadata/car-images";
import { acEvoTrackId } from "@raceiq/game-ac-evo-metadata/identity";
import { AC_EVO_FREE_ROAM_MAPS } from "@raceiq/game-ac-evo-metadata/racing/tracks/catalogs/ac-evo";
import { gameImagesPath } from "@raceiq/shared/games/game-image-owner";
import type { GameId } from "@raceiq/shared/games/ids";
import { checkGameCatalog } from "@raceiq/shared/racing/catalog/check";
import { z } from "zod";
import { trackMapName, type CatalogEntry } from "./game-catalog-lists";
import { catalogView, listFiles, packCatalog, RACELINE_SUFFIX, readCatalogEntries, SEGMENTS_SUFFIX, trackMapFile, trackSlugs } from "./pack-contents";

export interface FileProblem {
  /** Path in raceiq-game-packs. */
  path: string;
  problem: string;
  /** A gap that RaceIQ can handle, such as a car without a picture. */
  warning?: boolean;
}

/** A file that a car or track uses, and the data that says so. */
interface FileLink {
  file: string;
  from: string;
  entry: string;
  /** RaceIQ works without this file. */
  optional: boolean;
}

/** Files that are present although no car or track uses them, or missing although one does, with the reason. */
const KNOWN_GAPS_FILE = "known-gaps.json";
const KnownGapsSchema = z.record(z.string(), z.string().min(1));

const PhotoIndexSchema = z.record(z.string(), z.strictObject({
  file: z.string().regex(/^[\w.-]+$/),
  x: z.number(),
  z: z.number(),
  width: z.number().positive(),
  height: z.number().positive(),
}));

const Ams2MapsSchema = z.object({ tracks: z.array(z.object({ slug: z.string(), trackSvg: z.string() })) });

const GAMES_WITH_TRACK_MAPS: readonly GameId[] = ["acc", "ac-evo", "f1-2025", "fm-2023"];
const GAMES_WITH_BIRDS_EYE: readonly GameId[] = ["ac-evo", "f1-2025", "fm-2023", "lmu"];

/** Data files that RaceIQ or its tools read besides the car and track lists. */
const OTHER_CATALOG_FILES: Partial<Record<GameId, readonly string[]>> = {
  ams2: ["catalog-overrides.json", "catalog-source.json", "catalog-supplement-1-7.json", "tracks.csv", "geometry.json", "track-manifest.json", "TRACKS.md", "CAR-IMAGES.md"],
  "fm-2023": ["car-dimensions.csv", "car-specs.csv"],
  gt7: ["track-signatures.json", "TRACK-DATA-NOTICES.md"],
  iracing: ["car-classes.csv", "tracks/segment-offsets.json"],
  lmu: ["manifest.json"],
  raceroom: ["track-mappings.json"],
};

function readKnownGaps(source: string): Record<string, string> {
  const path = join(source, KNOWN_GAPS_FILE);
  return existsSync(path) ? KnownGapsSchema.parse(JSON.parse(readFileSync(path, "utf8"))) : {};
}

function carImage(gameId: GameId, car: CatalogEntry): string | null {
  switch (gameId) {
    case "acc": return `images/cars/acc-${car.id}.jpg`;
    case "ac-evo": return `images/cars/ac-evo-${acEvoCarImageModel(car.key ?? "")}.png`;
    case "ams2": return `images/cars/${car.id}.webp`;
    case "fm-2023": return `images/cars/${car.id}.png`;
    default: return null;
  }
}

function entryLinks(source: string, gameId: GameId, entry: CatalogEntry & { file: string }): FileLink[] {
  const link = (file: string, optional: boolean): FileLink => ({ file: `${gameId}/${file}`, from: entry.file, entry: `${entry.kind} ${entry.id} (${entry.name})`, optional });
  const links = (entry.files ?? []).map((file) => link(file, false));
  if (entry.kind === "car") {
    const image = carImage(gameId, entry);
    if (image) links.push(link(image, true));
  }
  if (entry.kind === "track") {
    const map = trackMapName(gameId, entry);
    if (map && GAMES_WITH_TRACK_MAPS.includes(gameId)) links.push(link(`maps/${map}.track.svg`, true));
    if (gameId === "iracing") links.push(link(`maps/source/${entry.id}.svg`, true), link(`maps/${entry.id}.track.svg`, true));
  }
  return links;
}

/** The parsed file, or the problem that makes it unusable. */
function readJson<Data>(source: string, path: string, schema: z.ZodType<Data>): { data: Data; problem?: undefined } | { data?: undefined; problem: FileProblem } {
  let json: unknown;
  try {
    json = JSON.parse(readFileSync(join(source, path), "utf8"));
  } catch (error) {
    return { problem: { path, problem: `is not valid JSON: ${error instanceof Error ? error.message : String(error)}` } };
  }
  const parsed = schema.safeParse(json);
  return parsed.success ? { data: parsed.data } : { problem: { path, problem: z.prettifyError(parsed.error) } };
}

/** Files that code or another list names. */
function extraLinks(source: string, gameId: GameId): FileLink[] {
  const link = (file: string, from: string, entry: string): FileLink => ({ file: `${gameId}/${file}`, from, entry, optional: false });
  if (gameId === "f1-2025") return f1Teams.map((team) => link(team.image.replace(gameImagesPath("f1-2025"), "images/"), "f1-2025/data/teams.csv", `team ${team.name}`));
  if (gameId === "ac-evo") return AC_EVO_FREE_ROAM_MAPS.flatMap((map) => [map.mapSvg, map.timeAttacks, map.sprintRaces].map((file) => link(file, "RaceIQ", `free roam map ${map.name}`)));
  if (gameId === "ams2") {
    const maps = Ams2MapsSchema.parse(JSON.parse(readFileSync(join(source, "ams2/data/geometry.json"), "utf8")));
    return maps.tracks.map((map) => link(map.trackSvg, "ams2/data/geometry.json", `track ${map.slug}`));
  }
  return [];
}

/** The photo index and the pictures beside it must describe each other. */
function checkPhotoIndex(source: string, gameId: GameId, tracks: readonly CatalogEntry[]): FileProblem[] {
  const folder = `${gameId}/images/tracks`;
  const path = `${folder}/index.json`;
  if (!existsSync(join(source, path))) return [{ path, problem: "is missing" }];
  const { data: photos, problem } = readJson(source, path, PhotoIndexSchema);
  if (problem) return [problem];
  const trackIds = new Set(tracks.map((track) => track.id));
  // Players discover this layout; the track list does not have it.
  if (gameId === "ac-evo") trackIds.add(acEvoTrackId("Nurburgring", "Touristenfahrten"));
  const listed = new Set(Object.values(photos).map((photo) => photo.file));
  return [
    ...Object.entries(photos).flatMap(([trackId, photo]) => [
      ...(trackIds.has(trackId) ? [] : [{ path, problem: `has a picture for ${trackId}, but ${gameId} has no such track` }]),
      ...(existsSync(join(source, folder, photo.file)) ? [] : [{ path, problem: `track ${trackId} names the missing picture ${photo.file}` }]),
    ]),
    ...listFiles(join(source, folder)).filter((file) => file !== "index.json" && !listed.has(file)).map((file) => ({ path: `${folder}/${file}`, problem: "is not listed in index.json" })),
    ...tracks.filter((track) => !(track.id in photos)).map((track) => ({ path, problem: `has no picture for track ${track.id} (${track.name})`, warning: true })),
  ];
}

interface GameContents {
  entries: ReturnType<typeof readCatalogEntries>;
  /** Paths in the pack repository by path in the pack. */
  catalog: Map<string, string>;
  links: FileLink[];
  known: Record<string, string>;
}

function readGameContents(source: string, gameId: GameId): GameContents {
  const entries = readCatalogEntries(source, gameId);
  return {
    entries,
    catalog: packCatalog(source, gameId),
    links: [...entries.flatMap((entry) => entryLinks(source, gameId, entry)), ...extraLinks(source, gameId)],
    known: readKnownGaps(source),
  };
}

function missingFiles(source: string, { links, known }: GameContents, removed: ReadonlySet<string>): FileProblem[] {
  return links.filter(({ file }) => !existsSync(join(source, file))).map(({ file, from, entry, optional }) => {
    const warning = !removed.has(file) && (optional || file in known);
    return { path: from, problem: `${entry} uses the missing file ${file}`, ...(warning ? { warning } : {}) };
  });
}

/** Tracks whose layout name matches no track map, corner names or guide. */
function unknownLayouts(source: string, gameId: GameId, { entries, catalog, known }: GameContents): FileProblem[] {
  const problems: FileProblem[] = [];
  const sharedFiles = new Set([...catalog.keys()].filter((path) => path.startsWith("shared/")).map((path) => path.slice(path.lastIndexOf("/") + 1, -".json".length)));
  for (const entry of entries) {
    const { slug } = entry;
    if (!slug || sharedFiles.has(slug) || GAMES_WITH_TRACK_MAPS.some((owner) => trackMapFile(source, owner, slug))) continue;
    const warning = `${gameId}/maps/${trackMapName(gameId, entry)}.track.svg` in known;
    problems.push({ path: entry.file, problem: `track ${entry.id} (${entry.name}) uses the layout name ${slug}, but no track map, corner names or guide has that name`, ...(warning ? { warning } : {}) });
  }
  return problems;
}

function unusedFiles(source: string, gameId: GameId, { entries, links, known }: GameContents): FileProblem[] {
  const problems: FileProblem[] = [];
  const used = new Set([
    ...links.map((link) => link.file),
    ...entries.map((entry) => entry.file),
    ...(OTHER_CATALOG_FILES[gameId] ?? []).map((file) => `${gameId}/data/${file}`),
    ...[...trackSlugs(source, gameId)].flatMap((slug) => [SEGMENTS_SUFFIX, RACELINE_SUFFIX].map((suffix) => `${gameId}/data/tracks/${slug}${suffix}`)),
  ]);
  for (const relative of listFiles(join(source, gameId))) {
    const path = `${gameId}/${relative}`;
    if (relative.startsWith("images/tracks/")) {
      if (!GAMES_WITH_BIRDS_EYE.includes(gameId)) problems.push({ path, problem: "is not in the folder of a game with birds-eye pictures" });
      continue;
    }
    if (used.has(path)) continue;
    problems.push({ path, problem: `is not used by any car or track of ${gameId}`, ...(path in known ? { warning: true } : {}) });
  }
  return problems;
}

/** Every link between a game's data and its files, in both directions. */
export function checkGameLinks(source: string, gameId: GameId, removed: ReadonlySet<string>): FileProblem[] {
  const dataPath = `${gameId}/data`;
  let contents: GameContents;
  try {
    contents = readGameContents(source, gameId);
  } catch (error) {
    return [{ path: dataPath, problem: `cannot be read: ${error instanceof Error ? error.message : String(error)}` }];
  }
  const { entries, catalog } = contents;
  return [
    ...checkGameCatalog(gameId, catalogView(source, catalog)).map(({ file, reason }) => ({ path: catalog.get(file) ?? `${gameId}/${file}`, problem: reason })),
    ...missingFiles(source, contents, removed),
    ...unknownLayouts(source, gameId, contents),
    ...unusedFiles(source, gameId, contents),
    ...(GAMES_WITH_BIRDS_EYE.includes(gameId) ? checkPhotoIndex(source, gameId, entries.filter((entry) => entry.kind === "track")) : []),
  ];
}

/** Shared corner names and guides must belong to a layout of at least one game. */
export function checkSharedTracks(source: string, games: readonly GameId[]): FileProblem[] {
  const slugs = new Set<string>();
  for (const gameId of games) {
    try {
      for (const slug of trackSlugs(source, gameId)) slugs.add(slug);
      for (const path of listFiles(join(source, gameId, "data/tracks"))) if (path.endsWith(SEGMENTS_SUFFIX)) slugs.add(path.slice(0, -SEGMENTS_SUFFIX.length));
    } catch {
      // checkGameLinks reports the unreadable list; without it, every layout of that game would look unused.
      return [];
    }
  }
  return listFiles(join(source, "shared")).flatMap((relative) => {
    const path = `shared/${relative}`;
    if (relative === "tracks/verified.json") return [];
    if (relative === "tracks/detect-hints.json") {
      const { data: hints, problem } = readJson(source, path, z.record(z.string(), z.unknown()));
      if (problem) return [problem];
      return Object.keys(hints).filter((slug) => !slugs.has(slug)).map((slug) => ({ path, problem: `has hints for ${slug}, but no game has a layout with that name` }));
    }
    const slug = /^tracks\/(?:meta|guides(?:\/[a-z]{2})?)\/([^/]+)\.json$/.exec(relative)?.[1];
    if (slug && slugs.has(slug)) return [];
    return [{ path, problem: slug ? `belongs to the layout ${slug}, which no game has` : "is not a corner name file or guide" }];
  });
}
