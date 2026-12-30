/**
 * Decides whether one game's car and track data is usable. The server runs this on an installed
 * pack before it uses the data, and the pack repository runs it on every change, so it reads files
 * only through `CatalogFiles`.
 */
import { z } from "zod";
import { parseCsvLine } from "../../core/csv";
import type { GameId } from "../../games/ids";
import { cornerNumbers } from "../tracks/facts";
import { validateTrackGuide } from "../tracks/guide/validate";
import { cornerKey, parseStraightKey } from "../tracks/keys";

/** Files of one game's pack. Paths start at its top folder and use `/`. */
export interface CatalogFiles {
  /** The text of a file, or null when it is missing or unreadable. */
  read(path: string): string | null;
  /** File names directly in `folder`; empty when the folder is missing. */
  list(folder: string): string[];
}

interface CatalogProblem {
  /** Path in the pack. */
  file: string;
  reason: string;
}

const Text = z.string().refine((value) => value.trim() !== "", { message: "is empty" });
const Fraction = z.number().min(0).max(1);
const PositiveNumber = z.number().positive();
const Slug = z.string().regex(/^[a-z0-9-]+$/);
const Point = z.tuple([z.number(), z.number()]);
const Bounds = { lengthM: PositiveNumber, minX: z.number(), maxX: z.number(), minZ: z.number(), maxZ: z.number() };

const uniqueIds = (rows: readonly { id: string }[]) => new Set(rows.map((row) => row.id)).size === rows.length;
const listOf = <Row extends z.ZodType<{ id: string }>>(row: Row) =>
  z.array(row).min(1).refine(uniqueIds, { message: "an id is listed twice" });

const LmuCars = z.object({
  cars: listOf(z.object({
    id: Text, name: Text, class: z.string(), series: z.array(z.string()), manufacturer: z.string(), engine: z.string(),
    thumbnail: z.string().nullable(), variants: z.array(z.object({ id: Text, name: Text })), vehicleNames: z.array(z.string()),
  })),
});
const LmuTracks = z.object({
  tracks: listOf(z.object({
    id: Text, layout: Text, name: Text, venue: z.string(), event: z.string(), location: z.string(), countryCode: z.string(),
    lengthKm: PositiveNumber, sectorFractions: z.array(Fraction).optional(), trackSvg: Text,
  })),
});
const Ams2Cars = listOf(z.object({ id: Text, name: Text, classes: z.array(z.string()), serverIds: z.array(z.number()) }));
const Ams2Tracks = listOf(z.object({
  id: Text, serverId: z.number().nullable(), layout: z.string(), telemetryName: z.string().nullable(), name: Text, variant: z.string(),
  nativeLengthM: PositiveNumber.nullable(), lengthM: PositiveNumber.nullable(), geometryLayout: z.string().nullable(),
  commonTrackName: Slug.nullable(), gridSize: z.number().nullable(),
}));
const Ams2Geometry = z.object({
  schemaVersion: z.literal(1),
  tracks: z.array(z.object({ layout: Text, trackSvg: z.string().regex(/^maps\/[a-z0-9-]+\.track\.svg$/), lengthM: PositiveNumber })).min(1),
});
const Gt7Cars = z.object({ cars: listOf(z.object({ id: Text, name: Text })) });
const Gt7Tracks = z.object({ tracks: listOf(z.object({ id: Text, name: Text })) });
const Gt7Signatures = z.object({
  signatures: listOf(z.object({
    id: Text, name: Text, ...Bounds, path: z.array(Point).min(1).optional(), reverseId: z.string().nullable(), reverseName: z.string().nullable(),
  })),
});
const Names = z.record(z.string(), Text).refine((names) => Object.keys(names).length > 0, { message: "has no entries" });
const RaceRoomCatalog = z.object({
  cars: Names,
  tracks: Names,
  classes: Names,
  carClasses: Names,
  carDetails: z.record(z.string(), z.object({ manufacturer: z.string() })),
  trackDetails: z.record(z.string(), z.object({
    circuitId: Text, circuitName: Text, variant: z.string(), commonTrackName: Slug.nullable(), maxVehicles: z.number(),
  })),
}).superRefine((catalog, context) => {
  const missing = Object.keys(catalog.cars).find((id) => !catalog.carDetails[id])
    ?? Object.keys(catalog.tracks).find((id) => !catalog.trackDetails[id]);
  if (missing) context.addIssue({ code: "custom", message: `${missing} has no details` });
});
const SegmentOffsets = z.record(z.string().regex(/^\d+$/), z.number());

const TrackFactsFile = z.object({
  slug: Slug, track: Text, layout: Text, layoutName: Text, name: Text,
  corners: z.array(z.object({
    number: z.number().int().positive(), covers: z.array(z.number().int().positive()).optional(), name: z.string(),
    direction: z.enum(["left", "right"]).optional(), group: z.string().optional(),
  })),
  straights: z.array(z.object({ after: z.number().int().nonnegative(), name: z.string(), group: z.string().optional() })).optional(),
  skippedTurns: z.array(z.number().int().positive()).optional(),
});
const TrackGeometryFile = z.object({
  override: z.boolean().optional(),
  sectors: z.object({ s1End: Fraction, s2End: Fraction }).refine(({ s1End, s2End }) => s1End < s2End, { message: "s1End must be before s2End" }).optional(),
  segments: z.array(z.object({ key: z.string().regex(/^(?:t\d+(?:-\d+)*|s\d+)$/), startFrac: Fraction, endFrac: Fraction })),
});

interface CsvRule {
  hasHeader: boolean;
  /** Column positions; the id column is always the first. */
  text: readonly number[];
  numbers?: readonly number[];
}

/** Paths below `data/`. */
const CSV_FILES: Partial<Record<GameId, Record<string, CsvRule>>> = {
  "fm-2023": {
    "cars.csv": { hasHeader: false, text: [2], numbers: [1] },
    "tracks.csv": { hasHeader: true, text: [1, 4], numbers: [5] },
    "car-specs.csv": { hasHeader: true, text: [7], numbers: [1, 4] },
    "car-dimensions.csv": { hasHeader: true, text: [], numbers: [2, 4, 6, 7] },
  },
  "f1-2025": {
    "teams.csv": { hasHeader: false, text: [1] },
    "drivers.csv": { hasHeader: false, text: [1] },
    "tracks.csv": { hasHeader: true, text: [1], numbers: [5] },
  },
  acc: {
    "cars.csv": { hasHeader: true, text: [1, 2, 3] },
    "tracks.csv": { hasHeader: true, text: [1] },
  },
  "ac-evo": {
    "cars.csv": { hasHeader: true, text: [1, 2, 3] },
    "tracks.csv": { hasHeader: true, text: [1] },
  },
  iracing: {
    "cars.csv": { hasHeader: true, text: [1, 2, 3, 4, 5], numbers: [6, 7] },
    "car-classes.csv": { hasHeader: true, text: [1, 2], numbers: [3] },
    "tracks.csv": { hasHeader: true, text: [1], numbers: [5] },
  },
};

/** Paths below `data/`. */
const JSON_FILES: Partial<Record<GameId, Record<string, z.ZodType>>> = {
  lmu: { "cars.json": LmuCars, "tracks.json": LmuTracks },
  ams2: { "cars.json": Ams2Cars, "tracks.json": Ams2Tracks, "geometry.json": Ams2Geometry },
  gt7: { "cars.json": Gt7Cars, "tracks.json": Gt7Tracks, "track-signatures.json": Gt7Signatures },
  raceroom: { "catalog.json": RaceRoomCatalog },
  iracing: { "tracks/segment-offsets.json": SegmentOffsets },
};

const FACTS_FOLDER = "shared/tracks/meta";
const GUIDES_FOLDER = "shared/tracks/guides";
const SEGMENTS_FILE = /^([a-z0-9-]+)-segments\.json$/;
/** Every game whose track files another game's pack may carry. */
const LENDING_GAMES = ["acc", "ac-evo", "f1-2025", "fm-2023"] as const;

function csvProblem(text: string, { hasHeader, text: textColumns, numbers = [] }: CsvRule): string | null {
  const ids = new Set<string>();
  const lines = text.split(/\r?\n/);
  for (let index = hasHeader ? 1 : 0; index < lines.length; index++) {
    if (!lines[index].trim()) continue;
    const fields = parseCsvLine(lines[index]);
    const at = `line ${index + 1}`;
    const id = fields[0].trim();
    if (!/^\d+$/.test(id)) return `${at} has no number as id`;
    if (ids.has(id)) return `${at} repeats id ${id}`;
    ids.add(id);
    if (textColumns.some((column) => !fields[column]?.trim())) return `${at} is missing a value`;
    if (numbers.some((column) => !Number.isFinite(Number.parseFloat(fields[column] ?? "")))) return `${at} is missing a number`;
  }
  return ids.size > 0 ? null : "has no rows";
}

function message(error: unknown): string {
  if (!(error instanceof z.ZodError)) return error instanceof Error ? error.message : String(error);
  const [issue] = error.issues;
  return issue.path.length > 0 ? `${issue.path.join(".")}: ${issue.message}` : issue.message;
}

interface CatalogCheck {
  files: CatalogFiles;
  problems: CatalogProblem[];
}

function parseFile<Result>({ files, problems }: CatalogCheck, file: string, parse: (text: string) => Result): Result | null {
  const text = files.read(file);
  if (text === null) {
    problems.push({ file, reason: "is missing or cannot be read" });
    return null;
  }
  try {
    return parse(text);
  } catch (error) {
    problems.push({ file, reason: message(error) });
    return null;
  }
}

/** Returns the corner keys of each readable layout, by slug. */
function checkTrackFacts(check: CatalogCheck): Map<string, Set<string>> {
  const cornerKeys = new Map<string, Set<string>>();
  for (const name of check.files.list(FACTS_FOLDER)) {
    const slug = name.replace(/\.json$/, "");
    const file = `${FACTS_FOLDER}/${name}`;
    const facts = parseFile(check, file, (text) => TrackFactsFile.parse(JSON.parse(text)));
    if (!facts) continue;
    if (facts.slug !== slug) check.problems.push({ file, reason: `slug ${facts.slug} does not match the file name` });
    cornerKeys.set(slug, new Set(facts.corners.map((corner) => cornerKey(cornerNumbers(corner)))));
  }
  return cornerKeys;
}

function checkTrackGeometry(check: CatalogCheck, folder: string, cornerKeys: ReadonlyMap<string, ReadonlySet<string>>): void {
  const { files, problems } = check;
  for (const name of files.list(folder)) {
    const slug = SEGMENTS_FILE.exec(name)?.[1];
    if (!slug) continue;
    const file = `${folder}/${name}`;
    const geometry = parseFile(check, file, (text) => TrackGeometryFile.parse(JSON.parse(text)));
    const corners = cornerKeys.get(slug);
    if (!files.list(FACTS_FOLDER).includes(`${slug}.json`)) problems.push({ file, reason: `${FACTS_FOLDER}/${slug}.json is missing` });
    const unknown = corners && geometry?.segments.find(({ key }) => parseStraightKey(key) === null && !corners.has(key));
    if (unknown) problems.push({ file, reason: `${unknown.key} is not a corner in ${FACTS_FOLDER}/${slug}.json` });
  }
}

/** Everything wrong with a game's car and track data; empty when RaceIQ can use it. */
export function checkGameCatalog(gameId: GameId, files: CatalogFiles): CatalogProblem[] {
  const check: CatalogCheck = { files, problems: [] };
  for (const [file, rule] of Object.entries(CSV_FILES[gameId] ?? {})) {
    parseFile(check, `data/${file}`, (text) => {
      const reason = csvProblem(text, rule);
      if (reason) throw new Error(reason);
    });
  }
  for (const [file, schema] of Object.entries(JSON_FILES[gameId] ?? {})) parseFile(check, `data/${file}`, (text) => schema.parse(JSON.parse(text)));

  const cornerKeys = checkTrackFacts(check);
  for (const name of files.list(GUIDES_FOLDER)) {
    parseFile(check, `${GUIDES_FOLDER}/${name}`, (text) => validateTrackGuide(JSON.parse(text), name.replace(/\.json$/, "")));
  }
  for (const folder of ["data/tracks", ...LENDING_GAMES.map((game) => `borrowed/${game}/data/tracks`)]) checkTrackGeometry(check, folder, cornerKeys);
  return check.problems;
}
