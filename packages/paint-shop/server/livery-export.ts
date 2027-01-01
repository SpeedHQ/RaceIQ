import fs from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { Effect, Semaphore } from "effect";
import { EXPORT_SHEETS, type ExportResult, type ExportSheet } from "../contracts";
import { loadInstalledCarLivery, readCarLivery, type CarLiveryLoader } from "./car-livery";
import { PaintFailure } from "./failure";
import { readImage } from "./image";
import { EXTERNAL_LIVERIES, LIVERY_FILE, listSavedCars, ownLiveryFolder, namesIn } from "./saved-cars";
import { readDesign, staleRevision } from "./store";

const SHEETS = Object.keys(EXPORT_SHEETS) as ExportSheet[];
const MAX_SHEET_BYTES = 32 * 1024 * 1024;
/** Room for the multipart headers and the two text fields beside the sheets. */
export const MAX_EXPORT_BYTES = SHEETS.length * MAX_SHEET_BYTES + 64 * 1024;
const PAINT_MASK_FILE = "EXT_Skin_D.png";
/** A black 256 px PNG. The mask says where the car's own red, green and blue paint layers cover the livery; black keeps them all off. */
const PAINT_MASK = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAQAAAAEACAIAAADTED8xAAAA1UlEQVR42u3BMQEAAADCoPVP7WULoAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACAGwEtAAGey8LtAAAAAElFTkSuQmCC", "base64");
const MIN_SIDE = 256;
const MAX_SIDE = 4096;

type LiverySheets = Record<ExportSheet, Uint8Array>;

type ExportRequest = {
  savedCarId: string;
  revision: number;
  sheets: LiverySheets;
};

const isSheetSide = (side: number) => side >= MIN_SIDE && side <= MAX_SIDE && (side & (side - 1)) === 0;

/** The four sheets' bytes; undefined unless the game can load them as one livery. */
export async function readLiverySheets(files: Record<ExportSheet, File>): Promise<LiverySheets | undefined> {
  if (SHEETS.some(sheet => files[sheet].size > MAX_SHEET_BYTES)) return;
  const read = async (sheet: ExportSheet) => new Uint8Array(await files[sheet].arrayBuffer());
  const [color, roughness, metalness, clearcoat] = await Promise.all([read("color"), read("roughness"), read("metalness"), read("clearcoat")]);
  const images = [color, roughness, metalness, clearcoat].map(readImage);
  const side = images[0]?.width;
  if (!side || !isSheetSide(side)) return;
  if (!images.every(image => image?.mediaType === "image/png" && image.width === side && image.height === side)) return;
  return { color, roughness, metalness, clearcoat };
}

/** The game's own `ExternalLiveryData`, with files named relative to the livery folder. */
function liveryJson(savedCarId: string, slots: readonly string[]): string {
  const base = {
    base_color_replacement_texture_path: EXPORT_SHEETS.color,
    roughness_replacement_texture_path: EXPORT_SHEETS.roughness,
    metalness_replacement_texture_path: EXPORT_SHEETS.metalness,
    clearcoat_replacement_texture_path: EXPORT_SHEETS.clearcoat,
  };
  return JSON.stringify({ car_guid: savedCarId, materials: slots.map(batch_name => ({ batch_name, base, splat_map_replacement_texture_path: PAINT_MASK_FILE })) });
}

const io = <T>(operation: () => Promise<T>) => Effect.tryPromise({ try: operation, catch: cause => cause });
const remove = (folder: string) => io(() => fs.rm(folder, { recursive: true, force: true }));
const move = (from: string, to: string) => io(() => fs.rename(from, to));

const folderExists = (path: string) => io(async () => {
  const found = await fs.lstat(path).catch((cause: NodeJS.ErrnoException) => {
    if (cause.code === "ENOENT") return undefined;
    throw cause;
  });
  if (found && !found.isDirectory()) throw new Error(`${path} is not a folder`);
  return !!found;
});

const WORK_FOLDER = /^\.(raceiq-[0-9a-f-]{36})\.(tmp|old)$/;

/** Undoes an export that was cut off, when RaceIQ closed between its steps. Call it only while no export runs. */
const recoverLiveries = (savedGames: string) => namesIn(savedGames).pipe(
  Effect.flatMap(names => Effect.forEach(names, name => {
    const [, folder, kind] = WORK_FOLDER.exec(name) ?? [];
    if (!folder) return Effect.void;
    const work = join(savedGames, name);
    const target = join(savedGames, EXTERNAL_LIVERIES, folder);
    return Effect.gen(function* () {
      if (kind === "tmp" || (yield* folderExists(target))) return yield* remove(work);
      yield* io(() => fs.mkdir(join(savedGames, EXTERNAL_LIVERIES), { recursive: true }));
      yield* move(work, target);
    }).pipe(Effect.ignore);
  }, { discard: true })),
);

/** Replaces RaceIQ's livery for one saved car. The work folders sit beside `ExternalLiveries`, so the game never reads a half-written one. */
function writeLivery(savedGames: string, savedCarId: string, slots: readonly string[], sheets: LiverySheets): Effect.Effect<ExportResult, PaintFailure> {
  const folder = ownLiveryFolder(savedCarId);
  const liveries = join(savedGames, EXTERNAL_LIVERIES);
  const target = join(liveries, folder);
  const staged = join(savedGames, `.${folder}.tmp`);
  const previous = join(savedGames, `.${folder}.old`);

  const stage = Effect.gen(function* () {
    yield* remove(staged);
    yield* io(() => fs.mkdir(staged));
    yield* Effect.forEach(SHEETS, sheet => io(() => fs.writeFile(join(staged, EXPORT_SHEETS[sheet]), sheets[sheet])));
    yield* io(() => fs.writeFile(join(staged, PAINT_MASK_FILE), PAINT_MASK));
    yield* io(() => fs.writeFile(join(staged, LIVERY_FILE), liveryJson(savedCarId, slots)));
  });
  const swap = Effect.gen(function* () {
    yield* io(() => fs.mkdir(liveries, { recursive: true }));
    if (yield* folderExists(target)) {
      yield* remove(previous);
      yield* move(target, previous);
    }
    yield* move(staged, target).pipe(Effect.tapError(() => Effect.ignore(move(previous, target))));
  });

  return stage.pipe(
    Effect.andThen(swap),
    Effect.andThen(Effect.ignore(remove(previous))),
    Effect.ensuring(Effect.ignore(remove(staged))),
    Effect.as({ folder }),
    Effect.mapError(cause => {
      console.error("[PaintShop] Failed to export a livery:", cause);
      return new PaintFailure({ code: "export_failed", message: "Could not write the livery. Close the game and try again." });
    }),
  );
}

/** Puts designs in the game as external liveries of the driver's saved cars. */
export function createLiveryExport(loadCarLivery: CarLiveryLoader = loadInstalledCarLivery, savedGames = join(homedir(), "Saved Games", "ACE")) {
  // Two exports for one saved car would share their work folders.
  const oneAtATime = Semaphore.makeUnsafe(1);

  return {
    savedCars: (designId: string) => oneAtATime.withPermits(1)(Effect.gen(function* () {
      yield* recoverLiveries(savedGames);
      const { design } = yield* readDesign(designId);
      return yield* listSavedCars(savedGames, yield* readCarLivery(loadCarLivery, design.carId));
    })),
    exportDesign: (designId: string, { savedCarId, revision, sheets }: ExportRequest) => oneAtATime.withPermits(1)(Effect.gen(function* () {
      yield* recoverLiveries(savedGames);
      const { design } = yield* readDesign(designId);
      if (design.revision !== revision) return yield* staleRevision(design);
      const livery = yield* readCarLivery(loadCarLivery, design.carId);
      const savedCar = (yield* listSavedCars(savedGames, livery)).find(({ id }) => id === savedCarId);
      if (!savedCar) return yield* new PaintFailure({ code: "saved_car_not_found", message: "This saved car no longer exists. Choose another one." });
      if (!savedCar.takesLivery) return yield* new PaintFailure({ code: "car_takes_no_livery", message: "This version of the car cannot show a livery. Save it without a racing design, usually called Single Colour, in the game first." });
      return yield* writeLivery(savedGames, savedCar.id, livery.slots, sheets);
    })),
  };
}
