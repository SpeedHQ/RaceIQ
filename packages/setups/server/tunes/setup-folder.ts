import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, extname, resolve, sep } from "node:path";

import { carSetupToKnobValues } from "@raceiq/game-ac-evo/carsetup";
import { carSlugFromPresetId } from "@raceiq/game-ac-evo/carsetup";
import { parseCarSetup } from "@raceiq/game-ac-evo/carsetup-wire";
import { patchCarSetup, WRITABLE_CARSETUP_KNOBS } from "@raceiq/game-ac-evo/carsetup-writer";
import { acEvoCarImageModel } from "@raceiq/game-ac-evo-metadata/car-images";
import { getAcEvoCarByFolder, getAllAcEvoCars } from "@raceiq/game-ac-evo-metadata/racing/cars/ac-evo";
import { tryGetServerGame } from "@raceiq/game-sdk/games/registry";
import { AccSetupJsonSchema, setupFileFormat } from "@raceiq/shared/racing/setups/file-formats";
import type { AccGameId } from "../services";
import { isSetupFileNameForGame } from "@raceiq/shared/racing/setups/file-formats";
import { sanitisePathSegment } from "../tune-shared";

interface SetupFileListing { carModel: string; trackName: string; fileName: string; absolutePath: string; modifiedAt: string; }

export function listSetupFiles(gameId: AccGameId, baseDir: string): SetupFileListing[] {
  const out: SetupFileListing[] = [];
  const directories = (dir: string) => {
    try { return readdirSync(dir).filter((name) => statSync(resolve(dir, name)).isDirectory()); }
    catch { return []; }
  };
  for (const carModel of directories(baseDir)) {
    for (const trackName of directories(resolve(baseDir, carModel))) {
      const trackPath = resolve(baseDir, carModel, trackName);
      let files: string[];
      try { files = readdirSync(trackPath).filter((f) => isSetupFileNameForGame(gameId, f)); }
      catch { continue; }
      for (const fileName of files) {
        const absolutePath = resolve(trackPath, fileName);
        try { out.push({ carModel, trackName, fileName, absolutePath, modifiedAt: statSync(absolutePath).mtime.toISOString() }); }
        catch { continue; }
      }
    }
  }
  return out;
}

export function expectedSetupsDir(gameId: AccGameId): string {
  return tryGetServerGame(gameId)?.getSetupsDirCandidates?.(process.env.RACEIQ_SETUP_HOME ?? homedir())[0] ?? "";
}

export const sha256 = (bytes: Buffer): string => createHash("sha256").update(bytes).digest("hex");

export class SetupPathError extends Error {}

function assertInside(path: string, realBase: string): void {
  if (!(path + sep).startsWith(realBase + sep)) throw new SetupPathError("Resolved path escapes the Setups folder");
}

function hasContent(path: string, bytes: Buffer): boolean {
  try { return lstatSync(path).isFile() && readFileSync(path).equals(bytes); }
  catch { return false; }
}

/** Creates `name.ext`, else `name (2).ext` and so on. Never replaces a file. */
export function writeSetupExclusive(
  baseDir: string,
  dir: string,
  fileName: string,
  bytes: Buffer,
  { reuseIdentical = true }: { reuseIdentical?: boolean } = {},
): { absolutePath: string; fileName: string; placed: boolean } {
  const realBase = realpathSync(resolve(baseDir));
  const target = resolve(dir);
  let existing = target;
  while (!existsSync(existing)) existing = dirname(existing);
  assertInside(realpathSync(existing), realBase);
  mkdirSync(target, { recursive: true });
  const realDir = realpathSync(target);
  assertInside(realDir, realBase);

  const extension = extname(fileName);
  const stem = fileName.slice(0, fileName.length - extension.length);
  for (let n = 1; ; n++) {
    const candidate = n === 1 ? fileName : `${stem} (${n})${extension}`;
    const absolutePath = resolve(realDir, candidate);
    try {
      writeFileSync(absolutePath, bytes, { flag: "wx" });
      return { absolutePath, fileName: candidate, placed: true };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      if (reuseIdentical && hasContent(absolutePath, bytes)) return { absolutePath, fileName: candidate, placed: false };
    }
  }
}

export function findAcEvoCar(identity: string) {
  const needle = identity.trim();
  return getAllAcEvoCars().find((car) => car.id === needle || car.name.trim() === needle || car.model === needle);
}

/** The car a setup's preset id names, when it is a different one from `identity`. Several catalog rows can name one car. */
export function otherAcEvoCar(presetId: string | null | undefined, identity: string | null | undefined): string | null {
  const slug = carSlugFromPresetId(presetId);
  const setupCar = slug ? getAcEvoCarByFolder(slug) : undefined;
  const wanted = identity ? findAcEvoCar(identity) : undefined;
  return setupCar && wanted?.model && acEvoCarImageModel(wanted.model) !== slug ? setupCar.name : null;
}

export function otherAcEvoCarIn(setupPath: string, identity: string | null | undefined): string | null {
  try {
    return otherAcEvoCar(parseCarSetup(readFileSync(setupPath))?.presetId, identity);
  } catch {
    return null;
  }
}

/** Folder under `Car Setups/` that the game reads for a car. */
function acEvoSetupFolder(identity: string): string {
  const car = findAcEvoCar(identity);
  const named = car?.model ? getAcEvoCarByFolder(acEvoCarImageModel(car.model)) : undefined;
  return (named ?? car)?.name ?? identity;
}

type TuneExport =
  | { ok: true; bytes: Buffer; carFolder: string; fileName: string }
  | { ok: false; code: "no-source-file" }
  | { ok: false; code: "edits-not-exportable"; fields: string[] };

export function exportTuneSetup(
  tune: { gameId: string; name: string; carId: string; settings: string | null },
  useOriginal = false,
): TuneExport {
  const noSource = { ok: false, code: "no-source-file" } as const;
  if (tune.gameId !== "acc" && tune.gameId !== "ac-evo") return noSource;
  let settings: Record<string, unknown>;
  try { settings = JSON.parse(tune.settings ?? "null") ?? {}; }
  catch { return noSource; }
  const extension = setupFileFormat(tune.gameId).extension;
  const stem = sanitisePathSegment(tune.name.replace(/\.(json|carsetup)$/i, ""));
  const fileName = `${/^\.*$/.test(stem) ? "setup" : stem}${extension}`;

  if (tune.gameId === "acc") {
    const parsed = AccSetupJsonSchema.safeParse(settings);
    if (!parsed.success) return noSource;
    const carFolder = sanitisePathSegment(String(settings.carName));
    return { ok: true, bytes: Buffer.from(JSON.stringify(settings, null, 2)), carFolder, fileName };
  }

  const { carSetupBase64, ...edited } = settings;
  if (typeof carSetupBase64 !== "string") return noSource;
  const original = Buffer.from(carSetupBase64, "base64");
  const decoded = parseCarSetup(original);
  if (!decoded || decoded.raw.length === 0) return noSource;
  const carFolder = sanitisePathSegment(acEvoSetupFolder(tune.carId));
  const found = { ok: true, carFolder, fileName } as const;
  if (useOriginal) return { ...found, bytes: original };

  const knobs = carSetupToKnobValues(decoded);
  const changed = Object.entries(edited).filter(([knob, value]) => knobs[knob] !== value);
  const blocked = changed
    .filter(([knob, value]) => !WRITABLE_CARSETUP_KNOBS.includes(knob) || typeof value !== "number" || !Number.isFinite(value))
    .map(([knob]) => knob);
  if (blocked.length) return { ok: false, code: "edits-not-exportable", fields: blocked };
  try {
    return { ...found, bytes: patchCarSetup(original, changed.map(([knob, value]) => ({ knob, value: value as number }))) };
  } catch {
    return { ok: false, code: "edits-not-exportable", fields: changed.map(([knob]) => knob) };
  }
}
