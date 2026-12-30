import { acEvoTrackId } from "@raceiq/game-ac-evo-metadata/identity";
import { lmuCommonTrackName } from "@raceiq/game-lmu-metadata/common-track-name";
import { parseCsvLine } from "@raceiq/shared/core/csv";
import { gameImagesPath } from "@raceiq/shared/games/game-image-owner";
import type { GameId } from "@raceiq/shared/games/ids";
import { z } from "zod";

export interface CatalogEntry {
  kind: "car" | "track" | "driver" | "team";
  /** Permanent: laps and settings are stored with it. */
  id: string;
  name: string;
  /** The game's own name for it, which proves that a renamed entry is still the same one. */
  key?: string;
  /** Name of the track files of this layout. */
  slug?: string;
  /** Files of the game folder that the entry names. */
  files?: string[];
}

interface CatalogList {
  /** Path below `<gameId>/catalog`. */
  file: string;
  parse(content: string): CatalogEntry[];
}

type Row = Record<string, string>;

function parseCsv(content: string, columns?: readonly string[]): Row[] {
  const lines = content.split(/\r?\n/).filter((line) => line.trim()).map(parseCsvLine);
  const names = columns ?? lines.shift() ?? [];
  return lines.map((fields) => Object.fromEntries(names.map((name, index) => [name.trim(), fields[index]?.trim() ?? ""])));
}

const csvList = (file: string, toEntry: (row: Row) => CatalogEntry, columns?: readonly string[]): CatalogList =>
  ({ file, parse: (content) => parseCsv(content, columns).map(toEntry) });

const jsonList = <T>(file: string, schema: z.ZodType<T>, toEntries: (value: T) => CatalogEntry[]): CatalogList =>
  ({ file, parse: (content) => toEntries(schema.parse(JSON.parse(content))) });

const layoutName = (row: Row) => [row.name, row.variant].filter(Boolean).join(" ");
const kunosCars = csvList("cars.csv", (row) => ({ kind: "car", id: row.id!, name: row.name!, key: row.model }));

const Ams2CarsSchema = z.array(z.object({ id: z.string(), name: z.string(), serverIds: z.array(z.number()) }));
const Ams2TracksSchema = z.array(z.object({ id: z.string(), name: z.string(), layout: z.string(), commonTrackName: z.string().nullable() }));
const Gt7CarsSchema = z.object({ cars: z.array(z.object({ id: z.string(), name: z.string() })) });
const Gt7TracksSchema = z.object({ tracks: z.array(z.object({ id: z.string(), name: z.string(), slug: z.string() })) });
const LmuCarsSchema = z.object({ cars: z.array(z.object({ id: z.string(), name: z.string(), thumbnail: z.string().nullable() })) });
const LmuTracksSchema = z.object({ tracks: z.array(z.object({ id: z.string(), name: z.string(), trackSvg: z.string() })) });
const RaceRoomCarsSchema = z.object({ cars: z.record(z.string(), z.string()) });

export const CATALOG_LISTS: Record<GameId, readonly CatalogList[]> = {
  acc: [
    kunosCars,
    csvList("tracks.csv", (row) => ({ kind: "track", id: row.id!, name: layoutName(row), key: row.commonTrackName, slug: row.commonTrackName })),
  ],
  "ac-evo": [
    kunosCars,
    // Laps are stored with an ID made of both names, so a rename would be a new track.
    csvList("tracks.csv", (row) => ({ kind: "track", id: acEvoTrackId(row.name!, row.variant!), name: layoutName(row), slug: row.commonTrackName })),
  ],
  ams2: [
    jsonList("cars.json", Ams2CarsSchema, (cars) => cars.map(({ id, name, serverIds }) => ({ kind: "car", id, name, key: serverIds.join(",") }))),
    jsonList("tracks.json", Ams2TracksSchema, (tracks) => tracks.map(({ id, name, layout, commonTrackName }) => ({ kind: "track", id, name, key: layout, slug: commonTrackName ?? "" }))),
  ],
  "f1-2025": [
    csvList("teams.csv", (row) => ({ kind: "team", id: row.id!, name: row.name! }), ["id", "name"]),
    csvList("drivers.csv", (row) => ({ kind: "driver", id: row.id!, name: row.name! }), ["id", "name"]),
    csvList("tracks.csv", (row) => ({ kind: "track", id: row.ordinal!, name: layoutName(row), key: row.commonTrackName, slug: row.commonTrackName })),
  ],
  "fm-2023": [
    csvList("cars.csv", (row) => ({ kind: "car", id: row.ordinal!, name: `${row.year} ${row.make} ${row.model}` }), ["ordinal", "year", "make", "model"]),
    csvList("tracks.csv", (row) => ({ kind: "track", id: row.ordinal!, name: layoutName(row), key: row.commonTrackName, slug: row.commonTrackName })),
  ],
  gt7: [
    jsonList("cars.json", Gt7CarsSchema, ({ cars }) => cars.map(({ id, name }) => ({ kind: "car", id, name }))),
    jsonList("tracks.json", Gt7TracksSchema, ({ tracks }) => tracks.map(({ id, name, slug }) => ({ kind: "track", id, name, key: slug }))),
  ],
  iracing: [
    csvList("cars.csv", (row) => ({ kind: "car", id: row.ordinal!, name: row.name!, key: row.path, files: row.imageUrl ? [row.imageUrl.replace(gameImagesPath("iracing"), "images/")] : [] })),
    csvList("tracks.csv", (row) => ({ kind: "track", id: row.ordinal!, name: layoutName(row), key: row.path, slug: row.commonTrackName })),
  ],
  lmu: [
    jsonList("cars.json", LmuCarsSchema, ({ cars }) => cars.map(({ id, name, thumbnail }) => ({ kind: "car", id, name, key: id, files: thumbnail ? [thumbnail] : [] }))),
    jsonList("tracks.json", LmuTracksSchema, ({ tracks }) => tracks.map(({ id, name, trackSvg }) => ({ kind: "track", id, name, key: id, slug: lmuCommonTrackName(id), files: [trackSvg] }))),
  ],
  raceroom: [
    jsonList("catalog.json", RaceRoomCarsSchema, ({ cars }) => Object.entries(cars).map(([id, name]) => ({ kind: "car", id, name }))),
    csvList("tracks.csv", (row) => ({ kind: "track", id: row.id!, name: layoutName(row), slug: row.commonTrackName })),
  ],
};

/** File name (without extension) of an entry's track map in games that name it after the layout. */
export function trackMapName(gameId: GameId, { id, slug }: CatalogEntry): string | undefined {
  if (!slug) return undefined;
  // Several Forza layouts share one slug.
  return gameId === "fm-2023" ? `${slug}-${id}` : slug;
}
