import fs from "node:fs/promises";
import { join } from "node:path";
import { Effect } from "effect";
import { z } from "zod";
import { SavedCarSchema, type SavedCar } from "../contracts";
import type { CarLivery } from "./car-livery";

export const EXTERNAL_LIVERIES = "ExternalLiveries";
export const LIVERY_FILE = "external_livery.json";
/** The only livery folder RaceIQ may replace for a saved car. */
export const ownLiveryFolder = (savedCarId: string) => `raceiq-${savedCarId}`;

const SAVED_CAR_EXTENSION = ".carfinalstatewithconsumable";
const ForeignLiverySchema = z.object({ car_guid: z.string().toLowerCase() });

const isMissing = (cause: unknown) => cause instanceof Error && "code" in cause && (cause.code === "ENOENT" || cause.code === "ENOTDIR");

export const namesIn = (folder: string) => Effect.promise(async (): Promise<string[]> => {
  try {
    return await fs.readdir(folder);
  } catch (cause) {
    if (!isMissing(cause)) console.error("[PaintShop] Failed to list", folder, cause);
    return [];
  }
});

function savedCarId(fileName: string, model: string): string | undefined {
  const name = fileName.toLowerCase();
  const prefix = `${model.toLowerCase()}_`;
  if (!name.startsWith(prefix) || !name.endsWith(SAVED_CAR_EXTENSION)) return;
  return SavedCarSchema.shape.id.safeParse(name.slice(prefix.length, -SAVED_CAR_EXTENSION.length)).data;
}

/** Undefined when the game removes or locks the file while it is read. */
const readSavedCar = (path: string, id: string, { slots, presets }: CarLivery) => Effect.promise(async () => {
  try {
    const [bytes, { mtime }] = await Promise.all([fs.readFile(path), fs.stat(path)]);
    const text = bytes.toString("latin1").toLowerCase();
    return { id, savedAt: mtime.toISOString(), takesLivery: slots.length > 0 && presets.some(preset => text.includes(preset.toLowerCase())) };
  } catch {
    return undefined;
  }
});

/** Saved car id and folder name of a livery that RaceIQ did not make. */
const readForeignLivery = (liveries: string, folder: string) => Effect.promise(async (): Promise<[string, string][]> => {
  try {
    const json = await fs.readFile(join(liveries, folder, LIVERY_FILE), "utf8");
    const { car_guid: id } = ForeignLiverySchema.parse(JSON.parse(json.replace(/^\uFEFF/, "")));
    return folder.toLowerCase() === ownLiveryFolder(id) ? [] : [[id, folder]];
  } catch {
    return [];
  }
});

/** The driver's saved cars of one model, newest first. */
export const listSavedCars = (savedGames: string, livery: CarLivery) => Effect.gen(function* () {
  const profiles = join(savedGames, "ProfileData");
  const liveries = join(savedGames, EXTERNAL_LIVERIES);
  const folders = (yield* namesIn(profiles)).map(profile => join(profiles, profile, "OpenData", "SavedCars"));
  const files = (yield* Effect.forEach(folders, folder => namesIn(folder).pipe(Effect.map(names => names.flatMap(name => {
    const id = savedCarId(name, livery.model);
    return id ? [{ id, path: join(folder, name) }] : [];
  }))))).flat();
  const cars = yield* Effect.forEach(files, ({ id, path }) => readSavedCar(path, id, livery), { concurrency: 8 });
  const foreign = new Map((yield* Effect.forEach(yield* namesIn(liveries), folder => readForeignLivery(liveries, folder), { concurrency: 8 })).flat());
  return cars.flatMap((car): SavedCar[] => car ? [{ ...car, otherLivery: foreign.get(car.id) ?? null }] : [])
    .toSorted((a, b) => b.savedAt.localeCompare(a.savedAt));
});
