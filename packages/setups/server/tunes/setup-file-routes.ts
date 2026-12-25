import { zValidator } from "@hono/zod-validator";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { Hono } from "hono";
import { basename, resolve, sep } from "node:path";
import { z } from "zod";
import { IdParamSchema } from "@raceiq/shared/platform/http/route-schemas";

import { getAllAccCars } from "@raceiq/game-acc-metadata/racing/cars/acc"
import { getAccSetupFolderKeys, getAccTrackBySetupFolder, getAccTracks } from "@raceiq/game-acc-metadata/racing/tracks/catalogs/acc"
import { getAllAcEvoCars } from "@raceiq/game-ac-evo-metadata/racing/cars/ac-evo"
import { getAcEvoSetupFolder, getAcEvoSetupFolderAliases, getAcEvoSetupFolderKeys, getAcEvoTrackBySetupFolder, getAcEvoTracks } from "@raceiq/game-ac-evo-metadata/racing/tracks/catalogs/ac-evo"
import { AccSetupJsonSchema, setupFileFormat, setupFileRejectReason } from "@raceiq/shared/racing/setups/file-formats";
import { getTuneById, insertTune } from "@raceiq/db/tune-queries";
import { carSetupToKnobValues, carSlugFromPresetId, formatCarSetup, readCarSetupFile, summarizeCarSetup } from "@raceiq/game-ac-evo/carsetup";
import { annotateAcEvoSections } from "@raceiq/shared/racing/setups/ac-evo-content";
import { parseCarSetup } from "@raceiq/game-ac-evo/carsetup-wire";
import type { SetupsServerServices } from "../services";
import { getAcEvoCarRanges } from "@raceiq/game-sdk/setups/rules/catalog";
import { parseTuneRow, sanitisePathSegment } from "../tune-shared";
import { expectedSetupsDir, exportTuneSetup, listSetupFiles, SetupPathError, writeSetupExclusive } from "./setup-folder";

const ImportFileSchema = z.object({
  gameId: z.enum(["acc", "ac-evo"]), filePath: z.string().min(1).optional(), name: z.string().optional(),
  fileName: z.string().min(1).optional(), contentBase64: z.string().min(1).optional(),
  author: z.string().optional(), carId: z.string().min(1),
  trackId: z.string().min(1).nullable().optional(), category: z.string().optional().default("circuit"),
}).superRefine((body, ctx) => {
  if ((body.filePath != null) === (body.contentBase64 != null)) {
    ctx.addIssue({ code: "custom", message: "Provide exactly one of filePath or contentBase64" });
  }
  if (body.contentBase64 != null && (body.gameId !== "ac-evo" || !body.fileName)) {
    ctx.addIssue({ code: "custom", message: "Uploaded setups require AC Evo and a .carsetup file name" });
  }
});

const PlaceSetupSchema = z.object({
  gameId: z.enum(["acc", "ac-evo"]), carName: z.string().min(1).max(120), trackName: z.string().min(1).max(120),
  fileName: z.string().min(1).max(160).optional(), content: z.union([z.string(), z.record(z.string(), z.unknown())]).optional(),
  contentBase64: z.string().min(1).optional(), sourcePath: z.string().min(1).optional(),
}).superRefine((b, ctx) => {
  if ([b.content, b.contentBase64, b.sourcePath].filter((value) => value != null).length !== 1) {
    ctx.addIssue({ code: "custom", message: "Provide exactly one of content, contentBase64 or sourcePath" }); return;
  }
  if (b.sourcePath == null && b.fileName == null) {
    ctx.addIssue({ code: "custom", path: ["fileName"], message: "fileName is required" }); return;
  }
  const fmt = setupFileFormat(b.gameId);
  const wantBinary = fmt.payload === "binary";
  if (b.sourcePath == null && wantBinary && b.contentBase64 == null) ctx.addIssue({ code: "custom", path: ["contentBase64"], message: `${fmt.gameLabel} setups must be sent as a base64 ${fmt.extension} (contentBase64)` });
  if (b.sourcePath == null && !wantBinary && b.content == null) ctx.addIssue({ code: "custom", path: ["content"], message: `${fmt.gameLabel} setups must be sent as JSON (content)` });
  if (!wantBinary && b.content != null) {
    let parsed: unknown = b.content;
    if (typeof parsed === "string") {
      try { parsed = JSON.parse(parsed); }
      catch (err: any) { ctx.addIssue({ code: "custom", path: ["content"], message: `Invalid setup JSON: ${err.message}` }); return; }
    }
    if (!AccSetupJsonSchema.safeParse(parsed).success) ctx.addIssue({ code: "custom", path: ["content"], message: "That JSON isn't a saved setup — it needs a carName and basicSetup" });
  }
  if (b.fileName == null) return;
  const hasExt = /\.[^.]+$/.test(b.fileName);
  const matchesGame = b.fileName.toLowerCase().endsWith(fmt.extension);
  if (hasExt && !matchesGame) {
    ctx.addIssue({ code: "custom", path: ["fileName"], message: setupFileRejectReason(b.gameId, b.fileName) ?? "Unsupported setup file" });
  }
});

const SETUP_EXT = /\.(json|carsetup)$/i;

function isBadSegment(segment: string): boolean {
  return !segment || segment === "." || segment === "..";
}

async function readSourceSetup(resolveGuardedSetupFile: SetupsServerServices["resolveGuardedSetupFile"], { gameId, sourcePath }: z.infer<typeof PlaceSetupSchema>) {
  if (sourcePath == null) return { ok: true as const, bytes: null, name: "" };
  const guarded = await resolveGuardedSetupFile(gameId, sourcePath);
  if (!guarded.ok) return { ok: false as const, error: guarded.error, status: guarded.status };
  const reject = setupFileRejectReason(gameId, guarded.realPath);
  if (reject) return { ok: false as const, error: reject, status: 400 as const };
  return { ok: true as const, bytes: readFileSync(guarded.realPath), name: basename(guarded.realPath) };
}

function placementTarget(body: z.infer<typeof PlaceSetupSchema>, sourceName: string): { car: string; track: string; file: string } | null {
  const car = sanitisePathSegment(body.carName);
  const track = sanitisePathSegment(body.trackName);
  let file = sanitisePathSegment(body.fileName ?? sourceName);
  if (!SETUP_EXT.test(file)) file += setupFileFormat(body.gameId).extension;
  if (isBadSegment(car) || isBadSegment(track) || isBadSegment(file.replace(SETUP_EXT, ""))) return null;
  return { car, track, file };
}

type BuiltSetup = { ok: true; bytes: Buffer; file: string } | { ok: false; error: string };

function carSetupBytes(contentBase64: string, file: string): BuiltSetup {
  const bytes = Buffer.from(contentBase64, "base64");
  if (bytes.length === 0) return { ok: false, error: "Empty .carsetup file" };
  const decoded = parseCarSetup(bytes);
  if (!decoded || decoded.raw.length === 0) return { ok: false, error: "Couldn't decode that .carsetup file" };
  return { ok: true, bytes, file: /\.carsetup$/i.test(file) ? file : `${file.replace(SETUP_EXT, "")}.carsetup` };
}

function jsonSetupBytes(content: z.infer<typeof PlaceSetupSchema>["content"], file: string): BuiltSetup {
  let json: unknown;
  try { json = typeof content === "string" ? JSON.parse(content) : content; }
  catch (err: any) { return { ok: false, error: `Invalid setup JSON: ${err.message}` }; }
  if (!AccSetupJsonSchema.safeParse(json).success) return { ok: false, error: "That JSON isn't a saved setup — it needs a carName and basicSetup" };
  if (/\.carsetup$/i.test(file)) return { ok: false, error: "A .carsetup must be sent as contentBase64, not JSON" };
  return { ok: true, bytes: Buffer.from(JSON.stringify(json, null, 2)), file };
}

function buildSetupBytes(body: z.infer<typeof PlaceSetupSchema>, source: Buffer | null, file: string): BuiltSetup {
  if (source) return { ok: true, bytes: source, file };
  return body.contentBase64 != null ? carSetupBytes(body.contentBase64, file) : jsonSetupBytes(body.content, file);
}

function tryWriteSetup(baseDir: string, car: string, track: string, file: string, bytes: Buffer) {
  try {
    return { ok: true as const, written: writeSetupExclusive(baseDir, resolve(realpathSync(resolve(baseDir)), car, track), file, bytes) };
  } catch (err: any) {
    return { ok: false as const, error: `Couldn't write setup: ${err.message}`, status: err instanceof SetupPathError ? 400 as const : 500 as const };
  }
}

function exportFailure(exported: Extract<ReturnType<typeof exportTuneSetup>, { ok: false }>) {
  return exported.code === "no-source-file"
    ? { error: "This setup has no source file to copy", code: exported.code }
    : { error: "Some edits cannot be written to the game file", code: exported.code, fields: exported.fields };
}

export const createTuneSetupFileRoutes = ({ getSetupsBaseDir, resolveGuardedSetupFile }: Pick<SetupsServerServices, "getSetupsBaseDir" | "resolveGuardedSetupFile">) => new Hono()
  .get("/api/tunes/setup-files",
    zValidator("query", z.object({ gameId: z.enum(["acc", "ac-evo"]) })),
    async (c) => {
      const { gameId } = c.req.valid("query");
      const tracks = gameId === "acc" ? getAccSetupFolderKeys() : getAcEvoSetupFolderKeys();
      const trackByKey = gameId === "acc" ? getAccTrackBySetupFolder : getAcEvoTrackBySetupFolder;
      const trackNames: Record<string, string> = {};
      for (const key of tracks) {
        const t = trackByKey(key);
        trackNames[key] = t ? (t.variant ? `${t.name} ${t.variant}` : t.name) : key;
      }
      const cars = gameId === "acc"
        ? getAllAccCars().map((car) => ({ model: car.model, name: car.name, carId: String(car.id) }))
        : getAllAcEvoCars().map((car) => ({ model: car.model, name: car.name, carId: car.id }));
      const trackAliases: Record<string, string[]> = {};
      if (gameId === "ac-evo") for (const key of tracks) {
        const aliases = getAcEvoSetupFolderAliases(key);
        if (aliases.length > 1) trackAliases[key] = aliases;
      }
      const baseDir = await getSetupsBaseDir(gameId);
      const files = baseDir ? listSetupFiles(gameId, baseDir) : [];
      const folders = [...new Set(files.map((file) => file.trackName))];
      const trackOptions = gameId === "acc"
        ? [...getAccTracks()].flatMap(([id, track]) => track.setupFolder
          ? [{ trackId: String(id), folder: track.setupFolder, name: `${track.name} ${track.variant}`.trim() }]
          : [])
        : [...getAcEvoTracks().values()].map((track) => ({
          trackId: track.id, folder: getAcEvoSetupFolder(track.id, folders)!, name: `${track.name} ${track.variant}`.trim(),
        }));
      const listing = { baseDir, expectedDir: baseDir ?? expectedSetupsDir(gameId), files, tracks, trackNames, trackAliases, trackOptions, cars };
      return c.json(baseDir ? listing : { ...listing, error: "Setups folder not found" });
    })

  .get("/api/tunes/setup-file-content",
    zValidator("query", z.object({ gameId: z.enum(["acc", "ac-evo"]), path: z.string().min(1) })),
    async (c) => {
      const { gameId, path } = c.req.valid("query");
      const guarded = await resolveGuardedSetupFile(gameId, path);
      if (!guarded.ok) return c.json({ error: guarded.error }, guarded.status);
      const fileName = guarded.realPath.split(/[\\/]/).pop() ?? "setup";
      if (guarded.realPath.toLowerCase().endsWith(".carsetup")) {
        const parsed = await readCarSetupFile(guarded.realPath);
        if (!parsed) return c.json({ error: "Couldn't decode .carsetup file" }, 400);
        let carModel: string | undefined;
        const baseDir = await getSetupsBaseDir(gameId);
        if (baseDir) try {
          const realBase = realpathSync(resolve(baseDir));
          if ((guarded.realPath + sep).startsWith(realBase + sep)) {
            const relSegments = guarded.realPath.slice(realBase.length + 1).split(sep);
            if (relSegments.length >= 2) carModel = relSegments[0];
          }
        } catch { /* base dir vanished mid-request — render without ranges */ }
        const ranges = getAcEvoCarRanges(carModel);
        const sections = annotateAcEvoSections(summarizeCarSetup(parsed, ranges), carSetupToKnobValues(parsed), ranges);
        return c.json({ fileName, kind: "carsetup" as const, presetId: parsed.presetId ?? null, formatted: formatCarSetup(parsed), sections, setup: null });
      }
      return c.json({ fileName, kind: "json" as const, presetId: null, formatted: null, sections: null, setup: guarded.setup });
    })

  .post("/api/tunes/inspect-carsetup",
    zValidator("json", z.object({ contentBase64: z.string().min(1) })),
    async (c) => {
      const { contentBase64 } = c.req.valid("json");
      const bytes = Buffer.from(contentBase64, "base64");
      const decoded = bytes.length > 0 ? parseCarSetup(bytes) : null;
      if (!decoded || decoded.raw.length === 0) return c.json({ error: "Couldn't decode that .carsetup file" }, 400);
      const slug = carSlugFromPresetId(decoded.presetId);
      const known = slug ? getAllAcEvoCars().find((car) => car.model === slug) : undefined;
      const ranges = getAcEvoCarRanges(slug ?? undefined);
      const knobs = carSetupToKnobValues(decoded);
      const sections = annotateAcEvoSections(summarizeCarSetup(decoded, ranges), knobs, ranges);
      return c.json({ presetId: decoded.presetId, carModel: slug, carName: known?.name ?? null, knownCar: known != null, sections, knobs });
    })

  .post("/api/tunes/place-setup",
    zValidator("json", PlaceSetupSchema),
    async (c) => {
      const body = c.req.valid("json");
      const baseDir = await getSetupsBaseDir(body.gameId, { create: true });
      if (!baseDir) return c.json({ error: "Setups folder not found" }, 404);
      const source = await readSourceSetup(resolveGuardedSetupFile, body);
      if (!source.ok) return c.json({ error: source.error }, source.status);
      const target = placementTarget(body, source.name);
      if (!target) return c.json({ error: "Invalid car, track, or file name" }, 400);
      const built = buildSetupBytes(body, source.bytes, target.file);
      if (!built.ok) return c.json({ error: built.error }, 400);
      const { car, track } = target;
      const result = tryWriteSetup(baseDir, car, track, built.file, built.bytes);
      if (!result.ok) return c.json({ error: result.error }, result.status);
      return c.json({ ...result.written, carModel: car, trackName: track }, result.written.placed ? 201 : 200);
    })

  .post("/api/tunes/:id/place",
    zValidator("param", IdParamSchema),
    zValidator("json", z.object({ trackFolder: z.string().min(1).max(120), useOriginal: z.boolean().optional() })),
    async (c) => {
      const { trackFolder, useOriginal } = c.req.valid("json");
      const tune = await getTuneById(c.req.valid("param").id);
      if (!tune) return c.json({ error: "Tune not found", code: "tune-not-found" }, 404);
      const exported = exportTuneSetup(tune, useOriginal);
      if (!exported.ok) return c.json(exportFailure(exported), 409);
      const gameId = tune.gameId as "acc" | "ac-evo";
      const car = exported.carFolder;
      const track = sanitisePathSegment(trackFolder);
      if (isBadSegment(car) || isBadSegment(track)) return c.json({ error: "Invalid car or track folder" }, 400);
      const baseDir = await getSetupsBaseDir(gameId, { create: true });
      if (!baseDir) return c.json({ error: "Setups folder not found" }, 404);
      const result = tryWriteSetup(baseDir, car, track, exported.fileName, exported.bytes);
      if (!result.ok) return c.json({ error: result.error }, result.status);
      return c.json({ ...result.written, carModel: car, trackName: track }, result.written.placed ? 201 : 200);
    })

  .post("/api/tunes/import-file",
    zValidator("json", ImportFileSchema),
    async (c) => {
      const body = c.req.valid("json");
      let bytes: Buffer;
      let fileName: string;
      if (body.contentBase64 != null) {
        bytes = Buffer.from(body.contentBase64, "base64");
        fileName = body.fileName!;
      } else {
        const baseDir = await getSetupsBaseDir(body.gameId);
        if (!baseDir) return c.json({ error: "Setups folder not found" }, 404);
        const absPath = resolve(body.filePath!);
        if (!existsSync(absPath)) return c.json({ error: "File not found" }, 404);
        let realPath: string;
        let realBase: string;
        try { realPath = realpathSync(absPath); realBase = realpathSync(resolve(baseDir)); }
        catch (err: unknown) {
          if (err && typeof err === "object" && "code" in err && err.code === "ENOENT") return c.json({ error: "File not found" }, 404);
          return c.json({ error: `Read failed: ${err instanceof Error ? err.message : String(err)}` }, 500);
        }
        if (!(realPath + sep).startsWith(realBase + sep)) return c.json({ error: "Path must be inside the Setups folder" }, 400);
        fileName = realPath.split(/[\\/]/).pop() ?? "imported";
        try { bytes = readFileSync(realPath); }
        catch (err: unknown) { return c.json({ error: `Read failed: ${err instanceof Error ? err.message : String(err)}` }, 500); }
      }
      const reject = setupFileRejectReason(body.gameId, fileName);
      if (reject) return c.json({ error: reject }, 400);
      let parsed: unknown;
      if (body.gameId === "ac-evo") {
        const setup = parseCarSetup(bytes);
        if (!setup || setup.raw.length === 0) return c.json({ error: "Couldn't decode that .carsetup file" }, 400);
        const slug = carSlugFromPresetId(setup.presetId);
        const car = slug ? getAllAcEvoCars().find((candidate) => candidate.model === slug) : undefined;
        if (car && car.name.trim() !== body.carId.trim()) return c.json({ error: `This setup belongs to ${car.name}` }, 400);
        parsed = { ...carSetupToKnobValues(setup), carSetupBase64: bytes.toString("base64") };
      } else {
        try { parsed = JSON.parse(bytes.toString("utf-8")); }
        catch (err: unknown) { return c.json({ error: `Invalid JSON: ${err instanceof Error ? err.message : String(err)}` }, 400); }
        if (!AccSetupJsonSchema.safeParse(parsed).success) return c.json({ error: "That JSON isn't a saved setup — it needs a carName and basicSetup" }, 400);
      }
      const id = await insertTune({
        gameId: body.gameId, name: body.name ?? fileName.replace(/\.(json|carsetup)$/i, ""), author: body.author ?? "Imported",
        carId: body.carId.trim(),
        category: body.category, trackId: body.trackId,
        description: `Imported from ${fileName}`, settings: JSON.stringify(parsed), unitSystem: "metric", source: "imported-file",
      });
      const created = await getTuneById(id);
      return c.json(parseTuneRow(created), 201);
    });
